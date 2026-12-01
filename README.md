# pi-custom-provider

A pi package for adding any OpenAI-compatible model server through the
native `/login` flow. The model catalog is fetched **live** from
`GET {baseUrl}/models` on every refresh, so model lineup changes on the
server show up in `/model` without reinstalling or editing `models.json`.

The catalog is also persisted to pi's model store (the same mechanism the
built-in llama.cpp provider uses), so a warm start restores your models
instantly and `pi -p --model <provider>/<id>` never races the live fetch.
When the server is unreachable the last-good catalog is served instead.

## Install

```sh
# from git
pi install git:github.com/misharadchenko/pi-custom-provider

# or a local checkout
pi install ./pi-custom-provider
```

Requires a managed pi install (the package reuses pi's own credential
storage internally; see Security).

## Usage

1. `/login` → **Add model server (pi-custom-provider)**.
2. Paste the endpoint URL. If it has no `/v1` path segment, `/v1` is
   appended and the normalized URL is shown for confirmation before you
   continue.
3. Choose a provider name — default `local` (just a display label shown in
   `/model` as `NAME/model`; anything is allowed, lower-case slugs are
   enforced). Collisions suggest `local-2`, `local-3`, …
4. Enter the API key.
5. The endpoint is validated (`GET /v1/models`, ~10 s). On success the
   provider appears in `/model` immediately — no `/reload`. On failure
   nothing is stored.

Multiple servers can be added the same way; the entry stays in `/login`
after each use.

Removal:

```
/pi-custom-provider              # list providers (name, baseUrl, key: yes|no)
/pi-custom-provider remove local # unregister + delete registry entry + delete key
```

## Per-model metadata

The OpenAI-compatible `GET /models` endpoint only provides model ids, so
pi applies defaults: 128K context window, 8192 max output tokens, no
reasoning, text input. Override per model in the registry entry
(`~/.pi/agent/pi-custom-provider.json`), `models` map:

```jsonc
{
  "local": {
    "name": "local",
    "baseUrl": "https://example.com/llm-abc123/v1",
    "models": {
      "my-model-27b": {
        "contextWindow": 262144,
        "maxTokens": 16384,
        "reasoning": true,
        "input": ["text", "image"],
        "thinkingLevelMap": {
          "off": null, "minimal": null, "low": "low",
          "medium": "medium", "high": null, "xhigh": "xhigh", "max": null
        }
      }
    }
  }
}
```

- `reasoning: true` makes the model a thinking model; pi then offers its
  built-in default levels (`off`–`high`).
- `thinkingLevelMap` declares exactly which levels your server accepts —
  the endpoint never reports them, so pi cannot know otherwise (an
  unsupported level sent to the server results in a 400). `null` hides a
  level from the shift+tab cycle; a string is the value sent as
  `reasoning_effort` (or pi's provider default when the key is absent).
  With the map above the cycle is `low → medium → xhigh`.
- Edits apply on the next start (or `/reload`); the effective catalog is
  also persisted to pi's model store.

## Security

- The key is stored in pi's own credential store (`~/.pi/agent/auth.json`)
  under the provider name, through pi's own file-locked write path. It is
  never logged, never echoed, and never written anywhere else; error
  messages are sanitized.
- The provider registry (`~/.pi/agent/pi-custom-provider.json`) contains
  names and base URLs only — no keys.
- **Treat the stored endpoint URL as credential-equivalent.** Endpoints for
  shared servers often embed routing tokens in the path; anyone who has the
  URL can reach the server.
- Key entry parity with pi's native `/login`: the pi 1.6.0 TUI does not
  mask input for key prompts (built-in logins behave the same). This is a
  platform limitation, not a package choice.
- Your `models.json` overrides compose **above** registered providers
  (standard pi behavior); provider ids must be unique across all sources.

## Development

```sh
node --test "test/**/*.test.ts"   # Node ≥ 24 (native TypeScript)
```

Zero runtime dependencies; pi's packages are host-provided
(`peerDependencies: *`).
