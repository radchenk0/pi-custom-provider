/**
 * Model-info client — reads declared reasoning-effort capability from an
 * OpenAI-compatible server's `GET {baseUrl}/model/info` (LiteLLM shape:
 * { data: [{ model_name, model_info: { reasoning_effort_levels } }] }).
 *
 * This is a best-effort, zero-GPU-traffic source: ANY failure (non-200,
 * unknown shape, network, abort) resolves to null and the caller falls
 * back to probing. The API key never appears in a thrown error.
 */
import { parseDeclaredLevels, type EffortWire } from "./effort-capabilities.ts";

interface ModelInfoEntry {
  model_name?: unknown;
  model_info?: { reasoning_effort_levels?: unknown };
}

/**
 * Fetch declared effort levels for every model the server declares them
 * for. Returns `model_name → levels` (possibly empty: "nothing declared").
 * Returns null on any failure — the caller then probes.
 */
export async function fetchDeclaredEfforts(
  baseUrl: string,
  key: string,
  signal: AbortSignal,
): Promise<Map<string, EffortWire[]> | null> {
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
  const out = new Map<string, EffortWire[]>();
  for (const entry of body.data as ModelInfoEntry[]) {
    if (typeof entry?.model_name !== "string") continue;
    const levels = parseDeclaredLevels(entry.model_info?.reasoning_effort_levels);
    if (levels !== null) out.set(entry.model_name, levels);
  }
  return out;
}
