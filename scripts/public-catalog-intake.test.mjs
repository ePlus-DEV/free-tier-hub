import assert from 'node:assert/strict';
import test from 'node:test';
import { isPublicCatalogPR, publicCatalogBranch } from './catalog-pr-coverage.mjs';
import { existingPublicDelivery, reconcilePublicStatus, MainChangedError, unchanged } from './deliver-public-catalog.mjs';
import { pendingDuplicateOutcome, publicCandidate } from './public-catalog-intake.mjs';

const today = '2026-12-21';
const fields = {
  'Provider and product': 'Example Free',
  'Official pricing or documentation URL': 'https://example.com/free',
  'Request': 'Add new service',
  'Deployment model of this specific offer': 'Cloud (provider-hosted)',
  'Evidence and important restrictions': 'Official pricing and terms reviewed.',
  'Catalog category': 'cloud-vps',
  'Plan type': 'ongoing',
  'Free allowance': 'One VM with 1 GB RAM and 100 running hours per month',
  'Important caveats': 'Idle sleep; unused VMs are removed after 30 days',
  'Credit card required': 'no',
  'Commercial use': 'check',
  'Date checked': today,
};
const issue = (overrides = {}, meta = {}) => ({
  state: 'open', title: '[Catalog] Example Free', number: 42,
  body: Object.entries({...fields, ...overrides}).map(([k,v]) => '### ' + k + '\n\n' + v + '\n').join('\n'),
  ...meta,
});
test('complete form maps only explicit fields and does not claim commercial verification', () => {
  const {candidate, outcome} = publicCandidate(issue(), today);
  assert.equal(outcome, 'candidate');
  assert.equal(candidate.id, 'example-free');
  assert.equal(candidate.deployment_model, 'cloud');
  assert.equal(candidate.commercial_use, 'check');
  assert.equal(candidate.last_checked, today);
});
test('incomplete old form stays open for manual conversion; no guessing from evidence', () => {
  const old = issue({}, {body: Object.entries(fields).slice(0, 5).map(([k,v]) => '### ' + k + '\n\n' + v).join('\n\n')});
  assert.equal(publicCandidate(old, today).outcome, 'incomplete');
  assert.equal(publicCandidate(issue({'Free allowance':'_No response_'}), today).outcome, 'incomplete');
  assert.equal(publicCandidate(issue({Request:'Update limits or terms'}), today).outcome, 'manual');
});
test('ignore trusted-candidate issues, closed issues and PRs', () => {
  for (const meta of [{title:'[catalog-candidate] example-free'}, {state:'closed'}, {pull_request:{}}])
    assert.equal(publicCandidate(issue({}, meta), today).outcome, 'ignore');
});
test('reject stale, malformed, duplicated or unsafe fields', () => {
  assert.equal(publicCandidate(issue({'Date checked':'2026-12-01'}), today).outcome, 'stale');
  for (const patch of [
    {'Provider and product':'../../<script>'},
    {'Free allowance':'bad <img src=x>'},
    {'Free allowance':'repeat\n### Plan type\nongoing'},
    {'Official pricing or documentation URL':'http://example.com'},
    {'Official pricing or documentation URL':'https://user:pass@example.com/free'},
    {'Official pricing or documentation URL':'https://example.com/a)'},
    {'Catalog category':'../../bad'},
    {'Date checked':'2026-12-22'},
    {'Deployment model of this specific offer':'guessed'},
  ]) assert.throws(() => publicCandidate(issue(patch), today));
});

