# Media capacity diagnostic

Authenticated managers can GET media-capacity through the existing Warehouse/Team API. The response contains counts and decimal byte totals only: all original reservations (including pending/failed/test records), saved chunks and derived frames, the current configured/default allowance, remaining logical allowance and upload limits. It reads one database-statement snapshot without writing rows or calling a provider.

The allowance is an application budget. It does not establish provider free disk, database overhead/TOAST/index/WAL/backups, other tables or browser device capacity. Pending manifests reserve their entire original length even if few chunks arrived. Future frames are not reserved by a manifest. No cleanup, original deletion, credential/configuration change, storage migration or automatic allowance increase is included.

Responses are manager-only and private/no-store; no names, IDs, original filenames, media bytes, transcripts or secret values are projected. Invalid budget or failed/malformed source yields a controlled503, never invented zero/free space. Existing voice/copy/private-attendance scopes remain unchanged. Rollback through Git; no schema or data deletion is needed.
