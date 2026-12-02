import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { startMockOpenAI } from "./helpers/mock-server.ts";
import { makeRefreshModels } from "../src/discovery.ts";

interface SavedLimits {
  modelId: string;
  limits: { contextWindow?: number; maxTokens?: number };
}

test("limits: declaration applied + saved via saveAutoLimits", async () => {
  const srv = await startMockOpenAI([{ id: "m" }], {
    modelInfo: [
      { model_name: "m", max_input_tokens: 991808, max_output_tokens: 262144 },
    ],
  });
  const saved: SavedLimits[] = [];
  try {
    const refresh = makeRefreshModels({
      baseUrl: srv.url,
      getKey: () => "test-key",
      saveAutoLimits: (modelId, limits) => saved.push({ modelId, limits }),
    });
    const models = await refresh({ signal: AbortSignal.timeout(10000) });
    assert.equal(models[0].contextWindow, 991808);
    assert.equal(models[0].maxTokens, 262144);
    assert.deepEqual(saved, [
      { modelId: "m", limits: { contextWindow: 991808, maxTokens: 262144 } },
    ]);
  } finally {
    await srv.stop();
  }
});

test("limits: explicit override wins, field not saved (spec: explicit always wins)", async () => {
  const srv = await startMockOpenAI([{ id: "m" }], {
    modelInfo: [
      { model_name: "m", max_input_tokens: 991808, max_output_tokens: 262144 },
    ],
  });
  const saved: SavedLimits[] = [];
  try {
    const refresh = makeRefreshModels({
      baseUrl: srv.url,
      getKey: () => "test-key",
      getOverrides: () => ({ m: { contextWindow: 123 } }),
      saveAutoLimits: (modelId, limits) => saved.push({ modelId, limits }),
    });
    const models = await refresh({ signal: AbortSignal.timeout(10000) });
    assert.equal(models[0].contextWindow, 123);
    assert.equal(models[0].maxTokens, 262144); // the other field still enriched
    assert.deepEqual(saved, [
      { modelId: "m", limits: { maxTokens: 262144 } },
    ]);
  } finally {
    await srv.stop();
  }
});

test("limits: fresh declaration re-pins over auto-persisted value (review focus 4)", async () => {
  const srv = await startMockOpenAI([{ id: "m" }], {
    modelInfo: [
      { model_name: "m", max_input_tokens: 1048576, max_output_tokens: 131072 },
    ],
  });
  const saved: SavedLimits[] = [];
  try {
    const refresh = makeRefreshModels({
      baseUrl: srv.url,
      getKey: () => "test-key",
      getOverrides: () => ({
        m: { contextWindow: 524288, contextWindowAuto: true },
      }),
      saveAutoLimits: (modelId, limits) => saved.push({ modelId, limits }),
    });
    const models = await refresh({ signal: AbortSignal.timeout(10000) });
    assert.equal(models[0].contextWindow, 1048576);
    assert.equal(models[0].maxTokens, 131072);
    assert.deepEqual(saved, [
      { modelId: "m", limits: { contextWindow: 1048576, maxTokens: 131072 } },
    ]);
  } finally {
    await srv.stop();
  }
});

test("limits: no declaration → defaults", async () => {
  const srv = await startMockOpenAI([{ id: "m" }]);
  try {
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    const models = await refresh({ signal: AbortSignal.timeout(10000) });
    assert.equal(models[0].contextWindow, 128000);
    assert.equal(models[0].maxTokens, 8192);
  } finally {
    await srv.stop();
  }
});

test("limits: no declaration → auto-persisted value kept", async () => {
  const srv = await startMockOpenAI([{ id: "m" }]);
  try {
    const refresh = makeRefreshModels({
      baseUrl: srv.url,
      getKey: () => "test-key",
      getOverrides: () => ({ m: { contextWindow: 524288, contextWindowAuto: true } }),
    });
    const models = await refresh({ signal: AbortSignal.timeout(10000) });
    assert.equal(models[0].contextWindow, 524288);
  } finally {
    await srv.stop();
  }
});

test("limits: model absent from /model/info data, sibling enriched (review focus 2)", async () => {
  const srv = await startMockOpenAI([{ id: "a" }, { id: "b" }], {
    modelInfo: [
      { model_name: "b", max_input_tokens: 991808, max_output_tokens: 262144 },
    ],
  });
  try {
    const refresh = makeRefreshModels({ baseUrl: srv.url, getKey: () => "test-key" });
    const models = await refresh({ signal: AbortSignal.timeout(10000) });
    const byId = Object.fromEntries(models.map((m) => [m.id, m]));
    assert.equal(byId.a.contextWindow, 128000);
    assert.equal(byId.a.maxTokens, 8192);
    assert.equal(byId.b.contextWindow, 991808);
    assert.equal(byId.b.maxTokens, 262144);
  } finally {
    await srv.stop();
  }
});

test("limits: garbage declared values ignored per field (review focus 1)", async () => {
  const srv = await startMockOpenAI([{ id: "m" }], {
    modelInfo: [
      { model_name: "m", max_input_tokens: "991808", max_output_tokens: 4096 },
    ],
  });
  const saved: SavedLimits[] = [];
  try {
    const refresh = makeRefreshModels({
      baseUrl: srv.url,
      getKey: () => "test-key",
      saveAutoLimits: (modelId, limits) => saved.push({ modelId, limits }),
    });
    const models = await refresh({ signal: AbortSignal.timeout(10000) });
    assert.equal(models[0].contextWindow, 128000);
    assert.equal(models[0].maxTokens, 4096);
    assert.deepEqual(saved, [{ modelId: "m", limits: { maxTokens: 4096 } }]);
  } finally {
    await srv.stop();
  }
});

test("limits: abort during /model/info → lastGood, no save, no throw (review focus 5)", async () => {
  // Custom server: /v1/models answers fast, /v1/model/info delays 500ms.
  let server: Server;
  const ready = new Promise<Server>((resolve) => {
    server = createServer((req, res) => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "m" }] }));
        return;
      }
      if (req.url === "/v1/model/info") {
        setTimeout(() => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              data: [{ model_name: "m", max_input_tokens: 991808 }],
            }),
          );
        }, 500);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, () => resolve(server));
  });
  const srv = await ready;
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1`;
  const saved: SavedLimits[] = [];
  try {
    const ac = new AbortController();
    const refresh = makeRefreshModels({
      baseUrl: url,
      getKey: () => "test-key",
      saveAutoLimits: (modelId, limits) => saved.push({ modelId, limits }),
    });
    const pending = refresh({ signal: ac.signal });
    await new Promise((r) => setTimeout(r, 100));
    ac.abort();
    const models = await pending; // never throws
    assert.deepEqual(models, []); // lastGood (empty cold start): nothing classified
    assert.equal(saved.length, 0);
  } finally {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  }
});
