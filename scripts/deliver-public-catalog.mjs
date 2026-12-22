// Run only on trusted main. Public issue content is data, never shell code.
import { execFileSync } from 'node:child_process';
import { isCatalogDeliveryPR, publicCatalogBranch, publicCatalogPRBodyPrefix } from './catalog-pr-coverage.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadServices, serviceFile, writeService } from './catalog-source.mjs';
import { validateData } from './catalog.mjs';
import { candidateCollisions } from './catalog-dedup.mjs';
import { isPublicSuggestion, pendingDuplicateOutcome, publicCandidate } from './public-catalog-intake.mjs';

const repo = process.env.GITHUB_REPOSITORY;
const number = process.env.ISSUE_NUMBER || '';
const marker = '<!-- free-tier-hub-public-intake:v1 -->';
const gh = args => execFileSync('gh', args, {
  encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
}).trim();
const git = args => execFileSync('git', args, { encoding: 'utf8' }).trim();
const api = endpoint => JSON.parse(gh(['api', 'repos/' + repo + '/' + endpoint]));
const paged = endpoint => JSON.parse(gh(['api', '--paginate', '--slurp',
  'repos/' + repo + '/' + endpoint])).flat();
const status = (n, message) => {
  const body = marker + '\n' + message;
  const comment = paged('issues/' + n + '/comments?per_page=100')
    .find(c => c.user?.login === 'eplus-bot' && c.body?.startsWith(marker));
  if (comment?.body === body) return;
  gh(['api', '--method', comment ? 'PATCH' : 'POST',
    'repos/' + repo + '/issues/' + (comment ? 'comments/' + comment.id : n + '/comments'),
    '-f', 'body=' + body]);
};
const messages = {
  manual: 'Thanks for your suggestion! Updates, removals and corrections need a maintainer review; this issue stays open.',
  incomplete: 'Thanks for your suggestion! Your evidence has been received. Automatic Draft PR preparation requires the structured fields in the current suggestion form (category, plan type, allowance, caveats, card, commercial use and date checked). A maintainer can also prepare a PR from this issue. It stays open.',
  stale: 'Please recheck the official source and provide a date checked within the past seven days. This issue stays open.',
  invalid: 'Some structured fields are invalid. Please use plain text, a valid official HTTPS URL and the options in the current suggestion form. This issue stays open.',
  duplicate: 'This offer may overlap an existing catalog entry or PR. Maintainer review is required to avoid duplicates. This issue stays open.',
  'pending-unavailable': 'The duplicate check could not read all pending catalog changes. No draft was created; this suggestion will be retried automatically.',
  capacity: 'The catalog currently has three active delivery PRs. This suggestion is queued for an automatic retry; it stays open.',
  branch: 'A delivery branch already exists with different content or history. Maintainer review is required; no branch was overwritten.',
};

export function existingPublicDelivery(prs, repo, n) {
  return prs.find(pr => pr.head?.repo?.full_name === repo && pr.user?.login === 'eplus-bot' &&
    (pr.head.ref === publicCatalogBranch(n) ||
      String(pr.body || '').startsWith(publicCatalogPRBodyPrefix + n + '.')));
}
export function reconcilePublicStatus(n, url, writeStatus = status, warn = console.warn) {
  try {
    writeStatus(n, 'Draft PR created: ' + url + '. Thanks for contributing! This issue stays open until the PR merges.');
  } catch {
    // The PR is durable even when a comment write fails. Retry next scan.
    warn('Could not update status for public issue #' + n + '; will retry.');
  }
}
function parse(issue) {
  try { return publicCandidate(issue); } catch { return { outcome: 'invalid' }; }
}
function same(a, b) {
  return JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
}
export function unchanged(issue, checkedMain, read = api) {
  if (read('git/ref/heads/main').object.sha !== checkedMain)
    throw Error('Main changed; retry with a fresh catalog snapshot');
  const live = read('issues/' + issue.number);
  if (isPublicSuggestion(live) && live.title === issue.title && live.body === issue.body) return true;
  console.log('Public issue #' + issue.number + ' changed; defer this issue.');
  return false;
}
function readPendingText(pr, file) {
  const headRepo = pr.head?.repo?.full_name;
  const sha = pr.head?.sha;
  if (!/^[\w.-]+\/[\w.-]+$/.test(headRepo || '') || !/^[a-f0-9]{40}$/.test(sha || ''))
    throw Error('Cannot safely read pending service');
  const blob = JSON.parse(gh(['api', 'repos/' + headRepo + '/contents/' + file.filename + '?ref=' + sha]));
  if (blob.encoding !== 'base64' || typeof blob.content !== 'string' ||
      (file.sha && file.sha !== blob.sha))
    throw Error('Unexpected pending service content');
  return Buffer.from(blob.content, 'base64').toString('utf8');
}

