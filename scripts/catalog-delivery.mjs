import { execFileSync } from 'node:child_process';
import { eligibleTrustedNewService } from './catalog-gated-auto-merge.mjs';

export const manualMarker = '<!-- catalog:manual-review -->';
export const laneFor = item => eligibleTrustedNewService(item, 'eplus-bot') ? 'automatic' : 'manual';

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
  if ((state !== null && !managed.includes(state)) || !/^[1-9]\d*$/.test(String(number))) throw Error('Invalid delivery status');
  const endpoint = 'repos/' + repo + '/issues/' + number + '/labels';
  const gh = args => execFileSync('gh', ['api', ...args], {encoding:'utf8'});
  try {
    const labels = existing ?? retryRead(() => JSON.parse(gh(['--paginate','--slurp',endpoint])).flat());
    if (state !== null && !labels.some(l => l.name === state)) {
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
