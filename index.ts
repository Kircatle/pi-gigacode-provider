import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { manageAccounts } from "./src/accounts.ts";
import { GigaCodeClient } from "./src/client.ts";
import { findInstallation } from "./src/installation.ts";
import { ID } from "./src/models.ts";
import { createProvider } from "./src/provider.ts";

const actions = {
  status: "Show the CLI path, model count, and default model",
  refresh: "Fetch the latest model list",
  accounts: "Manage Cloud.ru and red_mad_router connections",
};

const completions = Object.entries(actions).map(([value, description]) => ({ value, label: value, description }));

function status(root: string, provider: ReturnType<typeof createProvider>) {
  const count = provider.getModels().length;
  const model = provider.getDefaultModelId?.();
  return [
    "GigaCode CLI — " + root,
    "Cached models — " + count,
    model ? "Default model — " + model : "Run /gigacode refresh to load your models.",
    "Use /model to switch models or /logout to disconnect from GigaCode in Pi.",
  ].join("\n");
}

async function refreshModels(ctx: ExtensionCommandContext) {
  const result = await ctx.modelRegistry.refresh({
    providers: [ID],
    force: true,
    allowNetwork: true,
    signal: ctx.signal,
  });
  if (result.aborted) return false;
  const error = result.errors.get(ID);
  if (error) throw error;
  return true;
}

export default function gigacode(pi: ExtensionAPI) {
  const client = new GigaCodeClient();
  const provider = createProvider(client);
  pi.registerProvider(provider);
  pi.on("session_shutdown", () => client.close());

  pi.registerCommand(ID, {
    description: "Manage GigaCode models and linked accounts",
    getArgumentCompletions: prefix => completions.filter(item => item.value.startsWith(prefix)),
    async handler(args, ctx) {
      const action = args.trim() || "status";
      if (!Object.hasOwn(actions, action)) {
        ctx.ui.notify("Use /gigacode status, /gigacode refresh, or /gigacode accounts.", "warning");
        return;
      }

      try {
        const { root } = findInstallation();
        if (!ctx.modelRegistry.getProviderAuthStatus(ID).configured) {
          ctx.ui.notify("Run /login and select GigaCode to sign in.\nGigaCode CLI — " + root, "info");
          return;
        }

        if (action === "accounts" && !(await manageAccounts(client, ctx))) return;
        if (action !== "status" && !(await refreshModels(ctx))) return;
        ctx.ui.notify(status(root, provider), "info");
      } catch (error) {
        if (!ctx.signal?.aborted) ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
      }
    },
  });
}
