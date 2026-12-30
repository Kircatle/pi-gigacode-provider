import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { findInstallation, workerEnvironment } from "../src/installation.ts";

test("installed GigaCode CLI handles separate sign-in and model hosts, accounts, HTTP 401 and both APIs", () => {
  const install = findInstallation();
  const home = mkdtempSync(join(realpathSync(tmpdir()), "pi-gigacode-native-"));
  const state = join(home, ".gigacode");
  try {
    mkdirSync(state, { mode: 0o700 });
    execFileSync(install.node, [fileURLToPath(new URL("./native.mjs", import.meta.url)), install.root], {
      cwd: home,
      timeout: 15_000,
      env: {
        ...workerEnvironment(install), HOME: home, USERPROFILE: home, QWEN_HOME: state, GIGACODE_HOME: state,
        GIGACODE_LLM_CONFIG_URL: "https://stub.example.invalid/api/v2/config",
      },
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
