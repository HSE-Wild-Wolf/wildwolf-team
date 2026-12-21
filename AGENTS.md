<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Wild Wolf AI is Claude (owner decision)

Chris Smith (owner), Dec 21 2026: the team's AI assistant is Claude, the Anthropic model ("not someone else, you"). It works in English and Spanish, by voice or typing, and has no sign-in.

- The team's assistant is **Wild Wolf AI**: https://ww-pack-check.vercel.app/ai/ (code: `ai/` and `api/ai*.js` in HSE-Wild-Wolf/ww-pack-check). Claude runs through the Vercel AI Gateway with the project's OIDC token.
- Every "Wild Wolf AI" entry point opens it: the app hub, Pack Check (station and phone), and Ops (the 🐺 button, each work order's Evidence button, Count Inventory).
- Do not add OpenAI (or other non-Claude) chat, vision or voice model calls to these apps. Do not make the earlier OpenAI widget (`wildwolf-ops/ai/widget.mjs`) the default again; it now loads only with `?legacyAi=1`. Do not move the team's assistant elsewhere.
- Speech to text runs through the same AI Gateway (`ww-pack-check/api/_stt.js`).
- Change any of this only when Chris asks for it himself.
