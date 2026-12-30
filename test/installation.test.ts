import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { catalogueSource, findInstallation, workerEnvironment } from "../src/installation.ts";
import { makeFixture } from "./fixture.ts";

test("an explicit installation accepts managed releases and rejects invalid version paths", t => {
  const { root } = makeFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const managed = join(root, "managed");
  const version = "26.11.141";
  mkdirSync(managed);
  const active = join(managed, "current-version.txt");
  writeFileSync(active, version + "\n");
  mkdirSync(join(managed, version));
  for (const dir of ["bin", "lib", "runtime"]) renameSync(join(root, dir), join(managed, version, dir));
  const install = findInstallation({ PI_GIGACODE_ROOT: managed });
  assert.equal(install.root, join(managed, version));
  assert.equal(workerEnvironment(install, {}).CLI_VERSION, version);
  writeFileSync(active, "../outside");
  assert.throws(() => findInstallation({ PI_GIGACODE_ROOT: managed }), /Invalid GigaCode CLI version/);
  assert.throws(() => findInstallation({ PI_GIGACODE_ROOT: "./relative" }), /absolute path/);
});

test("the worker inherits deployment settings but excludes unrelated keys and Node startup options", t => {
  const { root, env } = makeFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const deployment = {
    GIGACODE_HOME: env.GIGACODE_HOME,
    GIGACODE_LLM_CONFIG_URL: "https://private.example.invalid/api/v2/config",
    GIGACODE_CA_BUNDLE: join(root, "cert.pem"),
    HTTPS_PROXY: "https://proxy.example.invalid",
  };
  const install = findInstallation(env);
  const result = workerEnvironment(install, {
    ...deployment, OPENAI_API_KEY: "secret", NODE_OPTIONS: "--inspect", QWEN_HOME: "untrusted",
  });
  assert.deepEqual(result, {
    ...deployment, QWEN_HOME: env.GIGACODE_HOME, QWEN_CODE_CLI: install.launcher,
  });
});

test("cache scope respects profile, installation and config URL precedence", () => {
  const base = { GIGACODE_LLM_BASE_URL: "https://one.example.invalid" };
  const other = { GIGACODE_LLM_BASE_URL: "https://two.example.invalid" };
  assert.notEqual(catalogueSource(base), catalogueSource(other));
  const config = { GIGACODE_LLM_CONFIG_URL: "https://fixed.example.invalid/config" };
  assert.equal(catalogueSource({ ...base, ...config }), catalogueSource({ ...other, ...config }));
  assert.notEqual(catalogueSource(config), catalogueSource({ ...config, GIGACODE_HOME: "work" }));
  assert.notEqual(catalogueSource(config), catalogueSource({ ...config, PI_GIGACODE_ROOT: "/work/cli" }));
});
