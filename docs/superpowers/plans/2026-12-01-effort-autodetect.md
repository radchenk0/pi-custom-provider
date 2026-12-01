# Effort Auto-Detection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new OpenAI-compatible model appearing in LiteLLM gets its correct `thinkingLevelMap` (and `reasoning: true`) automatically on the next live catalog refresh — no manual registry entries.

**Architecture:** In `makeRefreshModels`'s live path, models without a `thinkingLevelMap` in the registry are detected: first via one `GET {baseUrl}/model/info` call (LiteLLM's `reasoning_effort_levels`, zero GPU traffic), falling back to 7 parallel `max_tokens: 1` chat probes (`none|minimal|low|medium|high|xhigh|max`; 200 = supported). The built map is persisted into the registry (`thinkingLevelMapAuto: true`) and applied to the returned model. Models whose 7 probes all 404 are treated as non-chat and hidden.

**Tech Stack:** TypeScript ESM, `node:test` (`npm test`), global `fetch`, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-01-effort-autodetect-design.md`

## Global Constraints

- Repo: `<local checkout>` (installed in pi by live path — no reinstall step).
- Tests: `npm test` (`node --test "test/**/*.test.ts"`); every task TDD (test → red → code → green → commit).
- No new npm dependencies. Modules ≤ 400 lines.
- The API key must never appear in error messages, logs, or persisted files.
- Offline/warm refresh path (`allowNetwork === false` + warm catalog) behavior is frozen: no I/O, same result.
- Commit messages: English, conventional prefix (`feat:`, `test:`, `chore:`).
- `ThinkingLevel` / `ThinkingLevelMap` types live in `src/discovery.ts` — import from there, never redefine.

## Review Focus

Failure modes the spec implies but which need explicit pinning; each line's test is added to the owning task:

1. **Declared levels contain unknown values** (e.g. `["auto", "low"]` from a future LiteLLM) → unknowns are dropped, knowns kept; all-unknown → treated as undeclared (probe fallback). → Task 1, `parseDeclaredLevels` tests.
2. **`/model/info` answers 401/403/404** (key without permission, or non-LiteLLM OpenAI server) → client returns `null`, probes run; the refresh itself must not fail. → Task 2 tests.
3. **Server answers 400 to every probe for a reason other than effort** (e.g. it rejects the request shape) → the model is a chat model (not all-404) → it is KEPT, simply without a map. A working model must never be hidden by probe errors. → Task 3 + Task 5 tests.
4. **Abort mid-probe** (user closes TUI) → no model is classified non-chat, no map is saved; in-flight probes cancel. → Task 3 test.
5. **Registry entry sets `reasoning: false` explicitly** → auto-detection still saves the map but must NOT flip `reasoning` to `true` (user decision wins, both at registry write and in the assembled model). → Task 4 + Task 5 tests.

---

### Task 1: `effort-capabilities` — pure map builder

**Files:**
- Create: `src/effort-capabilities.ts`
- Test: `test/effort-capabilities.test.ts`

**Interfaces:**
- Consumes: `ThinkingLevel`, `ThinkingLevelMap` from `./discovery.ts`.
- Produces:
  - `type EffortWire = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"`
  - `const EFFORT_WIRE_VALUES: readonly EffortWire[]` (all 7, in the order above)
  - `const LEVEL_TO_WIRE: Record<ThinkingLevel, EffortWire>` (`off → "none"`, the rest identity)
  - `function buildThinkingLevelMap(supported: readonly EffortWire[]): ThinkingLevelMap | undefined`
  - `function parseDeclaredLevels(value: unknown): EffortWire[] | null`

- [ ] **Step 1: Write the failing tests** in `test/effort-capabilities.test.ts`:
  - `buildThinkingLevelMap([])` → `undefined`.
  - `buildThinkingLevelMap(["none","low","medium","xhigh"])` (the qwen3.8 set) →
    `{ off:"none", minimal:null, low:"low", medium:"medium", high:null, xhigh:"xhigh", max:null }` (exact 7-key object, compare with `deepStrictEqual`).
  - `buildThinkingLevelMap(EFFORT_WIRE_VALUES)` (all 7) → every level maps to its wire value, no `null`s.
  - `parseDeclaredLevels(["auto","low","xhigh"])` → `["low","xhigh"]` (unknown dropped, order kept) — Review Focus 1.
  - `parseDeclaredLevels(["low","low"])` → `["low"]` (dedupe).
  - `parseDeclaredLevels(["auto"])`, `parseDeclaredLevels(null)`, `parseDeclaredLevels("low")`, `parseDeclaredLevels([])` → `null`.

