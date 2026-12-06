# Inventory of agent-facing text — cats-company

Repo scan date: audit/agent-text. No `.cursor/rules`, `.cursorrules`, `.github/copilot-instructions.md`, `CLAUDE.md`, `GEMINI.md`, or repo-development skill dirs (`.agents/skills`, `.claude/skills`, `.pi/skills`) exist anywhere in this repo. There is no root `AGENTS.md`.

## IN SCOPE

| file | bytes | classification |
|---|---|---|
| website/AGENTS.md | 4835 | mixed — per-claim below |
| website/HANDOFF.md | 1219 | delete — dated delivery note (2026-08-25), restates `pnpm` commands already in package.json, stale "当前检查结果" claims |
| website/design-system/catsco/MASTER.md | 6001 | mixed — brand palette/typography mostly enforceable; motion/brand-voice judgment calls remain |
| website/design-system/catsco/pages/home.md | 4034 | mixed — page composition/copy brief; approved copy strings mostly locked in contract tests already |
| website/design-system/catsco/pages/pricing.md | 7775 | mixed — pricing numbers already tested against `webapp/src/widgets/plans/plan-offers.js` (code is truth); visual composition judgment remains |
| website/design-system/catsco/pages/enterprise.md | 5226 | mixed — page brief |
| website/design-system/catsco/pages/contact.md | 1599 | mixed — page brief, largely covered by contact contract tests |
| website/design-system/catsco/pages/login.md | 956 | mixed — page brief, covered by login contract tests |
| website/design-system/catsco/pages/download.md | 502 | page brief |
| website/design-system/catsco/pages/legal.md | 634 | page brief |
| website/design-system/catsco/pages/not-found.md | 374 | page brief |

### Per-claim classification of website/AGENTS.md

- "Product scope / marketing site separate from webapp" — irreducible judgment (domain context, keep, 1 line).
- "Source of truth: design-system docs" — restates file existence; once enforced by tests the ordering is a judgment call (compress).
- "Repository map" — restates directory tree; partially useful orientation. Compress to nothing: `ls` shows the same.
- "Shared-file ownership" — not mechanically enforceable (depends on task intent); judgment/process. Weak candidate; eval decides.
- "Brand spelling CatsCo, green #1A9D7A/#11745B, Inter/Noto Sans SC" — enforceable → `tests/brand-enforcement.test.mjs` (palette tokens pinned in base.css, hover/dark tokens added after test exposed `--cats-danger` was used but never defined).
- "Avoid AI purple/neon/robots..., avoid internal vocabulary in copy" — partially enforceable → vocabulary list moved to `website/rules/public-copy.txt` scanned by test; visual-metaphor bans remain judgment.
- "Don't invent logos/certifications/numbers; legal draft" — irreducible judgment.
- "Links vs buttons, form labels/autocomplete, focus-visible, reduced-motion, no transition:all, img dimensions, zoom" — enforceable → brand-enforcement tests.
- "Verify 390/768/1024/1440 layouts" — not automatable in unit tests (visual), judgment/process.
- Preview ownership / port 5175 — already enforced in code (`shared-preview.mjs`, strictPort, identity endpoint, existing contract test); prose is process, delete/test decides.
- "Before completion run pnpm test/typecheck/build; git diff --check" — process prose; CI-shaped. Enforced by making `pnpm test` cover enforcement files.
- "Don't commit unless authorized" — pi/agent-runtime concern, delete.

### Enforcement added in `base` (no prose changed)

- `website/tests/brand-enforcement.test.mjs` (8 tests): no `transition: all` anywhere; every `<img>` has width/height; banned internal vocabulary scanned from `rules/public-copy.txt` against visible copy; palette tokens pinned in `base.css`; focus-visible ring; reduced-motion media query; zoom not disabled; form labels/autocomplete/prototype honesty; link-vs-control semantics.
- `website/rules/public-copy.txt` — machine-readable banned-term list.
- `website/src/styles/base.css` — added missing `--cats-*` token definitions (bug found by new tests: `--cats-danger` was used in content.css but never defined).
- `website/tests/site-contracts.test.mjs` — removed doc-reading assertions (AGENTS.md, MASTER.md) so prose is no longer load-bearing for tests; test script glob updated.
- package.json `test` now runs both test files.

## OUT OF SCOPE (listed, not edited)

- `README.md` (9959 B), `ROADMAP.md` (5154 B), `PR-DESCRIPTION.md` — human-facing project overview/PR text, not agent instructions; not referenced by any AGENTS.md.
- `docs/**` (~70 files incl. `docs/API.md` 42 KB, feature specs, incident reports, `docs/office-editor/*`, `docs/superpowers/*`) — dated plans/reviews/incidents/evidence and product feature specifications of the platform, not living architecture docs referenced by agent instruction files. None are referenced by website/AGENTS.md. Excluded per "dated plans/reviews" and "product docs" rules.
- `deploy/**` READMEs, `cmd/*/README.md`, `services/shimo-browser-worker/README.md`, `server/db/migrations/*README*`, `server/docs/tasks/**` — operator/runbook docs and dated task handoffs, not agent instructions.
- `webapp/public/demo-artifacts/teaching-summary.md`, `webapp/src/dev/README.md` — runtime-consumed fixture/dev content.
- `website/design-system` consumed at build? No — it is pure prose, hence IN scope above.
- `node_modules`, `dist`, `DerivedData`, presentation assets — vendored/build output.
