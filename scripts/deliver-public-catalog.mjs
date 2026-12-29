// Run only on trusted main. Public issue content is data, never shell code.
import { execFileSync } from 'node:child_process';
import { publicCatalogBranch, publicCatalogPRBodyPrefix } from './catalog-pr-coverage.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadServices, serviceFile, writeService } from './catalog-source.mjs';
import { validateData } from './catalog.mjs';
import { retryRead, setStatus } from './catalog-delivery.mjs';
import { candidateCollisions, confirmedCatalogDuplicate } from './catalog-dedup.mjs';
import { isPublicSuggestion, latestSubmitterReply, pendingDuplicateOutcome, parseSuggestion } from './public-catalog-intake.mjs';

const repo = process.env.GITHUB_REPOSITORY;
const number = process.env.ISSUE_NUMBER || '';
const marker = '<!-- free-tier-hub-public-intake:v1 -->';
const execute = args => execFileSync('gh', args, {
  encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
}).trim();
const gh = args => args.includes('--method') || args[1] === 'create'
  ? execute(args) : retryRead(() => execute(args));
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
  'paid-review': 'This suggestion reports no free allowance. A maintainer will check the official source before closing it. If a free offer exists, please update the original issue with its terms.',
  conflict: 'The form and follow-up contain conflicting terms. Please reconcile the original fields before review.',
  manual: 'Thanks for your suggestion! Updates, removals and corrections need a maintainer review; this issue stays open.',
  incomplete: 'Thanks for your suggestion! Your evidence has been received. Automatic PR creation requires the structured fields in the current suggestion form (category, plan type, allowance, caveats, card, commercial use and date checked). A maintainer can also prepare a PR from this issue. It stays open.',
  stale: 'Please recheck the official source and provide a date checked within the past seven days. This issue stays open.',
  invalid: 'Some structured fields are invalid. Please use plain text, a valid official HTTPS URL and the options in the current suggestion form. This issue stays open.',
  duplicate: 'This offer may overlap an existing catalog entry or PR. Maintainer review is required to avoid duplicates. This issue stays open.',
  'pending-unavailable': 'The duplicate check could not read all pending catalog changes. No PR was created; this suggestion will be retried automatically.',
  branch: 'A delivery branch already exists with different content or history. Maintainer review is required; no branch was overwritten.',
};

export function existingPublicDelivery(prs, repo, n) {
  return prs.find(pr => pr.head?.repo?.full_name === repo && pr.user?.login === 'eplus-bot' &&
    (pr.head.ref === publicCatalogBranch(n) ||
      String(pr.body || '').startsWith(publicCatalogPRBodyPrefix + n + '.')));
}
export function reconcilePublicStatus(n, url, writeStatus = status, warn = console.warn) {
  try {
    writeStatus(n, 'PR created: ' + url + '. Thanks for contributing! This issue stays open until the PR merges.');
  } catch {
    // The PR is durable even when a comment write fails. Retry next scan.
    warn('Could not update status for public issue #' + n + '; will retry.');
  }
}
function same(a, b) {
  return JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
}
export class MainChangedError extends Error {}

const submitterReply = issue => latestSubmitterReply(issue, paged('issues/' + issue.number + '/comments?per_page=100'));

