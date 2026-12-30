import assert from "node:assert/strict";
import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadBackend } from "../src/loader.mjs";
import { makeFixture } from "./fixture.ts";

function loaderFixture(t: TestContext) {
  const { root } = makeFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = join(root, "lib", "cli.js");
  const chunk = (name: string) => join(root, "lib", "chunks", name);
  writeFileSync(entry, `
    import "./chunks/facade.js";
    import "./chunks/transport.js";
    throw new Error("The loader executed the CLI entry point");
  `);
  // Expose the loader's lazy import while reusing the fixture's backend methods.
  writeFileSync(chunk("facade.js"), `
    import { bootstrapProcessLocalBackend as start } from "./backend.js";
    export * from "./backend.js";
    export { start as bootstrapProcessLocalBackend };
    export const createProcessLocalBackendEffects = options => options;
    export const optional = () => import("./missing.js");
    import "./network.js";
  `);
  writeFileSync(chunk("transport.js"), `
    import "./http.js";
    throw new Error("The loader executed an intermediate chunk");
  `);
  return { root, entry, chunk };
}

async function loadUndici(root: string) {
  const { backend, effects, configure } = await loadBackend(root);
  assert.equal(typeof backend.bootstrapProcessLocalBackend, "function");
  configure();
  assert.ok("loadUndici" in effects && typeof effects.loadUndici === "function");
  return effects.loadUndici();
}

test("the loader finds undici through an intermediate chunk and skips missing imports", async t => {
  const { root } = loaderFixture(t);
  const undici = await loadUndici(root);
  assert.equal(typeof undici.EnvHttpProxyAgent, "function");
  assert.equal(typeof undici.MockAgent, "function");
});

test("the loader prefers a direct undici import over a nested one", async t => {
  const { root, entry, chunk } = loaderFixture(t);
  appendFileSync(entry, 'import "./chunks/direct.js";');
  writeFileSync(chunk("direct.js"), `
    export default { EnvHttpProxyAgent: class {}, MockAgent: class {}, direct: true };
  `);
  assert.equal((await loadUndici(root)).direct, true);
});

test("the loader stops after one extra level of imports", async t => {
  const { root, entry, chunk } = loaderFixture(t);
  appendFileSync(entry, 'import "./chunks/absent.js";');
  writeFileSync(chunk("transport.js"), 'import "./middle.js";');
  writeFileSync(chunk("middle.js"), 'import "./http.js";');
  await assert.rejects(loadBackend(root), /Incompatible GigaCode CLI build/);
});
