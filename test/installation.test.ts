import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { catalogueSource, findInstallation, workerEnvironment } from "../src/installation.ts";
import { makeFixture } from "./fixture.ts";

const windows = process.platform === "win32";
const executable = windows ? "gigacode.cmd" : "gigacode";
const nodePath = windows ? "runtime/node/node.exe" : "runtime/node/bin/node";
const notFound = { message: "GigaCode CLI not found. Install the CLI or set PI_GIGACODE_ROOT." };

function fixtureRoot(t: TestContext) {
  const { root } = makeFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return realpathSync(root);
}

function searchEnv(home: string, ...directories: string[]) {
  return { HOME: home, USERPROFILE: home, PATH: directories.join(delimiter) };
}

function linkLauncher(root: string, bin: string) {
  mkdirSync(dirname(bin), { recursive: true });
  if (windows) {
    symlinkSync(join(root, "bin"), bin, "junction");
  } else {
    mkdirSync(bin);
    symlinkSync(join(root, "bin", executable), join(bin, executable));
  }
}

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

test("PATH resolves a symlink to the installation's own launcher", t => {
  const root = fixtureRoot(t);
  const bin = join(root, "usr", "bin");
  const launcher = join(root, "bin", executable);
  linkLauncher(root, bin);
  assert.deepEqual(findInstallation(searchEnv(root, bin)), {
    root, launcher, node: join(root, nodePath),
  });
});

test("PATH follows a literal launcher path without executing the system wrapper", t => {
  const root = fixtureRoot(t);
  const bin = join(root, "usr", "local", "bin");
  mkdirSync(bin, { recursive: true });
  const launcher = join(root, "bin", executable);
  const wrapper = join(bin, executable);
  const script = windows ? `@echo off\r\n@"${launcher}" %*\r\n` : `#!/bin/bash\n${launcher} "$@"\n`;
  writeFileSync(wrapper, script, { mode: 0o755 });
  assert.equal(findInstallation(searchEnv(root, bin)).launcher, launcher);

  const target = join(root, "with spaces", "bin", executable);
  linkLauncher(root, dirname(target));
  const marker = join(root, "wrapper-ran");
  writeFileSync(wrapper, windows
    ? `echo ran > "${marker}"\r\ncall "${target}" %*`
    : `#!/bin/sh\n: > "${marker}"\nexec "${target}" "$@"`);
  assert.equal(findInstallation(searchEnv(root, bin)).root, root);
  assert.equal(existsSync(marker), false);
});

test("PATH skips broken links and incomplete installations and keeps searching in order", t => {
  const root = fixtureRoot(t);
  const broken = join(root, "broken");
  linkLauncher(join(root, "missing"), broken);
  const noCli = fixtureRoot(t);
  const noNode = fixtureRoot(t);
  rmSync(join(noCli, "lib", "cli.js"));
  rmSync(join(noNode, nodePath));
  const invalid = [broken, join(noCli, "bin"), join(noNode, "bin")];
  assert.throws(() => findInstallation(searchEnv(root, ...invalid)), notFound);
  const env = searchEnv(root, ...invalid, join(root, "bin"), join(fixtureRoot(t), "bin"));
  assert.equal(findInstallation(env).root, root);
});

test("PATH ignores non-executables, binary files and large wrappers", t => {
  const root = fixtureRoot(t);
  const bin = join(root, "wrappers");
  mkdirSync(bin);
  const wrapper = join(bin, executable);
  const env = searchEnv(root, bin);
  const command = `"${join(root, "bin", executable)}"\n`;
  writeFileSync(wrapper, command);
  if (!windows) assert.throws(() => findInstallation(env), notFound);
  chmodSync(wrapper, 0o755);
  writeFileSync(wrapper, "echo " + command);
  assert.throws(() => findInstallation(env), notFound);
  writeFileSync(wrapper, command + "\0");
  assert.throws(() => findInstallation(env), notFound);
  writeFileSync(wrapper, command + " ".repeat(128 * 1024));
  assert.throws(() => findInstallation(env), notFound);
});

