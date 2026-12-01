/**
 * Live model discovery: fetch GET {baseUrl}/models and map to pi model
 * definitions with defaults + per-id overrides. The refresh callback keeps
 * the last successful list in a closure: a failed refresh (network error,
 * 4xx/5xx, missing key, abort) resolves with the previous list instead of
 * throwing into the TUI.
 */
import type { ModelOverride } from "./registry.ts";

export interface LiveModel {
  id: string;
  name?: string;
}

/** Matches the legacy registerProvider model definition shape. */
export interface ModelDef {
  id: string;
  name: string;
  reasoning: boolean;
  input: ("text" | "image")[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindow: number;
  maxTokens: number;
}

const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 8_192;

function sanitize(message: string, key: string | undefined): string {
  if (!key) return message;
  return message.split(key).join("[redacted]");
}

/** Fetch the live catalog. Non-2xx (incl. 401) rejects with the status. */
export async function fetchModels(
  baseUrl: string,
  key: string,
  signal: AbortSignal,
): Promise<LiveModel[]> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/models`, {
      headers: key ? { authorization: `Bearer ${key}` } : undefined,
      signal,
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new Error(`model list request failed: ${sanitize(String((error as Error).message ?? error), key)}`);
  }
  if (!res.ok) {
    // Do not include the request body: it may echo the key in the URL.
    throw new Error(`model list request failed with status ${res.status}`);
  }
  const body = (await res.json()) as { data?: unknown };
  if (!Array.isArray(body.data)) {
    throw new Error("model list response has no data array");
  }
  return body.data
    .filter((m): m is LiveModel => typeof m === "object" && m !== null && typeof (m as LiveModel).id === "string")
    .map((m) => ({ id: m.id, name: m.name }));
}

export interface MakeRefreshModelsOptions {
  baseUrl: string;
  /** Lazily resolves the stored key (undefined when not logged in). */
  getKey: () => string | undefined;
  overrides?: Record<string, ModelOverride>;
}

/**
 * Build the provider refreshModels callback. A failed refresh resolves with
 * the previous (last-good) list; the first failure resolves with [].
 */
export function makeRefreshModels(options: MakeRefreshModelsOptions): (
  ctx: { signal: AbortSignal },
) => Promise<ModelDef[]> {
  let lastGood: ModelDef[] = [];
  return async (ctx) => {
    const key = options.getKey();
    let live: LiveModel[];
    try {
      if (!key) throw new Error("no api key stored for this provider");
      live = await fetchModels(options.baseUrl, key, ctx.signal);
    } catch {
      return lastGood;
    }
    lastGood = live.map((m) => toModelDef(m, options.overrides?.[m.id]));
    return lastGood;
  };
}

function toModelDef(model: LiveModel, override?: ModelOverride): ModelDef {
  return {
    id: model.id,
    name: model.name ?? model.id,
    reasoning: override?.reasoning ?? false,
    input: override?.input ?? ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: override?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens: override?.maxTokens ?? DEFAULT_MAX_TOKENS,
  };
}
