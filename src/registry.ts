/**
 * Provider registry manifest: <agentDir>/pi-custom-provider.json.
 * Plain JSON, no secrets (keys live in auth.json via the auth-store bridge).
 */
import { existsSync, chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { ThinkingLevelMap } from "./discovery.ts";

export interface ModelOverride {
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  input?: ("text" | "image")[];
  /** Supported reasoning effort levels (see ThinkingLevelMap in discovery.ts). */
  thinkingLevelMap?: ThinkingLevelMap;
  /** True when the map was written by auto-detection (visible/editable). */
  thinkingLevelMapAuto?: boolean;
  /** True when contextWindow was written from the server declaration. */
  contextWindowAuto?: boolean;
  /** True when maxTokens was written from the server declaration. */
  maxTokensAuto?: boolean;
}

export interface ProviderEntry {
  name: string;
  baseUrl: string;
  models?: Record<string, ModelOverride>;
}

export type Registry = Record<string, ProviderEntry>;

/** Thrown when the registry file exists but is not valid JSON. */
export class CorruptRegistryError extends Error {
  constructor(path: string, cause: unknown) {
    super(`Registry file is corrupt: ${path}`, { cause });
    this.name = "CorruptRegistryError";
  }
}

/** Agent dir: PI_CODING_AGENT_DIR, falling back to ~/.pi/agent. */
export function agentDir(): string {
  return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

/** Absolute path of the registry manifest. */
export function registryPath(): string {
  return join(agentDir(), "pi-custom-provider.json");
}

/**
 * Read the registry. Missing file → {}. Corrupt JSON → CorruptRegistryError
 * (the corrupt file is intentionally NOT rewritten here; callers treat it as
 * empty and notify).
 */
export function readRegistry(): Registry {
  const path = registryPath();
  if (!existsSync(path)) return {};
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    throw new CorruptRegistryError(path, error);
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Registry;
  } catch (error) {
    throw new CorruptRegistryError(path, error);
  }
}

/**
 * readRegistry() that treats a corrupt manifest as empty instead of
 * throwing. For flows where a corrupt file must not be a blocker (name
 * collision checks, post-login writes). The file itself is left as-is;
 * the next writeRegistry replaces it with valid JSON.
 */
export function readRegistryOrEmpty(): Registry {
  try {
    return readRegistry();
  } catch (error) {
    if (error instanceof CorruptRegistryError) return {};
    throw error;
  }
}

/**
 * Write the registry atomically: serialize → tmp file in the same directory
 * (mode 600) → rename over the target.
 */
export function writeRegistry(entries: Registry): void {
  const path = registryPath();
  const tmp = join(agentDir(), `pi-custom-provider.json.tmp-${randomBytes(4).toString("hex")}`);
  writeFileSync(tmp, `${JSON.stringify(entries, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

/**
 * Persist an auto-detected thinking level map into the registry:
 * sets models[modelId].thinkingLevelMap + thinkingLevelMapAuto: true, and
 * adds reasoning: true ONLY when the user did not set it explicitly. An
 * unknown provider is a no-op. Existing fields on the model entry are
 * preserved.
 */
export function recordAutoMap(
  providerName: string,
  modelId: string,
  map: ThinkingLevelMap,
): void {
  const current = readRegistryOrEmpty();
  const entry = current[providerName];
  if (!entry) return;
  const existing = entry.models?.[modelId];
  entry.models = {
    ...entry.models,
    [modelId]: {
      ...existing,
      thinkingLevelMap: map,
      thinkingLevelMapAuto: true,
      ...(existing?.reasoning === undefined ? { reasoning: true } : {}),
    },
  };
  writeRegistry(current);
}

/**
 * Persist declared context limits (from GET /model/info) onto a model
 * entry with auto markers. Nothing passed → no write. The caller filters
 * out explicit (marker-less) values; this writer only merges what it is
 * given, preserving every other field.
 */
export function recordAutoLimits(
  providerName: string,
  modelId: string,
  limits: { contextWindow?: number; maxTokens?: number },
): void {
  if (limits.contextWindow === undefined && limits.maxTokens === undefined) return;
  const current = readRegistryOrEmpty();
  const entry = current[providerName];
  if (!entry) return;
  const existing = entry.models?.[modelId];
  entry.models = {
    ...entry.models,
    [modelId]: {
      ...existing,
      ...(limits.contextWindow !== undefined
        ? { contextWindow: limits.contextWindow, contextWindowAuto: true }
        : {}),
      ...(limits.maxTokens !== undefined
        ? { maxTokens: limits.maxTokens, maxTokensAuto: true }
        : {}),
    },
  };
  writeRegistry(current);
}

/**
 * Normalize a pasted model-server URL: trim whitespace, strip trailing
 * slashes, and append "/v1" when the path does not already end with a
 * "/v1" segment. Deeper paths (gateway routing) are kept as-is.
 */
export function normalizeBaseUrl(raw: string): string {
  let url = raw.trim().replace(/\/+$/, "");
  if (url === "") return url;
  try {
    const u = new URL(url);
    const segments = u.pathname.split("/").filter((s) => s.length > 0);
    const last = segments[segments.length - 1];
    if (last !== "v1") {
      u.pathname = `${u.pathname.replace(/\/+$/, "")}/v1`;
    }
    url = u.toString().replace(/\/+$/, "");
  } catch {
    // Not a parseable URL; return trimmed input so the caller can reject it.
  }
  return url;
}
