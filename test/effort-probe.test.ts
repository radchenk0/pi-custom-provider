import { test } from "node:test";
import assert from "node:assert/strict";
import { startMockOpenAI, type ChatCall } from "./helpers/mock-server.ts";

const { probeEffortLevels } = await import("../src/effort-probe.ts");

const QWEN = ["none", "low", "medium", "xhigh"];

test("probe: 200-set and 400-set → chat, supported in wire order, 7 max_tokens:1 calls", async () => {
  const mock = await startMockOpenAI([{ id: "m" }], {
    onChat: (body) => ({ status: QWEN.includes(body.reasoning_effort ?? "") ? 200 : 400 }),
  });
  try {
    const result = await probeEffortLevels(mock.url, "test-key", "m", AbortSignal.timeout(5000));
    assert.equal(result.chat, true);
    assert.deepStrictEqual(result.supported, QWEN);
    assert.equal(mock.chatCalls.length, 7);
    for (const call of mock.chatCalls) {
      assert.equal(call.model, "m");
      assert.equal(call.max_tokens, 1);
    }
    assert.deepStrictEqual(
      mock.chatCalls.map((c) => c.reasoning_effort),
      ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
    );
  } finally {
    await mock.stop();
  }
});

test("probe: all 404 → not a chat model, nothing supported", async () => {
  const mock = await startMockOpenAI([{ id: "img" }], { onChat: () => ({ status: 404 }) });
  try {
    const result = await probeEffortLevels(mock.url, "test-key", "img", AbortSignal.timeout(5000));
    assert.equal(result.chat, false);
    assert.deepStrictEqual(result.supported, []);
  } finally {
    await mock.stop();
  }
});

test("probe: blanket 400 for a non-effort reason → chat model, nothing supported (review focus 3)", async () => {
  const mock = await startMockOpenAI([{ id: "m" }], { onChat: () => ({ status: 400 }) });
  try {
    const result = await probeEffortLevels(mock.url, "test-key", "m", AbortSignal.timeout(5000));
    assert.equal(result.chat, true);
    assert.deepStrictEqual(result.supported, []);
  } finally {
    await mock.stop();
  }
});

test("probe: already-aborted signal → no classification, zero calls (review focus 4)", async () => {
  const mock = await startMockOpenAI([{ id: "m" }]);
  try {
    const result = await probeEffortLevels(mock.url, "test-key", "m", AbortSignal.abort());
    assert.equal(result.chat, true); // vacuously "not all 404"
    assert.deepStrictEqual(result.supported, []);
    assert.equal(mock.chatCalls.length, 0);
  } finally {
    await mock.stop();
  }
});
