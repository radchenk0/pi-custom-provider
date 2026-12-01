/**
 * /pi-custom-provider command: no args → list providers;
 * `remove <name>` → unregister + drop registry entry + delete key.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readRegistry, writeRegistry, type Registry } from "./registry.ts";
import type { AuthStore } from "./auth-store.ts";

export interface CommandDeps {
  store: AuthStore | null;
}

export const COMMAND_NAME = "pi-custom-provider";

function parseRegistry(): Registry {
  try {
    return readRegistry();
  } catch {
    return {};
  }
}

async function listLines(deps: CommandDeps, registry: Registry): Promise<string[]> {
  const names = Object.keys(registry);
  if (names.length === 0) return ["No custom providers added yet. Use /login → \"Add model server\"."];
  const lines: string[] = [];
  for (const name of names) {
    const entry = registry[name];
    const hasKey = deps.store ? (await deps.store.readKey(name)) !== undefined : false;
    lines.push(`- ${name}  ${entry.baseUrl}  (key: ${hasKey ? "yes" : "no"})`);
  }
  return lines;
}

export function registerCommands(pi: ExtensionAPI, deps: CommandDeps): void {
  pi.registerCommand(COMMAND_NAME, {
    description:
      "Manage pi-custom-provider servers: list providers, or 'remove <name>' to unregister a provider, its registry entry, and its key",
    handler: async (args: string, ctx) => {
      const notify = (message: string, level?: "info" | "warning" | "error") =>
        ctx.ui.notify(message, level ?? "info");
      const registry = parseRegistry();
      const trimmed = (args ?? "").trim();

      if (!trimmed) {
        const lines = await listLines(deps, registry);
        for (const line of lines) notify(line);
        return;
      }

      const [sub, ...rest] = trimmed.split(/\s+/);
      const name = rest.join(" ");
      if (sub !== "remove" || !name) {
        notify(`Usage: /${COMMAND_NAME} [remove <name>]`, "error");
        return;
      }
      if (!Object.prototype.hasOwnProperty.call(registry, name)) {
        notify(`Unknown provider: ${name}`, "error");
        return;
      }
      const entry = registry[name];
      const ok = await ctx.ui.confirm(
        "Remove provider",
        `Remove provider "${name}"? (key + endpoint + models)`,
      );
      if (!ok) {
        notify("aborted");
        return;
      }
      // Unregister first, then storage (spec order).
      pi.unregisterProvider(name);
      const next: Registry = { ...registry };
      delete next[name];
      writeRegistry(next);
      await deps.store?.deleteKey(name);
      notify(`Removed provider "${name}" (was ${entry.baseUrl}).`);
    },
  });
}