- [ ] **Step 2: Run and verify red**

Run: `npm test -- test/effort-capabilities.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `src/effort-capabilities.ts`**

`buildThinkingLevelMap`: return `undefined` when `supported.length === 0`; else for each level of `["off","minimal","low","medium","high","xhigh","max"]` set `map[level] = supported.includes(LEVEL_TO_WIRE[level]) ? LEVEL_TO_WIRE[level] : null`.
`parseDeclaredLevels`: must be an array; keep string members found in `EFFORT_WIRE_VALUES`, dedupe preserving order; `null` when nothing survives or input is not an array.

- [ ] **Step 4: Run and verify green**

Run: `npm test -- test/effort-capabilities.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/effort-capabilities.ts test/effort-capabilities.test.ts
git commit -m "feat: pure effort-level map builder"
```

---

### Task 2: `model-info-client` — read declared levels from `/model/info`

**Files:**
- Create: `src/model-info-client.ts`
- Test: `test/model-info-client.test.ts`
- Modify: `test/helpers/mock-server.ts` — add optional `modelInfo?: { model_name: string; model_info?: { reasoning_effort_levels?: unknown } }[]` option; when set, `GET /v1/model/info` (same Bearer check as `/v1/models`) returns `{ data: modelInfo }`.

**Interfaces:**
- Consumes: `parseDeclaredLevels`, `EffortWire` from Task 1.
- Produces:
  - `function fetchDeclaredEfforts(baseUrl: string, key: string, signal: AbortSignal): Promise<Map<string, EffortWire[]> | null>` — `model_name → levels` for entries with a non-null parsed declaration; `null` on ANY failure (non-200, bad shape, network, abort). An empty (but valid) map is a valid answer: nothing declared → caller probes.

- [ ] **Step 1: Extend `mock-server.ts`** with the `modelInfo` route per the file block (keep existing behavior byte-identical when the option is absent).

- [ ] **Step 2: Write the failing tests** in `test/model-info-client.test.ts` (mock server on 127.0.0.1):
  - Declared `[{ model_name: "a", model_info: { reasoning_effort_levels: ["none","low"] } }, { model_name: "b", model_info: { reasoning_effort_levels: null } }]` → map has `a → ["none","low"]`, `b` absent.
  - Server with `modelInfo` unset → HTTP 404 → result `null` (Review Focus 2: non-LiteLLM server).
  - Wrong key → 401 → `null`.
  - `AbortSignal` already aborted → `null`, and the server received NO `/model/info` request (assert via `requestCount`).

- [ ] **Step 3: Run and verify red**

Run: `npm test -- test/model-info-client.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 4: Implement `src/model-info-client.ts`**

`fetch(${baseUrl}/model/info, { headers: { Authorization: Bearer key }, signal })`; non-ok → `null`; parse `body.data` array; for each entry with string `model_name` and `parseDeclaredLevels(entry.model_info?.reasoning_effort_levels) !== null` → `map.set(model_name, levels)`; any thrown error → `null`. The error never includes the key.

- [ ] **Step 5: Run and verify green**

Run: `npm test`
Expected: all PASS (mock-server extension must not break existing tests).

- [ ] **Step 6: Commit**

```bash
git add src/model-info-client.ts test/model-info-client.test.ts test/helpers/mock-server.ts
git commit -m "feat: /model/info client for declared reasoning_effort_levels"
```

---

### Task 3: `effort-probe` — 7 parallel `max_tokens: 1` probes

**Files:**
- Create: `src/effort-probe.ts`
- Test: `test/effort-probe.test.ts`
- Modify: `test/helpers/mock-server.ts` — add optional `onChat?: (body: { model: string; reasoning_effort?: string; max_tokens?: number }, auth: string | undefined) => { status: number }` hook; `POST /v1/chat/completions` answers with the hook's status (default 404), Bearer-checked. Every call is recorded in a public `chatCalls: { model: string; reasoning_effort?: string; max_tokens?: number }[]`.

**Interfaces:**
- Consumes: `EFFORT_WIRE_VALUES`, `EffortWire` from Task 1.
- Produces:
  - `interface EffortProbeResult { chat: boolean; supported: EffortWire[] }`
  - `function probeEffortLevels(baseUrl: string, key: string, modelId: string, signal: AbortSignal): Promise<EffortProbeResult>`

