import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agentDir = mkdtempSync(join(tmpdir(), "pi-cp-cmd-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const { registerCommands } = await import("../src/commands.ts");
const { inMemoryAuthStore } = await import("../src/auth-store.ts");
const { readRegistry, writeRegistry } = await import("../src/registry.ts");

function mockCtx(confirmAnswer: boolean) {
  const notes: string[] = [];
  return {
    notes,
    ctx: {
      ui: {
        notify: (message: string) => notes.push(message),
        confirm: async () => confirmAnswer,
      },
    },
  };
}

function setup() {
  const store = inMemoryAuthStore();
  const unregistered: string[] = [];
  const pi: any = {
    unregisterProvider: (name: string) => unregistered.push(name),
  };
  let handler: (args: string, ctx: unknown) => Promise<void>;
  pi.registerCommand = (_name: string, opts: any) => {
    handler = opts.handler;
  };
  registerCommands(pi, { store });
  return { store, unregistered, call: (args: string, ctx: unknown) => handler(args, ctx) };
}

test("list: shows each provider with baseUrl and key flag", async () => {
  writeRegistry({
    local: { name: "local", baseUrl: "http://a/v1" },
    other: { name: "other", baseUrl: "http://b/v1" },
  });
  const { store, call } = setup();
  await store.storeKey("local", "sk-1");
  const { ctx, notes } = mockCtx(true);
  await call("", ctx);
  assert.ok(notes.some((n) => n.includes("local") && n.includes("http://a/v1") && n.includes("key: yes")));
  assert.ok(notes.some((n) => n.includes("other") && n.includes("http://b/v1") && n.includes("key: no")));
});

test("list with no providers: helpful empty message", async () => {
  writeRegistry({});
  const { call } = setup();
  const { ctx, notes } = mockCtx(true);
  await call("", ctx);
  assert.ok(notes.some((n) => /no custom providers/i.test(n)));
});

test("remove yes: unregisters, drops registry entry, deletes key, notifies", async () => {
  writeRegistry({ local: { name: "local", baseUrl: "http://a/v1" } });
  const { store, unregistered, call } = setup();
  await store.storeKey("local", "sk-1");
  const { ctx, notes } = mockCtx(true);
  await call("remove local", ctx);
  assert.deepEqual(unregistered, ["local"]);
  assert.equal(readRegistry()["local"], undefined);
  assert.equal(await store.readKey("local"), undefined);
  assert.ok(notes.some((n) => /removed provider "local"/i.test(n)));
});

test("remove no: nothing changed", async () => {
  writeRegistry({ local: { name: "local", baseUrl: "http://a/v1" } });
  const { store, unregistered, call } = setup();
  await store.storeKey("local", "sk-1");
  const { ctx, notes } = mockCtx(false);
  await call("remove local", ctx);
  assert.deepEqual(unregistered, []);
  assert.ok(readRegistry()["local"]);
  assert.equal(await store.readKey("local"), "sk-1");
  assert.ok(notes.some((n) => /aborted/i.test(n)));
});

test("remove unknown: error notify, no side effects", async () => {
  writeRegistry({ local: { name: "local", baseUrl: "http://a/v1" } });
  const { unregistered, call } = setup();
  const { ctx, notes } = mockCtx(true);
  await call("remove ghost", ctx);
  assert.ok(notes.some((n) => /unknown provider/i.test(n)));
  assert.deepEqual(unregistered, []);
  assert.ok(readRegistry()["local"]);
});

test("bad usage: usage message", async () => {
  writeRegistry({ local: { name: "local", baseUrl: "http://a/v1" } });
  const { call } = setup();
  const { ctx, notes } = mockCtx(true);
  await call("frobnicate", ctx);
  assert.ok(notes.some((n) => /usage/i.test(n)));
});
