# Existing Tasks navigation handoff

Assistant replies can point to exactly https://wildwolf-team.vercel.app/tasks. The existing Ops allowlist renders a fixed Open tasks / Abrir tareas card in a new tab, retaining the original conversation. The native page defaults to Open and provides its own Done filter; a native manager/admin can choose New task and manually review a target and content.

This is navigation only. No Task record/query tool, Task draft, create/complete/reopen executor, notification or automatic native form opening/prefill is added. The AI and native sessions remain separate. No source/request ID, identity, test flag, task title, person, department or session is transferred in the URL. An AI source ID is not native permission.

Native Tasks is distinct from the Ops production queue. The assistant receives no verified native Task counts/status/assignees in this increment and must not invent a lookup or claim that linking created/assigned/completed work or notified someone. The native list is not a private My Tasks view. Task stores no actual completedById; its assignee, assigner and notifications cannot establish an actual completer. Existing native role/visibility/action semantics remain unchanged, including the preceding completion transition guard.

Ops must deploy its exact allowlist before this backend guidance is published. Reject URL lookalikes, credentials, extra query/fragment/prefill fields, /tasks/new and near paths. Existing supply draft links and other workflow navigation stay unchanged. No package, schema, provider, grant, stock/sync/posting change is needed.

Acceptance uses the existing allowlist/security tests, actual model-request capture with synthetic transport, existing Team model/type checks and bounded EN/ES test-mode provider replies. Production UI checks read the native page only; no real Task creation/completion/reopen or employee contact as QA. Native task form language is unchanged. A navigation card is not proof of execution or a verified human identity.

Rollback through normal Team main/production and Ops main Git workflows. Preserve original conversations, Task records, request IDs and notification evidence; no data cleanup.
