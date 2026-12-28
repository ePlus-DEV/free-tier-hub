import { execFileSync } from 'node:child_process';
import { isCatalogDeliveryPR, isPublicCatalogPR } from './catalog-pr-coverage.mjs';
import { parseCandidateIssue } from './catalog-issue-format.mjs';
import { eligibleTrustedNewService } from './catalog-gated-auto-merge.mjs';

export const manualMarker = '<!-- catalog:manual-review -->';
export const laneFor = item => eligibleTrustedNewService(item, 'eplus-bot') ? 'automatic' : 'manual';

// Scheduling only. This classification never grants permission to merge.
// Older bot PRs predate the manual marker. Inspect their linked issue for
// scheduling only. Keep unrecognized branches in the automatic count.
function legacyManual(pr, readIssue) {
  const match = /^Automated delivery from candidate issue #(\d+)\./.exec(pr.body || '');
  if (!match || pr.user?.login !== 'eplus-bot') return false;
  const issue = readIssue(match[1]);
  try {
    const item = parseCandidateIssue(issue.body);
    return issue.title === '[catalog-candidate] ' + item.id &&
      pr.head.ref === 'catalog/add-' + item.id && laneFor(item) === 'manual';
  } catch { return false; }
}

function fetchIssue(n) {
  const endpoint = 'repos/' + process.env.GITHUB_REPOSITORY + '/issues/' + n;
  return retryRead(() => JSON.parse(execFileSync('gh', ['api', endpoint], {encoding:'utf8'})));
}

export function remainingSlots(prs, readIssue = fetchIssue) {
  const slots = { automatic: 3, manual: 3 };
  for (const pr of prs) {
    if (!isCatalogDeliveryPR(pr)) continue;
    const manual = isPublicCatalogPR(pr) || pr.body?.includes(manualMarker) ||
      pr.labels?.some(label => label.name === 'needs-review' || label.name === 'do-not-merge') ||
      legacyManual(pr, readIssue);
    const lane = manual ? 'manual' : 'automatic';
    slots[lane] = Math.max(0, slots[lane] - 1);
  }
  return slots;
}

// Never replay writes after an ambiguous HTTP response.
export function retryRead(read, sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)) {
  for (let attempt = 0; ; attempt++) {
    try { return read(); } catch (error) {
      const message = String(error.stderr || error.message);
      if (attempt >= 3 || !/HTTP (429|50[0234])\b|timeout|timed out|ECONNRESET|connection reset/i.test(message)) throw error;
      sleep(1000 * 2 ** attempt);
    }
  }
}

const managed = ['needs-info', 'queued', 'pr-created', 'needs-review', 'automation-failed', 'duplicate'];
let available;
function ensureLabel(gh, repo, name) {
  const endpoint = 'repos/' + repo + '/labels';
  available ??= new Set(retryRead(() => JSON.parse(gh(['--paginate','--slurp',endpoint + '?per_page=100'])).flat().map(l => l.name)));
  if (available.has(name)) return;
  gh([endpoint, '-f', 'name=' + name, '-f', 'color=5879A4']);
  available.add(name);
}

export function setStatus(number, state, existing, repo = process.env.GITHUB_REPOSITORY) {
  if (!managed.includes(state) || !/^[1-9]\d*$/.test(String(number))) throw Error('Invalid delivery status');
  const endpoint = 'repos/' + repo + '/issues/' + number + '/labels';
  const gh = args => execFileSync('gh', ['api', ...args], {encoding:'utf8'});
  try {
    const labels = existing ?? retryRead(() => JSON.parse(gh(['--paginate','--slurp',endpoint])).flat());
    if (!labels.some(l => l.name === state)) {
      ensureLabel(gh, repo, state);
      gh([endpoint, '-F', 'labels[]=' + state]);
    }
    for (const {name} of labels) {
      if (managed.includes(name) && name !== state) gh(['-X','DELETE', endpoint + '/' + name]);
    }
  } catch {
    console.warn('Could not sync delivery label on #' + number + ' to ' + state);
  }
}
