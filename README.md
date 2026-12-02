# pi-custom-provider

Add any OpenAI-compatible model server to pi through the native `/login`
flow — with a live model catalog.

Model lineup changes on the server show up in `/model` automatically: the
catalog is fetched live from `GET {baseUrl}/models`, persisted for instant
warm starts, and served from the last-good copy when the server is
unreachable.

## Install

```sh
pi install git:github.com/radchenk0/pi-custom-provider

# or a local checkout
pi install ./pi-custom-provider
```

Requires a managed pi install (the package reuses pi's own credential
storage).

## Add a server

1. `/login` → **Sign in with an account** → **Local (pi-custom-provider)**.
2. Paste the endpoint URL — a missing `/v1` path is appended and shown for
   confirmation.
3. Choose a provider name (default `local`; collisions suggest `local-2`, …).
4. Enter the API key. The endpoint is validated; on success the models
   appear in `/model` immediately, on failure nothing is stored.

Manage providers:

```
/pi-custom-provider               # list (name, baseUrl, key: yes|no)
/pi-custom-provider remove local  # unregister + delete registry entry + delete key
```

## Thinking levels, automatically

New models just work. On a live refresh, a model without a
`thinkingLevelMap` gets its accepted reasoning-effort set from the
server's `/v1/model/info` declaration when present, otherwise from a
one-time probe (7 tiny `max_tokens: 1` chat requests). The result is saved
to the registry and never re-detected; unsupported levels disappear from
the shift+tab cycle. Non-chat models (all probes 404) are hidden — probe
errors never hide a working model.

Per-model overrides live in `~/.pi/agent/pi-custom-provider.json`:

```jsonc
{
  "local": {
    "name": "local",
    "baseUrl": "https://example.com/v1",
    "models": {
      "my-model": { "contextWindow": 262144, "maxTokens": 16384, "reasoning": true }
    }
  }
}
```

A hand-written `thinkingLevelMap` always wins over detection: `null` hides
a level from the cycle, a string is the `reasoning_effort` value sent.
Re-detect a model by deleting its entry under `models`. Edits apply on the
next start (or `/reload`).

### Context window and max tokens, automatically

`contextWindow` and `maxTokens` are enriched from the server's
`GET /model/info` declaration (`max_input_tokens` / `max_output_tokens`) on
every live refresh; declared values are persisted to the registry with
`contextWindowAuto` / `maxTokensAuto` markers, so server-side changes
propagate without any re-detection step. A hand-written
`contextWindow`/`maxTokens` (no marker) always wins; to pin a value
permanently, delete its `*Auto` marker. Models the server does not declare
keep the default (128k / 8k) or their previously declared values.

## Security

- Keys live only in pi's credential store (`~/.pi/agent/auth.json`) —
  never logged, never echoed, never written to the registry.
- **Endpoint URLs can embed routing tokens — treat them as
  credential-equivalent.**
- Key entry is not masked in the pi 1.6.0 TUI (same as built-in `/login`).
- Your `models.json` overrides compose above registered providers;
  provider ids must be unique.

## Development

See [AGENTS.md](AGENTS.md) — build & test, module map, frozen contracts,
and where the plans and design records live.