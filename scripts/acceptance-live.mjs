#!/usr/bin/env node
/**
 * Live acceptance script for pi-custom-provider (dev tooling).
 *
 * The test provider is configured via ACCEPTANCE_PROVIDER in
 * scripts/acceptance.env (gitignored; copy acceptance.env.example) or
 * the environment. Its baseUrl + key are read from <agentDir>/models.json
 * at run time. The API key is NEVER printed, logged, or copied anywhere;
 * only model ids and base URLs are.
 *
 * Usage:
 *   node scripts/acceptance-live.mjs pre                 # fresh install + list-models sanity
 *   node scripts/acceptance-live.mjs catalog <provider>  # /model list == live GET /models
 *   node scripts/acceptance-live.mjs regression <provider> [--model <id>]
 *
 * Interactive items (full /login flow, collision UX, remove in TUI) are
 * run manually with the owner — see .pi/plans/.../acceptance.md.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const agentDir =
  process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
/** Load scripts/acceptance.env (KEY=VALUE lines); real env vars win. */
function loadEnvFile() {
  try {
    const text = readFileSync(join(repoRoot, "scripts", "acceptance.env"), "utf8");
    for (const line of text.split("\n")) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
    }
  } catch { /* no env file: rely on the process environment */ }
}
loadEnvFile();
const TEST_PROVIDER = process.env.ACCEPTANCE_PROVIDER;

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}
function ok(message) {
  console.log(`ok: ${message}`);
}
function run(cmd, args, opts = {}) {
  try {
    // Strip session/model env from the parent pi session so acceptance
    // runs behave like a clean user invocation.
    const env = { ...process.env };
    for (const k of ["PI_MODEL", "PI_PROVIDER", "PI_SESSION_FILE", "PI_SESSION_ID", "PI_OFFLINE"]) delete env[k];
    return execFileSync(cmd, args, {
      encoding: "utf8",
      timeout: opts.timeoutMs ?? 180_000,
      stdio: opts.capture === false ? ["ignore", "pipe", "pipe"] : "pipe",
      env,
      ...opts,
    });
  } catch (error) {
    return { error, stdout: error.stdout?.toString() ?? "", stderr: error.stderr?.toString() ?? "" };
  }
}

/** Registry manifest entry for a user-added provider (no key, by design). */
function registryEntry(provider) {
  const path = join(agentDir, "pi-custom-provider.json");
  const reg = JSON.parse(readFileSync(path, "utf8"));
  return reg[provider];
}

/** baseUrl + key for the test endpoint, resolved at run time. Key is never printed. */
function testEndpoint() {
  if (!TEST_PROVIDER) fail("ACCEPTANCE_PROVIDER is not set — copy scripts/acceptance.env.example to scripts/acceptance.env and fill it in");
  const modelsJson = JSON.parse(readFileSync(join(agentDir, "models.json"), "utf8"));
  const p = modelsJson.providers?.[TEST_PROVIDER];
  if (!p?.baseUrl) fail(`provider "${TEST_PROVIDER}" not found in models.json`);
  const key = typeof p.apiKey === "string" ? p.apiKey : undefined;
  if (!key) fail(`provider "${TEST_PROVIDER}" has no usable apiKey`);
  return { baseUrl: p.baseUrl.replace(/\/+$/, ""), key, models: p.models ?? [] };
}

