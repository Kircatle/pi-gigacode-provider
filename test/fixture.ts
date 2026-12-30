import { mkdirSync, mkdtempSync, copyFileSync, writeFileSync, symlinkSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), "pi-gigacode-test-"));
  const windows = process.platform === "win32";
  const runtime = windows ? "runtime/node" : "runtime/node/bin";
  for (const path of [runtime, "bin", "lib/chunks", "gigacode", "pi"]) {
    mkdirSync(join(root, path), { recursive: true });
  }
  // Creating file symlinks on Windows can require elevated privileges.
  if (windows) copyFileSync(process.execPath, join(root, runtime, "node.exe"));
  else symlinkSync(process.execPath, join(root, runtime, "node"));
  writeFileSync(join(root, "bin", windows ? "gigacode.cmd" : "gigacode"), "", { mode: 0o755 });
  writeFileSync(join(root, "lib/package.json"), JSON.stringify({ type: "module" }));
  for (const name of ["cli", "backend", "http", "network"]) {
    copyFileSync(new URL("./fixture/" + name + ".js", import.meta.url),
      join(root, name === "cli" ? "lib" : "lib/chunks", name + ".js"));
  }
  const env = {
    PI_CODING_AGENT_DIR: join(root, "pi"), PI_GIGACODE_ROOT: root, PI_OFFLINE: "1",
    GIGACODE_HOME: join(root, "gigacode"),
  };
  function configure(overrides: Record<string, unknown> = {}) {
    const config = {
      features: ["responses", "reasoning_controls"],
      defaultModel: "test-chat",
      models: [
        {
          id: "test-responses", owner: "test", description: "Responses", wireApi: "responses",
          contextWindowSize: 128000, sampling: { max_output_tokens: 16000 },
          capabilities: { modalities: [], reasoning: { efforts: ["low", "high"], canDisable: false } },
        },
        {
          id: "test-chat", owner: null, description: "Test Chat",
          contextWindowSize: 64000, sampling: { temperature: 0.4, max_tokens: 4096 },
          capabilities: { modalities: ["image"], reasoning: { efforts: ["low", "high", "max"] } },
        },
        { id: "hidden", owner: "restricted" },
      ],
      ...overrides,
    };
    writeFileSync(join(env.GIGACODE_HOME, "fixture.json"), JSON.stringify(config));
  }
  function cleanup() {
    // Windows keeps the working directory locked until the worker exits.
    return rm(root, { recursive: true, force: true, maxRetries: 8 });
  }
  configure();
  return { root, env, configure, cleanup };
}
