import assert from 'node:assert/strict';
import test from 'node:test';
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

test('public intake workflow uses trusted main, shared capacity and Draft-only delivery', async () => {
  const fs = await import('node:fs');
  const read = path => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const workflow = read('.github/workflows/public-catalog-intake.yml');
  const delivery = read('scripts/deliver-public-catalog.mjs');
  const template = read('.github/ISSUE_TEMPLATE/suggest-service.yml');
  assert.match(workflow, /ref: main/);
  assert.match(workflow, /group: catalog-candidate-delivery/);
  assert.match(delivery, /length >= 3/);
  assert.match(delivery, /'--draft'/);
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
