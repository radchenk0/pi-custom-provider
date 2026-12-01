import { test } from "node:test";
import assert from "node:assert/strict";
import { startMockOpenAI } from "./helpers/mock-server.ts";

const { fetchDeclaredEfforts } = await import("../src/model-info-client.ts");

test("fetchDeclaredEfforts: declared entry kept, null-declared entry absent", async () => {
  const mock = await startMockOpenAI([{ id: "a" }], {
    modelInfo: [
      { model_name: "a", model_info: { reasoning_effort_levels: ["none", "low"] } },
      { model_name: "b", model_info: { reasoning_effort_levels: null } },
    ],
  });
  try {
    const result = await fetchDeclaredEfforts(mock.url, "test-key", AbortSignal.timeout(5000));
    assert.notEqual(result, null);
    assert.deepStrictEqual(result!.get("a"), ["none", "low"]);
    assert.equal(result!.has("b"), false);
  } finally {
    await mock.stop();
  }
});

test("fetchDeclaredEfforts: 404 (non-LiteLLM server) → null (review focus 2)", async () => {
  const mock = await startMockOpenAI([{ id: "a" }]);
  try {
    const result = await fetchDeclaredEfforts(mock.url, "test-key", AbortSignal.timeout(5000));
    assert.equal(result, null);
  } finally {
    await mock.stop();
  }
});

test("fetchDeclaredEfforts: 401 (wrong key) → null", async () => {
  const mock = await startMockOpenAI([{ id: "a" }], {
    modelInfo: [{ model_name: "a", model_info: { reasoning_effort_levels: ["low"] } }],
  });
  try {
    const result = await fetchDeclaredEfforts(mock.url, "wrong-key", AbortSignal.timeout(5000));
    assert.equal(result, null);
  } finally {
    await mock.stop();
  }
});

test("fetchDeclaredEfforts: already-aborted signal → null, no request sent", async () => {
  const mock = await startMockOpenAI([{ id: "a" }], {
    modelInfo: [{ model_name: "a", model_info: { reasoning_effort_levels: ["low"] } }],
  });
  try {
    const before = mock.requestCount;
    const result = await fetchDeclaredEfforts(mock.url, "test-key", AbortSignal.abort());
    assert.equal(result, null);
    assert.equal(mock.requestCount, before);
  } finally {
    await mock.stop();
  }
});
