import { test } from "node:test";
import assert from "node:assert/strict";
import { startMockOpenAI } from "./helpers/mock-server.ts";

const { fetchDeclaredModelInfo } = await import("../src/model-info-client.ts");

test("fetchDeclaredModelInfo: declared entry kept, null-declared entry absent", async () => {
  const mock = await startMockOpenAI([{ id: "a" }], {
    modelInfo: [
      { model_name: "a", model_info: { reasoning_effort_levels: ["none", "low"] } },
      { model_name: "b", model_info: { reasoning_effort_levels: null } },
    ],
  });
  try {
    const result = await fetchDeclaredModelInfo(mock.url, "test-key", AbortSignal.timeout(5000));
    assert.notEqual(result, null);
    assert.deepEqual(result!.get("a")?.levels, ["none", "low"]);
    assert.equal(result!.has("b"), false);
  } finally {
    await mock.stop();
  }
});

test("fetchDeclaredModelInfo: 404 (non-LiteLLM server) → null (review focus 2)", async () => {
  const mock = await startMockOpenAI([{ id: "a" }]);
  try {
    const result = await fetchDeclaredModelInfo(mock.url, "test-key", AbortSignal.timeout(5000));
    assert.equal(result, null);
  } finally {
    await mock.stop();
  }
});

test("fetchDeclaredModelInfo: 401 (wrong key) → null", async () => {
  const mock = await startMockOpenAI([{ id: "a" }], {
    modelInfo: [{ model_name: "a", model_info: { reasoning_effort_levels: ["low"] } }],
  });
  try {
    const result = await fetchDeclaredModelInfo(mock.url, "wrong-key", AbortSignal.timeout(5000));
    assert.equal(result, null);
  } finally {
    await mock.stop();
  }
});

test("fetchDeclaredModelInfo: already-aborted signal → null, no request sent", async () => {
  const mock = await startMockOpenAI([{ id: "a" }], {
    modelInfo: [{ model_name: "a", model_info: { reasoning_effort_levels: ["low"] } }],
  });
  try {
    const before = mock.requestCount;
    const result = await fetchDeclaredModelInfo(mock.url, "test-key", AbortSignal.abort());
    assert.equal(result, null);
    assert.equal(mock.requestCount, before);
  } finally {
    await mock.stop();
  }
});

test("limits: top-level max_input_tokens/max_output_tokens parsed", async () => {
  const mock = await startMockOpenAI([{ id: "a" }], {
    modelInfo: [{ model_name: "a", max_input_tokens: 131072, max_output_tokens: 131072 }],
  });
  try {
    const result = await fetchDeclaredModelInfo(mock.url, "test-key", AbortSignal.timeout(5000));
    assert.deepEqual(result!.get("a"), { maxInputTokens: 131072, maxOutputTokens: 131072 });
  } finally {
    await mock.stop();
  }
});

test("limits: top level wins over nested model_info copy (review focus 3)", async () => {
  const mock = await startMockOpenAI([{ id: "a" }], {
    modelInfo: [
      {
        model_name: "a",
        max_input_tokens: 1000,
        model_info: { max_input_tokens: 999999 },
      },
    ],
  });
  try {
    const result = await fetchDeclaredModelInfo(mock.url, "test-key", AbortSignal.timeout(5000));
    assert.equal(result!.get("a")!.maxInputTokens, 1000);
  } finally {
    await mock.stop();
  }
});

test("limits: nested model_info fallback when top level absent", async () => {
  const mock = await startMockOpenAI([{ id: "a" }], {
    modelInfo: [{ model_name: "a", model_info: { max_output_tokens: 4096 } }],
  });
  try {
    const result = await fetchDeclaredModelInfo(mock.url, "test-key", AbortSignal.timeout(5000));
    assert.equal(result!.get("a")!.maxOutputTokens, 4096);
  } finally {
    await mock.stop();
  }
});

test("limits: garbage ignored per field (review focus 1, 6)", async () => {
  const mock = await startMockOpenAI([{ id: "a" }, { id: "b" }], {
    modelInfo: [
      { model_name: "a", max_input_tokens: "131072", max_output_tokens: -5 },
      { model_name: "b", max_input_tokens: 131072.5, max_output_tokens: 4096 },
    ],
  });
  try {
    const result = await fetchDeclaredModelInfo(mock.url, "test-key", AbortSignal.timeout(5000));
    assert.equal(result!.has("a"), false);
    assert.deepEqual(result!.get("b"), { maxOutputTokens: 4096 });
  } finally {
    await mock.stop();
  }
});

test("combined: levels + limits on the same entry", async () => {
  const mock = await startMockOpenAI([{ id: "a" }], {
    modelInfo: [
      {
        model_name: "a",
        max_input_tokens: 262144,
        model_info: { reasoning_effort_levels: ["none", "low"] },
      },
    ],
  });
  try {
    const result = await fetchDeclaredModelInfo(mock.url, "test-key", AbortSignal.timeout(5000));
    assert.deepEqual(result!.get("a"), { levels: ["none", "low"], maxInputTokens: 262144 });
  } finally {
    await mock.stop();
  }
});