function deliver(issue, openPRs, catalog, checkedMain, scheduled) {
  if (!isPublicSuggestion(issue)) return false;
  const n = issue.number;
  if (!Number.isSafeInteger(n) || n <= 0) throw Error('Invalid issue number');
  const existing = existingPublicDelivery(openPRs, repo, n);
  if (existing) {
    reconcilePublicStatus(n, existing.html_url);
    return false;
  }
  const link = new RegExp('(?:^|\\n)(?:Closes|Fixes|Resolves) #' + n + '(?:\\s|$)', 'i');
  const linked = openPRs.find(pr => link.test(pr.body || ''));
  if (linked) {
    if (!scheduled) status(n, 'A PR already exists for this issue: #' + linked.number + '. Review it rather than creating another PR.');
    return false;
  }
  const result = parse(issue);
  if (result.outcome !== 'candidate') {
    if (!scheduled && messages[result.outcome]) status(n, messages[result.outcome]);
    return false;
  }
  const candidate = result.candidate;
  const branch = publicCatalogBranch(n);
  // Never reopen or replace a deliberately closed historical delivery PR.
  const history = JSON.parse(gh(['pr', 'list', '--repo', repo, '--state', 'all',
    '--head', branch, '--json', 'number,state', '--limit', '1']));
  if (history.length) {
    if (!scheduled) status(n, 'A delivery PR already exists: #' + history[0].number + '. A maintainer can review its status.');
    return false;
  }
  if (catalog.some(item => item.id === candidate.id) || candidateCollisions(candidate, catalog).length) {
    if (!scheduled) status(n, messages.duplicate);
    return false;
  }
  if (openPRs.filter(isCatalogDeliveryPR).length >= 3) {
    if (!scheduled) status(n, messages.capacity);
    return false;
  }
  const pending = pendingDuplicateOutcome(candidate, openPRs,
    pr => paged('pulls/' + pr.number + '/files?per_page=100'), readPendingText);
  if (pending !== 'clear') {
    if (!scheduled) status(n, messages[pending]);
    return false;
  }
  validateData([...catalog, candidate]);
  if (!unchanged(issue, checkedMain)) return false;
  const shard = serviceFile(candidate);
  // Recover an interrupted push only when the existing branch contains the
  // identical single canonical shard; never force-push or rewrite anything.
  const remote = git(['ls-remote', '--heads', 'origin', 'refs/heads/' + branch]);
  if (remote) {
    git(['fetch', 'origin', 'refs/heads/' + branch + ':refs/remotes/origin/' + branch]);
    const ref = 'origin/' + branch;
    if (git(['diff', '--name-only', checkedMain + '...' + ref]) !== shard ||
        !same(JSON.parse(git(['show', ref + ':' + shard])), candidate)) {
      if (!scheduled) status(n, messages.branch);
      return false;
    }
  } else {
    git(['switch', '-c', branch]);
    try {
      writeService(process.cwd(), candidate);
      // Only the canonical shard is committed. Generated files are ephemeral.
      git(['config', 'user.name', 'eplus-bot']);
      git(['config', 'user.email', 'eplus-bot@users.noreply.github.com']);
      git(['add', '--', shard]);
      git(['commit', '-m', 'catalog: propose service from issue #' + n]);
      execFileSync('npm', ['run', 'catalog:sync'], { stdio: 'inherit' });
      execFileSync('npm', ['run', 'verify'], { stdio: 'inherit' });
      git(['show', '--format=', '--check', 'HEAD']);
      if (!unchanged(issue, checkedMain)) return false;
      git(['push', 'origin', 'HEAD:refs/heads/' + branch]);
    } finally {
      // Continue on the original snapshot, not the candidate checkout, if deferred.
      git(['switch', '--discard-changes', '--detach', checkedMain]);
    }
  }
  if (!unchanged(issue, checkedMain)) return false;
  const url = gh(['pr', 'create', '--repo', repo, '--draft', '--base', 'main', '--head', branch,
    '--title', 'catalog: review public suggestion #' + n,
    '--body', publicCatalogPRBodyPrefix + n + '.\n\nCloses #' + n +
      '\n\nThis Draft PR contains contributor-reported data. Source claims, including the submitted date checked, must be independently verified by a maintainer before publication. CI checks schema and consistency only. This PR is excluded from trusted automatic merge.']);
  reconcilePublicStatus(n, url);
  return true;
}

function run() {
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || (number && !/^[1-9]\d*$/.test(number)))
    throw Error('Invalid trusted workflow context');
  if (gh(['api', 'user', '--jq', '.login']) !== 'eplus-bot') throw Error('EPLUS_BOT_TOKEN must authenticate as eplus-bot');
  const checkedMain = git(['rev-parse', 'HEAD']);
  const catalog = loadServices();
  const openPRs = paged('pulls?state=open&per_page=100');
  const issues = number ? [api('issues/' + number)] : paged('issues?state=open&per_page=100')
    .filter(isPublicSuggestion).sort((a, b) => a.number - b.number);
  for (const issue of issues) {
    if (deliver(issue, openPRs, catalog, checkedMain, !number)) break;
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
