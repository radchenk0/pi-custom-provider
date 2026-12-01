import { test } from "node:test";
import assert from "node:assert/strict";
import { startMockOpenAI } from "./helpers/mock-server.ts";
import { fetchModels, makeRefreshModels } from "../src/discovery.ts";

const MODELS = [
  { id: "model-a" },
  { id: "model-b", name: "Model B" },
];

test("fetchModels returns ids from GET /v1/models", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const models = await fetchModels(srv.url, "test-key", AbortSignal.timeout(5000));
    assert.deepEqual(
      models.map((m) => m.id),
      ["model-a", "model-b"],
    );
  } finally {
    await srv.stop();
  }
});

test("fetchModels throws with status on 401, key not in message", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    await assert.rejects(
      fetchModels(srv.url, "test-wrong", AbortSignal.timeout(5000)),
      (e: Error) => {
        assert.match(e.message, /401/);
        assert.doesNotMatch(e.message, /test-wrong/);
        return true;
      },
    );
  } finally {
    await srv.stop();
  }
});

test("makeRefreshModels maps live models with defaults", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    const models = await refresh({ signal: AbortSignal.timeout(5000) });
    assert.equal(models.length, 2);
    assert.deepEqual(models[0], {
      id: "model-a",
      name: "model-a",
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 8192,
    });
    assert.equal(models[1].name, "Model B");
  } finally {
    await srv.stop();
  }
});

test("makeRefreshModels applies per-id overrides", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const refresh = makeRefreshModels({
      baseUrl: srv.url,
      getKey: () => "test-key",
      overrides: {
        "model-a": { contextWindow: 32000, maxTokens: 4096, reasoning: true, input: ["text", "image"] },
      },
    });
    const models = await refresh({ signal: AbortSignal.timeout(5000) });
    assert.deepEqual(models[0], {
      id: "model-a",
      name: "model-a",
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 32000,
      maxTokens: 4096,
    });
    assert.equal(models[1].contextWindow, 128000);
  } finally {
    await srv.stop();
  }
});

test("endpoint dies mid-life: next refresh returns the previous list (no throw)", async () => {
  const srv = await startMockOpenAI(MODELS);
  const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
  let stopped = false;
  const stopOnce = async () => {
    if (!stopped) {
      stopped = true;
      await srv.stop();
    }
  };
  try {
    const first = await refresh({ signal: AbortSignal.timeout(5000) });
    assert.equal(first.length, 2);
    await stopOnce();
    const second = await refresh({ signal: AbortSignal.timeout(5000) });
    assert.deepEqual(second, first);
  } finally {
    await stopOnce();
  }
});

test("endpoint never succeeded: refresh returns []", async () => {
  const srv = await startMockOpenAI(MODELS);
  const url = srv.url;
  await srv.stop();
  const refresh = makeRefreshModels({ baseUrl: url, getKey: () => "test-key" });
  const models = await refresh({ signal: AbortSignal.timeout(5000) });
  assert.deepEqual(models, []);
});

test("refresh reflects catalog changes on the server", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    await refresh({ signal: AbortSignal.timeout(5000) });
    srv.setModels([{ id: "model-c" }]);
    const models = await refresh({ signal: AbortSignal.timeout(5000) });
    assert.deepEqual(models.map((m) => m.id), ["model-c"]);
  } finally {
    await srv.stop();
  }
});

test("missing key: refresh fails over to last-good/[] without throwing", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    let key = "test-key";
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => key });
    const first = await refresh({ signal: AbortSignal.timeout(5000) });
    assert.equal(first.length, 2);
    key = ""; // no key -> request unauthenticated -> 401
    const second = await refresh({ signal: AbortSignal.timeout(5000) });
    assert.equal(second.length, 2);
  } finally {
    await srv.stop();
  }
});

test("abort signal cancels an in-flight refresh", async () => {
  // Slow server: respond only after the abort fires.
  const { createServer } = await import("node:http");
  const server = createServer((req, res) => {
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: MODELS }));
    }, 500);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  try {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    await assert.rejects(
      fetchModels(`http://127.0.0.1:${port}/v1`, "test-key", controller.signal),
      /abort/i,
    );
  } finally {
    server.close();
  }
});

// --- persisted catalog (llama.cpp pattern) ---

const defineStoredCatalog = (models: unknown[]) => ({ models, checkedAt: 123 });

test("allowNetwork:false + stored catalog: restored instantly, no fetch", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const stored = defineStoredCatalog([
      {
        id: "model-a",
        name: "model-a",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
      {
        id: "model-b",
        name: "Model B",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
    ]);
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    const models = await refresh({
      signal: AbortSignal.timeout(5000),
      allowNetwork: false,
      stored,
    });
    assert.deepEqual(models.map((m) => m.id), ["model-a", "model-b"]);
    assert.equal(srv.requestCount, 0);
  } finally {
    await srv.stop();
  }
});

test("allowNetwork:false cold: fetches live once (catalog not yet persisted)", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    const models = await refresh({ signal: AbortSignal.timeout(5000), allowNetwork: false });
    assert.equal(models.length, 2);
    // 1x /models + 1x /model/info + 7 effort probes per model (2 models)
    assert.equal(srv.requestCount, 16);
  } finally {
    await srv.stop();
  }
});

