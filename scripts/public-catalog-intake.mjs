// Convert only explicit public form fields to a proposed catalog record.
// No network access or inference from arbitrary evidence prose.
import { validateCandidate } from './catalog.mjs';

const DEPLOYMENT = new Map([
  ['Cloud (provider-hosted)', 'cloud'],
  ['Self-hosted (your server)', 'self-hosted'],
  ['Cloud + self-hosted (both in this offer)', 'hybrid'],
  ['Local / embedded (desktop, CLI, SDK, library)', 'local'],
  ['Not confirmed', 'unclassified'],
]);
const EMPTY = '_No response_';
const headings = [
  'Provider and product', 'Official pricing or documentation URL', 'Request',
  'Deployment model of this specific offer', 'Evidence and important restrictions',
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
      if (result.has(current)) throw Error('Repeated form field');
      result.set(current, []);
    } else if (current) result.get(current).push(line);
  }
  return label => {
    const value = (result.get(label) || []).join('\n').trim();
    return value === EMPTY ? '' : value;
  };
}
function plain(value, max) {
  // These values become Markdown table cells and website copy. Reject markup,
  // control characters and multiline payloads, rather than interpreting them.
  if (!value || value.length > max || /[\x00-\x1f\x7f<>\[\]\x60|\\]/.test(value))
    throw Error('Invalid plain-text field');
  return value;
}
export function publicCandidate(issue, today = new Date().toISOString().slice(0, 10)) {
  if (!isPublicSuggestion(issue)) return { outcome: 'ignore' };
  const get = fields(issue.body);
  if (get('Request') !== 'Add new service') return { outcome: 'manual' };
  if (headings.some(label => !get(label))) return { outcome: 'incomplete' };
  const name = plain(get('Provider and product'), 120);
  const id = name.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!id || id.length > 100) throw Error('Invalid service ID');
  const pricing_url = get('Official pricing or documentation URL');
  // HTTPS only, no credentials or raw characters that can break Markdown links.
  if (pricing_url.length > 1024 || /[\s<>\[\]()\x60|\\]/.test(pricing_url)) throw Error('Invalid pricing URL');
  const parsed = new URL(pricing_url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
      !parsed.hostname.includes('.') || /^(localhost|.*\.localhost)$/i.test(parsed.hostname)) throw Error('Invalid pricing URL');
  const candidate = validateCandidate({
    id, name, category: get('Catalog category'), plan: get('Plan type'),
    free_limit: plain(get('Free allowance'), 500),
    watch_out: plain(get('Important caveats'), 1000),
    pricing_url, credit_card: get('Credit card required'), commercial_use: get('Commercial use'),
    deployment_model: DEPLOYMENT.get(get('Deployment model of this specific offer')),
    last_checked: get('Date checked'),
  }, today);
  if (Date.parse(today) - Date.parse(candidate.last_checked) > 7 * 86400000)
    return { outcome: 'stale' };
  return { outcome: 'candidate', candidate };
}
