import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agentDir = mkdtempSync(join(tmpdir(), "pi-cp-index-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const { createExtension } = await import("../src/index.ts");
const { inMemoryAuthStore } = await import("../src/auth-store.ts");
const { writeRegistry, registryPath } = await import("../src/registry.ts");
const { startMockOpenAI } = await import("./helpers/mock-server.ts");

interface MockPi {
  providers: Record<string, any>;
  commands: Record<string, any>;
  events: Record<string, ((e: unknown, ctx: unknown) => void)[]>;
  unregistered: string[];
  api: any;
}

function mockPi(): MockPi {
  const providers: Record<string, any> = {};
  const commands: Record<string, any> = {};
  const events: MockPi["events"] = {};
  const unregistered: string[] = [];
  return {
    providers,
    commands,
    events,
    unregistered,
    api: {
      registerProvider: (id: string, config: any) => {
        providers[id] = config;
      },
      unregisterProvider: (id: string) => {
        unregistered.push(id);
        delete providers[id];
      },
      registerCommand: (name: string, opts: any) => {
        commands[name] = opts;
      },
      on: (event: string, handler: any) => {
        (events[event] ??= []).push(handler);
      },
    },
  };
}

test("empty registry: only the entry provider is registered", () => {
  writeRegistry({});
  const pi = mockPi();
  createExtension({ authStore: inMemoryAuthStore() })(pi.api);
  assert.deepEqual(Object.keys(pi.providers), ["pi-custom-provider"]);
  const entry = pi.providers["pi-custom-provider"];
  assert.ok(entry.oauth, "entry provider must expose an oauth block");
  assert.equal(typeof entry.oauth.login, "function");
  assert.ok(pi.commands["pi-custom-provider"], "command is registered");
});

test("seeded registry: provider registered with openai-completions + working refreshModels", async () => {
  const srv = await startMockOpenAI([{ id: "m1" }, { id: "m2", name: "M Two" }]);
  try {
    const store = inMemoryAuthStore();
    await store.storeKey("local", "test-key");
    writeRegistry({ local: { name: "local", baseUrl: srv.url } });

    const pi = mockPi();
    createExtension({ authStore: store })(pi.api);
    assert.deepEqual(Object.keys(pi.providers).sort(), ["local", "pi-custom-provider"]);
    const cfg = pi.providers["local"];
    assert.equal(cfg.api, "openai-completions");
    assert.equal(cfg.baseUrl, srv.url);
    assert.equal(typeof cfg.refreshModels, "function");
    const models = await cfg.refreshModels({ signal: AbortSignal.timeout(5000) });
    assert.deepEqual(
      models.map((m: { id: string; name: string }) => m.name),
      ["m1", "M Two"],
    );
  } finally {
    await srv.stop();
  }
});

test("seeded registry without stored key: registered, refreshModels resolves [] (no throw)", async () => {
  const srv = await startMockOpenAI([{ id: "m1" }]);
  try {
    writeRegistry({ local: { name: "local", baseUrl: srv.url } });
    const pi = mockPi();
    createExtension({ authStore: inMemoryAuthStore() })(pi.api);
    const models = await pi.providers["local"].refreshModels({
      signal: AbortSignal.timeout(5000),
    });
    assert.deepEqual(models, []);
  } finally {
    await srv.stop();
  }
});

test("corrupt registry: factory does not throw, entry registered, file untouched", async () => {
  writeFileSync(registryPath(), "{ corrupt !!", "utf8");
  const { readFileSync } = await import("node:fs");
  const bytesBefore = readFileSync(registryPath(), "utf8");

  const pi = mockPi();
  assert.doesNotThrow(() => createExtension({ authStore: inMemoryAuthStore() })(pi.api));
  assert.ok(pi.providers["pi-custom-provider"]);
  assert.equal(Object.keys(pi.providers).length, 1);
  assert.equal(readFileSync(registryPath(), "utf8"), bytesBefore);

  // The once-notification fires on session_start.
  const handlers = pi.events["session_start"] ?? [];
  const notes: string[] = [];
  for (const h of handlers) await h({}, { ui: { notify: (m: string) => notes.push(m) } });
  assert.ok(
    notes.some((n) => /corrupt/i.test(n)),
    `expected a corrupt-registry notification, got: ${JSON.stringify(notes)}`,
  );
});

test("auth store unavailable (null): providers still register", async () => {
  const srv = await startMockOpenAI([{ id: "m1" }]);
  try {
    writeRegistry({ local: { name: "local", baseUrl: srv.url } });
    const pi = mockPi();
    createExtension({ authStore: null })(pi.api);
    assert.ok(pi.providers["local"]);
    assert.ok(pi.providers["pi-custom-provider"]);
  } finally {
    await srv.stop();
  }
});

test("login flow with a corrupt registry: addProvider treats it as empty, no throw, fresh manifest written", async () => {
  const srv = await startMockOpenAI([{ id: "m1" }]);
  try {
    writeFileSync(registryPath(), "{ corrupt !!", "utf8");
    const store = inMemoryAuthStore();
    const pi = mockPi();
    createExtension({ authStore: store })(pi.api);

    const login = pi.providers["pi-custom-provider"].oauth.login;
    await assert.doesNotReject(async () =>
      login({
        onPrompt: async ({ message }: { message: string }) => {
          if (/URL/i.test(message)) return srv.url;
          if (/name/i.test(message)) return "freshserver";
          return "test-key";
        },
        onAuth: () => {},
      }),
    );
    // key stored, corrupt file replaced by a valid manifest with only the new entry,
    // provider live
    assert.equal(await store.readKey("freshserver"), "test-key");
    const { readRegistry } = await import("../src/registry.ts");
    assert.deepEqual(Object.keys(readRegistry()), ["freshserver"]);
    assert.ok(pi.providers["freshserver"]);
  } finally {
    await srv.stop();
  }
});

test("login flow wired to the entry: addProvider persists key + registry and registers live", async () => {
  const srv = await startMockOpenAI([{ id: "m1" }]);
  try {
    writeRegistry({});
    const store = inMemoryAuthStore();
    const pi = mockPi();
    createExtension({ authStore: store })(pi.api);

    const login = pi.providers["pi-custom-provider"].oauth.login;
    const cred = await login({
      onPrompt: async ({ message }: { message: string }) => {
        if (/URL/i.test(message)) return srv.url;
        if (/name/i.test(message)) return "myserver";
        return "test-key";
      },
      onAuth: () => {},
    });
    assert.equal(cred.refresh, "pi-custom-provider");
    // key stored, registry written, provider live
    assert.equal(await store.readKey("myserver"), "test-key");
    const { readRegistry } = await import("../src/registry.ts");
    assert.ok(readRegistry()["myserver"]);
    assert.ok(pi.providers["myserver"]);
    assert.equal(pi.providers["myserver"].api, "openai-completions");
  } finally {
    await srv.stop();
  }
});

test("refresh wires saveAutoMap: detected map lands in the registry, no re-detection", async () => {
  const QWEN = ["none", "low", "medium", "xhigh"];
  const srv = await startMockOpenAI([{ id: "m1" }], {
    onChat: (body) => ({ status: QWEN.includes(body.reasoning_effort ?? "") ? 200 : 400 }),
  });
  try {
    const store = inMemoryAuthStore();
    await store.storeKey("local", "test-key");
    writeRegistry({ local: { name: "local", baseUrl: srv.url } });

    const pi = mockPi();
    createExtension({ authStore: store })(pi.api);
    const cfg = pi.providers["local"];
    const models = await cfg.refreshModels({ signal: AbortSignal.timeout(10000) });
    assert.equal(models.length, 1);
    assert.equal(models[0].reasoning, true);
    assert.deepEqual(models[0].thinkingLevelMap, {
      off: "none", minimal: null, low: "low", medium: "medium", high: null, xhigh: "xhigh", max: null,
    });

    const { readRegistry } = await import("../src/registry.ts");
    const entry = readRegistry()["local"];
    assert.equal(entry.models?.m1?.thinkingLevelMapAuto, true);
    assert.equal(entry.models?.m1?.reasoning, true);
    assert.deepEqual(entry.models?.m1?.thinkingLevelMap?.high, null);

    // Second refresh: the persisted map is re-read from the registry — no new probes.
    const callsAfterFirst = srv.chatCalls.length;
    const again = await cfg.refreshModels({ signal: AbortSignal.timeout(10000) });
    assert.equal(again.length, 1);
    assert.equal(again[0].thinkingLevelMap?.xhigh, "xhigh");
    assert.equal(srv.chatCalls.length, callsAfterFirst);
  } finally {
    await srv.stop();
  }
});

test("seeded registry: declared context limits persist into the registry with auto markers", async () => {
  const srv = await startMockOpenAI([{ id: "m1" }], {
    modelInfo: [
      { model_name: "m1", max_input_tokens: 991808, max_output_tokens: 262144 },
    ],
  });
  try {
    const store = inMemoryAuthStore();
    await store.storeKey("local", "test-key");
    writeRegistry({ local: { name: "local", baseUrl: srv.url } });

    const pi = mockPi();
    createExtension({ authStore: store })(pi.api);
    const cfg = pi.providers["local"];
    const models = await cfg.refreshModels({ signal: AbortSignal.timeout(10000) });
    assert.equal(models[0].contextWindow, 991808);
    assert.equal(models[0].maxTokens, 262144);

    const { readRegistry } = await import("../src/registry.ts");
    const m1 = readRegistry()["local"].models?.m1;
    assert.equal(m1?.contextWindow, 991808);
    assert.equal(m1?.contextWindowAuto, true);
    assert.equal(m1?.maxTokens, 262144);
    assert.equal(m1?.maxTokensAuto, true);
  } finally {
    await srv.stop();
  }
});
