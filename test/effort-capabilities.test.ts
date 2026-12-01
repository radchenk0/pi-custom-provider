import { test } from "node:test";
import assert from "node:assert/strict";

const {
  EFFORT_WIRE_VALUES,
  LEVEL_TO_WIRE,
  buildThinkingLevelMap,
  parseDeclaredLevels,
} = await import("../src/effort-capabilities.ts");

test("buildThinkingLevelMap([]) is undefined", () => {
  assert.equal(buildThinkingLevelMap([]), undefined);
});

test("buildThinkingLevelMap: qwen3.8 set maps exactly, unsupported levels are null", () => {
  assert.deepStrictEqual(buildThinkingLevelMap(["none", "low", "medium", "xhigh"]), {
    off: "none",
    minimal: null,
    low: "low",
    medium: "medium",
    high: null,
    xhigh: "xhigh",
    max: null,
  });
});

test("buildThinkingLevelMap: all 7 wire values → no nulls", () => {
  assert.deepStrictEqual(buildThinkingLevelMap([...EFFORT_WIRE_VALUES]), {
    off: "none",
    minimal: "minimal",
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: "max",
  });
});

test("LEVEL_TO_WIRE: off → none, the rest identity", () => {
  assert.equal(LEVEL_TO_WIRE.off, "none");
  for (const wire of ["minimal", "low", "medium", "high", "xhigh", "max"] as const) {
    assert.equal(LEVEL_TO_WIRE[wire], wire);
  }
});

test("parseDeclaredLevels drops unknown values, keeps order (review focus 1)", () => {
  assert.deepStrictEqual(parseDeclaredLevels(["auto", "low", "xhigh"]), ["low", "xhigh"]);
});

test("parseDeclaredLevels dedupes", () => {
  assert.deepStrictEqual(parseDeclaredLevels(["low", "low"]), ["low"]);
});

test("parseDeclaredLevels: all-unknown, non-array, or empty → null", () => {
  assert.equal(parseDeclaredLevels(["auto"]), null);
  assert.equal(parseDeclaredLevels(null), null);
  assert.equal(parseDeclaredLevels("low"), null);
  assert.equal(parseDeclaredLevels([]), null);
});
