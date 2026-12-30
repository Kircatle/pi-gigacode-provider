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
 * @param {string} root
 */
export async function loadBackend(root) {
  const lib = join(root, "lib");
  const file = (/** @type {string} */ name) => join(lib, "chunks", name);
  const load = (/** @type {string} */ name) => import(pathToFileURL(file(name)).href);
  const entry = readFileSync(join(lib, "cli.js"), "utf8");

  let facade;
  let http;
  /** @type {string | undefined} */
  let browser;
  for (const name of dependencies(entry)) {
    const source = readFileSync(file(name), "utf8");
    if (source.includes(" as bootstrapProcessLocalBackend")) facade = { name, source };
    if (source.includes("EnvHttpProxyAgent") && source.includes("MockAgent")) http = name;
    if (source.includes(" as openBrowserSecurely")) browser = name;
  }
  if (!facade || !http) throw incompatible();

  /** @type {CliBackend} */
  const backend = await load(facade.name);
  if (requiredMethods.some(method => typeof backend[method] !== "function")) throw incompatible();

  // The bundled CLI needs network settings initialized even when Pi owns all tools.
  for (const name of dependencies(facade.source)) {
    if (!readFileSync(file(name), "utf8").includes("configureProcessLocalToolNetwork")) continue;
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
