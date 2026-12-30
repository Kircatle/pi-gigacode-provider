import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { GigaCodeClient } from "../src/client.ts";
import { createProvider } from "../src/provider.ts";
import { makeFixture } from "./fixture.ts";

test("Pi installs a clean package, restores the catalogue, runs read and switches models", async t => {
  const { env, root } = makeFixture();
  Object.assign(process.env, env);
  const dir = env.PI_CODING_AGENT_DIR;
  const runtime = await ModelRuntime.create({
    authPath: join(dir, "auth.json"), modelsPath: join(dir, "models.json"),
  });
  const client = new GigaCodeClient();
  t.after(async () => {
    client.close();
    await runtime.dispose();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  runtime.registerNativeProvider(createProvider(client));
  await runtime.login("gigacode", "oauth", { notify() {}, prompt: async () => assert.fail() });
  assert.equal(runtime.getProviderAuthStatus("gigacode").configured, true);

  // A Pi package must work with only its shipped files and the host's own SDK.
  const clean = join(root, "package");
  mkdirSync(clean);
  for (const file of ["package.json", "index.ts"]) {
    copyFileSync(new URL("../" + file, import.meta.url), join(clean, file));
  }
  cpSync(new URL("../src", import.meta.url), join(clean, "src"), { recursive: true });
  writeFileSync(join(root, "file"), "from Pi read");
  const pi = fileURLToPath(new URL("bundle/cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
  function run(...args: string[]) {
    return execFileSync(process.execPath, [pi, ...args], {
      encoding: "utf8", timeout: 15000, cwd: root,
      env: { ...env, HOME: root, USERPROFILE: root, PATH: process.env.PATH, NO_COLOR: "1" },
    }).trim();
  }
  run("install", clean);
  const listed = run("--no-approve", "--list-models", "gigacode");
  assert.match(listed, /gigacode\s+test-chat/);
  assert.match(listed, /gigacode\s+test-responses/);
  assert.doesNotMatch(listed, /hidden/);
  const options = ["--no-approve", "--no-session", "--tools", "read", "--model"];
  assert.match(run(...options, "gigacode/test-chat", "-p", "call"), /Hello from Pi read/);
  assert.equal(run(...options, "gigacode/test-responses", "-p", "test"), "Done");
  await runtime.logout("gigacode");
  assert.equal(runtime.getProviderAuthStatus("gigacode").configured, false);
  assert.equal(runtime.getModels("gigacode").length, 0);
});
