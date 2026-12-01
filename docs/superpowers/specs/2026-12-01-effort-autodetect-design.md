# Auto-detection of reasoning effort levels — design

Status: approved (owner, 2026-12-01). Owner words: «проверил — составил карту,
записал, забыли о проблеме».

## Problem

`thinkingLevelMap` is a per-model property (the effort vocabulary belongs to the
model checkpoint, not to vLLM/LiteLLM). Today the map must be hand-written in
`~/.pi/agent/pi-custom-provider.json`. Owner cannot know the effort set of
every future model → a new LiteLLM model can 400 on the first thinking request.
Manual per-model entries are rejected as a solution.

## Fact base (all verified, 2026-12-01)

- pi-ai sends `reasoning_effort` only when `model.reasoning === true`
  (`@earendil-works/pi-ai` `api/openai-completions.js`, ~line 704), mapped via
  `model.thinkingLevelMap[level]`; `null` → omit param; `""` → off.
- `GET {baseUrl}/models` returns ids only — no capability data.
- `GET {baseUrl}/model/info` (same virtual key, 200) returns `model_info` with
  `reasoning_effort_levels`, `supports_{none,minimal,low,xhigh,max}_reasoning_effort`,
  `default_reasoning_effort`, `supports_reasoning` — currently all `null` for the
  deployments (schema is present in the production LiteLLM version).
- When LiteLLM declares `reasoning_effort_levels`, it wins whole (BerriAI/litellm
  #38481); per-level flags cannot express sets that drop `high`.
- Undeclared case: vLLM returns 400 whose message lists the exact supported set
  (`Supported types are xhigh (default), medium, and low`); `none` is accepted
  separately (verified 200 for qwen3.8-27b-fp8).
- Effort values to test are the finite pi levels: `off`(→`none`), `minimal`,
  `low`, `medium`, `high`, `xhigh`, `max` — 7 wire values.

## Design

Detection runs in the extension's **live path only** (networked model refresh at
TUI start), never in the offline startup path, and only for models that have no
`thinkingLevelMap` in the registry yet.

### Priority (per model)

1. **Registry entry with a `thinkingLevelMap`** (manual or auto) — wins,
   never redetected. Re-detection = delete the model entry from the registry.
2. **`/v1/model/info` declaration** — `reasoning_effort_levels` non-null → exact
   set; ONE HTTP call per refresh, zero GPU traffic, checked first.
3. **Probe fallback** — 7 parallel `POST /chat/completions` with
   `max_tokens: 1`, one per wire value (`none, minimal, low, medium, high,
   xhigh, max`); 200 → supported. One-time per model (until the registry
   entry is removed).

Detection also sets `reasoning: true` on the detected model (unless the
registry entry explicitly sets `reasoning`), so a brand-new LiteLLM model
needs zero manual configuration to work with thinking.

### Map building (deterministic, source-agnostic)

Supported set S ⊆ {none, minimal, low, medium, high, xhigh, max} →
`thinkingLevelMap`: each of the 7 pi levels maps to its wire value iff the wire
value ∈ S, else `null`:

```
{ off: S∋none ? "none" : null,
  minimal: S∋minimal ? "minimal" : null,
  low: S∋low ? "low" : null, ... }
```

The result is the same whether S came from `/model/info` or from probes — one
builder, two sources.

### Persistence

- Result written into the registry at
  `<agentDir>/pi-custom-provider.json → providers[<name>].models[<id>]` as
  `{ thinkingLevelMap, thinkingLevelMapAuto: true, reasoning: true* }` (*only
  when `reasoning` was not set explicitly). Atomic tmp+rename (existing
  `writeRegistry`).
- The registry is re-read fresh on every model refresh (`getOverrides`), so the
  detected map is visible to the very next refresh without a restart, and
  manual edits to the file take effect on the next TUI start.
- The detected map also rides the existing `ctx.publish` catalog, so cold
  starts restore it from pi's model store.
- Registry write races (two pi processes detecting at once) are benign:
  last-writer-wins, identical content.

### Non-chat models

All 7 probes return 404 → the model is not a chat model (image/video, etc.) →
excluded from the provider's model list returned to pi and from the persisted
catalog. Any other response mix → chat model (a 400 means the model is
routable; a blanket 400 on malformed probes must NOT hide a working model).
(Owner also plans to remove such models from LiteLLM; this is the safety net.)

### Scope / non-goals (v1)

- No request-path 400 self-healing (pi's stream path is not extension-visible).
- No periodic re-detection; the map lives until the registry entry is removed.
- No new user commands. Re-detection = delete the model entry from the registry.
- qwencloud (hosted provider): unchanged — it works without a map; detection
  applies to custom (LiteLLM-style) providers only, since they are the ones
  serving arbitrary local checkpoints.

## Modules (split by concern, each ≤ 400 lines)

- `src/effort-capabilities.ts` — pure: wire values, level→wire table, map
  builder from a supported set, `reasoning_effort_levels` parser.
- `src/model-info-client.ts` — `GET /model/info` fetch + parse (one call per
  refresh → `Map<modelId, EffortWire[]>`; any error → `null`, silent fallback
  to probes).
- `src/effort-probe.ts` — 7 parallel `max_tokens: 1` probes, non-chat
  classification (all-404 rule), per-probe timeout.
- `src/discovery.ts` (extend) — `makeRefreshModels` live path: fresh
  `getOverrides` read → detect undetected models (declared → probes) →
  `saveAutoMap` → assemble models (incl. non-chat exclusion, `reasoning: true`).
- `src/registry.ts` (extend) — `ModelOverride` gains `thinkingLevelMap` /
  `thinkingLevelMapAuto`; new `recordAutoMap(provider, modelId, map)`.
- `src/index.ts` (extend) — wires `getOverrides` (fresh registry read) and
  `saveAutoMap` (best-effort `recordAutoMap`) into `makeRefreshModels`.

## Tests (TDD)

- Builder: set→map table (all 7 present, none, partial qwen-like set, off-only).
- model-info-client: fixture responses (declared / null / 404 / malformed).
- probe: fixture HTTP (200/400 mix → set; all-404 → non-chat; timeout → null
  values treated as unsupported).
- discovery orchestration: manual wins; declared wins; probes fallback; persist
  only new auto maps; non-chat excluded; offline path untouched (no network in
  tests — injected fetch).
- Live acceptance: restart TUI with a fresh registry entry → map appears
  `{off:"none", minimal:null, low:"low", medium:"medium", high:null,
  xhigh:"xhigh", max:null}` and high selects xhigh (matrix low/medium/xhigh via
  sub-agents).