async function liveModels(baseUrl, key) {
  const res = await fetch(`${baseUrl}/models`, {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) fail(`GET /models → ${res.status}`);
  const body = await res.json();
  return body.data.map((m) => m.id).sort();
}

/** "provider  model-id" lines for one provider from `pi --list-models`. */
function listedModels(provider) {
  const out = run("pi", ["--list-models", provider]);
  if (out.error) fail(`pi --list-models failed: ${out.stderr || out.stdout}`);
  // Table rows look like: "provider   model-id   context   max-out   …".
  const ids = [];
  for (const line of out.split("\n")) {
    const cols = line.trim().split(/\s+/);
    if (cols[0] === provider && cols[1]) ids.push(cols[1]);
  }
  return ids.sort();
}

async function cmdPre() {
  run("pi", ["remove", "pi-custom-provider"]);
  const inst = run("pi", ["install", repoRoot]);
  if (inst.error) fail(`pi install failed: ${inst.stderr || inst.stdout}`);
  ok(`installed from ${repoRoot}`);
  const list = run("pi", ["--list-models"]);
  if (list.error) fail(`pi --list-models failed: ${list.stderr || list.stdout}`);
  if (/error/i.test(list)) fail(`pi --list-models reported errors: ${list.trim().split("\n").find((l) => /error/i.test(l))}`);
  // Persistence (acceptance item 12): registry providers survive reinstall.
  let reg = {};
  try {
    reg = JSON.parse(readFileSync(join(agentDir, "pi-custom-provider.json"), "utf8"));
  } catch { /* first run: no registry yet */ }
  for (const name of Object.keys(reg)) {
    if (!list.includes(name)) fail(`registered provider "${name}" not restored after reinstall`);
  }
  ok(`first run: pi --list-models clean; ${Object.keys(reg).length} registered provider(s) restored`);
}

async function cmdCatalog(provider) {
  // The provider's actual baseUrl lives in the registry (may differ from
  // models.json, e.g. public URL vs LAN IP of the same backend).
  const reg = registryEntry(provider);
  if (!reg?.baseUrl) fail(`provider "${provider}" not found in the registry manifest`);
  const { key } = testEndpoint();
  const live = await liveModels(reg.baseUrl, key);
  const listed = listedModels(provider);
  if (live.length === 0) fail("live catalog is empty");
  const missing = live.filter((id) => !listed.includes(id));
  const extra = listed.filter((id) => !live.includes(id));
  if (missing.length || extra.length) {
    fail(`catalog mismatch — missing: [${missing}], extra: [${extra}]`);
  }
  ok(`catalog matches live GET /models (${live.length} model(s))`);
}

function piTurn(args, prompt) {
  // NOTE: pi 1.6.0 CLI is order-sensitive — --mode json and --no-session
  // must come BEFORE --model or model resolution fails. args = model + extras.
  const out = run("pi", ["-p", "--mode", "json", "--no-session", ...args, prompt], {
    timeoutMs: 300_000,
  });
  if (out.error) fail(`pi -p ${args.join(" ")} failed: ${out.stderr || out.stdout}`);
  return out;
}

async function cmdRegression(provider, modelId) {
  const { models, key, baseUrl } = testEndpoint();
  const reg = registryEntry(provider);
  const regBaseUrl = reg?.baseUrl ?? baseUrl;
  const model =
    modelId ??
    models.find((m) => m.reasoning)?.id ??
    (await liveModels(regBaseUrl, key))[0];
  if (!model) fail("no model to run regression against");
  const modelRef = `${provider}/${model}`;

  // 9. Streaming: a non-interactive turn completes.
  const t1 = piTurn(["--model", modelRef], "Reply with exactly one word: pong");
  if (!/pong/i.test(t1)) fail(`streaming turn: expected "pong" in output`);
  ok("9. streaming: non-interactive turn completes");

  // 10. Tool calls: a scripted turn that invokes a tool.
  const t2 = piTurn(
    ["--model", modelRef],
    "Use the bash tool to run `echo pi-tools-work`. Then reply done.",
  );
  if (!/toolCall|"name"\s*:\s*"bash"/.test(t2)) fail(`tool turn: no bash tool call in output`);
  if (!/pi-tools-work/.test(t2)) fail(`tool turn: tool output not in transcript`);
  ok("10. tool calls: a scripted turn invokes the bash tool");

  // 11. Thinking: --thinking low produces thinking content.
  const t3 = piTurn(
    ["--model", modelRef, "--thinking", "low"],
    "Think about 1+1, then answer with just the digit.",
  );
  if (!/"type"\s*:\s*"thinking"|"thinking"/.test(t3)) fail(`thinking turn: no thinking content in output`);
  ok("11. thinking: --thinking low produces thinking content");

  console.log("regression: all 3 turns passed");
}

const [, , cmd, arg, optModel] = process.argv;
switch (cmd) {
  case "pre":
    await cmdPre();
    break;
  case "catalog":
    if (!arg) fail("usage: acceptance-live.mjs catalog <providerName>");
    await cmdCatalog(arg);
    break;
  case "regression": {
    if (!arg) fail("usage: acceptance-live.mjs regression <providerName> [--model <id>]");
    await cmdRegression(arg, optModel);
    break;
  }
  default:
    console.error("usage: acceptance-live.mjs pre | catalog <provider> | regression <provider> [--model <id>]");
    process.exit(1);
}
