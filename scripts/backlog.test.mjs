import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { CATEGORIES, validateCandidate } from './catalog.mjs';
import { applyCandidate, listCandidates, loadCandidates } from './backlog.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const today = new Date().toISOString().slice(0, 10);
const example = () => ({
  id: 'backlog-test-service',
  name: 'Backlog Test Service',
  category: 'developer-tools',
  plan: 'ongoing',
  free_limit: '100 calls/month',
  watch_out: 'No SLA',
  pricing_url: 'https://example.com/pricing',
  credit_card: 'check',
  commercial_use: 'check',
  last_checked: today,
});

function fixture(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'free-tier-hub-backlog-'));
  try {
    fs.mkdirSync(path.join(root, 'data'));
    fs.mkdirSync(path.join(root, 'docs'));
    for (const filename of ['README.md', 'data/services.json']) {
      fs.copyFileSync(path.join(ROOT, filename), path.join(root, filename));
    }
    for (const category of CATEGORIES) {
      fs.copyFileSync(path.join(ROOT, 'docs', category + '.md'),
        path.join(root, 'docs', category + '.md'));
    }
    const backlog = path.join(root, 'data/catalog-candidate-backlog.json');
    const write = candidates => fs.writeFileSync(backlog, JSON.stringify(candidates, null, 2) + '\n');
    fn(root, write);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('backlog lists fresh candidates and can sync their catalog documentation', () => {
  fixture((root, write) => {
    write([example()]);
    assert.deepEqual(listCandidates(root, today), ['backlog-test-service']);
    assert.equal(applyCandidate('backlog-test-service', root, today), 'backlog-test-service');
    const services = JSON.parse(fs.readFileSync(path.join(root, 'data/services.json'), 'utf8'));
    assert.equal(services.at(-1).id, 'backlog-test-service');
    assert.match(fs.readFileSync(path.join(root, 'docs/developer-tools.md'), 'utf8'),
      /Backlog Test Service/);
    assert.deepEqual(listCandidates(root, today), []);
    assert.throws(() => applyCandidate('backlog-test-service', root, today), /already catalogued/);
  });
});

test('duplicate IDs and unknown fields are rejected', () => {
  fixture((root, write) => {
    write([example(), example()]);
    assert.throws(() => loadCandidates(root, today), /Duplicate backlog candidate ID/);
    write([{ ...example(), extra: 'invalid' }]);
    assert.throws(() => loadCandidates(root, today), /exactly the catalog schema/);
  });
});

test('non-HTTPS source and future dates are rejected', () => {
  fixture((root, write) => {
    write([{ ...example(), pricing_url: 'http://example.com' }]);
    assert.throws(() => loadCandidates(root, today), /HTTPS/);
    write([{ ...example(), last_checked: '2999-01-01' }]);
    assert.throws(() => loadCandidates(root, today), /future last_checked/);
  });
});

test('stale candidate remains in backlog but cannot be applied', () => {
  fixture((root, write) => {
    write([{ ...example(), last_checked: '2020-01-01' }]);
    assert.equal(loadCandidates(root, today).length, 1);
    assert.deepEqual(listCandidates(root, today), []);
    assert.throws(() => applyCandidate('backlog-test-service', root, today), /stale/);
  });
});


// A merged PR frees queue capacity immediately; merely closing a PR does not.
// This must not weaken the trusted-source and exact catalog PR capacity gates.
test('backlog consumer refills queued Issues after a trusted main merge', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/catalog-backlog-consumer.yml'), 'utf8');
  assert.match(workflow, /pull_request:\s*\n\s*types: \[closed\]/);
  assert.match(workflow, /github\.event\.pull_request\.merged == true/);
  assert.match(workflow, /github\.event\.pull_request\.base\.ref == 'main'/);
  assert.match(workflow, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(workflow, /ref: main\s*\n\s*fetch-depth: 0/);
  assert.match(workflow, /persist-credentials: false/);
  const verification = workflow.split('      - name: Validate source catalog and reviewed backlog')[1]
    ?.split('      - name: Resume or open eligible candidates')[0];
  assert.ok(verification, 'expected a source validation step before backlog delivery');
  assert.match(verification, /npm run catalog:sync\s*\n\s*npm run verify/,
    'regenerate derived Markdown in the read-only runner before checking a newly merged catalog');
  assert.match(workflow, /cron: '8,23,38,53 \* \* \* \*'/);
  assert.match(workflow, /slots\[lane\]--/);
  assert.match(workflow, /\['OWNER', 'MEMBER', 'COLLABORATOR'\]/);
  assert.match(workflow, /gh', \['workflow', 'run', 'catalog-candidate-queue\.yml'/);
  assert.match(workflow, /if \(prs\.some\(pr => pr\.head\?\.ref === branch\)\) continue/);
  assert.match(workflow, /catalogIds\.has\(id\)/, 'skip already-catalogued Issues');
  assert.match(workflow, /resolveCandidateDeployment\(candidate, comments\)/,
    'require trusted first-party deployment evidence before dispatch');
  assert.match(workflow, /if \(!resolved\)/, 'skip evidence-free Issues rather than retry forever');
  assert.match(workflow, /validateCandidate\(resolved\)/, 'validate resolved candidate schema');
});

test('manual candidate queue uses trusted REST issue author association', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/catalog-candidate-queue.yml'), 'utf8');
  assert.match(workflow, /\[\[ "\$ISSUE_NUMBER" =~ \^\[0-9\]\+\$ \]\]/);
  assert.match(workflow, /gh api "repos\/\$GITHUB_REPOSITORY\/issues\/\$ISSUE_NUMBER" > \/tmp\/issue\.json/);
  assert.doesNotMatch(workflow, /gh issue view "[^"]+" --json[^\n]*authorAssociation/);
  // Both invalid Issue cases are checked separately to give actionable errors.
  assert.match(workflow, /if \(issue\.pull_request\) throw Error/);
  assert.match(workflow, /if \(issue\.state !== 'open'\) throw Error/);
  assert.match(workflow, /\['OWNER', 'MEMBER', 'COLLABORATOR'\]\.includes\(issue\.author_association\)/);
  assert.match(workflow, /fs\.appendFileSync\(process\.env\.GITHUB_STEP_SUMMARY/);
  assert.match(workflow, /process\.env\.GITHUB_EVENT_NAME === 'workflow_dispatch'/);
  assert.match(workflow, /throw Error\('Manual delivery blocked: missing valid trusted deployment evidence comment'\)/);
  assert.match(workflow, /if: steps\.capacity\.outputs\.available == 'true'/);
  assert.match(workflow, /remainingSlots\(openPRs\)\[lane\]/);
});

test('candidate delivery validates the committed service before branch push', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/catalog-candidate-queue.yml'), 'utf8');
  const precommit = workflow.split('      - name: Generate and validate')[1]
    ?.split('      - name: Prepare delivery branch and commit')[0];
  const delivery = workflow.split('      - name: Prepare delivery branch and commit')[1]
    ?.split('      - name: Open or reuse PR')[0];
  assert.ok(precommit && delivery, 'expected generator and commit steps');
  assert.match(precommit, /npm run catalog:sync/);
  assert.match(precommit, /npm run catalog:check/);
  assert.doesNotMatch(precommit, /npm run verify/, 'full site tests require an ID committed into Git history');
  const commit = delivery.indexOf('git commit -m "catalog: add $SERVICE_ID"');
  const verify = delivery.indexOf('npm run verify');
  const checked = delivery.indexOf('git show --format= --check HEAD');
  const push = delivery.indexOf('git -c credential.helper= push');
  assert.ok(commit >= 0 && commit < verify && verify < checked && checked < push,
    'verify the actual local commit before pushing the candidate branch');
  assert.match(delivery, /git ls-remote --exit-code --heads origin/);
  assert.match(delivery, /ACTUAL_FILES=.*git diff --name-only/, 'reuse only a branch changing its expected shard');
  assert.match(delivery, /Existing branch .* has unexpected changes; manual review required/,
    'reject an existing branch with unexpected changes');
  assert.match(delivery, /Existing branch shard differs from validated candidate/,
    'reject an existing branch with altered candidate contents');
  assert.match(delivery, /Reusing existing validated delivery branch/,
    'resume interrupted delivery without rewriting an existing branch');
  assert.doesNotMatch(delivery, /git push --force/, 'never overwrite existing delivery history');
  assert.match(delivery, /x-access-token:\$BOT_TOKEN@github.com/, 'branch push uses the bot token to trigger PR CI');
  assert.doesNotMatch(workflow, /git commit --allow-empty/, 'no synthetic CI-trigger commit');
  assert.match(workflow, /writeService\(process\.cwd\(\), candidate\)/,
    'candidate workflow must write a targeted canonical shard');
  assert.match(delivery, /git add -- data\/services\//,
    'candidate PR must stage service shards only, never the generated aggregate');
  assert.doesNotMatch(delivery, /git add data\/services\.json/,
    'generated compatibility aggregate must not be committed in service-addition PRs');
  assert.match(workflow, /remainingSlots\(openPRs\)\[lane\]/);
});

test('candidate schema accepts reviewed deployment metadata without rewriting legacy input', () => {
  const legacy = example();
  assert.equal(validateCandidate(legacy, today), legacy);
  assert.equal(Object.hasOwn(legacy, 'deployment_model'), false);
  for (const deployment_model of ['cloud', 'self-hosted', 'hybrid', 'local', 'unclassified']) {
    const candidate = {...example(), deployment_model};
    assert.equal(validateCandidate(candidate, today), candidate);
  }
  for (const deployment_model of ['invalid', null, 1, '']) {
    assert.throws(() => validateCandidate({...example(), deployment_model}, today), /invalid deployment_model/);
  }
  assert.throws(() => validateCandidate({...example(), unrelated: true}, today), /exactly the catalog schema/);
});

test('backlog delivery preserves deployment model and reviewed verification date', () => {
  fixture((root, write) => {
    const candidate = {...example(), deployment_model:'self-hosted'};
    write([candidate]);
    applyCandidate(candidate.id, root, today);
    const stored = JSON.parse(fs.readFileSync(path.join(root,'data/services.json'),'utf8')).at(-1);
    assert.deepEqual(stored, candidate);
  });
});

test('candidate Issue intake and conflict recovery share deployment-aware validation', () => {
  for (const file of ['catalog-candidate-queue.yml','reconcile-catalog-pr-conflicts.yml']) {
    const workflow = fs.readFileSync(path.join(ROOT,'.github/workflows',file),'utf8');
    assert.match(workflow, /import \{ validateData, validateCandidate \} from '\.\/scripts\/catalog\.mjs'/);
    assert.match(workflow, /validateCandidate\(/);
    assert.doesNotMatch(workflow, /const fields = \[/);
  }
});

test('verified catalog delivery creates draft PRs that require review before merging', () => {
  const queue = fs.readFileSync(path.join(ROOT, '.github/workflows/catalog-candidate-queue.yml'), 'utf8');
  const approve = fs.readFileSync(path.join(ROOT, '.github/workflows/pr-auto-approve.yml'), 'utf8');
  assert.match(queue, /gh pr create --draft --base main --head/,
    'bot catalog PRs must remain Draft until a reviewer marks them ready');
  assert.doesNotMatch(queue, /gh pr create --base main --head/,
    'the candidate workflow must not open ready-to-merge PRs');
  assert.match(queue, /resolveCandidateDeployment\(original, comments\)/,
    'require trusted deployment evidence before delivery');
  assert.match(queue, /npm run verify/,
    'verify catalog changes before opening the PR');
  assert.match(queue, /remainingSlots\(openPRs\)\[lane\]/,
    'retain the three-open-catalog-PR delivery capacity');
  assert.match(approve, /Draft PR is awaiting review; auto-merge skipped/,
    'draft candidate PRs must not be auto-merged');
  assert.match(approve, /\[\[ "\$BRANCH" == catalog\/add-\* \]\]/,
    'auto-merge bot PRs only from the canonical catalog branch');
  assert.match(approve, /jq -e '.state == "open" and .pull_request == null'/,
    'validate the canonical candidate issue before merge');
  assert.match(approve, /gh pr merge "\$PR_NUMBER"[^\n]*--squash --match-head-commit "\$EXPECTED_HEAD"/,
    'merge only the CI-reviewed exact HEAD');
});

test('catalog recovery keeps both guarded paths in one hourly workflow', () => {
  const root = path.join(ROOT, '.github/workflows');
  const workflow = fs.readFileSync(path.join(root, 'reconcile-catalog-pr-conflicts.yml'), 'utf8');
  assert.equal(fs.existsSync(path.join(root, 'recover-open-catalog-prs.yml')), false);
  assert.ok(workflow.includes('name: Maintain catalog PRs'));
  assert.ok(workflow.includes("cron: '41 * * * *'"));
  assert.ok(!workflow.includes("cron: '*/30 * * * *'"));
  assert.ok(workflow.includes('group: maintain-catalog-prs'));
  assert.ok(workflow.includes('reconcile:\n    runs-on: ubuntu-latest'));
  assert.ok(workflow.includes('recover:\n    # Only run after the conflict pass'));
  assert.ok(workflow.includes('needs: reconcile'));
  assert.ok(workflow.includes("needs.reconcile.result == 'success' && github.event_name != 'push'"));
  assert.ok(workflow.includes('Reactivate one verified non-conflicting catalog PR'));
  assert.ok(workflow.includes('Reconcile one verified data-only conflicting catalog PR'));
  assert.ok(workflow.includes('.draft == false'));
  assert.ok(workflow.includes('.head.sha == $head'));
  assert.ok(workflow.includes('git -c credential.helper= push'));
  assert.ok(!workflow.includes('git push --force'));
  assert.ok(!workflow.includes('--force-with-lease'));
});

test('backlog consumer projects each paginated GitHub response without unsupported gh flags', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/catalog-backlog-consumer.yml'), 'utf8');
  assert.ok(workflow.includes("'api', '--paginate', '--jq', projection + ' | @json'"),
    'project and JSON-encode each API page before Node captures it');
  assert.ok(!workflow.includes("'--slurp'"),
    'gh api rejects combining --slurp with --jq');
  assert.match(workflow, /raw\.split\(/, 'parse each compact JSON page separately');
  assert.match(workflow, /flatMap\(\(line, index\) =>/, 'combine paginated arrays');
  assert.match(workflow, /Array\.isArray\(page\)/, 'reject malformed API pages');
  assert.match(workflow, /map\(\{number, state, head:/, 'open PR coverage still needs state and number');
  assert.match(workflow, /map\(\{filename, previous_filename\}\)/, 'preserve rename deduplication');
  assert.match(workflow, /select\(\.title \| startswith/, 'only retain relevant candidate issue bodies');
  assert.match(workflow, /map\(\{head: \{ref: \.head\.ref\}\}\)/,
    'closed PR history should contain only branch refs');
});
