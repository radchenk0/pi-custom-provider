# Changelog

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
