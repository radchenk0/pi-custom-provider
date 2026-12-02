# AGENTS.md — pi-custom-provider

Pi package (extension) that adds OpenAI-compatible model servers through
`/login`, with a live model catalog. Entry point: `src/index.ts`
(`pi.extensions` in `package.json`). Public repo — keep it free of owner
URLs, hostnames, and personal names (the package's own repo path in
install instructions is allowed).

## Build & test

- Node ≥ 24 (native TypeScript type stripping). **`npm test`** =
  `node --test "test/**/*.test.ts"` — the bare-directory form
  `node --test test/` does NOT work on Node 24.
- TypeScript **erasable syntax only** (no enums/namespaces/parameter
  properties); relative imports inside `src/` ALWAYS carry the explicit
  `.ts` extension.
- **Zero runtime dependencies.** Host packages
  (`@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`) are
  `peerDependencies: "*"`; `dependencies` stays empty. No build step — pi
  loads `src/index.ts` via jiti.
- Tests use `node:test` + `assert/strict` and a real `node:http` mock
  OpenAI server (`test/helpers/mock-server.ts`), never mock-of-mock.
  Temp agent dirs via `PI_CODING_AGENT_DIR`.

## Module map (one responsibility each)

| Module | Responsibility |
|---|---|
| `src/registry.ts` | Manifest `<agentDir>/pi-custom-provider.json`: atomic tmp+rename writes (mode 600), `CorruptRegistryError`, `normalizeBaseUrl`, `recordAutoMap`, `recordAutoLimits` |
| `src/auth-store.ts` | The ONLY module touching `auth.json`, via host `AuthStorage` (managed-install dist import); sync `readKeySync` for refresh; `AuthStoreUnavailableError` fallback |
| `src/discovery.ts` | `fetchModels` + `makeRefreshModels`: live catalog, defaults/overrides, last-good fallback, catalog persist/publish, effort-detection orchestration |
| `src/effort-capabilities.ts` | Pure: wire values ↔ pi thinking levels, map builder, declaration parser |
| `src/model-info-client.ts` | `GET /model/info` declared efforts + context limits; ANY failure → `null` |
| `src/effort-probe.ts` | 7 parallel `max_tokens: 1` probes; `chat: false` ONLY on all-7-404 |
| `src/login.ts` | `/login` add-server flow: url → name → key → validate → add |
| `src/commands.ts` | `/pi-custom-provider` list / remove |
| `src/index.ts` | Thin wiring: entry provider, startup restore, `addProvider` |

## Frozen contracts (sharp edges)

- `refreshModels` **never throws**: any failure → last-good list (or `[]`).
- **Warm path frozen**: `allowNetwork: false` + warm catalog → return
  immediately, no network I/O. Cold-start exception (no catalog yet): one
  live fetch, documented in CHANGELOG 0.1.1.
- API key: only `auth.json` via `auth-store`; never in logs, error
  messages, registry, or tests. Endpoint URLs may embed routing tokens →
  **credential-equivalent**: never commit real endpoints, use
  `example.com` placeholders.
- Corrupt registry → treat as empty + one notification; the read path
  never overwrites the corrupt file.
- Explicit registry fields (`reasoning: false`, manual `thinkingLevelMap`,
  marker-less `contextWindow`/`maxTokens`) always win over auto-detection
  and server declarations. Abort mid-detection never hides a
  model; maps from probes completed before the abort may persist (valid
  evidence).
- Agent dir: `PI_CODING_AGENT_DIR ?? ~/.pi/agent`; all file paths derive
  from it.

## Conventions

- Modules ≤ 400 lines (soft) / 600 (hard); test files ≤ 400 lines, one
  concern per file.
- English code, comments, docs. Conventional commits (`feat:`, `fix:`,
  `docs:`, `chore:`, `test:`). TDD: red → green → commit.
- Refactors freeze user-visible behavior; behavior fixes are separate
  commits with a regression test that fails on the pre-fix code.
- Final review before release: code-reviewer subagent (project precedent:
  qwen-class model, thinking high); verdict + nits recorded in the SDD
  ledger; Critical/Important fixed before shipping.

## Git rules (owner standing orders)

- **NEVER push to the remote without the owner's explicit request.**
  Commits, rebases, and history edits stay local until the owner
  explicitly asks to push. Pushing is a separate, owner-initiated step.
- **NEVER force-push.** No `--force`, no `--force-with-lease`, no rewrite
  of already-pushed history. If a task seems to require it, stop and ask
  the owner how to proceed.

## Plans & records (local-only, gitignored)

All plan records live in `.pi/plans/` — one folder per plan (`<slug>/`),
not committed (they carry operator-specific context):

- `<slug>/spec.md`, `<slug>/plan.md`, and optionally `<slug>/acceptance.md`
  — design, implementation plan, and the shipping checklist (items
  requiring a real TUI are verified by the operator).
- `<slug>/sdd/` — execution ledgers (`progress.md`), task briefs, test
  logs. The ledger is the source of truth for task completion and
  rulings/deviations.
- Live acceptance: `scripts/acceptance-live.mjs` — reads endpoint + key
  from the operator's `models.json` at run time; never prints the key,
  never hardcodes credentials.