- [ ] **Step 1: Extend `mock-server.ts`** with the `onChat` hook and `chatCalls` recorder per the file block.

- [ ] **Step 2: Write the failing tests** in `test/effort-probe.test.ts`:
  - 200 for `none/low/medium/xhigh`, 400 for the rest (vLLM-style effort error) → `chat: true`, `supported` deep-equals `["none","low","medium","xhigh"]` (wire order); `chatCalls` has exactly 7 entries for the model, each with the right `reasoning_effort` and `max_tokens: 1`.
  - All 7 → 404 → `chat: false`, `supported: []`.
  - All 7 → 400 for a non-effort reason → `chat: true`, `supported: []` (Review Focus 3: never hide a routable model).
  - Already-aborted signal → `chat: true` (vacuously "not all 404"), `supported: []`, zero `chatCalls` (Review Focus 4: no classification from an aborted run — the all-404 test above must be the ONLY path to `chat: false`, and aborted requests count as no evidence, not as 404).

- [ ] **Step 3: Run and verify red**

Run: `npm test -- test/effort-probe.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 4: Implement `src/effort-probe.ts`**

For every wire value, concurrently `POST ${baseUrl}/chat/completions`, body `{ model: modelId, messages: [{ role: "user", content: "effort probe" }], max_tokens: 1, reasoning_effort: wire }`, per-request signal `AbortSignal.any([signal, AbortSignal.timeout(20_000)])`. Classify per response: 200 → supported; 404 → four-04 evidence; other status or thrown error → chat evidence only (an abort is "no evidence", not chat evidence — but since `chat` is computed as `!(four-04 count === 7)`, this falls out automatically). `chat = four04 < 7`. The error message (if any propagates) never includes the key.

- [ ] **Step 5: Run and verify green**

Run: `npm test`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add src/effort-probe.ts test/effort-probe.test.ts test/helpers/mock-server.ts
git commit -m "feat: parallel max_tokens=1 reasoning-effort probes"
```

---

### Task 4: registry — `thinkingLevelMap` override + `recordAutoMap`

**Files:**
- Modify: `src/registry.ts` — `ModelOverride` gains `thinkingLevelMap?: ThinkingLevelMap` and `thinkingLevelMapAuto?: boolean`; new exported `recordAutoMap`.
- Test: `test/registry.test.ts` (append)

**Interfaces:**
- Consumes: `ThinkingLevelMap` type from `./discovery.ts` (type-only import), existing `readRegistryOrEmpty`, `writeRegistry`.
- Produces:
  - `function recordAutoMap(providerName: string, modelId: string, map: ThinkingLevelMap): void`