export function unchanged(issue, checkedMain, read = api, reply, readReply = submitterReply) {
  if (read('git/ref/heads/main').object.sha !== checkedMain)
    throw new MainChangedError('Main changed; retry with a fresh catalog snapshot');
  const live = read('issues/' + issue.number);
  if (isPublicSuggestion(live) && live.title === issue.title && live.body === issue.body &&
      isConfirmedPaid(live) === isConfirmedPaid(issue)) {
    if (!reply) return true;
    const current = readReply(live);
    if (current && current.id === reply.id && current.body === reply.body) return true;
  }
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

function isConfirmedPaid(issue) {
  return isPublicSuggestion(issue) && issue.labels?.some(l => l.name === 'confirmed-no-free-tier') &&
    /^### Request\s+Add new service\s*(?=^### |$)/m.test(issue.body);
}

function deliver(issue, openPRs, catalog, checkedMain) {
  if (!isPublicSuggestion(issue)) return false;
  const n = issue.number;
  if (!Number.isSafeInteger(n) || n <= 0) throw Error('Invalid issue number');
  const mark = state => setStatus(n, state, issue.labels);
  const report = (state, message) => {
    status(n, message);
    mark(state);
    return false;
  };
  const existing = existingPublicDelivery(openPRs, repo, n);
  if (existing) {
    reconcilePublicStatus(n, existing.html_url);
    mark('pr-created');
    return false;
  }
  const link = new RegExp('(?:^|\\n)(?:Closes|Fixes|Resolves) #' + n + '(?:\\s|$)', 'i');
  const linked = openPRs.find(pr => link.test(pr.body || ''));
  if (linked) {
    return report('pr-created', 'A PR already exists for this issue: #' + linked.number + '. Review it rather than creating another PR.');
  }
  // A maintainer confirms paid-only offers with a repository label.
  // A submitter's free-text claims never trigger automatic closure.
  if (isConfirmedPaid(issue)) {
    status(n, 'A maintainer confirmed this offer has no free tier. Closing as out of scope.');
    const latest = api('issues/' + n);
    if (latest.body === issue.body && isConfirmedPaid(latest) && unchanged(issue, checkedMain)) {
      gh(['api', '--method', 'PATCH', 'repos/' + repo + '/issues/' + n,
        '-f', 'state=closed', '-f', 'state_reason=not_planned']);
      setStatus(n, null, latest.labels);
    }
    return false;
  }
  let result = parseSuggestion(issue);
  let reply;
  if (issue.comments && ['incomplete', 'stale', 'invalid'].includes(result.outcome)) {
    reply = submitterReply(issue);
    if (reply && result.outcome === 'incomplete') result = parseSuggestion(issue, undefined, reply.body);
  }
  if (result.outcome !== 'candidate') {
    if (['manual', 'conflict', 'paid-review'].includes(result.outcome))
      return report('needs-review', messages[result.outcome]);
    const fields = result.missing || result.invalid;
    const hint = result.missing ? ' You can also supply missing offer details in a single reply, one field per line (for example, `Plan type: limited-duration`). Include the actual date checked as YYYY-MM-DD. Edit the original form for provider, URL or evidence changes.' : '';
    const message = fields?.length ? 'Please complete or correct these fields in the original issue: ' +
      fields.join(', ') + '.' + hint + ' The form will be checked again automatically.' : messages[result.outcome];
    return report(reply ? 'needs-review' : 'needs-info', message);
  }
  const stillCurrent = () => unchanged(issue, checkedMain, api, reply);
  const candidate = result.candidate;
  const branch = publicCatalogBranch(n);
  // Never reopen or replace a deliberately closed historical delivery PR.
  const history = JSON.parse(gh(['pr', 'list', '--repo', repo, '--state', 'all',
    '--head', branch, '--json', 'number,state', '--limit', '1']));
  if (history.length) {
    return report('needs-review', 'A delivery PR already exists: #' + history[0].number + '. A maintainer can review its status.');
  }
  const duplicate = confirmedCatalogDuplicate(candidate, catalog);
  if (duplicate && duplicate.id === candidate.id &&
      !candidateCollisions(candidate, catalog).length) {
    if (!stillCurrent()) return false;
    report('duplicate', 'Already listed: https://github.com/' + repo + '/blob/main/' + serviceFile(duplicate));
    if (stillCurrent()) {
      gh(['api', '--method', 'PATCH', 'repos/' + repo + '/issues/' + n,
        '-f', 'state=closed', '-f', 'state_reason=duplicate']);
    }
    return false;
  }
  if (catalog.some(item => item.id === candidate.id) || candidateCollisions(candidate, catalog).length) {
    return report('needs-review', messages.duplicate);
  }
  const pending = pendingDuplicateOutcome(candidate, openPRs,
    pr => paged('pulls/' + pr.number + '/files?per_page=100'), readPendingText);
  if (pending !== 'clear') {
    return report(pending === 'duplicate' ? 'needs-review' : 'automation-failed', messages[pending]);
  }
  validateData([...catalog, candidate]);
  if (!stillCurrent()) return false;
  const shard = serviceFile(candidate);
  // Recover an interrupted push only when the existing branch contains the
  // identical single canonical shard; never force-push or rewrite anything.
  const remote = git(['ls-remote', '--heads', 'origin', 'refs/heads/' + branch]);
  if (remote) {
    git(['fetch', 'origin', 'refs/heads/' + branch + ':refs/remotes/origin/' + branch]);
    const ref = 'origin/' + branch;
    if (git(['diff', '--name-only', checkedMain + '...' + ref]) !== shard ||
        !same(JSON.parse(git(['show', ref + ':' + shard])), candidate)) {
      return report('needs-review', messages.branch);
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
      if (!stillCurrent()) return false;
      git(['push', 'origin', 'HEAD:refs/heads/' + branch]);
    } finally {
      // Continue on the original snapshot, not the candidate checkout, if deferred.
      git(['switch', '--discard-changes', '--detach', checkedMain]);
    }
  }
  if (!stillCurrent()) return false;
  const url = gh(['pr', 'create', '--repo', repo, '--base', 'main', '--head', branch,
    '--title', 'catalog: review public suggestion #' + n,
    '--body', publicCatalogPRBodyPrefix + n + '.\n\nCloses #' + n +
      '\n\nThis PR contains contributor-reported data. Source claims, including the submitted date checked, must be independently verified by a maintainer before publication. CI checks schema and consistency only. This PR is excluded from trusted automatic merge.']);
  reconcilePublicStatus(n, url);
  mark('pr-created');
  return true;
}

function run() {
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || (number && !/^[1-9]\d*$/.test(number)))
    throw Error('Invalid trusted workflow context');
  if (gh(['api', 'user', '--jq', '.login']) !== 'eplus-bot') throw Error('EPLUS_BOT_TOKEN must authenticate as eplus-bot');
  const checkedMain = git(['rev-parse', 'HEAD']);
  const catalog = loadServices();
  let openPRs = paged('pulls?state=open&per_page=100');
  const issues = number ? [api('issues/' + number)] : paged('issues?state=open&per_page=100')
    .filter(isPublicSuggestion).sort((a, b) => a.number - b.number);
  for (const issue of issues) {
    try {
      if (deliver(issue, openPRs, catalog, checkedMain)) {
        // Stop the batch if GitHub's PR list has not caught up.
        const refreshed = paged('pulls?state=open&per_page=100');
        if (!existingPublicDelivery(refreshed, repo, issue.number)) break;
        openPRs = refreshed;
      }
    } catch (error) {
      // A concurrent merge invalidates all remaining duplicate checks.
      // The next intake run starts on fresh main and can reuse an identical branch.
      if (error instanceof MainChangedError) {
        console.log('::notice::Main changed during intake of #' + issue.number + '. Retrying on the next scan.');
        setStatus(issue.number, 'queued');
        break;
      }
      setStatus(issue.number, 'automation-failed');
      console.error('Public intake failed for #' + issue.number, error.message);
      process.exitCode = 1;
      // Never continue writing after a partial push or a stale checkout.
      if (git(['rev-parse', 'HEAD']) !== checkedMain ||
          api('git/ref/heads/main').object.sha !== checkedMain) break;
      openPRs = paged('pulls?state=open&per_page=100');
    }
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
