// @ts-check
/** @import { CliBackend, CliCatalogue } from "./cli.ts" */
/** @import { Account, Catalogue, ModelDescriptor, Owner } from "./protocol.ts" */

/** @type {Record<Owner, string>} */
const accountFeatures = { cloud: "ai_factory", red_mad_router: "rmr" };

/** @param {unknown} value @returns {value is string} */
export function isSignInUrl(value) {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
}

/**
 * @param {CliBackend} backend
 * @param {CliCatalogue} catalogue
 * @param {AbortSignal} signal
 * @returns {Promise<Account[]>}
 */
export async function providerAccounts(backend, catalogue, signal) {
  /** @type {Account[]} */
  const accounts = [];
  for (const owner of /** @type {Owner[]} */ (Object.keys(accountFeatures))) {
    if (!catalogue.features.includes(accountFeatures[owner])) continue;
    const status = await backend.requestBackend("provider.getStatus", {
      owner, authPresentation: "interactive",
    }, signal);
    accounts.push({
      owner,
      connected: status.connected,
      canConnect: status.hasConnectUrl,
      balance: status.balance,
      tier: status.tierName,
      unavailable: Boolean(status.error),
    });
  }
  return accounts;
}

/**
 * @param {CliBackend} backend
 * @param {Owner} owner
 * @param {AbortSignal} signal
 */
export async function providerSignIn(backend, owner, signal) {
  if (!Object.hasOwn(accountFeatures, owner)) throw new Error("Unknown GigaCode provider.");
  const result = await backend.requestBackend("provider.signInUrl", {
    owner, authPresentation: "interactive",
  }, signal);
  if (!result.ok || !isSignInUrl(result.url)) {
    throw new Error("GigaCode cannot connect to this provider.");
  }
  return result.url;
}

/**
 * Keep the raw CLI configuration, system prompts, and account data inside this process.
 * @param {CliBackend} backend
 * @param {CliCatalogue} catalogue
 * @returns {Catalogue}
 */
export function projectCatalogue(backend, catalogue) {
  const source = backend.resolveBackendModelSource(catalogue, {});
  const hidden = backend.hiddenBackendOwnerGroups(source);
  const controls = catalogue.features.includes("reasoning_controls");
  const responses = catalogue.features.includes("responses");
  /** @type {ModelDescriptor[]} */
  const models = [];

  for (const model of catalogue.models) {
    if (model.owner && hidden.has(backend.backendProviderIdForOwner(model.owner))) continue;
    if (model.wireApi === "responses" && !responses) continue;

    const { id, description, owner, capabilities, contextWindowSize, sampling, wireApi } = model;
    models.push({
      id, description, owner, contextWindowSize, sampling, wireApi,
      image: capabilities.modalities.includes("image"),
      reasoning: controls ? capabilities.reasoning : undefined,
    });
  }

  if (!models.length) throw new Error("No models are available for this GigaCode account.");
  return { models, defaultModel: catalogue.defaultModel };
}
