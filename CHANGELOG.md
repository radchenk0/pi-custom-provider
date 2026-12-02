# Changelog

## 0.1.5

- Per-model context limits from the server, ending the one-size-fits-all
  128k/8k defaults. On a live refresh the package reads
  `max_input_tokens` / `max_output_tokens` from `GET /model/info` (top
  level of each entry, `model_info` as fallback) — the same request it
  already makes for reasoning-effort declaration, so no extra HTTP calls.
- Precedence per field: an explicit hand-written `contextWindow`/`maxTokens`
  in the registry always wins; otherwise the fresh server declaration
  applies and is persisted to the registry with `contextWindowAuto` /
  `maxTokensAuto` markers (same mechanics as `thinkingLevelMapAuto`).
  Server-side changes re-apply on the next live refresh — no re-detection
  step. To pin a value permanently, delete its `*Auto` marker.
- Undeclared or garbage (non-positive-integer) values are ignored per
  field: the model keeps its auto-persisted value or the default.
- Frozen contracts unchanged: warm refresh stays network-free, the
  catalog refresh never throws, an aborted refresh saves nothing.

## 0.1.4

- The `/login` entry is renamed from "Add model server" to "Local"
  (pi appends the package name in parentheses automatically).
- Auto-detection of reasoning-effort support — new models on a
  LiteLLM/OpenAI-compatible server now just work, no manual config.
  On a live refresh, every model without a `thinkingLevelMap` in the
  registry gets its accepted effort set from, in order:
  1. the server's `/v1/model/info` declaration (`reasoning_effort_levels`,
     one HTTP call, zero GPU traffic) when it provides one;
  2. otherwise a one-time probe: 7 parallel `max_tokens: 1` chat requests,
     each effort value; 200 = accepted, 400/other = the model answered so
     it is a chat model, all-7-404 = the model is not routable here and is
     hidden from the catalog.
  The result is built into a `thinkingLevelMap` (unsupported levels hidden
  from the shift+tab cycle) and saved into the registry entry
  (`thinkingLevelMapAuto: true`, plus `reasoning: true` when not set
  explicitly) — detection then never runs again for that model. Re-detect
  by deleting the model's registry entry.
- Safety rails: an aborted refresh classifies nothing and saves nothing;
  probe/declaration errors keep the model visible (never hidden by a
  transient failure); explicit registry fields (e.g. `reasoning: false`)
  always win over detection; the offline/warm refresh path stays
  I/O-free on the network and behaves as before.

## 0.1.3

- New per-model override: `thinkingLevelMap` in the registry entry's
  `models` map. The OpenAI-compatible endpoint never reports which
  reasoning efforts a model accepts, so pi offers its built-in defaults
  (`off`–`high`) and an unsupported level results in a 400 from the
  server. The map declares exactly which levels the server accepts:
  `null` hides a level from the shift+tab cycle, a string is the value
  sent as `reasoning_effort` (absent key = pi's default). Malformed maps
  (user-edited registry, persisted catalog) are sanitized, never fatal.
- Fixed: registry override edits did not take effect until the next
  successful live fetch. With a warm persisted catalog pi performs no
  network refresh at all in some flows, so the stale store kept serving
  pre-edit metadata. Stored restore now re-applies the current registry
  overrides, making the registry the source of truth on every start.

## 0.1.2

- `/login` with a corrupt registry file no longer aborts mid-flow: the name
  collision check and the post-login registry write now treat a corrupt
  manifest as empty (with a one-time notification on the write path, where
  the fresh manifest replaces the corrupt file). Previously the flow threw
  after the key was already stored, leaving an orphaned key in `auth.json`.
- Cleanup from the final review: removed the unused `typebox` peer
  dependency, made the entry provider's oauth block conform to
  `ExtensionOAuthConfig` (identity `refreshToken`, string `getApiKey`),
  and dropped the unused `store` seam from the login-flow deps.

## 0.1.1

Fixes an intermittent `Model "…" not found` on cold start (~40% of
`pi -p --model <provider>/<id>` invocations).

Root cause: on startup pi refreshes a dynamic provider's catalog several
times in quick succession; the first refreshes are aborted and the final
one performs the live `GET {baseUrl}/models`. When that final fetch is
slow (public URLs), the CLI resolves `--model` from the not-yet-populated
in-memory catalog before the fetch lands. The built-in llama.cpp provider
avoids this by persisting the catalog and restoring it without network.

- `refreshModels` now persists the fetched catalog to pi's model store via
  the generation-checked `context.publish({ persist })`, mirroring the
  built-in llama.cpp provider.
- On a no-network refresh with a warm catalog (persisted from a previous
  run or fetched earlier in-process) the catalog is returned immediately,
  with no I/O, so model resolution no longer races the live fetch.
- Persisted catalog entries are validated and defaulted on restore; a
  failing persist is best-effort and never breaks the refresh; refresh
  contexts without `allowNetwork` (tests, older pi) still fetch live.

Adds a dev acceptance script (`scripts/acceptance-live.mjs`) for the live
end-to-end checks (install, catalog parity, streaming/tool/thinking
regression) against the owner's test endpoint; the API key is read at run
time and never written to the repo or logs.

## 0.1.0

Initial release.

- Add OpenAI-compatible model servers through `/login`
  ("Add model server (pi-custom-provider)"): URL → name (default `local`)
  → key → live endpoint validation → immediate provider registration.
- Live model catalog from `GET {baseUrl}/models` on every model refresh,
  with per-model metadata overrides (`contextWindow`, `maxTokens`,
  `reasoning`, `input`) in the registry entry.
- Keys stored in pi's own credential store (`auth.json`) through pi's
  internal `AuthStorage`; provider manifest
  (`~/.pi/agent/pi-custom-provider.json`) is key-free and written
  atomically.
- `/pi-custom-provider` command: list providers, or `remove <name>`
  (unregister + registry entry + key).
- URL normalization (trailing `/v1` appended + confirmation), name
  collision handling (`local-2`, …), last-good catalog fallback when the
  endpoint is unreachable.
