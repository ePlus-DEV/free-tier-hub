// Convert only explicit public form fields to a proposed catalog record.
// No network access or inference from arbitrary evidence prose.
import { validateCandidate } from './catalog.mjs';
import { candidateCollisions } from './catalog-dedup.mjs';
import { proposedServiceIds, serviceIdFromChangedPath } from './catalog-pr-coverage.mjs';

const DEPLOYMENT = new Map([
  ['Cloud (provider-hosted)', 'cloud'],
  ['Self-hosted (your server)', 'self-hosted'],
  ['Cloud + self-hosted (both in this offer)', 'hybrid'],
  ['Local / embedded (desktop, CLI, SDK, library)', 'local'],
  ['None', 'unclassified'],
  ['Not confirmed', 'unclassified'],
]);
const DEPLOYMENT_HEADING = 'Deployment model of this specific offer';
const EMPTY = '_No response_';
const headings = [
  'Provider and product', 'Official pricing or documentation URL', 'Request',
  DEPLOYMENT_HEADING, 'Evidence and important restrictions',
  'Catalog category', 'Plan type', 'Free allowance', 'Important caveats',
  'Credit card required', 'Commercial use', 'Date checked',
];
export function isPublicSuggestion(issue) {
  return issue && !issue.pull_request && issue.state === 'open' &&
    typeof issue.title === 'string' && issue.title.startsWith('[Catalog] ');
}
function fields(body) {
  if (typeof body !== 'string' || body.length > 65536) throw Error('Invalid suggestion body');
  const result = new Map();
  let current = null;
  for (const line of body.replaceAll('\r\n', '\n').split('\n')) {
    const heading = /^### (.+)$/.exec(line);
    if (heading && headings.includes(heading[1])) {
      current = heading[1];
      if (result.has(current)) throw Error('Repeated form field: ' + current);
      result.set(current, []);
    } else if (current) result.get(current).push(line);
  }
  return label => {
    const value = (result.get(label) || []).join('\n').trim();
    return value === EMPTY ? '' : value;
  };
}
function plain(value, max, label) {
  // These values become Markdown table cells and website copy. Reject markup,
  // control characters and multiline payloads, rather than interpreting them.
  if (!value || value.length > max || /[\x00-\x1f\x7f<>\[\]\x60|\\]/.test(value))
    throw Error('Invalid plain-text field: ' + label);
  return value;
}
export function publicCandidate(issue, today = new Date().toISOString().slice(0, 10)) {
  if (!isPublicSuggestion(issue)) return { outcome: 'ignore' };
  const get = fields(issue.body);
  if (get('Request') !== 'Add new service') return { outcome: 'manual' };
  const optional = [DEPLOYMENT_HEADING, 'Credit card required', 'Commercial use'];
  const missing = headings.filter(label => !optional.includes(label) && (!get(label) || get(label) === 'None'));
  if (missing.length) return { outcome: 'incomplete', missing };
  const choice = label => !get(label) || get(label) === 'None' ? 'check' : get(label);
  const deployment = get(DEPLOYMENT_HEADING);
  const deploymentModel = DEPLOYMENT.get(deployment);
  if (deployment && !deploymentModel) throw Error('Invalid deployment model');
  const name = plain(get('Provider and product'), 120, 'Provider and product');
  const id = name.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!id || id.length > 100) throw Error('Invalid service ID');
  const pricing_url = get('Official pricing or documentation URL');
  // HTTPS only, no credentials or raw characters that can break Markdown links.
  if (pricing_url.length > 1024 || /[\s<>\[\]()\x60|\\]/.test(pricing_url)) throw Error('Invalid pricing URL');
  if (!URL.canParse(pricing_url)) throw Error('Invalid pricing URL');
  const parsed = new URL(pricing_url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
      !parsed.hostname.includes('.') || /^(localhost|.*\.localhost)$/i.test(parsed.hostname)) throw Error('Invalid pricing URL');
  const candidate = validateCandidate({
    id, name, category: get('Catalog category'), plan: get('Plan type'),
    free_limit: plain(get('Free allowance'), 500, 'Free allowance'),
    watch_out: plain(get('Important caveats'), 1000, 'Important caveats'),
    pricing_url, credit_card: choice('Credit card required'), commercial_use: choice('Commercial use'),
    ...(deploymentModel ? { deployment_model: deploymentModel } : {}),
    last_checked: get('Date checked'),
  }, today);
  if (Date.parse(today) - Date.parse(candidate.last_checked) > 7 * 86400000)
    return { outcome: 'stale' };
  return { outcome: 'candidate', candidate };
}

export function pendingDuplicateOutcome(candidate, openPRs, filesForPR, readText, warn = console.warn) {
  let deferred = false;
  const changed = [];
  const ids = proposedServiceIds(openPRs, pr => {
    try {
      const files = filesForPR(pr);
      if (!Array.isArray(files)) throw Error('Invalid changed-file list');
      changed.push([pr, files]);
      return files;
    } catch {
      warn('Cannot list pending catalog changes for PR #' + pr.number);
      deferred = true;
      return [];
    }
  });
  if (ids.has(candidate.id)) return 'duplicate';

  for (const [pr, files] of changed) {
    for (const file of files) {
      if (!serviceIdFromChangedPath(file?.filename) || file.status === 'removed') continue;
      let raw;
      try {
        raw = readText(pr, file);
        if (typeof raw !== 'string') throw Error('Pending shard text unavailable');
      } catch {
        warn('Cannot read pending catalog shard in PR #' + pr.number + ': ' + file.filename);
        deferred = true;
        continue;
      }
      let item;
      try {
        item = JSON.parse(raw);
        if (!item || typeof item.id !== 'string' ||
            typeof item.name !== 'string' || typeof item.pricing_url !== 'string')
          throw Error('Invalid pending shard identity');
      } catch {
        // A broken shard cannot be published as-is; its path still reserves its ID.
        warn('Skipping malformed pending catalog shard in PR #' + pr.number + ': ' + file.filename);
        continue;
      }
      if (item.id === candidate.id || candidateCollisions(candidate, [item]).length)
        return 'duplicate';
    }
  }
  return deferred ? 'pending-unavailable' : 'clear';
}

// Only emit allowlisted field names, never provider text or raw errors.
export function parseSuggestion(issue, today) {
  try { return publicCandidate(issue, today); } catch (error) {
    const keys = ['service ID', 'pricing URL', '', 'deployment model', '', 'category', 'unsupported plan',
      'free_limit', 'watch_out', 'credit_card', 'commercial_use', 'last_checked'];
    const invalid = headings.filter((label, i) => error.message.endsWith(': ' + label) ||
      (keys[i] && error.message.includes(keys[i])));
    return { outcome: 'invalid', invalid };
  }
}
