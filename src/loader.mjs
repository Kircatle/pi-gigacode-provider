// @ts-check
/** @import { CliBackend } from "./cli.ts" */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function incompatible() {
  return new Error("Incompatible GigaCode CLI build. Check PI_GIGACODE_ROOT and your CLI version.");
}

/** @param {string} source */
function dependencies(source) {
  const imports = source.matchAll(/["']\.\/(?:chunks\/)?([\w.-]+\.js)["']/g);
  /** @type {Set<string>} */
  const files = new Set();
  for (const [, name] of imports) {
    if (name) files.add(name);
  }
  return files;
}

/** @type {readonly (keyof CliBackend)[]} */
const requiredMethods = [
  "bootstrapProcessLocalBackend",
  "createProcessLocalBackendEffects",
  "createBackendOpenAIFetch",
  "loadBackendModelCatalogue",
  "registerBackendAuthChallengeHandler",
  "hiddenBackendOwnerGroups",
  "resolveBackendModelSource",
  "backendProviderIdForOwner",
  "requestBackend",
];

/**
 * Discover hashed chunks without executing the CLI's interactive entry point.
 * Only follow direct imports of the entry point and the backend facade.
 * The only exception is undici, which may be imported by a direct dependency.
 * @param {string} root
 */
export async function loadBackend(root) {
  const lib = join(root, "lib");
  const file = (/** @type {string} */ name) => join(lib, "chunks", name);
  const load = (/** @type {string} */ name) => import(pathToFileURL(file(name)).href);
  const entry = readFileSync(join(lib, "cli.js"), "utf8");

  /** @type {Map<string, string | undefined>} */
  const sources = new Map();
  /** @param {string} name */
  const source = name => {
    if (!sources.has(name)) {
      try {
        sources.set(name, readFileSync(file(name), "utf8"));
      } catch {
        sources.set(name, undefined);
      }
    }
    return sources.get(name);
  };
  const isUndici = (/** @type {string | undefined} */ text) =>
    text?.includes("EnvHttpProxyAgent") && text.includes("MockAgent");

  let facade;
  /** @type {string | undefined} */
  let http;
  /** @type {string | undefined} */
  let browser;
  const direct = dependencies(entry);
  for (const name of direct) {
    const text = source(name);
    if (!text) continue;
    if (text.includes(" as bootstrapProcessLocalBackend")) facade = { name, source: text };
    if (isUndici(text)) http = name;
    if (text.includes(" as openBrowserSecurely")) browser = name;
  }
  if (!http) {
    for (const name of direct) {
      for (const nested of dependencies(source(name) ?? "")) {
        if (!isUndici(source(nested))) continue;
        http = nested;
        break;
      }
      if (http) break;
    }
  }
  if (!facade || !http) throw incompatible();

  /** @type {CliBackend} */
  const backend = await load(facade.name);
  if (requiredMethods.some(method => typeof backend[method] !== "function")) throw incompatible();

  // The bundled CLI needs network settings initialized even when Pi owns all tools.
  for (const name of dependencies(facade.source)) {
    if (!source(name)?.includes("configureProcessLocalToolNetwork")) continue;
    const configure = Object.values(await load(name)).find(
      fn => typeof fn === "function" && fn.name === "configureProcessLocalToolNetwork",
    );
    if (!configure) continue;

    const effects = backend.createProcessLocalBackendEffects({
      loadUndici: async () => (await load(http)).default,
      async openBrowserSecurely(url) {
        if (!browser) throw incompatible();
        await (await load(browser)).openBrowserSecurely(url);
      },
    });
    return { backend, effects, configure: () => configure({ settings: {}, argv: {} }) };
  }
  throw incompatible();
}
