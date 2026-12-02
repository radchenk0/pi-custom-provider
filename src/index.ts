/**
 * Extension entry: thin wiring only.
 * - entry provider `pi-custom-provider` (legacy oauth) → the /login add flow
 * - startup: restore registered providers from the registry manifest
 * - addProvider (post-validation): store key → write registry → register live
 * - /pi-custom-provider command (list / remove)
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { makeRefreshModels } from "./discovery.ts";
import {
  CorruptRegistryError,
  readRegistry,
  readRegistryOrEmpty,
  recordAutoLimits,
  recordAutoMap,
  writeRegistry,
  type ProviderEntry,
} from "./registry.ts";
import {
  AuthStoreUnavailableError,
  defaultAuthStore,
  type AuthStore,
} from "./auth-store.ts";
import { makeLoginFlow } from "./login.ts";
import { registerCommands } from "./commands.ts";

export const ENTRY_PROVIDER_ID = "pi-custom-provider";
export const ENTRY_NAME = "Local";

export interface CreateExtensionOptions {
  /**
   * Test seam. Omitted → real defaultAuthStore() (AuthStoreUnavailableError
   * → null store + one notification). Explicit null → unavailable store.
   */
  authStore?: AuthStore | null;
}

/** Factory seam (tests + future pi changes); the default export wraps it. */
export function createExtension(options: CreateExtensionOptions = {}) {
  let store: AuthStore | null;
  if (options.authStore === null) {
    store = null;
  } else if (options.authStore) {
    store = options.authStore;
  } else {
    try {
      store = defaultAuthStore();
    } catch (error) {
      if (error instanceof AuthStoreUnavailableError) store = null;
      else throw error;
    }
  }

  const notifyIds = new Set<string>();
  return (pi: ExtensionAPI) => {
    const notifyOnce = (id: string, message: string) => {
      if (notifyIds.has(id)) return;
      notifyIds.add(id);
      pi.on("session_start", async (_event, ctx) => {
        ctx.ui.notify(message, "warning");
      });
    };
    if (!store) {
      notifyOnce(
        "store-unavailable",
        "pi-custom-provider: key storage unavailable; providers register without keys. Run `/login <name>` to store a key.",
      );
    }

    // Key resolution for refreshModels is synchronous: readKeySync (host
    // readStoredCredential / in-memory map). Kept in the auth-store bridge.
    const registerLiveProvider = (entry: ProviderEntry) => {
      pi.registerProvider(entry.name, {
        name: entry.name,
        baseUrl: entry.baseUrl,
        api: "openai-completions",
        refreshModels: makeRefreshModels({
          baseUrl: entry.baseUrl,
          getKey: () => store?.readKeySync?.(entry.name),
          overrides: entry.models,
          // Local (no network) re-read per refresh: an auto-detected map
          // persisted mid-run applies from the next refresh on.
          getOverrides: () => readRegistryOrEmpty()[entry.name]?.models,
          saveAutoMap: (modelId, map) => recordAutoMap(entry.name, modelId, map),
          saveAutoLimits: (modelId, limits) => recordAutoLimits(entry.name, modelId, limits),
        }),
      });
    };

    const addProvider = async (entry: ProviderEntry, key: string) => {
      if (store) await store.storeKey(entry.name, key);
      let current: Record<string, ProviderEntry>;
      try {
        current = readRegistry();
      } catch (error) {
        if (error instanceof CorruptRegistryError) {
          // Corrupt after startup (not covered by the startup notification):
          // the new manifest below replaces the corrupt file, so previous
          // entries are gone — say so instead of "file left untouched".
          notifyOnce(
            "corrupt-registry",
            "pi-custom-provider: registry file is corrupt; starting fresh — re-add previous providers via /login.",
          );
          current = {};
        } else {
          throw error;
        }
      }
      writeRegistry({ ...current, [entry.name]: entry });
      registerLiveProvider(entry);
    };

    // Startup: restore from the registry manifest. A corrupt file is treated
    // as empty, reported once, and left untouched on disk.
    let registry;
    try {
      registry = readRegistry();
    } catch (error) {
      if (error instanceof CorruptRegistryError) {
        notifyOnce(
          "corrupt-registry",
          "pi-custom-provider: registry file is corrupt; treating it as empty (file left untouched).",
        );
        registry = {};
      } else {
        throw error;
      }
    }
    for (const entry of Object.values(registry)) registerLiveProvider(entry);

    // Entry provider: stays in /login so further servers can be added.
    pi.registerProvider(ENTRY_PROVIDER_ID, {
      name: ENTRY_NAME,
      oauth: {
        name: ENTRY_NAME,
        login: makeLoginFlow({ addProvider }),
        // Identity refresh: ENTRY_CREDENTIAL.expires is MAX_SAFE_INTEGER, so
        // pi never actually calls it. Present for ExtensionOAuthConfig conformance.
        refreshToken: async (credentials: {
          refresh: string;
          access: string;
          expires: number;
        }) => credentials,
        // The entry provider has no models of its own, so its credential is
        // never used for a request; "" keeps the return type honest.
        getApiKey: () => "",
      },
    });

    registerCommands(pi, { store });
  };
}

export default function (pi: ExtensionAPI): void {
  createExtension()(pi);
}