- [ ] **Step 1: Write the failing tests** (append to `test/registry.test.ts`, following that file's existing `PI_CODING_AGENT_DIR` temp-dir pattern):
  - `recordAutoMap` on a fresh registry with a pre-existing entry `{ name: "p", baseUrl: "http://x/v1", models: { m1: {} } }` → file now has `models.m1 = { thinkingLevelMap: <map>, thinkingLevelMapAuto: true, reasoning: true }` (Review Focus 5: `reasoning: true` added only when not set explicitly).
  - Pre-existing `models.m1 = { reasoning: false, contextWindow: 4096 }` → after `recordAutoMap`: `reasoning: false` preserved (user wins), `contextWindow: 4096` preserved, map + marker added.
  - Unknown provider name → no throw, file unchanged.
  - `readRegistry` round-trips `thinkingLevelMap` (nulls and strings) through the JSON file untouched.

- [ ] **Step 2: Run and verify red**

Run: `npm test -- test/registry.test.ts`
Expected: FAIL — `recordAutoMap` not exported / type missing.

- [ ] **Step 3: Implement in `src/registry.ts`**

`recordAutoMap`: `readRegistryOrEmpty()`; entry = `current[providerName]`; if `!entry` return; `entry.models = { ...entry.models, [modelId]: { ...entry.models?.[modelId], thinkingLevelMap: map, thinkingLevelMapAuto: true, ...(entry.models?.[modelId]?.reasoning === undefined ? { reasoning: true } : {}) } }`; `writeRegistry`.

- [ ] **Step 4: Run and verify green**

Run: `npm test`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/registry.ts test/registry.test.ts
git commit -m "feat: registry recordAutoMap with thinkingLevelMap override"
```

---

### Task 5: discovery — detection in the live refresh path

**Files:**
- Modify: `src/discovery.ts` — `MakeRefreshModelsOptions` + live path of `makeRefreshModels`.
- Test: `test/discovery.test.ts` (append)

**Interfaces:**
- Consumes: `fetchDeclaredEfforts` (Task 2), `probeEffortLevels` (Task 3), `buildThinkingLevelMap` (Task 1), existing `sanitizeThinkingLevelMap`, `toModelDef`, `applyOverride`.
- Produces (new `MakeRefreshModelsOptions` members, both optional; `overrides` stays):
  - `getOverrides?: () => Record<string, ModelOverride> | undefined` — read per refresh; falls back to `options.overrides` when absent.
  - `saveAutoMap?: (modelId: string, map: ThinkingLevelMap) => void` — best-effort persist hook.

- [ ] **Step 1: Write the failing tests** (append to `test/discovery.test.ts`; mock server with `onChat` + `modelInfo`; temp registry not needed here — `getOverrides`/`saveAutoMap` are injected seams):
  1. **Probe fallback end-to-end:** live model `m` with no override map; `onChat`: 200 for `none/low/medium/xhigh`, 400 else → returned def has the exact qwen map, `reasoning: true`; `saveAutoMap` called once with `(m, <map>)`.
  2. **Declared wins, zero probes:** `modelInfo` declares `m: ["none","low"]`; `onChat` set to throw if called → returned def map = `{ off:"none", minimal:null, low:"low", medium:null, high:null, xhigh:null, max:null }`, `reasoning: true`, `chatCalls` empty.
  3. **Manual map skips detection:** `getOverrides` returns `{ m: { thinkingLevelMap: { off: "none", low: "low" } } }` → def keeps exactly that map (NOT re-detected/overwritten), `onChat` not called, `saveAutoMap` not called.
  4. **Non-chat hidden:** live models `chat1` (probe-able) and `img` (all-404) → result contains only `chat1`.
  5. **Blanket 400 keeps the model:** `onChat` → always 400 → model kept, no map, `reasoning: false` (default) — Review Focus 3.
  6. **Explicit `reasoning: false` wins:** override `{ reasoning: false }`, probes succeed → def `reasoning: false`, map still attached and saved — Review Focus 5.
  7. **Warm path frozen:** `allowNetwork: false` + `stored` catalog with a map → returned immediately, mock server `requestCount` unchanged, `onChat`/`modelInfo` never hit.
  8. **Detection failure is non-fatal:** `onChat` throws a network error for every probe and `modelInfo` unset → refresh still returns the model(s) with their pre-detection shape (no map), no throw.

- [ ] **Step 2: Run and verify red**

Run: `npm test -- test/discovery.test.ts`
Expected: new tests FAIL (options ignored / no detection), existing ones PASS.

- [ ] **Step 3: Implement in `src/discovery.ts`**

In the live path, after `fetchModels` succeeds, before assembling `lastGood`:
`const overrides = options.getOverrides?.() ?? options.overrides;`
collect `undetected = live` models whose `sanitizeThinkingLevelMap(overrides?.[id]?.thinkingLevelMap)` is falsy; if any and not aborted: fetch declared once (`fetchDeclaredEfforts`, `null` on failure); then SEQUENTIALLY per undetected model (7 parallel probes inside): use declared set if present, else `probeEffortLevels`; probe `chat === false` → exclude the model; `buildThinkingLevelMap(set)` → apply to the def, set `reasoning = overrides?.[id]?.reasoning ?? true`, call `options.saveAutoMap?.(id, map)`. Wrap the whole detection block in try/catch (best effort — on error, keep models as pre-detection). Assemble `lastGood` from non-excluded models via `toModelDef(m, overrides?.[m.id])` with the detected map/reasoning layered on top. Publish as before.

- [ ] **Step 4: Run and verify green**

Run: `npm test`
Expected: all PASS (existing discovery tests unchanged).

- [ ] **Step 5: Commit**

```bash
git add src/discovery.ts test/discovery.test.ts
git commit -m "feat: auto-detect effort levels in live model refresh"
```

---

### Task 6: wiring + release

**Files:**
- Modify: `src/index.ts` (`registerLiveProvider`), `package.json` (version), `CHANGELOG.md`
- Test: `test/index.test.ts` (append)

**Interfaces:**
- Consumes: `readRegistryOrEmpty` (registry), `recordAutoMap` (Task 4), `makeRefreshModels` (Task 5).
- Produces: no new public surface.

- [ ] **Step 1: Write the failing test** (append to `test/index.test.ts`, following its existing fake-`pi` + `PI_CODING_AGENT_DIR` temp-dir pattern):
  - Pre-seed the temp registry with one provider; start the extension with a fake auth store; capture the registered provider config; call its `refreshModels({ signal: AbortSignal.timeout(30_000), allowNetwork: true })` against a mock server (model `m`, `onChat` 200 for `none/low` only).
  - Assert: returned def has the map `{ off:"none", low:"low", ...rest null }`, `reasoning: true`; the registry JSON file now contains `models.m.thinkingLevelMapAuto: true` and the map (the `saveAutoMap` seam reaches the real `recordAutoMap`).

- [ ] **Step 2: Run and verify red**

Run: `npm test -- test/index.test.ts`
Expected: FAIL — no map / no registry write.

- [ ] **Step 3: Wire in `src/index.ts`**

In `registerLiveProvider`, add to `makeRefreshModels({...})`:
`getOverrides: () => readRegistryOrEmpty()[entry.name]?.models,`
`saveAutoMap: (id, map) => { try { recordAutoMap(entry.name, id, map); } catch { /* best effort */ } }`

- [ ] **Step 4: Run full suite**

Run: `npm test`
Expected: all PASS.

- [ ] **Step 5: Bump + changelog**

`package.json` → `"version": "0.1.4"`; `CHANGELOG.md` entry: auto-detection of reasoning effort levels (declared via `/model/info` first, `max_tokens: 1` probe fallback, registry persistence with `thinkingLevelMapAuto`, non-chat models hidden, `reasoning: true` auto-set).

- [ ] **Step 6: Commit**

```bash
git add src/index.ts test/index.test.ts package.json CHANGELOG.md
git commit -m "feat: wire effort auto-detection end to end; v0.1.4"
```

---

### Task 7: live acceptance (real endpoint)

**Files:** none (verification only; fix-forward if a step fails).

**Interfaces:** consumes everything above against the real LiteLLM (`https://owner-litellm.example/v1`, key from `~/.pi/agent/auth.json` → `local.key`).

- [ ] **Step 1: Back up the registry**

Run: `cp ~/.pi/agent/pi-custom-provider.json /tmp/registry-backup.json`
Expected: copy exists.

- [ ] **Step 2: Remove the qwen model entry and run detection live**

Delete `providers.local.models["qwen3.8-27b-fp8"]` from the registry file (keep `reasoning`-irrelevant siblings intact), then run a node script (ESM, `--experimental-strip-types` per repo convention) that calls `makeRefreshModels` exactly as `index.ts` wires it (`getOverrides`/`saveAutoMap` against the real registry, `getKey` from `auth.json`, `allowNetwork: true`) and prints the resulting model list.
Expected: `qwen3.8-27b-fp8` appears with `reasoning: true` and map `{ off:"none", minimal:null, low:"low", medium:"medium", high:null, xhigh:"xhigh", max:null }`; image/video models (qwen-image-2.1, krea-2, wan-2.2) are ABSENT; the registry file now contains the entry with `thinkingLevelMapAuto: true`.

- [ ] **Step 3: CLI thinking matrix**

Run for `L` in `low medium high xhigh`:
`pi -p --no-session --model local/qwen3.8-27b-fp8 --thinking $L -m "Reply with exactly: ok"`
Expected: all 4 reply `ok` (high → clamped to xhigh), no 400s. (If the CLI reads only the persisted store, re-run the Step 2 script with `publish` wired to the pi store, or trigger via a fresh TUI start — verify which path the CLI uses before judging.)

- [ ] **Step 4: Sub-agent acceptance matrix**

Three sub-agents (independent tasks), each: `pi -p --no-session --model local/qwen3.8-27b-fp8 --thinking <low|medium|xhigh> -m "Solve 19*19 and reply with only the number."`
Expected: all three reply `391`; the provider log shows the matching `thinkingLevel` and zero 400s.

- [ ] **Step 5: Idempotency**

Re-run the Step 2 script: no new probes (registry already has the map), same model list, registry unchanged (diff before/after).

- [ ] **Step 6: Report**

Report results to the operator; leave the registry in the auto-detected state (do NOT restore the backup).
