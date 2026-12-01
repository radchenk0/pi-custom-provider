/**
 * Discovery — live model catalog from an OpenAI-compatible server.
 *
 * GET {baseUrl}/models returns { data: [{ id, object, created, owned_by }] }.
 * We accept any { id: string } entries, map them into our ModelDef shape, and
 * apply optional per-id overrides (contextWindow/maxTokens/reasoning/input).
 */

export interface LiveModel {
  id: string;
  name?: string;
}

export interface ModelCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ModelDef {
  id: string;
  name: string;
  reasoning: boolean;
  input: string[];
  cost: ModelCost;
  contextWindow: number;
  maxTokens: number;
}

export interface ModelOverride {
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  input?: string[];
}

/**
 * Context pi passes to a provider's refreshModels. Mirrors the
 * pi-ai ProviderContext shape; every field except `signal` is optional
 * because tests (and older pi versions) may call the callback with
 * just a signal.
 */
export interface PersistEntry {
  models: ModelDef[];
  checkedAt: number;
}

export interface RefreshContext {
  signal: AbortSignal;
  /**
   * false = the caller forbids network I/O for this refresh phase.
   * Exception (documented in CHANGELOG 0.1.1): with no warm catalog (cold
   * start, never persisted) one live fetch still happens so a just-added
   * provider is visible on the very next start.
   */
  allowNetwork?: boolean;
  /** Persisted catalog entry pi restored for this provider (if any). */
  stored?: { models?: unknown; checkedAt?: number };
  /**
   * Generation-checked publish. Pass `persist` to write the catalog to
   * pi's model store so future cold starts restore it without a network
   * round-trip (same pattern as the built-in llama.cpp provider).
   */
  publish?: (publication: { persist?: PersistEntry; update?: () => void }) =>
    | Promise<boolean | void>
    | boolean
    | void;
}

export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MAX_TOKENS = 8_192;
export const ZERO_COST: ModelCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/**
 * GET {baseUrl}/models. `signal` is passed through to fetch so an aborted
 * refresh cancels the in-flight request. Throws on non-200 or non-array
 * payloads; the error message never includes the key.
 */
export async function fetchModels(
  baseUrl: string,
  key: string,
  signal: AbortSignal,
): Promise<LiveModel[]> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${key}` },
      signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") {
      throw new Error("model discovery aborted");
    }
    throw new Error("failed to reach model server");
  }
  if (!res.ok) {
    throw new Error(`model discovery failed: HTTP ${res.status}`);
  }
  const body = (await res.json()) as { data?: unknown };
  if (!Array.isArray(body.data)) {
    throw new Error("model discovery failed: unexpected response shape");
  }
  const models = body.data
    .filter((m): m is { id: string; name?: string } =>
      Boolean(m) && typeof (m as { id?: unknown }).id === "string",
    )
    .map((m) => ({ id: m.id, name: typeof m.name === "string" ? m.name : undefined }));
  return models;
}

function toModelDef(live: LiveModel, override?: ModelOverride): ModelDef {
  return {
    id: live.id,
    name: live.name ?? live.id,
    reasoning: override?.reasoning ?? false,
    input: override?.input ?? ["text"],
    cost: ZERO_COST,
    contextWindow: override?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens: override?.maxTokens ?? DEFAULT_MAX_TOKENS,
  };
}

/** Restore a stored entry back into a full ModelDef, applying defaults. */
function fromStoredModel(m: unknown): ModelDef | undefined {
  if (typeof m !== "object" || m === null) return undefined;
  const o = m as Record<string, unknown>;
  if (typeof o.id !== "string" || o.id.length === 0) return undefined;
  return {
    id: o.id,
    name: typeof o.name === "string" && o.name.length > 0 ? o.name : o.id,
    reasoning: o.reasoning === true,
    input: Array.isArray(o.input) && o.input.length > 0 ? (o.input as string[]) : ["text"],
    cost:
      typeof o.cost === "object" && o.cost !== null
        ? (o.cost as ModelCost)
        : { ...ZERO_COST },
    contextWindow:
      typeof o.contextWindow === "number" ? o.contextWindow : DEFAULT_CONTEXT_WINDOW,
    maxTokens: typeof o.maxTokens === "number" ? o.maxTokens : DEFAULT_MAX_TOKENS,
  };
}

export interface MakeRefreshModelsOptions {
  baseUrl: string;
  /** Read the current key from auth on each refresh (it may change). */
  getKey: () => string | undefined;
  /** Optional per-id metadata overrides from the registry entry. */
  overrides?: Record<string, ModelOverride>;
}

/**
 * Build the refreshModels callback handed to pi.registerProvider.
 *
 * Startup-race safe (mirrors the built-in llama.cpp provider):
 * - When pi forbids network (`allowNetwork: false`) and we have a warm
 *   catalog (persisted store or a fetch from earlier in this process),
 *   return it immediately — no I/O, no latency to lose a race against.
 * - Otherwise fetch live. On success the catalog is persisted via
 *   `context.publish({ persist })` so the next cold start restores it
 *   without a network round-trip.
 * - Any failure (HTTP error, abort, network down) falls back to the
 *   last-good list (or []) and never throws.
 */
export function makeRefreshModels(
  options: MakeRefreshModelsOptions,
): (ctx: RefreshContext) => Promise<ModelDef[]> {
  let lastGood: ModelDef[] = [];

  return async (ctx) => {
    // Restore the persisted catalog (if pi handed us one) into lastGood.
    const storedModels = ctx.stored?.models;
    if (Array.isArray(storedModels)) {
      const restored = storedModels
        .map(fromStoredModel)
        .filter((m): m is ModelDef => m !== undefined);
      if (restored.length > 0) lastGood = restored;
    }

    // Warm fast path: caller forbids network and we already have a catalog.
    if (ctx.allowNetwork === false && lastGood.length > 0) {
      return lastGood;
    }

    const key = options.getKey();
    if (!key || ctx.signal.aborted) return lastGood;

    let live: LiveModel[];
    try {
      live = await fetchModels(options.baseUrl, key, ctx.signal);
    } catch {
      return lastGood;
    }
    lastGood = live.map((m) => toModelDef(m, options.overrides?.[m.id]));

    // Persist the catalog (best effort) so future cold starts restore
    // instantly. A failing persist must not break the refresh itself.
    if (ctx.publish) {
      try {
        await ctx.publish({ persist: { models: lastGood, checkedAt: Date.now() } });
      } catch {
        // best effort — the in-memory list still applies
      }
    }

    return lastGood;
  };
}
