import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { GigaCodeClient } from "./client.ts";
import type { Account, Owner } from "./protocol.ts";

type AccountClient = Pick<GigaCodeClient, "accounts" | "connect">;
type AccountContext = Pick<ExtensionCommandContext, "hasUI" | "mode" | "signal"> & {
  ui: Pick<ExtensionCommandContext["ui"], "select" | "confirm" | "notify">;
};

const names: Record<Owner, string> = { cloud: "Cloud.ru", red_mad_router: "red_mad_router" };

function status(account: Account) {
  const state = account.connected ? "connected" : account.unavailable ? "status unavailable" : "not connected";
  const parts = [names[account.owner], state];
  if (account.tier) parts.push(account.tier);
  if (account.balance != null) parts.push("Balance " + account.balance);
  return parts.join(" · ");
}

/** Refresh models only after the CLI confirms the new connection. */
export async function manageAccounts(client: AccountClient, { ui, hasUI, mode, signal }: AccountContext) {
  const accounts = await client.accounts(signal);
  const summary = accounts.map(status).join("\n");
  const choices = new Map<string, Owner>();
  for (const account of accounts) {
    if (!account.connected && account.canConnect) choices.set("Connect " + names[account.owner], account.owner);
  }
  if (!hasUI || !choices.size) {
    ui.notify(summary || "No additional providers are available for this GigaCode account.", "info");
    return false;
  }

  const choice = await ui.select(summary, [...choices.keys(), "Close"], { signal });
  const owner = choice && choices.get(choice);
  if (!owner || signal?.aborted) return false;

  // Device links belong in the temporary dialog, never in the transcript.
  const url = await client.connect(owner, mode === "tui", signal);
  const check = await ui.confirm(
    "Check the connection to " + names[owner] + "?",
    "Finish signing in before confirming. If your browser didn't open, follow this link.\n" + url,
    { blockedKind: "auth", signal },
  );
  if (!check || signal?.aborted) return false;

  const updated = (await client.accounts(signal)).find(account => account.owner === owner);
  if (!updated) {
    ui.notify("Could not verify the connection to " + names[owner] + ".", "warning");
    return false;
  }
  ui.notify(status(updated), updated.connected ? "info" : "warning");
  return updated.connected;
}
