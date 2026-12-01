# Changelog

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
