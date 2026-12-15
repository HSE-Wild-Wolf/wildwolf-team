# Native Task target exclusivity

The native form offers Everyone, one person, or one department. A crafted create request previously accepted both person and department IDs. Notification and display favored the person while completion authorization also admitted members of the department.

The server now rejects two nonempty targets after existing trim/schema validation and before target lookups, writes or notification. Its fixed English/Spanish error asks for one target. Both empty targets remain Everyone. One target plus an empty or whitespace other target remains valid.

Existing manager authorization runs first; schema errors retain precedence. Single-target validation, stored data, recipient selection, best-effort push, cache invalidation and redirect are unchanged. Completion/reopen, roles, schema, legacy records, AI and inventory are unchanged.

Validation uses the actual action with real Zod and synthetic auth/database/push/cache/redirect adapters. No real task, push or employee contact is created for QA. Run the new create-action tests with the existing completion-action suite, TypeScript, relevant lint and diff checks. Positive behavior and conflict rejection are isolated test evidence; live UI checks are read-only.

Release uses the existing Git main and production branch workflow. Roll back by reverting this commit through the same branches. No schema migration or data cleanup is needed.