test("discovery prefers an explicit root, managed CLI, standalone CLI, then PATH", t => {
  const root = fixtureRoot(t);
  const explicit = fixtureRoot(t);
  const managed = join(root, ".local", "opt", "gigacode-cli");
  mkdirSync(dirname(managed), { recursive: true });
  renameSync(fixtureRoot(t), managed);
  const standalone = join(root, ".gigacode");
  renameSync(fixtureRoot(t), standalone);
  const env = searchEnv(root, join(root, "bin"));
  assert.equal(findInstallation({ ...env, PI_GIGACODE_ROOT: explicit }).root, explicit);
  assert.throws(() => findInstallation({ ...env, PI_GIGACODE_ROOT: "relative" }), /absolute path/);
  assert.equal(findInstallation(env).root, managed);
  rmSync(managed, { recursive: true });
  assert.equal(findInstallation(env).root, standalone);
  rmSync(standalone, { recursive: true });
  assert.equal(findInstallation(env).root, root);
});

test("the standalone launcher selects its app directory by install ID", t => {
  const home = fixtureRoot(t);
  const profile = join(home, ".gigacode");
  const id = "ab".repeat(32);
  const release = join(profile, "app", id);
  mkdirSync(dirname(release), { recursive: true });
  renameSync(fixtureRoot(t), release);
  mkdirSync(join(profile, "bin"));
  const launcher = join(profile, "bin", executable);
  const script = windows
    ? `@echo off\r\n@set "GIGACODE_INSTALL_ID=${id}"\r\n`
    : `#!/bin/sh\nGIGACODE_INSTALL_ID='${id}'\n`;
  writeFileSync(launcher, script, { mode: 0o755 });
  const env = searchEnv(home, join(home, "bin"));
  assert.equal(findInstallation(env).root, release);
  writeFileSync(launcher, script.replace(id, "../outside"));
  assert.equal(findInstallation(env).root, home);
});

if (windows) {
  test("Windows finds the active release in LOCALAPPDATA before standalone and PATH", t => {
    const home = fixtureRoot(t);
    const local = join(home, "App Data", "Local");
    const managed = join(local, "Programs", "gigacode-cli");
    const version = "26.12.167";
    const release = join(managed, version);
    mkdirSync(managed, { recursive: true });
    writeFileSync(join(managed, "current-version.txt"), version + "\r\n");
    renameSync(fixtureRoot(t), release);
    const env = { ...searchEnv(home), LOCALAPPDATA: local };
    assert.equal(findInstallation(env).node, join(release, "runtime/node/node.exe"));
    renameSync(fixtureRoot(t), join(home, ".gigacode"));
    const all = { ...env, PATH: join(home, "bin") };
    assert.equal(findInstallation(all).root, release);
    assert.equal(findInstallation({ ...all, PI_GIGACODE_ROOT: home }).root, home);
    assert.equal(findInstallation({ ...all, LOCALAPPDATA: "relative" }).root, join(home, ".gigacode"));
  });

  test("Windows prefers the bundled node.exe and accepts the bin subdirectory as a fallback", t => {
    const root = fixtureRoot(t);
    const legacy = join(root, "runtime/node/bin/node.exe");
    mkdirSync(dirname(legacy));
    writeFileSync(legacy, "");
    const env = { PI_GIGACODE_ROOT: root };
    assert.equal(findInstallation(env).node, join(root, "runtime/node/node.exe"));
    rmSync(join(root, "runtime/node/node.exe"));
    assert.equal(findInstallation(env).node, legacy);
  });

  test("Windows resolves %~dp0 in a quoted batch wrapper without using the current directory", t => {
    const home = fixtureRoot(t);
    const bin = join(home, "wrapper bin");
    const root = join(home, "Program Files", "GigaCode");
    mkdirSync(bin);
    mkdirSync(dirname(root));
    renameSync(fixtureRoot(t), root);
    const launcher = join(root, "bin", "gigacode.cmd");
    const wrapper = join(bin, "gigacode.cmd");
    const env = { USERPROFILE: home, Path: `"${bin}"` };
    writeFileSync(wrapper, `@CALL "%~dp0${relative(bin, launcher)}" %*\r\n`);
    assert.equal(findInstallation(env).launcher, launcher);
    writeFileSync(wrapper, `@CALL "${relative(bin, launcher)}" %*\r\n`);
    assert.throws(() => findInstallation(env), notFound);
  });
}

test("missing, empty and relative PATH entries never trigger a lookup in the current directory", t => {
  const root = fixtureRoot(t);
  assert.throws(() => findInstallation({ HOME: root, USERPROFILE: root }), notFound);
  assert.throws(() => findInstallation(searchEnv(root, "")), notFound);
  const local = relative(process.cwd(), join(root, "bin"));
  assert.throws(() => findInstallation(searchEnv(root, ".", "", isAbsolute(local) ? "bin" : local)), notFound);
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
