/**
 * Bridge over pi's host-internal AuthStorage (dist/core/auth-storage.js).
 * Keys live only in <agentDir>/auth.json, written through the same
 * file-locked write path pi itself uses. The import is guarded: a future pi
 * version that moves the module surfaces AuthStoreUnavailableError and the
 * package falls back to "register without key + /login <name>".
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { agentDir } from "./registry.ts";

export interface AuthStore {
  readKey(provider: string): Promise<string | undefined>;
  storeKey(provider: string, key: string): Promise<void>;
  deleteKey(provider: string): Promise<void>;
  /**
   * Synchronous key read for refreshModels' lazy getKey. Real store: host
   * readStoredCredential (one-off file read). In-memory store: internal map.
   */
  readKeySync?(provider: string): string | undefined;
}

/** Thrown when the host AuthStorage module cannot be imported/used. */
export class AuthStoreUnavailableError extends Error {
  constructor(cause?: unknown) {
    super(
      "pi-custom-provider: host AuthStorage is unavailable; providers register without keys. Run `/login <name>` to store a key.",
      { cause },
    );
    this.name = "AuthStoreUnavailableError";
  }
}

interface HostAuthStorage {
  read(provider: string): Promise<HostCredential | undefined>;
  modify(
    provider: string,
    fn: (current: HostCredential | undefined) => Promise<HostCredential | undefined>,
  ): Promise<HostCredential | undefined>;
  delete(provider: string): Promise<void>;
}

interface HostAuthStorageBackend {}

interface HostCredential {
  type: string;
  key?: string;
}

interface HostAuthStorageModule {
  AuthStorage: {
    create(authPath?: string): HostAuthStorage;
    fromStorage(backend: HostAuthStorageBackend): HostAuthStorage;
  };
  InMemoryAuthStorageBackend: new () => HostAuthStorageBackend;
  readStoredCredential(providerId: string, authPath?: string): HostCredential | undefined;
}

/**
 * Resolve the absolute path of the host auth-storage module:
 * $PI_MANAGED_INSTALL_ROOT (fallback ~/.pi/agent/install)/releases/<version>/
 * node_modules/@earendil-works/pi-coding-agent/dist/core/auth-storage.js.
 * Version comes from releases/current-version; fallback: newest releases/*.
 */
export function hostAuthStoragePath(): string {
  const installRoot =
    process.env.PI_MANAGED_INSTALL_ROOT || join(homedir(), ".pi", "agent", "install");
  const releasesDir = join(installRoot, "releases");

  let version: string | undefined;
  const currentFile = join(releasesDir, "current-version");
  if (existsSync(currentFile)) {
    try {
      const v = readFileSync(currentFile, "utf8").trim();
      if (v && existsSync(join(releasesDir, v))) version = v;
    } catch {
      // unreadable current-version: fall back to newest release dir
    }
  }
  if (!version && existsSync(releasesDir)) {
    version = readdirSync(releasesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== "current-version")
      .map((d) => d.name)
      .sort(compareVersions)
      .pop();
  }
  if (!version) {
    throw new AuthStoreUnavailableError(
      new Error(`no pi release found under ${releasesDir}`),
    );
  }
  return join(
    releasesDir,
    version,
    "node_modules/@earendil-works/pi-coding-agent/dist/core/auth-storage.js",
  );
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((p) => Number.parseInt(p, 10) || 0);
  const pb = b.split(".").map((p) => Number.parseInt(p, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

// The host module is ESM; Node ≥ 23 require()s ESM directly. Loading by
// absolute path bypasses the package exports map, and the result is cached
// here so the require happens once per process.
let cachedHostModule: HostAuthStorageModule | undefined;
function loadHostModule(): HostAuthStorageModule {
  if (cachedHostModule) return cachedHostModule;
  const require_ = createRequire(import.meta.url);
  const mod = require_(hostAuthStoragePath()) as HostAuthStorageModule;
  if (!mod.AuthStorage) {
    throw new AuthStoreUnavailableError(new Error("host module lacks AuthStorage export"));
  }
  cachedHostModule = mod;
  return mod;
}

function wrap(storage: HostAuthStorage): AuthStore {
  const authPath = join(agentDir(), "auth.json");
  return {
    async readKey(provider) {
      const cred = await storage.read(provider);
      return cred?.type === "api_key" ? (cred.key ?? undefined) : undefined;
    },
    async storeKey(provider, key) {
      await storage.modify(provider, async () => ({ type: "api_key", key }));
    },
    async deleteKey(provider) {
      await storage.delete(provider);
    },
    readKeySync(provider) {
      const cred = loadHostModule().readStoredCredential(provider, authPath);
      return cred?.type === "api_key" ? (cred.key ?? undefined) : undefined;
    },
  };
}

/** Real auth.json store; throws AuthStoreUnavailableError on import failure. */
export function defaultAuthStore(): AuthStore {
  try {
    const mod = loadHostModule();
    const storage = mod.AuthStorage.create(join(agentDir(), "auth.json"));
    return wrap(storage);
  } catch (error) {
    if (error instanceof AuthStoreUnavailableError) throw error;
    throw new AuthStoreUnavailableError(error);
  }
}

/** Tests-only in-memory store built on the host InMemoryAuthStorageBackend. */
export function inMemoryAuthStore(): AuthStore {
  const mod = loadHostModule();
  const storage = mod.AuthStorage.fromStorage(new mod.InMemoryAuthStorageBackend());
  const base = wrap(storage);
  const keys = new Map<string, string>();
  return {
    ...base,
    async storeKey(provider, key) {
      await base.storeKey(provider, key);
      keys.set(provider, key);
    },
    async deleteKey(provider) {
      await base.deleteKey(provider);
      keys.delete(provider);
    },
    readKeySync(provider) {
      return keys.get(provider);
    },
  };
}
