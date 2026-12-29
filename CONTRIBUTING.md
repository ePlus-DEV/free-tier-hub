# Contributing to Free Tier Hub

Thanks for helping keep this free-tier directory accurate. **Official provider pricing and documentation are the source of truth**—not referral pages, blog summaries, or AI-generated prices.

There are **two ways to contribute**. You do not need to know Git, Node.js, or JSON to suggest a service. The catalog is stored as **one JSON object per service** under `data/services/<category>/<id>.json`; the consolidated `data/services.json` and website assets are generated outputs.

## Licensing your contribution

Code and tooling contributions should be compatible with the project's
[MIT License](LICENSE). New original catalog descriptions, curation and
database rights that you have authority to license are contributed under
[CC BY 4.0](LICENSE-DATA.md). You retain ownership of your contributions;
only submit work you are authorized to license. Avoid copying protected
provider text or images, and flag any pre-existing contributions with
uncertain license permissions for maintainer review.

## Option A: Suggest a service without code (recommended for beginners)

1. [Open the service suggestion form](https://github.com/ePlus-DEV/free-tier-hub/issues/new?template=suggest-service.yml).
2. Enter the provider and exact free plan/product, an official pricing or documentation link, and whether you want to add, update, remove an entry, or correct its logo/category.
3. Include the free allowance **with units and reset period**, relevant restrictions, and the date you personally checked the source. If you cannot confirm a condition, say so rather than guessing.
4. For new services, complete the additional structured fields (category, plan, allowance, caveats, card, commercial use and date). Submit the Issue. Maintainers will verify the information before publication.

**No fork, pull request, or local commands are needed.** Complete new-service suggestions can automatically open a **PR ready for review** after schema and duplicate checks. Public and trusted suggestions have no open PR limit. The public workflow rechecks open suggestions every 15 minutes and reports missing fields, validation errors and review needs on the issue. For an older suggestion, the submitter can supply missing offer fields in [one structured reply](docs/catalog-backlog-consumer.md#completing-older-public-forms). Prose-only suggestions and updates/removals still need manual review. Public PRs are excluded from automatic merge; the contributor-reported date and claims must be independently checked before publishing. A separate maintainer-oriented `[catalog-candidate] <id>` Issue queue exists, but requires validated canonical JSON (displayed in readable Markdown for new Issues), trusted authorship and successful workflow execution. Do not assume an Issue automatically reaches production.

**Trusted catalog candidate intake:** The authoritative payload has exactly the ten required catalog fields (`id`, `name`, `category`, `plan`, `free_limit`, `watch_out`, `pricing_url`, `credit_card`, `commercial_use`, `last_checked`), without `deployment_model`. New automated Issues show this JSON inside a collapsed Markdown section, while the legacy raw-JSON Issues still work. A trusted repository member provides deployment evidence with the real official HTTPS source, either as a two-key JSON comment such as `{"deployment_model":"cloud","source":"https://provider.example/pricing"}` or the readable Markdown produced by `renderDeploymentEvidence()` in `scripts/catalog-issue-format.mjs`. The queue waits for trusted evidence, writes the canonical `data/services/<category>/<id>.json` and opens a PR for review. Never infer a deployment mode from category or license. Legacy eleven-field candidate Issues remain supported. See [backlog delivery documentation](docs/catalog-backlog-consumer.md) for the format and validation rules. You may also [browse existing suggestions](https://github.com/ePlus-DEV/free-tier-hub/issues) to avoid duplicates.

## Option B: Contribute directly using a fork and pull request

Use this route if you want to edit the catalog yourself. **You do not need Node.js or a terminal**: GitHub Actions automatically generates category documentation and validates contributions when you open a PR. You may edit your fork directly in GitHub's web interface.

1. [Fork this repository](https://github.com/ePlus-DEV/free-tier-hub/fork). Create a feature branch from its latest `main`, such as `catalog/add-example-free`. You can edit in GitHub's website or clone your fork if preferred.
2. Create or edit **`data/services/<category>/<id>.json`** (for example, `data/services/developer-tools/my-tool.json`) with **one JSON object**, using the [fields](#catalog-fields) below and the provider's current official source. The file's folder and name must equal the object's `category` and `id`. Check for duplicates under other names first. Use your real `last_checked` date and a reviewed `deployment_model` (or `unclassified` when evidence is inconclusive).
3. **Do not edit `data/services.json` by hand.** It is the generated compatibility aggregate for existing raw-file clients and badges. `data/catalog-legacy-order.json` preserves the migration order; never append IDs to it. `docs/*.md` category tables are generated. Website search files under `dist/search/` are **build outputs**, not source files to commit. GitHub Actions will generate the aggregate and category tables in CI.
4. **No local commands are required.** GitHub Actions runs the equivalent of `npm run catalog:sync` and `npm run verify` automatically on your PR. The generated category files are used to validate the PR in CI, but the workflow **does not push changes back to contributor forks**. If you prefer local checks, Node.js 24 LTS needs no `npm install`:

   ```bash
   npm run catalog:sync
   npm run verify
   ```

5. Commit **only your `data/services/<category>/<id>.json` source file** for a standard service addition or update. If removing or moving an existing listing, delete or move its old shard as appropriate. Push your branch to your fork and open a PR against [`ePlus-DEV/free-tier-hub:main`](https://github.com/ePlus-DEV/free-tier-hub/compare). No README or generated documentation changes are required in the PR.
6. In the PR, explain what changed and include official source URLs and the date checked. Keep the PR focused on one provider/product or a small related set.

**What updates automatically:** The README total-service badge reads the deployed `/catalog.json` generated from canonical shards; category badges reflect the latest successful Pages deploy. GitHub Actions regenerates the aggregate and matching `docs/*.md` tables in an **ephemeral CI workspace** before verification. **After the PR is reviewed and merged**, the Pages workflow commits updated generated files to `main` using `GITHUB_TOKEN`. Forks are never written to. Website search assets are built from the canonical service shards; do not submit generated `dist/` files. A green check confirms code/data consistency, **not** the truth of provider pricing claims. Badges and public search data may refresh only after the successful production deploy. If branch protection blocks generated-doc commits, maintainers must resolve the failed build without bypassing protection.

**Internal candidate automation:** Trusted `[catalog-candidate]` Issues open PRs ready for review through `catalog-candidate-queue`. The bot uses a token to trigger PR CI without a synthetic commit. The separate event-driven merge gate may auto-merge only independently evidenced, ongoing offers with confirmed commercial use and no card requirement after both checks pass on the current commit. Public suggestions and external contributor PRs still require maintainer review. See [Backlog Consumer](docs/catalog-backlog-consumer.md).

**Provider data verification:** `npm run verify` checks JSON and Markdown consistency; it does **not** check live pricing, quotas or official terms. See [the source audit guide](docs/source-audit.md) for the read-only URL health report and required manual verification before changing `last_checked`.

**Fork and review notes:**
- CI regenerates derived docs for external PRs but **does not push changes back to contributor forks**. After merging, a protected `main` workflow persists those docs in the original repository. For first-time contributions, GitHub may require a maintainer to approve the workflow run; that is not automatically a rejection.
- `eplus-bot` can review/approve when checks succeed, but **external contributions are not automatically merged**. Maintainers still review official pricing and restrictions.
- When `main` changes before your PR is merged, your branch may need an update. Individual service files eliminate unrelated append conflicts; ask a maintainer if you need help.
- **Existing pre-migration PRs:** keep your original PR open and update that branch to the new structure. Move your proposed entry from `data/services.json` into `data/services/<category>/<id>.json`, restore `data/services.json` to the latest generated version from `main`, and rerun CI. This preserves original PR and commit attribution. Do not create a replacement maintainer-authored PR solely to resolve a monolithic catalog conflict. See [the migration examples below](#creating-updating-and-migrating-service-files).
- After an external PR is merged, `eplus-bot` posts a thank-you comment. It does not require linking an Issue first.

### Editorial guidelines

- List distinct provider **products** when their billing models differ (for example, static hosting versus an expiring managed database).
- Never describe trials, one-time credits, or temporary resources as permanently free.
- Avoid affiliate/referral links or ranking providers by commercial incentives.
- Quote quotas precisely: **per day**, **per month**, **per account**, **per workspace**, or **one-time** matters.
- Describe the **specific free product and its actual allowance or included functionality**, not placeholders such as "free offering available". For self-hosted software, describe what the software does and disclose that you must provide your own infrastructure.
- Make `watch_out` **product-specific** (for example, edition restrictions, billing exposure, dependencies, or storage/retention limits). Do not reuse generic license or self-hosting warnings across unrelated services.
- Explain any billing-account/card requirement, region or commercial-use restrictions, expiration/idle/sleep behavior, and chargeable overages.
- If the official source conflicts with an existing row, update its claims and review date; do not silently omit caveats.
- Keep descriptions concise, factual, and in English. Do not submit secrets or personal account credentials.

## Educational benefit submissions

Education-only benefits (such as verified-student software, credits and academic licenses) are a **separate, category-like directory** at [Education benefits](https://free-tier.eplus.dev/education/). Unlike regular service entries, create or edit **one canonical file at \`data/education/<id>.json\`**. Use the existing education fields and provide a public first-party HTTPS source, eligibility, duration, restrictions and last checked date. Do not commit a consolidated \`data/education-programs.json\` file; the build generates the public \`/education-programs.json\` feed from shards. A student-only benefit does not increase ordinary free-tier service counts.

## Logos, categories, and website reports

- **Logos:** the site displays provider website favicons through Google's favicon cache. Keep `pricing_url` pointed at the official plan evidence, even if that page is hosted on a documentation or corporate domain. Do not change a pricing source just to change its logo.
- If a shared domain displays the wrong product logo, report the service ID/name and its official product homepage. Maintainers can add a `SERVICE_LOGO_DOMAINS` override in `scripts/site-data.mjs`. Do not add an unsupported `logo_url` field to the catalog. A generic icon can mean the provider has no indexed favicon; initials are a network-error fallback.
- **Categories:** use an existing category from `scripts/catalog.mjs` for normal additions. The site generates the full category dropdown automatically. New categories require coordinated updates to catalog validation, site labels/icons and generated documentation; propose them in an Issue first.
- **Share a filtered view:** select the relevant category and filters, then copy the current URL. Query parameters are `category`, `q`, `sort`, `offer=ongoing|monthly-credit|limited`, `no_card=1`, `commercial=1`, and `hosting=cloud|self-hosted|hybrid|local|unclassified`. The site restores these selections when a shared link is opened or reloaded. Include this URL when reporting a filtering problem.
- For website UI changes, also run `npm run build` after `npm run verify`. Check desktop/mobile, light/dark themes, category, billing and deployment filters, URL restoration after reload, and desktop popover/mobile bottom-sheet behavior before considering visual review complete.

## Creating, updating, and migrating service files

**One service = one file.** Every JSON shard contains **one object** (not an array), and its folder/filename must agree with its `category`/`id` fields. For example, to add a verified developer tool you would create `data/services/developer-tools/example-cli.json`:

```json
{
  "id": "example-cli",
  "name": "Example CLI Free",
  "category": "developer-tools",
  "plan": "ongoing",
  "free_limit": "Describe the independently verified allowance and reset period",
  "watch_out": "Describe specific restrictions or additional model/hosting costs",
  "pricing_url": "https://example.com/pricing",
  "credit_card": "check",
  "commercial_use": "check",
  "deployment_model": "local",
  "last_checked": "2026-11-03"
}
```

*Illustrative example only: replace all placeholder information with real official evidence before submitting; never submit invented pricing or verification dates.*

- **Correct a listing:** locate its `id` in `data/services/` and edit **that file**, retaining the same ID. Do not create a second record for the same offer.
- **Remove a discontinued offer:** delete its shard and explain the official evidence; the generated aggregate, badge counts and category page update on build.
- **Move a category / rename an ID:** move/rename the old shard and change the matching fields together. Note that changing an ID changes its public `/service/<id>/` URL and needs explicit maintainer review of redirects/external links. Do not leave both files present.
- **An old PR still edits the monolith:** preserve the **same contributor PR**, update the fork branch to current `main`, create the relevant shard, undo the manual `data/services.json` edit and remove any generated files from the PR diff. Then rerun Checks. Maintainers should help resolve the original PR instead of substituting their own PR.
- **Verify locally (optional):** run `npm run catalog:sync && npm run verify && npm run build`. The sync step may modify generated files **in your working tree**; leave those out of the service-only commit. For GitHub web contributions, CI performs sync/validation without pushing changes to your fork.
- **On GitHub Pages:** the production build publishes `/catalog.json` as a full backward-compatible API, while Home uses versioned `/search/index.json` and `/search/cards/<category>.json` assets generated from the canonical source. Neither is a source file to edit or commit. Generated search assets are tested independently of any contributor PR.

## Catalog fields

| Field | Meaning |
| --- | --- |
| `id` | Unique lowercase kebab-case identifier |
| `name` | Provider and specific plan/product |
| `category` | A supported category from `scripts/catalog.mjs` |
| `plan` | `ongoing`, `monthly-credit`, `limited-duration`, or `temporary-resource` |
| `free_limit` | Verified free allowance, including amount and time unit |
| `watch_out` | Material usage, billing, expiration, geographic, or other restrictions |
| `pricing_url` | Official provider pricing/docs page, HTTPS only |
| `credit_card` | `yes`, `no`, or `check` (unconfirmed) |
| `commercial_use` | `yes`, `no`, or `check` (unconfirmed) |
| `deployment_model` | `cloud`, `self-hosted`, `hybrid`, `local`, or `unclassified`; include for new/updated entries. Legacy omission remains supported. |
| `eligibility` | Optional `existing-users-only` for a manually verified grandfathered ongoing benefit; omit for ordinary listings. |
| `last_checked` | Date that you actually verified the provider source, `YYYY-MM-DD` |

For `plan`, use `ongoing` only when the free allowance has no announced fixed end date. A database that expires after 30 days is a `temporary-resource`; a 30-day account-level trial is `limited-duration`. The separate `eligibility: existing-users-only` flag does **not** convert an ongoing benefit into a trial. It warns that only grandfathered existing accounts qualify. Do not infer this flag from a service name, plan label or trial marketing; require explicit provider evidence, review it in the PR, and leave `last_checked` untouched unless all claims are reverified.

See [Offer classifications](docs/classifications.md) for editorial rules and the matching [public website guide](https://free-tier.eplus.dev/about/classifications/). The automated candidate Issue format remains exactly ten required fields plus its separately reviewed deployment-model evidence; eligibility exceptions require a maintainer-reviewed catalog PR.

## After submitting a PR

- Watch the PR's **Checks** tab for catalog validation and Pages build/preview results. A missing, skipped, pending or approval-required check is not a pass.
- GitHub may require maintainer approval before workflows run on a first-time fork contribution. Do not bypass that approval or rewrite the contributor's branch history.
- A green build does not verify the provider's current commercial terms or quotas; maintainers must review official sources.
- The service appears publicly only after the PR is merged into `main` and the GitHub Pages deployment succeeds. Compare the live `/catalog.json` with the merged source if a new entry is missing.

## Maintainer review checklist

- [ ] Official provider source confirms that the described tier currently exists.
- [ ] The free quotas, reset periods, regional eligibility, and pricing are accurate.
- [ ] Expiration, sleep, billing, payment-card, and commercial-use caveats are appropriately disclosed or marked unconfirmed.
- [ ] Deployment model describes this specific listed offer, backed by the official source. Separate cloud/self-hosted editions are not automatically hybrid; unclear evidence uses `unclassified`.
- [ ] No duplicated provider/product entry is being added.
- [ ] CI regenerated `data/services.json` and category tables from the canonical service shards, and README badge URLs remain intact (no manual count edits).
- [ ] `npm run verify` passes (CI also runs the existing site tests).

### Deployment model

Include `deployment_model` when adding or updating a catalog entry to classify the **listed offer** (the parser remains backward-compatible with legacy entries):
`cloud` (vendor-hosted allowance), `self-hosted` (operate your own server),
`hybrid` (the listed offer includes cloud and self-hosted modes),
`local` (desktop, CLI, SDK or embedded library), or `unclassified`.
Use the linked official source and the entry's allowance/caveat as evidence. A separately
sold self-hosted edition does not make a Cloud Free entry hybrid. Missing metadata
remains unclassified; the UI never guesses from a service name or category. Candidate intake and backlog delivery use the same validator. The old single-file conflict-recovery mechanism is skipped after shard migration, because unrelated service PRs should no longer touch the same file. Delivery preserves the original reviewed JSON, including this field; it does not infer values or refresh verification dates.

The initial metadata migration uses the existing catalog descriptions and source links;
it does not reverify pricing or change `last_checked`.
