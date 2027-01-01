# Auditing official free-tier sources

[← Directory](../README.md) · [Contribution guide](../CONTRIBUTING.md)

The canonical catalog under [data/services/](../data/services/) is community maintained. The single [data/services.json](../data/services.json) file is a **generated compatibility aggregate**, not a file to edit. **A successful `npm run verify` verifies schema and generated documentation consistency, not the truth of provider pricing, plan conditions or service availability.**

## Automated checks

The scheduled [Audit catalog official sources](../.github/workflows/audit-catalog-sources.yml) workflow runs **daily at 03:17 UTC** and can be started manually via **Actions → Audit catalog official sources → Run workflow**.

It checks each service `pricing_url` and education `source_url` with a timed HTTP request (eight concurrent workers, redirects restricted to public HTTPS), detects 404/410, classifies 403/429 as **restricted**, and flags entries whose `last_checked` date is at least 30 days old. It also highlights `credit_card` and `commercial_use` values set to `check`.

The run Summary includes a report, and the **catalog-source-audit** artifact contains `report.md` and `report.json`, including URL status, age and review priority for every entry.

The workflow uses Node.js 24 LTS and GitHub-hosted runners. It does **not** edit catalog data, update `last_checked`, or merge PRs. A site may block robots, and HTTP 200 **does not prove a free allowance is accurate**.

Run locally from the repository:

```bash
npm run audit:sources
npm run audit:offline
```

The offline mode checks age and unknown card/commercial policies without contacting providers. Generated reports are ignored by Git.

## Manual verification (required for factual claims)

1. Open each official `pricing_url` and verify the exact product/plan still exists.
2. Compare every quota and unit in `free_limit`, including reset windows, region, requests, compute, storage and egress.
3. Check payment-card requirements, commercial use, trial/expiry periods, overages, sleep/deletion and the material `watch_out` conditions.
4. If two official sources conflict, record both URLs and publication dates. Use `check` where card/commercial permission cannot be confirmed.
5. Only after **human factual verification**, edit the matching `data/services/<category>/<id>.json` shard and set `last_checked` to the date actually checked. Do not touch the generated `data/services.json` aggregate. Run `npm run catalog:sync` and `npm run verify` locally (or rely on PR CI), then open a sourced PR under the original contributor's account.

**Important:** `last_checked` means that factual claims were checked by a person on that date, not merely that an automated URL request succeeded.

## Review priority

- **High:** a missing official page (404/410), unsafe URL, or a review date at least 60 days old.
- **Review:** restricted/unresponsive URL, review date at least 30 days old, or unknown card/commercial terms.
- **Routine:** URL reachable, recently reviewed, and no unknown card/commercial flags. This is not a factual certification.

Treat the report as a triage queue, not a reliability score.


## Link review

The default branch maintains one bot Issue with up to 200 findings and a link to the full report. Restricted links stay in the report. Missing and restricted pages get one retry, timeouts, network errors and 5xx get two. The first 128 KiB of HTTP 200 responses are screened for closure notices.

After manual confirmation, record `discontinued_on` (YYYY-MM-DD), update the allowance to explain the former terms and retain the official notice URL. The detail page stays indexed. Known closure notices stay in the report without reopening the Issue.
