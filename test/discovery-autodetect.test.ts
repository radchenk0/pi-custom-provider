import { test } from "node:test";
import assert from "node:assert/strict";
import { startMockOpenAI } from "./helpers/mock-server.ts";
import { makeRefreshModels } from "../src/discovery.ts";

const QWEN_MAP = {
  off: "none",
  minimal: null,
  low: "low",
  medium: "medium",
  high: null,
  xhigh: "xhigh",
  max: null,
};

test("autodetect: declared levels win over probe (zero GPU traffic)", async () => {
  const srv = await startMockOpenAI([{ id: "qwen" }], {
    modelInfo: [
      { model_name: "qwen", model_info: { reasoning_effort_levels: ["none", "low", "medium", "xhigh"] } },
    ],
    onChat: () => ({ status: 400 }),
  });
  let saved: { modelId: string; map: unknown } | null = null;
  try {
    const refresh = makeRefreshModels({
      baseUrl: srv.url,
      getKey: () => "test-key",
      saveAutoMap: (modelId, map) => {
        saved = { modelId, map };
      },
    });
    const models = await refresh({ signal: AbortSignal.timeout(10000) });
    assert.equal(models[0].reasoning, true);
    assert.deepEqual(models[0].thinkingLevelMap, QWEN_MAP);
    assert.deepEqual(saved, { modelId: "qwen", map: QWEN_MAP });
    assert.equal(srv.chatCalls.length, 0); // declared → no probes
  } finally {
    await srv.stop();
  }
});

test("autodetect: no declaration → probe fallback, map saved once", async () => {
  const srv = await startMockOpenAI([{ id: "qwen" }], {
    onChat: (body) => ({
      status: ["none", "low", "medium", "xhigh"].includes(body.reasoning_effort ?? "") ? 200 : 400,
    }),
  });
  const saves: string[] = [];
  try {
    const refresh = makeRefreshModels({
      baseUrl: srv.url,
      getKey: () => "test-key",
      saveAutoMap: (modelId) => saves.push(modelId),
    });
    const first = await refresh({ signal: AbortSignal.timeout(10000) });
    assert.equal(first[0].reasoning, true);
    assert.deepEqual(first[0].thinkingLevelMap, QWEN_MAP);
    assert.equal(saves.length, 1);
    assert.equal(saves[0], "qwen");

    // Simulated restart: the persisted map now reaches refresh via getOverrides.
    const second = await makeRefreshModels({
      baseUrl: srv.url,
      getKey: () => "test-key",
      getOverrides: () => ({ qwen: { thinkingLevelMap: QWEN_MAP, thinkingLevelMapAuto: true } }),
    })({ signal: AbortSignal.timeout(10000) });
    assert.deepEqual(second[0].thinkingLevelMap, QWEN_MAP);
    assert.equal(srv.chatCalls.length, 7); // probed exactly once
  } finally {
    await srv.stop();
  }
});

test("autodetect: manual map in overrides wins over detection", async () => {
  const srv = await startMockOpenAI([{ id: "qwen" }], {
    onChat: (body) => ({
      status: ["none", "low", "medium", "xhigh"].includes(body.reasoning_effort ?? "") ? 200 : 400,
    }),
  });
  try {
    const manual = { ...QWEN_MAP, high: "high" as const };
    const refresh = makeRefreshModels({
      baseUrl: srv.url,
      getKey: () => "test-key",
      getOverrides: () => ({ qwen: { thinkingLevelMap: manual } }),
    });
    const models = await refresh({ signal: AbortSignal.timeout(10000) });
    assert.deepEqual(models[0].thinkingLevelMap, manual);
    assert.equal(srv.chatCalls.length, 0);
  } finally {
    await srv.stop();
  }
});

test("autodetect: all probes 404 → model hidden (non-chat)", async () => {
  const srv = await startMockOpenAI([{ id: "qwen" }, { id: "img" }], {
    onChat: (body) => ({ status: body.model === "qwen" ? 200 : 404 }),
  });
  try {
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    const models = await refresh({ signal: AbortSignal.timeout(10000) });
    assert.equal(models.length, 1);
    assert.equal(models[0].id, "qwen");
  } finally {
    await srv.stop();
  }
});

test("autodetect: blanket 400 → model kept, no map (review focus 3)", async () => {
  const srv = await startMockOpenAI([{ id: "qwen" }], {
    onChat: (body) => ({
      status: body.reasoning_effort === undefined ? 400 : 400,
    }),
  });
  try {
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    const models = await refresh({ signal: AbortSignal.timeout(10000) });
    assert.equal(models.length, 1);
    assert.equal(models[0].id, "qwen");
    assert.equal(models[0].reasoning, false); // no evidence of efforts
    assert.equal(models[0].thinkingLevelMap, undefined);
  } finally {
    await srv.stop();
  }
});

test("autodetect: abort mid-probe → no classification, no save", async () => {
  const srv = await startMockOpenAI([{ id: "qwen" }], {
    onChat: () => new Promise<{ status: number }>((resolve) =>
      setTimeout(() => resolve({ status: 200 }), 300),
    ),
  });
  let saved: string | null = null;
  try {
    const ac = new AbortController();
    const refresh = makeRefreshModels({
      baseUrl: srv.url,
      getKey: () => "test-key",
      saveAutoMap: (modelId) => {
        saved = modelId;
      },
    });
    const pending = refresh({ signal: ac.signal });
    await new Promise((r) => setTimeout(r, 50));
    ac.abort();
    const result = await pending; // never-throws architecture: resolves to lastGood
    assert.deepEqual(result, []); // nothing classified, nothing new
    await new Promise((r) => setTimeout(r, 400)); // let stragglers settle
    assert.equal(saved, null);
  } finally {
    await srv.stop();
  }
});
