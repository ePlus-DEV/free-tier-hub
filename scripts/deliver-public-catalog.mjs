// Run only on trusted main. Public issue content is data, never shell code.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { loadServices, serviceFile, writeService } from './catalog-source.mjs';
import { validateData } from './catalog.mjs';
import { candidateCollisions } from './catalog-dedup.mjs';
import { proposedServiceIds, serviceIdFromChangedPath } from './catalog-pr-coverage.mjs';
import { isPublicSuggestion, publicCandidate } from './public-catalog-intake.mjs';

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
const branchFor = n => 'catalog/add-public-issue-' + n;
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
  capacity: 'The catalog currently has three active delivery PRs. This suggestion is queued for an automatic retry; it stays open.',
  branch: 'A delivery branch already exists with different content or history. Maintainer review is required; no branch was overwritten.',
};

function linkedPR(prs, n) {
  const link = new RegExp('(?:^|\\n)(?:Closes|Fixes|Resolves) #' + n + '(?:\\s|$)', 'i');
  return prs.find(pr => pr.head?.ref === branchFor(n) || link.test(pr.body || ''));
}
function parse(issue) {
  try { return publicCandidate(issue); } catch { return { outcome: 'invalid' }; }
}
function same(a, b) {
  return JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
}
function unchanged(issue, checkedMain) {
  const live = api('issues/' + issue.number);
  return isPublicSuggestion(live) && live.title === issue.title && live.body === issue.body &&
    api('git/ref/heads/main').object.sha === checkedMain;
}
function deliver(issue, openPRs, catalog, checkedMain, scheduled) {
  if (!isPublicSuggestion(issue)) return false;
  const n = issue.number;
  if (!Number.isSafeInteger(n) || n <= 0) throw Error('Invalid issue number');
  const existing = linkedPR(openPRs, n);
  if (existing) {
    if (!scheduled) status(n, 'A PR already exists for this issue: #' + existing.number + '. Review it rather than creating another PR.');
    return false;
  }
  const result = parse(issue);
  if (result.outcome !== 'candidate') {
    if (!scheduled && messages[result.outcome]) status(n, messages[result.outcome]);
    return false;
  }
  const candidate = result.candidate;
  const branch = branchFor(n);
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
  if (openPRs.filter(pr => pr.head?.ref?.startsWith('catalog/add-')).length >= 3) {
    if (!scheduled) status(n, messages.capacity);
    return false;
  }
  const changed = new Map();
  const ids = proposedServiceIds(openPRs, pr => {
    const files = paged('pulls/' + pr.number + '/files?per_page=100');
    changed.set(pr.number, files);
    return files;
  });
  if (ids.has(candidate.id)) {
    if (!scheduled) status(n, messages.duplicate);
    return false;
  }
  // Compare pending additions across category/name/pricing URL as well as IDs.
  for (const pr of openPRs) {
    for (const file of changed.get(pr.number) || []) {
      if (!serviceIdFromChangedPath(file.filename) || file.status === 'removed') continue;
      const headRepo = pr.head?.repo?.full_name;
      const sha = pr.head?.sha;
      if (!/^[\w.-]+\/[\w.-]+$/.test(headRepo || '') || !/^[a-f0-9]{40}$/.test(sha || ''))
        throw Error('Cannot safely read pending service');
      const blob = JSON.parse(gh(['api', 'repos/' + headRepo + '/contents/' + file.filename + '?ref=' + sha]));
      if (blob.encoding !== 'base64') throw Error('Unexpected pending service encoding');
      const item = JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8'));
      if (candidateCollisions(candidate, [item]).length) {
        if (!scheduled) status(n, messages.duplicate);
        return false;
      }
    }
  }
  validateData([...catalog, candidate]);
  if (!unchanged(issue, checkedMain)) throw Error('Issue or main changed; retry with fresh data');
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
    writeService(process.cwd(), candidate);
    // Only the canonical shard is committed. Generated files are ephemeral.
    git(['config', 'user.name', 'eplus-bot']);
    git(['config', 'user.email', 'eplus-bot@users.noreply.github.com']);
    git(['switch', '-c', branch]);
    git(['add', '--', shard]);
    git(['commit', '-m', 'catalog: propose service from issue #' + n]);
    execFileSync('npm', ['run', 'catalog:sync'], { stdio: 'inherit' });
    execFileSync('npm', ['run', 'verify'], { stdio: 'inherit' });
    git(['show', '--format=', '--check', 'HEAD']);
    if (!unchanged(issue, checkedMain)) throw Error('Issue or main changed; retry with fresh data');
    git(['push', 'origin', 'HEAD:refs/heads/' + branch]);
  }
  if (!unchanged(issue, checkedMain)) throw Error('Issue or main changed before PR creation');
  const url = gh(['pr', 'create', '--repo', repo, '--draft', '--base', 'main', '--head', branch,
    '--title', 'catalog: review public suggestion #' + n,
    '--body', 'Public catalog suggestion from issue #' + n + '.\n\nCloses #' + n +
      '\n\nThis Draft PR contains contributor-reported data. Source claims, including the submitted date checked, must be independently verified by a maintainer before publication. CI checks schema and consistency only. This PR is excluded from trusted automatic merge.']);
  status(n, 'Draft PR created: ' + url + '. Thanks for contributing! This issue stays open until the PR merges.');
  return true;
}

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
