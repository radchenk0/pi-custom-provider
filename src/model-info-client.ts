/**
 * Model-info client — reads declared model capability from an
 * OpenAI-compatible server's `GET {baseUrl}/model/info` (LiteLLM shape:
 * { data: [{ model_name, max_input_tokens, max_output_tokens,
 * model_info: { reasoning_effort_levels, ... } }] }).
 *
 * This is a best-effort, zero-GPU-traffic source: ANY failure (non-200,
 * unknown shape, network, abort) resolves to null and the caller falls
 * back (effort → probing; limits → auto-persisted value or default).
 * The API key never appears in a thrown error.
 */
import { parseDeclaredLevels, type EffortWire } from "./effort-capabilities.ts";

/** One model's declared capability (only declared fields are present). */
export interface DeclaredModelInfo {
  /** Declared reasoning-effort wire values. */
  levels?: EffortWire[];
  /** Declared context window (max_input_tokens), positive integer. */
  maxInputTokens?: number;
  /** Declared output ceiling (max_output_tokens), positive integer. */
  maxOutputTokens?: number;
}

interface ModelInfoEntry {
  model_name?: unknown;
  max_input_tokens?: unknown;
  max_output_tokens?: unknown;
  model_info?: {
    reasoning_effort_levels?: unknown;
    max_input_tokens?: unknown;
    max_output_tokens?: unknown;
  };
}

/**
 * Validate an untrusted declared token limit: a positive integer, else
 * undefined (garbage is ignored per field).
 */
function parseDeclaredLimit(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

/**
 * Fetch declared capability for every model the server declares anything
 * for. Returns `model_name → DeclaredModelInfo` (entries with nothing
 * valid declared stay absent). Returns null on any failure — the caller
 * then treats everything as undeclared.
 */
export async function fetchDeclaredModelInfo(
  baseUrl: string,
  key: string,
  signal: AbortSignal,
): Promise<Map<string, DeclaredModelInfo> | null> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/model/info`, {
      headers: { Authorization: `Bearer ${key}` },
      signal,
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  let body: { data?: unknown };
  try {
    body = (await res.json()) as { data?: unknown };
  } catch {
    return null;
  }
  if (!Array.isArray(body.data)) return null;
  const out = new Map<string, DeclaredModelInfo>();
  for (const entry of body.data as ModelInfoEntry[]) {
    if (typeof entry?.model_name !== "string") continue;
    const info: DeclaredModelInfo = {};
    const levels = parseDeclaredLevels(entry.model_info?.reasoning_effort_levels);
    if (levels !== null) info.levels = levels;
    // Top level wins; nested model_info copies are the fallback (also when
    // the top-level value is garbage).
    const maxInput =
      parseDeclaredLimit(entry.max_input_tokens) ??
      parseDeclaredLimit(entry.model_info?.max_input_tokens);
    if (maxInput !== undefined) info.maxInputTokens = maxInput;
    const maxOutput =
      parseDeclaredLimit(entry.max_output_tokens) ??
      parseDeclaredLimit(entry.model_info?.max_output_tokens);
    if (maxOutput !== undefined) info.maxOutputTokens = maxOutput;
    if (Object.keys(info).length > 0) out.set(entry.model_name, info);
  }
  return out;
}
