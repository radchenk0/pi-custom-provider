import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "pi-cp-auth-"));

const { defaultAuthStore, inMemoryAuthStore, AuthStoreUnavailableError } =
  await import("../src/auth-store.ts");

test("inMemoryAuthStore: storeKey → readKey round-trip", async () => {
  const store = inMemoryAuthStore();
  await store.storeKey("local", "sk-test-123");
  assert.equal(await store.readKey("local"), "sk-test-123");
});

test("inMemoryAuthStore: readKey unknown → undefined", async () => {
  const store = inMemoryAuthStore();
  assert.equal(await store.readKey("nope"), undefined);
});

test("inMemoryAuthStore: deleteKey removes the key", async () => {
  const store = inMemoryAuthStore();
  await store.storeKey("local", "sk-test-123");
  await store.deleteKey("local");
  assert.equal(await store.readKey("local"), undefined);
});

test("defaultAuthStore: host module resolves on this machine; unknown key → undefined", async () => {
  const store = defaultAuthStore();
  assert.equal(await store.readKey("definitely-not-a-provider-xyz"), undefined);
});

test("defaultAuthStore failures surface as AuthStoreUnavailableError (not other errors)", () => {
  // Only the class is asserted here; the injection path is exercised in
  // test/index.test.ts via the createExtension seam.
  assert.ok(AuthStoreUnavailableError.prototype instanceof Error);
});
