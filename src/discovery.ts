import { buildThinkingLevelMap } from "./effort-capabilities.ts";
import {
  fetchDeclaredModelInfo,
  type DeclaredModelInfo,
} from "./model-info-client.ts";
import { probeEffortLevels } from "./effort-probe.ts";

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

/**
 * pi thinking levels, in cycle order. Structurally identical to pi-ai's
 * ThinkingLevelMap: a map of pi level → the provider value to send, where
 * null marks the level as unsupported (hidden from the TUI cycle) and a
 * missing key falls back to pi's provider default.
 */
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type ThinkingLevelMap = Partial<Record<ThinkingLevel, string | null>>;

export interface ModelDef {
  id: string;
  name: string;
  reasoning: boolean;
  input: string[];
  cost: ModelCost;
  contextWindow: number;
  maxTokens: number;
  /** Supported reasoning effort levels (see ThinkingLevelMap). */
  thinkingLevelMap?: ThinkingLevelMap;
}

export interface ModelOverride {
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  input?: string[];
  thinkingLevelMap?: ThinkingLevelMap;
  /** True when contextWindow was written from the server declaration. */
  contextWindowAuto?: boolean;
  /** True when maxTokens was written from the server declaration. */
  maxTokensAuto?: boolean;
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

const THINKING_LEVELS: readonly ThinkingLevel[] = [
  "off", "minimal", "low", "medium", "high", "xhigh", "max",
];

/**
 * Validate an untrusted thinking level map (registry override or persisted
 * catalog) into a clean ThinkingLevelMap. Keeps only known levels whose
 * value is a string or null. Returns undefined when nothing valid remains.
 */
export function sanitizeThinkingLevelMap(value: unknown): ThinkingLevelMap | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const out: ThinkingLevelMap = {};
  for (const level of THINKING_LEVELS) {
    const raw = (value as Record<string, unknown>)[level];
    if (raw === null || typeof raw === "string") out[level] = raw;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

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
  const def: ModelDef = {
    id: live.id,
    name: live.name ?? live.id,
    reasoning: override?.reasoning ?? false,
    input: override?.input ?? ["text"],
    cost: ZERO_COST,
    contextWindow: override?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens: override?.maxTokens ?? DEFAULT_MAX_TOKENS,
  };
  const map = sanitizeThinkingLevelMap(override?.thinkingLevelMap);
  if (map) def.thinkingLevelMap = map;
  return def;
}

/**
 * Re-apply a registry override on top of a restored (or fetched) def.
 * The registry is the source of truth for per-model metadata; the
 * persisted store is a cache that can lag behind registry edits, so
 * restore must not trust stored metadata over the current override.
 */
function applyOverride(def: ModelDef, override?: ModelOverride): ModelDef {
  if (!override) return def;
  const out = { ...def };
  if (override.contextWindow !== undefined) out.contextWindow = override.contextWindow;
  if (override.maxTokens !== undefined) out.maxTokens = override.maxTokens;
  if (override.reasoning !== undefined) out.reasoning = override.reasoning;
  if (override.input !== undefined) out.input = override.input;
  const map = sanitizeThinkingLevelMap(override.thinkingLevelMap);
  if (map) out.thinkingLevelMap = map;
  return out;
}

/** Restore a stored entry back into a full ModelDef, applying defaults. */
function fromStoredModel(m: unknown): ModelDef | undefined {
  if (typeof m !== "object" || m === null) return undefined;
  const o = m as Record<string, unknown>;
  if (typeof o.id !== "string" || o.id.length === 0) return undefined;
  const def: ModelDef = {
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
  const map = sanitizeThinkingLevelMap(o.thinkingLevelMap);
  if (map) def.thinkingLevelMap = map;
  return def;
}

export interface MakeRefreshModelsOptions {
  baseUrl: string;
  /** Read the current key from auth on each refresh (it may change). */
  getKey: () => string | undefined;
  /** Optional per-id metadata overrides from the registry entry. */
  overrides?: Record<string, ModelOverride>;
  /**
   * Live registry read per refresh (preferred over the static `overrides`
   * snapshot: a map persisted mid-run applies on the next refresh). The
   * read is local file access only — never network.
   */
  getOverrides?: () => Record<string, ModelOverride> | undefined;
  /** Persist an auto-detected (or server-declared) map; failures are non-fatal. */
  saveAutoMap?: (modelId: string, map: ThinkingLevelMap) => void;
  /** Persist declared context limits; failures are non-fatal. */
  saveAutoLimits?: (modelId: string, limits: { contextWindow?: number; maxTokens?: number }) => void;
}

/** Per-model detection outcome: map to apply, and whether the model is hidden (all probes 404). */
type Detected = { map?: ThinkingLevelMap; hidden: boolean };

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
    // Fresh local read of the registry each refresh (no network): a map
    // persisted mid-run (auto-detection) applies from the next refresh on.
    const overrides = options.getOverrides?.() ?? options.overrides ?? {};

    // Restore the persisted catalog (if pi handed us one) into lastGood.
    const storedModels = ctx.stored?.models;
    if (Array.isArray(storedModels)) {
      const restored = storedModels
        .map(fromStoredModel)
        .filter((m): m is ModelDef => m !== undefined)
        .map((m) => applyOverride(m, overrides[m.id]));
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

    // Effort-level detection + context-limit enrichment for models without
    // pinned (explicit) values. Any abort mid-detection = "no evidence":
    // return lastGood unchanged, save nothing (the never-throws contract
    // holds).
    const detected = new Map<string, Detected>();
    const needingDetection = live.filter(
      (m) => overrides[m.id]?.thinkingLevelMap === undefined,
    );
    // A limit field is "open" unless the user pinned it explicitly (no auto
    // marker): open fields take a fresh server declaration each refresh.
    const pinned = (value: number | undefined, auto: boolean | undefined) =>
      value !== undefined && auto !== true;
    const needsLimits = live.some((m) => {
      const o = overrides[m.id];
      return !(pinned(o?.contextWindow, o?.contextWindowAuto) &&
               pinned(o?.maxTokens, o?.maxTokensAuto));
    });
    let declared: Map<string, DeclaredModelInfo> | null = null;
    if (needingDetection.length > 0 || needsLimits) {
      declared = await fetchDeclaredModelInfo(options.baseUrl, key, ctx.signal);
      const toProbe: string[] = [];
      for (const m of needingDetection) {
        const levels = declared?.get(m.id)?.levels;
        if (levels !== undefined) {
          const map = buildThinkingLevelMap(levels);
          detected.set(m.id, { map, hidden: false });
          saveAutoMap(options, m.id, map);
        } else {
          toProbe.push(m.id);
        }
      }
      if (ctx.signal.aborted) return lastGood;
      for (const id of toProbe) {
        const probe = await probeEffortLevels(options.baseUrl, key, id, ctx.signal);
        if (ctx.signal.aborted) return lastGood;
        const map = probe.supported.length > 0 ? buildThinkingLevelMap(probe.supported) : undefined;
        detected.set(id, { map, hidden: !probe.chat });
        saveAutoMap(options, id, map);
      }
    }

    lastGood = live
      .filter((m) => !(detected.get(m.id)?.hidden ?? false))
      .map((m) => {
        const o = overrides[m.id];
        const def = toModelDef(m, o);
        const map = def.thinkingLevelMap ?? detected.get(m.id)?.map;
        if (map) {
          def.thinkingLevelMap = map;
          // An explicit user reasoning flag (override) always wins.
          if (overrides[m.id]?.reasoning === undefined) def.reasoning = true;
        }
        // Context limits: explicit (marker-less) override > fresh server
        // declaration > auto-persisted value (already applied by toModelDef)
        // > default.
        const ctxOpen = !pinned(o?.contextWindow, o?.contextWindowAuto);
        const maxOpen = !pinned(o?.maxTokens, o?.maxTokensAuto);
        const decl = declared?.get(m.id);
        if (ctxOpen && decl?.maxInputTokens !== undefined) def.contextWindow = decl.maxInputTokens;
        if (maxOpen && decl?.maxOutputTokens !== undefined) def.maxTokens = decl.maxOutputTokens;
        const toSave: { contextWindow?: number; maxTokens?: number } = {};
        if (ctxOpen && decl?.maxInputTokens !== undefined) toSave.contextWindow = decl.maxInputTokens;
        if (maxOpen && decl?.maxOutputTokens !== undefined) toSave.maxTokens = decl.maxOutputTokens;
        if (Object.keys(toSave).length > 0 && options.saveAutoLimits) {
          try {
            options.saveAutoLimits(m.id, toSave);
          } catch {
            // persistence hiccup — the in-memory value still applies
          }
        }
        return def;
      });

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

/** Persist a detected map; failures are non-fatal (detection still applies). */
function saveAutoMap(
  options: MakeRefreshModelsOptions,
  modelId: string,
  map: ThinkingLevelMap | undefined,
): void {
  if (!options.saveAutoMap || map === undefined) return;
  try {
    options.saveAutoMap(modelId, map);
  } catch {
    // persistence hiccup — the in-memory map still applies this run
  }
}
