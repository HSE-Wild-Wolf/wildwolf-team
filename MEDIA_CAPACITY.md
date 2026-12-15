# Media capacity diagnostic

Authenticated managers can GET media-capacity through the existing Warehouse/Team API. The response contains counts and decimal byte totals only: all original reservations (including pending/failed/test records), saved chunks and derived frames, the current configured/default allowance, remaining logical allowance and upload limits. It reads one database-statement snapshot without writing rows or calling a provider.

The allowance is an application budget. It does not establish provider free disk, database overhead/TOAST/index/WAL/backups, other tables or browser device capacity. Pending manifests reserve their entire original length even if few chunks arrived. Future frames are not reserved by a manifest. No cleanup, original deletion, credential/configuration change, storage migration or automatic allowance increase is included.

Responses are manager-only and private/no-store; no names, IDs, original filenames, media bytes, transcripts or secret values are projected. Invalid budget or failed/malformed source yields a controlled503, never invented zero/free space. Existing voice/copy/private-attendance scopes remain unchanged. Rollback through Git; no schema or data deletion is needed.

## Separate current-database size

Authenticated ADMIN/MANAGER actors may GET `database-size` through the same API and existing actor/origin checks. This separate private/no-store diagnostic reports PostgreSQL's `pg_database_size(current_database())` as an exact decimal byte string and the database statement timestamp normalized to UTC. One fixed SELECT is used; no record content, database name, host, credential, provider call or write is involved. The result is `status: available` with HTTP 200, or `status: unavailable` with HTTP 503 and null timestamp/bytes for denied function access, query failure or malformed source. No grant, retry or alternate query is attempted.

Current-database allocation is separate from media payload accounting and its application allowance. It includes database objects/overhead rather than just original bytes, may change while being measured, and does not establish an entire provider account/cluster/branch footprint, storage quota, backups/WAL/PITR, remaining/free disk, or browser capacity. Never subtract this total from the 250 MiB media budget or infer that a difference means corruption. Existing media-capacity output, upload admission, retention and original records are unchanged. No Ops automatic polling/UI is added.

A separate read-only Vercel observation on 2026-12-15 associated wildwolf-team Production/Preview with Neon resource neon-charcoal-lighthouse, Launch plan, Available. Its Usage page displayed compute hours, not storage bytes or headroom; this observation does not verify runtime connection-string equivalence or provider storage capacity. Synthetic fixed-query and actual authentication tests do not establish Neon function privileges or real storage totals. Live read-only acceptance must be recorded separately before claiming an observed size.

Rollback: revert this diagnostic's source through normal Git branches. No schema, grants, budget or data rollback is required; preserve all originals and prior evidence.
