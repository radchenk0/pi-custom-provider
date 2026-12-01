/**
 * The "/login → Add model server" flow: URL → name → key → validate →
 * addProvider. Nothing is persisted on failure; deps.addProvider (Task 5)
 * performs key storage, registry write, and live registration only after
 * the endpoint check succeeds.
 */
import { fetchModels } from "./discovery.ts";
import {
  normalizeBaseUrl,
  readRegistryOrEmpty,
  type ProviderEntry,
} from "./registry.ts";

export interface LoginFlowDeps {
  /**
   * Called ONLY after the endpoint check succeeds; the caller performs key
   * storage, registry write, and live registration (see createExtension).
   */
  addProvider: (entry: ProviderEntry, key: string) => void | Promise<void>;
}

/** The subset of pi's legacy oauth login callbacks this flow uses. */
export interface OAuthLoginCallbacksLite {
  onPrompt(input: { message: string }): Promise<string>;
  onAuth(input: { url: string }): void;
  onProgress?(message: string): void;
}

/** Built-in provider ids that user-chosen names must not shadow. */
export const BUILTIN_PROVIDER_NAMES: ReadonlySet<string> = new Set([
  "anthropic",
  "openai",
  "openai-codex",
  "google",
  "google-vertex",
  "xai",
  "groq",
  "cerebras",
  "mistral",
  "github-copilot",
  "amazon-bedrock",
  "openrouter",
  "vercel-ai-gateway",
  "deepseek",
  "minimax",
  "fireworks",
  "perplexity",
]);

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const DEFAULT_NAME = "local";
const VALIDATION_TIMEOUT_MS = 10_000;

/** Credential returned so the entry stays logged-in and visible in /login. */
export const ENTRY_CREDENTIAL = {
  refresh: "pi-custom-provider",
  access: "entry",
  expires: Number.MAX_SAFE_INTEGER,
} as const;

function sanitize(message: string, key: string): string {
  return key ? message.split(key).join("[redacted]") : message;
}

function isYes(answer: string): boolean {
  return /^y(es)?$/i.test(answer.trim());
}

/**
 * Ask for a provider name until it is a valid slug and free (not a built-in
 * id, not already in the registry). Returns the chosen name.
 */
async function chooseName(
  onPrompt: (message: string) => Promise<string>,
): Promise<string> {
  let suggestion = DEFAULT_NAME;
  let rejected: string | undefined;
  let invalidNotice: string | undefined;
  for (;;) {
    let message: string;
    if (rejected) {
      message = `Name "${rejected}" is already in use. Use "${suggestion}"?`;
    } else if (invalidNotice) {
      message = `Provider name [${suggestion}] — ${invalidNotice}`;
    } else {
      message = `Provider name [${suggestion}]:`;
    }
    const raw = (await onPrompt(message)).trim();
    const name = raw || suggestion;
    if (!SLUG_RE.test(name)) {
      rejected = undefined;
      suggestion = DEFAULT_NAME;
      invalidNotice = "must be a lowercase slug (a-z, 0-9, dashes)";
      continue;
    }
    invalidNotice = undefined;
    // Corrupt manifest → treat as empty: the collision check only needs to
    // avoid live names, and a corrupt file is treated as empty everywhere
    // else (startup restore, addProvider).
    const registry = readRegistryOrEmpty();
    const taken =
      BUILTIN_PROVIDER_NAMES.has(name) ||
      Object.prototype.hasOwnProperty.call(registry, name);
    if (!taken) return name;
    // Collision: suggest <name>-2, then -3, ...
    let n = 2;
    suggestion = `${name}-${n}`;
    while (
      BUILTIN_PROVIDER_NAMES.has(suggestion) ||
      Object.prototype.hasOwnProperty.call(registry, suggestion)
    ) {
      n += 1;
      suggestion = `${name}-${n}`;
    }
    rejected = name;
  }
}

export function makeLoginFlow(deps: LoginFlowDeps): (
  callbacks: OAuthLoginCallbacksLite,
) => Promise<{ refresh: string; access: string; expires: number }> {
  const ask = (callbacks: OAuthLoginCallbacksLite) => (message: string) =>
    callbacks.onPrompt({ message }).then((r) => r.trim());

  return async (callbacks) => {
    const onPrompt = ask(callbacks);

    // 1. Endpoint URL (+ normalization confirmation)
    const rawUrl = await onPrompt("Model server URL (OpenAI-compatible):");
    if (!rawUrl) throw new Error("Login cancelled: no URL provided");
    const baseUrl = normalizeBaseUrl(rawUrl);
    if (baseUrl !== rawUrl.trim()) {
      const answer = await onPrompt(
        `Normalized to ${baseUrl} — use it? (yes/no)`,
      );
      if (!isYes(answer)) throw new Error("Login cancelled: URL not confirmed");
    }

    // 2. Provider name (default local, slug, no collisions)
    const name = await chooseName(onPrompt);

    // 3. API key
    const key = await onPrompt("API key:");
    if (!key) throw new Error("Login cancelled: no API key provided");

    // 4. Validate the endpoint. On failure: throw, persist nothing.
    let modelCount: number;
    try {
      const models = await fetchModels(baseUrl, key, AbortSignal.timeout(VALIDATION_TIMEOUT_MS));
      modelCount = models.length;
    } catch (error) {
      const message = sanitize(
        error instanceof Error ? error.message : String(error),
        key,
      );
      throw new Error(`Endpoint check failed: ${message}`);
    }

    // 5. Persist + register (Task 5). Success message with the model count.
    await deps.addProvider({ name, baseUrl }, key);
    callbacks.onProgress?.(
      `Provider "${name}" added with ${modelCount} model(s). Available in /model.`,
    );
    // 6. Dummy credential keeps the entry logged-in so the flow stays
    //    visible in /login for the next server.
    return { ...ENTRY_CREDENTIAL };
  };
}
