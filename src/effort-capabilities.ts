/**
 * Effort capabilities — pure helpers mapping pi's thinking levels onto
 * provider "reasoning effort" wire values.
 *
 * The set of accepted effort values is a property of the model checkpoint,
 * not of the serving stack. This module only converts between the two
 * vocabularies; detection of the actual set lives in model-info-client /
 * effort-probe.
 */
import type { ThinkingLevel, ThinkingLevelMap } from "./discovery.ts";

/** Provider wire values for reasoning effort, in detection order. */
export type EffortWire = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export const EFFORT_WIRE_VALUES: readonly EffortWire[] = [
  "none", "minimal", "low", "medium", "high", "xhigh", "max",
];

const PI_LEVELS: readonly ThinkingLevel[] = [
  "off", "minimal", "low", "medium", "high", "xhigh", "max",
];

/** pi level → wire value (`off` sends "none"; the rest are identity). */
export const LEVEL_TO_WIRE: Record<ThinkingLevel, EffortWire> = {
  off: "none",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

/**
 * Build a ThinkingLevelMap from a supported set of wire values: every pi
 * level maps to its wire value when supported, else null (hidden from the
 * TUI cycle). undefined when nothing is supported (no map at all).
 */
export function buildThinkingLevelMap(supported: readonly EffortWire[]): ThinkingLevelMap | undefined {
  if (supported.length === 0) return undefined;
  const map: ThinkingLevelMap = {};
  for (const level of PI_LEVELS) {
    const wire = LEVEL_TO_WIRE[level];
    map[level] = supported.includes(wire) ? wire : null;
  }
  return map;
}

/**
 * Parse an untrusted `reasoning_effort_levels` value (from /model/info) into
 * known wire values: keeps only strings present in EFFORT_WIRE_VALUES,
 * dedupes preserving order. null when the input is not an array or nothing
 * valid survives (treated as "not declared" → probe fallback).
 */
export function parseDeclaredLevels(value: unknown): EffortWire[] | null {
  if (!Array.isArray(value)) return null;
  const out: EffortWire[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    if ((EFFORT_WIRE_VALUES as readonly string[]).includes(item) && !out.includes(item as EffortWire)) {
      out.push(item as EffortWire);
    }
  }
  return out.length > 0 ? out : null;
}