test('public intake opens a PR for review from trusted main under the shared lock', async () => {
  const fs = await import('node:fs');
  const read = path => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const workflow = read('.github/workflows/public-catalog-intake.yml');
  const delivery = read('scripts/deliver-public-catalog.mjs');
  const template = read('.github/ISSUE_TEMPLATE/suggest-service.yml');
  assert.match(workflow, /ref: main/);
  assert.match(workflow, /group: catalog-candidate-delivery/);
  assert.doesNotMatch(delivery, /remainingSlots|messages\.capacity|openPRs\.length/);
  assert.match(delivery, /'pr', 'create', '--repo', repo, '--base', 'main', '--head', branch/);
  assert.doesNotMatch(delivery, /--draft\b|['"]-d['"]/);
  assert.match(delivery, /candidateCollisions/);
  assert.match(delivery, /pendingDuplicateOutcome/);
  assert.doesNotMatch(delivery, /--force|pr', 'merge/);
  for (const label of ['Catalog category','Plan type','Free allowance','Important caveats','Credit card required','Commercial use','Date checked'])
    assert.ok(template.includes('label: ' + label), label);
});

test('blank or absent deployment does not add a deployment_model key', () => {
  const label = 'Deployment model of this specific offer';
  const omitted = Object.fromEntries(Object.entries(fields).filter(([key]) => key !== label));
  const body = Object.entries(omitted).map(([key,value]) => '### ' + key + '\n\n' + value).join('\n\n');
  for (const entry of [issue({[label]: '_No response_'}), issue({}, {body})]) {
    const result = publicCandidate(entry, today);
    assert.equal(result.outcome, 'candidate');
    assert.equal(Object.hasOwn(result.candidate, 'deployment_model'), false);
  }
});

const openPRs = [{number: 10, state: 'open'}, {number: 11, state: 'open'}];
const shard = id => ({filename: 'data/services/developer-tools/' + id + '.json', status: 'added'});

test('malformed pending shards retain path IDs without blocking unrelated delivery', () => {
  const {candidate} = publicCandidate(issue(), today);
  const warnings = [];
  const files = pr => pr.number === 10 ? [shard('broken')] : [shard('other')];
  const read = (pr, file) => pr.number === 10 ? '{' :
    JSON.stringify({id: 'other', name: 'Unrelated', pricing_url: 'https://other.example/free'});
  assert.equal(pendingDuplicateOutcome(candidate, openPRs, files, read, warning => warnings.push(warning)), 'clear');
  assert.match(warnings[0], /malformed.*#10/);
  assert.equal(pendingDuplicateOutcome({...candidate, id: 'broken'}, openPRs, files, read), 'duplicate');
  for (const identity of [{name: candidate.name}, {pricing_url: candidate.pricing_url}]) {
    assert.equal(pendingDuplicateOutcome(candidate, openPRs, files, pr => pr.number === 10 ? '{' :
      JSON.stringify({id: 'other', name: 'Unrelated', pricing_url: 'https://other.example/free', ...identity}), () => {}), 'duplicate');
  }
});

test('unavailable file reads or listings defer instead of approving unchecked duplicates', () => {
  const {candidate} = publicCandidate(issue(), today);
  const files = pr => [shard('service-' + pr.number)];
  const noRead = (pr, file) => {
    if (pr.number === 10) throw Error('Unavailable');
    return JSON.stringify({id: 'other', name: 'Unrelated', pricing_url: 'https://other.example/free'});
  };
  const warnings = [];
  assert.equal(pendingDuplicateOutcome(candidate, openPRs, files, noRead, warning => warnings.push(warning)), 'pending-unavailable');
  assert.match(warnings[0], /Cannot read.*#10/);
  const noList = pr => {
    if (pr.number === 10) throw Error('Unavailable');
    return files(pr);
  };
  assert.equal(pendingDuplicateOutcome(candidate, openPRs, noList, noRead, () => {}), 'pending-unavailable');
  assert.equal(pendingDuplicateOutcome(candidate, openPRs, noList,
    () => JSON.stringify({id: 'other', name: candidate.name, pricing_url: 'https://other.example/free'}), () => {}), 'duplicate');
});

test('public and trusted branches stay distinct even with similar service IDs', () => {
  const repo = 'ePlus-DEV/free-tier-hub';
  const base = {head:{repo:{full_name:repo}},user:{login:'eplus-bot'}};
  const trusted = {...base,head:{...base.head,ref:'catalog/add-public-issue-42'}};
  const publicPR = {...base,head:{...base.head,ref:publicCatalogBranch(42)}};
  assert.notEqual(publicPR.head.ref, trusted.head.ref);
  assert.equal(existingPublicDelivery([trusted], repo, 42), undefined);
  assert.equal(existingPublicDelivery([trusted, publicPR], repo, 42), publicPR);
  assert.deepEqual([trusted, publicPR, {head:{ref:'fix/ui'}}].filter(isPublicCatalogPR), [publicPR]);
});

test('an edited or closed issue is deferred, while stale main invalidates the whole batch', () => {
  const snapshot = issue();
  const reader = (live, sha = 'snapshot') => endpoint => endpoint.startsWith('git/')
    ? {object:{sha}} : live;
  assert.equal(unchanged(snapshot, 'snapshot', reader(snapshot)), true);
  assert.equal(unchanged(snapshot, 'snapshot', reader({...snapshot, body: 'edited'})), false);
  assert.equal(unchanged(snapshot, 'snapshot', reader({...snapshot, state: 'closed'})), false);
  assert.throws(() => unchanged(snapshot, 'snapshot', reader(snapshot, 'new-main')), MainChangedError);
  assert.throws(() => unchanged(snapshot, 'snapshot', () => { throw Error('HTTP 403'); }), /HTTP 403/);
});

test('PR status writes can be retried without creating another PR', () => {
  const repo = 'ePlus-DEV/free-tier-hub';
  const existing = {head:{ref:publicCatalogBranch(42),repo:{full_name:repo}},
    user:{login:'eplus-bot'},html_url:'https://github.com/ePlus-DEV/free-tier-hub/pull/100'};
  const warnings = [];
  reconcilePublicStatus(42, existing.html_url, () => { throw Error('unavailable'); }, warning => warnings.push(warning));
  assert.match(warnings[0], /#42.*retry/);
  const found = existingPublicDelivery([existing], repo, 42);
  const writes = [];
  reconcilePublicStatus(42, found.html_url, (n, message) => writes.push({n, message}));
  assert.equal(writes[0].n, 42);
  assert.ok(writes[0].message.includes(existing.html_url));
  assert.doesNotMatch(writes[0].message, /draft/i);
});

import { latestSubmitterReply, parseSuggestion } from './public-catalog-intake.mjs';
import { retryRead, laneFor } from './catalog-delivery.mjs';

test('#2671: None never confirms commercial rights, deployment or billing', () => {
  const {candidate} = publicCandidate(issue({'Provider and product':'Online Vocal Remover',
    'Catalog category':'ai-ml', 'Commercial use':'None'}), today);
  assert.equal(candidate.id, 'online-vocal-remover');
  assert.equal(candidate.commercial_use, 'check');
  assert.equal(candidate.credit_card, 'no');
  assert.equal(laneFor(candidate), 'manual');
  const blank = publicCandidate(issue({'Credit card required':'_No response_',
    'Deployment model of this specific offer':'None'}), today).candidate;
  assert.equal(blank.credit_card, 'check');
  assert.equal(blank.deployment_model, 'unclassified');
  assert.deepEqual(parseSuggestion(issue({'Plan type':'None'}), today).missing, ['Plan type']);
  assert.deepEqual(parseSuggestion(issue({'Commercial use':'probably'}), today).invalid, ['Commercial use']);
  assert.deepEqual(parseSuggestion(issue({'Free allowance':'<tag>'}), today).invalid, ['Free allowance']);
});

test('retry transient reads three times with backoff and fail fast for permission errors', () => {
  const waits = [];
  assert.throws(() => retryRead(() => { throw Error('HTTP 503'); }, ms => waits.push(ms)));
  assert.deepEqual(waits, [1000,2000,4000]);
  assert.throws(() => retryRead(() => { throw Error('HTTP 403'); }, ms => waits.push(ms)));
  assert.equal(waits.length, 3);
  let count = 0;
  assert.equal(retryRead(() => { if (!count++) throw Error('HTTP 429'); return 'ok'; }, () => {}), 'ok');
});

test('#2720: unrelated public and trusted drafts never block a new suggestion', () => {
  const {candidate} = publicCandidate(issue(), today);
  const prs = Array.from({length: 8}, (_, i) => ({
    number: i + 1, state: 'open', draft: true,
    head: {ref: i < 4 ? publicCatalogBranch(i + 1) : 'catalog/add-service-' + i},
  }));
  const files = pr => [shard('service-' + pr.number)];
  const read = pr => JSON.stringify({
    id: 'service-' + pr.number, name: 'Service ' + pr.number,
    pricing_url: 'https://service-' + pr.number + '.example/pricing',
  });
  assert.equal(pendingDuplicateOutcome(candidate, prs, files, read), 'clear');
  // A duplicate beyond the former limit still blocks delivery.
  assert.equal(pendingDuplicateOutcome(candidate, prs, pr =>
    pr.number === 8 ? [shard(candidate.id)] : files(pr), read), 'duplicate');
});

const legacy = () => issue({}, {
  user: {id: 17, login: 'author'},
  body: issue().body.split('### Catalog category')[0].trim(),
});
const details = Object.entries(fields).slice(5).map(([label, value]) => label + ': ' + value).join('\n');

test('old forms accept explicit offer fields in evidence or one submitter reply', () => {
  const old = legacy();
  const expected = parseSuggestion(issue(), today);
  assert.deepEqual(parseSuggestion({...old, body: old.body + '\n' + details}, today), expected);
  assert.deepEqual(parseSuggestion(old, today, details), expected);
  assert.equal(parseSuggestion(old, today, 'All plans are free today.').outcome, 'incomplete');
  assert.equal(parseSuggestion(old, today, details.replace(today, '2026-12-10')).outcome, 'stale');
  assert.equal(parseSuggestion(old, today, details.replace('One VM', '<img>')).outcome, 'invalid');
  assert.equal(parseSuggestion(old, today, details + '\nPlan type: limited-duration').outcome, 'conflict');
  const withPlan = {...old, body: old.body + '\n### Plan type\nlimited-duration'};
  assert.equal(parseSuggestion(withPlan, today, details).outcome, 'conflict');
  const forged = details + '\nProvider and product: Other\nOfficial pricing or documentation URL: https://other.example';
  assert.deepEqual(parseSuggestion(old, today, forged), expected);
  assert.equal(parseSuggestion(issue({Request:'Remove discontinued free tier'}), today, details).outcome, 'manual');
});

test('reply selection uses the original submitter ID and rejects stale snapshots', () => {
  const old = legacy();
  const reply = {id: 45, user: old.user, body: details};
  const comments = [{...reply, id: 44}, reply, {...reply, id: 46, user: {id: 18, login: 'author'}}];
  assert.equal(latestSubmitterReply(old, comments), reply);
  assert.equal(latestSubmitterReply(old, [comments[2]]), undefined);
  assert.equal(latestSubmitterReply({...old, user: undefined}, comments), undefined);
  const read = endpoint => endpoint.startsWith('git/') ? {object:{sha:'main'}} : old;
  assert.equal(unchanged(old, 'main', read, reply, () => reply), true);
  for (const current of [undefined, {...reply, id: 47}, {...reply, body:'Withdrawn'}])
    assert.equal(unchanged(old, 'main', read, reply, () => current), false);
});

test('paid-only reports require review and a new confirmation label invalidates pending delivery', () => {
  const paid = issue({'Plan type':'None', 'Free allowance':'None - all searches are paid'});
  assert.equal(parseSuggestion(paid, today).outcome, 'paid-review');
  const labeled = {...paid, labels:[{name:'confirmed-no-free-tier'}]};
  assert.equal(unchanged(paid, 'main', path => path.startsWith('git/') ? {object:{sha:'main'}} : labeled), false);
  assert.equal(unchanged(labeled, 'main', path => path.startsWith('git/') ? {object:{sha:'main'}} : paid), false);
});
