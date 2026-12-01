/**
 * Effort probe — asks a model which reasoning-effort values it accepts.
 *
 * Fires all 7 wire values concurrently at POST {baseUrl}/chat/completions
 * with max_tokens: 1. Classification (no parsing of error bodies — server
 * messages are not a contract):
 * - 200 → the value is supported
 * - 404 → the model is not routable at this endpoint (non-chat evidence)
 * - any other status / thrown error → the model answered, so it is a chat
 *   model; the value is simply unsupported
 * `chat` is false ONLY when all 7 probes were 404. An aborted run produces
 * no 404 evidence, so an interrupted refresh never hides a model.
 *
 * One-time cost per previously-undetected model (a few empty prefills).
 * The API key never appears in a thrown error.
 */
import { EFFORT_WIRE_VALUES, type EffortWire } from "./effort-capabilities.ts";

const PROBE_TIMEOUT_MS = 20_000;

export interface EffortProbeResult {
  /** false only when every probe answered 404 (model not a chat model). */
  chat: boolean;
  /** Wire values that answered 200, in EFFORT_WIRE_VALUES order. */
  supported: EffortWire[];
}

async function probeOne(
  baseUrl: string,
  key: string,
  modelId: string,
  wire: EffortWire,
  signal: AbortSignal,
): Promise<"supported" | "not-found" | "chat-only"> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: modelId,
        messages: [{ role: "user", content: "effort probe" }],
        max_tokens: 1,
        reasoning_effort: wire,
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]),
    });
  } catch {
    // Abort or network failure: no evidence either way — but the model may
    // well be fine, so treat as "answered as a chat model, value unsupported".
    return "chat-only";
  }
  if (res.status === 200) return "supported";
  if (res.status === 404) return "not-found";
  return "chat-only";
}

/** Probe all 7 effort wire values of `modelId` (concurrently). */
export async function probeEffortLevels(
  baseUrl: string,
  key: string,
  modelId: string,
  signal: AbortSignal,
): Promise<EffortProbeResult> {
  const outcomes = await Promise.all(
    EFFORT_WIRE_VALUES.map((wire) =>
      probeOne(baseUrl, key, modelId, wire, signal),
    ),
  );
  const supported: EffortWire[] = [];
  let notFound = 0;
  outcomes.forEach((outcome, i) => {
    if (outcome === "supported") supported.push(EFFORT_WIRE_VALUES[i]);
    else if (outcome === "not-found") notFound++;
  });
  return { chat: notFound < EFFORT_WIRE_VALUES.length, supported };
}
