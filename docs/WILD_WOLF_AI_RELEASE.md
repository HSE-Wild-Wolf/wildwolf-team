# Wild Wolf AI first release

The shared backend is `/api/wild-wolf-ai` in the existing Warehouse/Team
application. The Ops interface calls it through the same-origin `/api/ai`
transport. It uses existing Warehouse employees and PIN hashes, rechecking
active status and role on every request. Profiles without a PIN cannot use
private evidence. Existing Warehouse browsing and login are unchanged.

Original media and immutable context snapshots are stored in additive
`ww_ai_*` tables in the existing private company Postgres database. No new
database or catalog is created. Browser IndexedDB retains pending files and
recording chunks until server checksum verification succeeds. The initial
file limit is 12 MiB. A 250 MiB aggregate reservation budget protects the
shared database; `WW_AI_STORAGE_BUDGET_BYTES` can change this after checking
the hosting plan. Pending uploads count toward the budget, intentionally.
Monitor storage and move media to verified private object storage before
expanding adoption. Originals are never automatically deleted.

All source retrieval from Ops is GET-only. No code in this feature posts
inventory, edits source work orders, releases QA holds, purchases labels,
or writes marketplace balances. Sort-out measurements remain separate
evidence records, even when the employee confirms gross, tare, net and unit.
Safety terms force the record into `safety_hold`; release is not implemented.

Production deploys from GitHub. Push Team main and the currently configured
`claude/warehouse-daily-brief-inventory-lkhapf` branch as described in CLAUDE.md.
Ops deploys from main. Do not use CLI hand deployments. Both configured
source revisions must be checked through the Vercel deployment API.

Rollback the client and backend source commits if necessary. Leave all
additive tables, original files and audit rows intact. Never run historical
inventory reset, backfill or count migrations as part of this feature.

`node --import tsx --test tests/ww-ai.test.ts` exercises the backend against
an isolated PGlite database and mocked read-only Ops source. Run Next route
type generation and TypeScript checking too. Live tests must use clearly
marked evidence (`isTest`) and two real work-order IDs. Test evidence does
not appear in management reports or change real reconciliation outcomes.

The report route is manager-only and excludes tests. Supplier sort-out
percentages remain null without measured processed weight. Email scheduling
and AI processing are incomplete until their credentials and live tests are
verified; a JSON report is not an email delivery receipt.