test("allowNetwork:false warm (fetched earlier in process): no second fetch", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    await refresh({ signal: AbortSignal.timeout(5000) });
    assert.equal(srv.requestCount, 16);
    const models = await refresh({ signal: AbortSignal.timeout(5000), allowNetwork: false });
    assert.equal(models.length, 2);
    assert.equal(srv.requestCount, 16);
  } finally {
    await srv.stop();
  }
});

test("successful fetch persists the catalog via context.publish", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const published: Array<{ persist?: unknown }> = [];
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    const models = await refresh({
      signal: AbortSignal.timeout(5000),
      publish: async (pub) => {
        published.push(pub);
        return true;
      },
    });
    assert.equal(models.length, 2);
    const persist = published.flatMap((p) => (p.persist ? [p.persist] : []));
    assert.equal(persist.length, 1);
    const entry = persist[0] as { models: { id: string }[]; checkedAt: number };
    assert.deepEqual(entry.models.map((m) => m.id), ["model-a", "model-b"]);
    assert.equal(typeof entry.checkedAt, "number");
  } finally {
    await srv.stop();
  }
});

test("publish rejection does not fail the refresh", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    const models = await refresh({
      signal: AbortSignal.timeout(5000),
      publish: async () => {
        throw new Error("store full");
      },
    });
    assert.equal(models.length, 2);
  } finally {
    await srv.stop();
  }
});

test("stored catalog entries are validated and defaulted", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const stored = defineStoredCatalog([
      { id: "model-a" }, // partial: defaults applied
      { name: "no id" }, // invalid: dropped
      "junk", // invalid: dropped
    ]);
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    const models = await refresh({
      signal: AbortSignal.timeout(5000),
      allowNetwork: false,
      stored,
    });
    assert.deepEqual(models, [
      {
        id: "model-a",
        name: "model-a",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
    ]);
    assert.equal(srv.requestCount, 0);
  } finally {
    await srv.stop();
  }
});

test("legacy ctx without allowNetwork still fetches live", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    const models = await refresh({ signal: AbortSignal.timeout(5000) });
    assert.equal(models.length, 2);
    // 1x /models + 1x /model/info + 7 effort probes per model (2 models)
    assert.equal(srv.requestCount, 16);
  } finally {
    await srv.stop();
  }
});

test("makeRefreshModels applies a thinkingLevelMap override", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const refresh = makeRefreshModels({
      baseUrl: srv.url,
      getKey: () => "test-key",
      overrides: {
        "model-a": {
          reasoning: true,
          thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: null, xhigh: "xhigh", max: null },
        },
      },
    });
    const models = await refresh({ signal: AbortSignal.timeout(5000) });
    assert.deepEqual(models[0].thinkingLevelMap, {
      off: null, minimal: null, low: "low", medium: "medium", high: null, xhigh: "xhigh", max: null,
    });
    assert.equal(models[1].thinkingLevelMap, undefined);
  } finally {
    await srv.stop();
  }
});

test("makeRefreshModels sanitizes a malformed thinkingLevelMap override", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const refresh = makeRefreshModels({
      baseUrl: srv.url,
      getKey: () => "test-key",
      overrides: {
        "model-a": {
          // user-edited registry: bogus key, non string|null value, one valid entry
          thinkingLevelMap: { bogus: "x", low: 42, medium: "medium" },
        },
      },
    });
    const models = await refresh({ signal: AbortSignal.timeout(5000) });
    assert.deepEqual(models[0].thinkingLevelMap, { medium: "medium" });
  } finally {
    await srv.stop();
  }
});

test("stored catalog restores thinkingLevelMap", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const stored = defineStoredCatalog([
      {
        id: "model-a",
        name: "model-a",
        reasoning: true,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
        thinkingLevelMap: { low: "low", xhigh: "xhigh" },
      },
    ]);
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    const models = await refresh({ signal: AbortSignal.timeout(5000), allowNetwork: false, stored });
    assert.equal(models.length, 1);
    assert.deepEqual(models[0].thinkingLevelMap, { low: "low", xhigh: "xhigh" });
    assert.equal(srv.requestCount, 0);
  } finally {
    await srv.stop();
  }
});

test("stored catalog drops a malformed thinkingLevelMap", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    const stored = defineStoredCatalog([
      {
        id: "model-a",
        name: "model-a",
        reasoning: true,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
        thinkingLevelMap: "nonsense",
      },
    ]);
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    const models = await refresh({ signal: AbortSignal.timeout(5000), allowNetwork: false, stored });
    assert.equal(models.length, 1);
    assert.equal(models[0].thinkingLevelMap, undefined);
  } finally {
    await srv.stop();
  }
});

test("stored restore re-applies current registry overrides (store lags registry)", async () => {
  const srv = await startMockOpenAI(MODELS);
  try {
    // Stored catalog persisted BEFORE the registry gained a thinkingLevelMap.
    const stored = defineStoredCatalog([
      {
        id: "model-a",
        name: "model-a",
        reasoning: true,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
    ]);
    const refresh = makeRefreshModels({
      baseUrl: srv.url,
      getKey: () => "test-key",
      overrides: {
        "model-a": { reasoning: true, thinkingLevelMap: { low: "low", xhigh: "xhigh" } },
      },
    });
    const models = await refresh({ signal: AbortSignal.timeout(5000), allowNetwork: false, stored });
    assert.equal(models.length, 1);
    // The fresh registry override must win over the stale stored catalog.
    assert.deepEqual(models[0].thinkingLevelMap, { low: "low", xhigh: "xhigh" });
    assert.equal(srv.requestCount, 0);
  } finally {
    await srv.stop();
  }
});
