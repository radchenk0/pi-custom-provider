import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agentDir = mkdtempSync(join(tmpdir(), "pi-cp-login-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const { makeLoginFlow } = await import("../src/login.ts");
const { inMemoryAuthStore } = await import("../src/auth-store.ts");
const { readRegistry, writeRegistry } = await import("../src/registry.ts");
const { startMockOpenAI } = await import("./helpers/mock-server.ts");
import type { ProviderEntry } from "../src/registry.ts";
import type { OAuthLoginCallbacksLite } from "../src/login.ts";

function scriptedCallbacks(answers: string[]): OAuthLoginCallbacksLite {
  const prompts: string[] = [];
  return {
    onPrompt: async ({ message }) => {
      prompts.push(message);
      const next = answers.shift();
      if (next === undefined) throw new Error(`unexpected extra prompt: ${message}`);
      return next;
    },
    onAuth: () => {},
    // expose prompts for assertions
    ...( { getPrompts: () => prompts } as never ),
  };
}
type TestCallbacks = OAuthLoginCallbacksLite & { getPrompts(): string[] };

test("happy path: url → name → key → addProvider once with normalized entry", async () => {
  const srv = await startMockOpenAI([{ id: "m1" }]);
  try {
    const added: Array<{ entry: ProviderEntry; key: string }> = [];
    const flow = makeLoginFlow({
      store: inMemoryAuthStore(),
      addProvider: (entry, key) => added.push({ entry, key }),
    });
    const cred = await flow(scriptedCallbacks([srv.url, "local", "test-key"]) as TestCallbacks);
    assert.equal(added.length, 1);
    assert.equal(added[0].entry.name, "local");
    assert.equal(added[0].entry.baseUrl, srv.url);
    assert.equal(added[0].key, "test-key");
    assert.deepEqual(cred, {
      refresh: "pi-custom-provider",
      access: "entry",
      expires: Number.MAX_SAFE_INTEGER,
    });
  } finally {
    await srv.stop();
  }
});

test("root URL without /v1: confirmation asked; yes continues with normalized url", async () => {
  const srv = await startMockOpenAI([{ id: "m1" }]);
  try {
    const root = srv.url.replace(/\/v1$/, "");
    const added: ProviderEntry[] = [];
    const flow = makeLoginFlow({
      store: inMemoryAuthStore(),
      addProvider: (entry) => added.push(entry),
    });
    const cb = scriptedCallbacks([root, "yes", "local", "test-key"]) as TestCallbacks;
    await flow(cb);
    assert.equal(added.length, 1);
    assert.equal(added[0].baseUrl, srv.url);
    assert.match(cb.getPrompts()[1], /normalized to/i);
    assert.match(cb.getPrompts()[1], new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  } finally {
    await srv.stop();
  }
});

test("root URL without /v1: user answers no → aborted, nothing added", async () => {
  const srv = await startMockOpenAI([{ id: "m1" }]);
  try {
    const root = srv.url.replace(/\/v1$/, "");
    const added: ProviderEntry[] = [];
    const flow = makeLoginFlow({
      store: inMemoryAuthStore(),
      addProvider: (entry) => added.push(entry),
    });
    await assert.rejects(flow(scriptedCallbacks([root, "no"]) as TestCallbacks), /cancel/i);
    assert.equal(added.length, 0);
  } finally {
    await srv.stop();
  }
});

test("bad key: endpoint check fails, nothing persisted", async () => {
  const srv = await startMockOpenAI([{ id: "m1" }]);
  try {
    const added: ProviderEntry[] = [];
    const flow = makeLoginFlow({
      store: inMemoryAuthStore(),
      addProvider: (entry) => added.push(entry),
    });
    await assert.rejects(
      flow(scriptedCallbacks([srv.url, "local", "test-wrong"]) as TestCallbacks),
      (e: Error) => {
        assert.match(e.message, /endpoint check failed/i);
        assert.doesNotMatch(e.message, /test-wrong/);
        return true;
      },
    );
    assert.equal(added.length, 0);
    assert.deepEqual(readRegistry(), {});
  } finally {
    await srv.stop();
  }
});

test("name collision: second server gets re-prompt with <name>-2 suggestion", async () => {
  const srv = await startMockOpenAI([{ id: "m1" }]);
  try {
    // Simulate Task 5's addProvider side effect: persist the registry entry.
    const flow = makeLoginFlow({
      store: inMemoryAuthStore(),
      addProvider: (entry, key) => {
        void key;
        writeRegistry({ ...readRegistry(), [entry.name]: entry });
      },
    });
    await flow(scriptedCallbacks([srv.url, "local", "test-key"]) as TestCallbacks);
    assert.deepEqual(Object.keys(readRegistry()), ["local"]);

    const cb = scriptedCallbacks([srv.url, "local", "local-2", "test-key"]) as TestCallbacks;
    await flow(cb);
    const keys = Object.keys(readRegistry());
    assert.deepEqual(keys, ["local", "local-2"]);
    const collisionPrompt = cb.getPrompts().find((p) => /local-2/.test(p));
    assert.ok(collisionPrompt, "expected a prompt suggesting local-2");
  } finally {
    await srv.stop();
  }
});

test("invalid slug name: re-prompted, not a crash", async () => {
  const srv = await startMockOpenAI([{ id: "m1" }]);
  try {
    const added: ProviderEntry[] = [];
    const flow = makeLoginFlow({
      store: inMemoryAuthStore(),
      addProvider: (entry, key) => added.push(entry),
    });
    const cb = scriptedCallbacks([srv.url, "My Server", "my-server", "test-key"]) as TestCallbacks;
    await flow(cb);
    assert.equal(added.length, 1);
    assert.equal(added[0].name, "my-server");
    assert.ok(cb.getPrompts().some((p) => /lowercase/i.test(p)));
  } finally {
    await srv.stop();
  }
});

test("built-in provider names are rejected", async () => {
  const srv = await startMockOpenAI([{ id: "m1" }]);
  try {
    const added: ProviderEntry[] = [];
    const flow = makeLoginFlow({
      store: inMemoryAuthStore(),
      addProvider: (entry) => added.push(entry),
    });
    const cb = scriptedCallbacks([srv.url, "openai", "myserver", "test-key"]) as TestCallbacks;
    await flow(cb);
    assert.equal(added[0].name, "myserver");
    assert.ok(cb.getPrompts().some((p) => /reserved|built-in|in use/i.test(p)));
  } finally {
    await srv.stop();
  }
});
