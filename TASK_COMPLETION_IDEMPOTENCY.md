# Native task completion transitions

Marking a task done now uses a conditional update of that task only while its recorded status is OPEN. Only the request that changes OPEN to DONE attempts the existing notification to the assigner. An already-DONE retry or a concurrent request that loses the conditional update leaves the original completion timestamp unchanged and does not repeat that notification.

Existing authentication and completion permissions remain unchanged: the named assignee, everyone for a task with no person/department, a member of its assigned department, or an ADMIN/MANAGER. Missing and unauthorized tasks retain their previous no-op behavior; authentication, lookup and database update failures remain failures. A task removed after lookup yields a zero-row conditional update and is an authorized no-op; this does not promise the former update's missing-row exception in that race. Actual lookup/update query exceptions still propagate. Existing notification failure stays best effort after persistence, without an automatic notification retry.

Both existing path revalidations remain outside the notification condition. An authorized no-op still refreshes the task list/home state, including when another request already completed the task. Create and reopen actions, schema, task text, recipient logic and notification copy remain unchanged.

This guarantees at most one completion-notification attempt per successful OPEN-to-DONE transition. A manager's explicit reopen permits a new transition later. It is not a versioned stale-intent guard, guaranteed push delivery, durable outbox or audit of the actual person who completed the task. Task stores assignedBy/assignedTo and completedAt, but no completedById; do not infer a completer from its assignee or a notification.

Validation uses the actual action module with native authorization/push/cache dependencies stubbed and a synthetic migrated local PGlite table. A controlled two-reader barrier followed by local conditional updates tests duplicates; it does not establish native multi-connection PostgreSQL contention or production notification delivery. Live acceptance reads the existing pages only: no task creation, completion, reopen or employee notification as QA.

Rollback through the existing Team main and production Git branches. No schema, stock, synchronization or data cleanup is required. Preserve existing tasks, timestamps, reports, originals and notification evidence.
