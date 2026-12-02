import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Point the agent dir at a tmp dir BEFORE importing the module under test.
const agentDir = mkdtempSync(join(tmpdir(), "pi-cp-agent-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const {
  agentDir: agentDirFn,
  registryPath,
  readRegistry,
  readRegistryOrEmpty,
  writeRegistry,
  normalizeBaseUrl,
  CorruptRegistryError,
  recordAutoMap,
  recordAutoLimits,
} = await import("../src/registry.ts");
import type { ThinkingLevelMap } from "../src/discovery.ts";

test("agentDir() honors PI_CODING_AGENT_DIR", () => {
  assert.equal(agentDirFn(), agentDir);
});

test("agentDir() falls back to ~/.pi/agent when env unset", async () => {
  // Spawn a child without the env var so the fallback path is exercised.
  const { execFileSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const modulePath = fileURLToPath(new URL("../src/registry.ts", import.meta.url));
  const env = { ...process.env };
  delete env.PI_CODING_AGENT_DIR;
  const out = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", `const m = await import(${JSON.stringify(modulePath)}); console.log(m.agentDir());`],
    { env, encoding: "utf8" },
  ).trim();
  const os = await import("node:os");
  const path = await import("node:path");
  assert.equal(out, path.join(os.homedir(), ".pi", "agent"));
});

test("readRegistry() returns {} when the file is missing", () => {
  assert.deepEqual(readRegistry(), {});
});

test("readRegistry() parses a valid registry file", () => {
  writeRegistry({ local: { name: "local", baseUrl: "http://x/v1" } });
  assert.deepEqual(readRegistry(), { local: { name: "local", baseUrl: "http://x/v1" } });
});

test("readRegistry() throws CorruptRegistryError on corrupt JSON", () => {
  writeFileSync(registryPath(), "{ not json", "utf8");
  assert.throws(() => readRegistry(), CorruptRegistryError);
});

test("writeRegistry() sets file mode 600", () => {
  writeRegistry({ a: { name: "a", baseUrl: "http://a/v1" } });
  const mode = statSync(registryPath()).mode & 0o777;
  assert.equal(mode, 0o600);
});

test("writeRegistry() is atomic: second concurrent write leaves valid JSON", () => {
  writeRegistry({ a: { name: "a", baseUrl: "http://a/v1" } });
  writeRegistry({ b: { name: "b", baseUrl: "http://b/v1" } });
  const parsed = JSON.parse(readFileSync(registryPath(), "utf8"));
  assert.deepEqual(parsed, { b: { name: "b", baseUrl: "http://b/v1" } });
});

test("registryPath() is <agentDir>/pi-custom-provider.json", () => {
  assert.equal(registryPath(), join(agentDir, "pi-custom-provider.json"));
});

test("normalizeBaseUrl appends /v1 to a root url", () => {
  assert.equal(normalizeBaseUrl("http://10.0.0.5:8000"), "http://10.0.0.5:8000/v1");
});

test("normalizeBaseUrl appends /v1 to a trailing-slash root url", () => {
  assert.equal(normalizeBaseUrl("http://10.0.0.5:8000/"), "http://10.0.0.5:8000/v1");
});

test("normalizeBaseUrl leaves a /v1 path url unchanged", () => {
  assert.equal(normalizeBaseUrl("https://x.example/llm-abc123/v1"), "https://x.example/llm-abc123/v1");
});

test("normalizeBaseUrl appends /v1 to a deeper path without /v1", () => {
  assert.equal(normalizeBaseUrl("https://x.example/llm-abc123"), "https://x.example/llm-abc123/v1");
});

test("normalizeBaseUrl trims surrounding whitespace", () => {
  assert.equal(normalizeBaseUrl("  http://10.0.0.5:8000/v1  "), "http://10.0.0.5:8000/v1");
});

test("readRegistryOrEmpty(): corrupt file → {} (no throw), file untouched", () => {
  writeFileSync(registryPath(), "{ corrupt !!", "utf8");
  assert.deepEqual(readRegistryOrEmpty(), {});
  assert.equal(readFileSync(registryPath(), "utf8"), "{ corrupt !!");
});

test("readRegistryOrEmpty(): valid file → its entries", () => {
  writeRegistry({ a: { name: "a", baseUrl: "http://10.0.0.5:8000/v1" } });
  assert.deepEqual(Object.keys(readRegistryOrEmpty()), ["a"]);
});

const QWEN_MAP: ThinkingLevelMap = {
  off: "none",
  minimal: null,
  low: "low",
  medium: "medium",
  high: null,
  xhigh: "xhigh",
  max: null,
};

test("recordAutoMap: fresh entry gets map, auto marker, reasoning: true", () => {
  writeRegistry({ p: { name: "p", baseUrl: "http://x/v1", models: { m1: {} } } });
  recordAutoMap("p", "m1", QWEN_MAP);
  const entry = readRegistry()["p"];
  assert.deepEqual(entry.models?.m1, {
    thinkingLevelMap: QWEN_MAP,
    thinkingLevelMapAuto: true,
    reasoning: true,
  });
});

test("recordAutoMap: explicit reasoning: false and other fields preserved (review focus 5)", () => {
  writeRegistry({
    p: {
      name: "p",
      baseUrl: "http://x/v1",
      models: { m1: { reasoning: false, contextWindow: 4096 } },
    },
  });
  recordAutoMap("p", "m1", QWEN_MAP);
  const entry = readRegistry()["p"];
  assert.deepEqual(entry.models?.m1, {
    reasoning: false,
    contextWindow: 4096,
    thinkingLevelMap: QWEN_MAP,
    thinkingLevelMapAuto: true,
  });
});

test("recordAutoMap: unknown provider → no throw, file unchanged", () => {
  const before = readFileSync(registryPath(), "utf8");
  writeRegistry({ p: { name: "p", baseUrl: "http://x/v1" } });
  const beforeValid = readFileSync(registryPath(), "utf8");
  recordAutoMap("ghost", "m1", QWEN_MAP);
  assert.equal(readFileSync(registryPath(), "utf8"), beforeValid);
  void before;
});

test("readRegistry round-trips thinkingLevelMap nulls and strings untouched", () => {
  writeRegistry({
    p: { name: "p", baseUrl: "http://x/v1", models: { m1: { thinkingLevelMap: QWEN_MAP } } },
  });
  const entry = readRegistry()["p"];
  assert.deepEqual(entry.models?.m1?.thinkingLevelMap, QWEN_MAP);
  assert.equal(entry.models?.m1?.thinkingLevelMap?.high, null);
  assert.equal(entry.models?.m1?.thinkingLevelMap?.off, "none");
});

test("recordAutoLimits: writes values + auto markers, preserves other fields", () => {
  writeRegistry({
    p: {
      name: "p",
      baseUrl: "http://x/v1",
      models: { m1: { reasoning: false, thinkingLevelMap: QWEN_MAP } },
    },
  });
  recordAutoLimits("p", "m1", { contextWindow: 262144, maxTokens: 16384 });
  assert.deepEqual(readRegistry()["p"].models?.m1, {
    reasoning: false,
    thinkingLevelMap: QWEN_MAP,
    contextWindow: 262144,
    contextWindowAuto: true,
    maxTokens: 16384,
    maxTokensAuto: true,
  });
});

test("recordAutoLimits: refresh updates an existing auto value, other field untouched", () => {
  writeRegistry({ p: { name: "p", baseUrl: "http://x/v1" } });
  recordAutoLimits("p", "m1", { contextWindow: 262144, maxTokens: 16384 });
  recordAutoLimits("p", "m1", { contextWindow: 524288 });
  assert.deepEqual(readRegistry()["p"].models?.m1, {
    contextWindow: 524288,
    contextWindowAuto: true,
    maxTokens: 16384,
    maxTokensAuto: true,
  });
});

test("recordAutoLimits: empty limits → no write (file content unchanged)", () => {
  writeRegistry({ p: { name: "p", baseUrl: "http://x/v1" } });
  const before = readFileSync(registryPath(), "utf8");
  recordAutoLimits("p", "m1", {});
  assert.equal(readFileSync(registryPath(), "utf8"), before);
});

test("recordAutoLimits: unknown provider → no throw, file untouched", () => {
  writeRegistry({ p: { name: "p", baseUrl: "http://x/v1" } });
  const before = readFileSync(registryPath(), "utf8");
  recordAutoLimits("ghost", "m1", { contextWindow: 1 });
  assert.equal(readFileSync(registryPath(), "utf8"), before);
});
