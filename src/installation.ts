import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, parse, resolve } from "node:path";

export interface Installation {
  root: string;
  node: string;
  launcher: string;
}

const windows = process.platform === "win32";
const executable = windows ? "gigacode.cmd" : "gigacode";
const nodePaths = windows ? ["runtime/node/node.exe", "runtime/node/bin/node.exe"] : ["runtime/node/bin/node"];
const forwardedVariables = [
  "PATH", "HOME", "USER", "LOGNAME", "LANG", "TMPDIR", "TMP", "TEMP", "SystemRoot",
  "USERPROFILE", "LOCALAPPDATA", "APPDATA", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR",
  "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_CURRENT_DESKTOP",
  "XDG_DATA_HOME", "XDG_CONFIG_HOME", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
  "GIGACODE_CA_BUNDLE", "GIGACODE_LLM_BASE_URL", "GIGACODE_LLM_CONFIG_URL",
  "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy",
];

function homeDirectory(env: NodeJS.ProcessEnv) {
  return (windows ? env.USERPROFILE : env.HOME) || homedir();
}

function profileDirectory(env: NodeJS.ProcessEnv) {
  return env.GIGACODE_HOME || join(homeDirectory(env), ".gigacode");
}

function inspect(root: string): Installation | undefined {
  const node = nodePaths.map(path => join(root, path)).find(existsSync);
  const launcher = join(root, "bin", executable);
  if (!node || !existsSync(launcher) || !existsSync(join(root, "lib", "cli.js"))) return undefined;
  return { root, node, launcher };
}

function installedAt(path: string) {
  // The version manager keeps the active release next to current-version.txt.
  const current = join(path, "current-version.txt");
  if (!existsSync(current)) return inspect(path);
  const version = readFileSync(current, "utf8").trim();
  if (!/^\d+\.\d+\.\d+[-.\w]*$/.test(version)) {
    throw new Error("Invalid GigaCode CLI version in " + current);
  }
  return inspect(join(path, version));
}

function isBinLauncher(path: string) {
  const name = windows ? path.toLowerCase() : path;
  return basename(name) === executable && basename(dirname(name)) === "bin";
}

function isAbsoluteLocation(path: string) {
  // On Windows a path rooted at a single backslash still depends on the current drive.
  return isAbsolute(path) && (!windows || parse(path).root.length > 1);
}

function wrapperCommand(line: string, launcher: string) {
  const command = line.trim().replace(windows ? /^@?\s*(?:call\s+)?/i : /^exec\s+/, "");
  const match = command.match(/^(?:"([^"]+)"|'([^']+)'|(\S+))(?=\s|$)/);
  const target = match?.[1] ?? match?.[2] ?? match?.[3];
  // In a batch file, %~dp0 is the directory containing the script.
  if (windows && target && /^%~dp0/i.test(target)) return join(dirname(launcher), target.slice(5));
  return target;
}

function inspectPathLauncher(path: string, followWrapper = true): Installation | undefined {
  try {
    const file = statSync(path, { throwIfNoEntry: false });
    if (!file?.isFile()) return;
    accessSync(path, constants.X_OK);
    const launcher = realpathSync(path);
    const root = dirname(dirname(launcher));
    if (isBinLauncher(launcher)) {
      const installation = windows ? installedAt(root) : inspect(root);
      if (installation) return installation;
    }

    // Follow at most one wrapper, without running a shell or expanding variables.
    if (!followWrapper || !file.size || file.size > 16 * 1024) return;
    const source = readFileSync(launcher, "utf8");
    if (source.includes("\0")) return;
    if (windows) {
      const id = source.match(/^[ \t]*@?set[ \t]+"?GIGACODE_INSTALL_ID=([a-f0-9]{64})"?[ \t]*$/im)?.[1];
      if (id) return inspect(join(root, "app", id));
    }
    for (const line of source.split(/\r?\n/)) {
      const target = wrapperCommand(line, launcher);
      if (!target || !isAbsoluteLocation(target) || !isBinLauncher(target)) continue;
      const installation = inspectPathLauncher(target, false);
      if (installation) return installation;
    }
  } catch {
    // Broken links and unreadable launchers must not hide later PATH entries.
  }
  return undefined;
}

function inspectStandalone(launcher: string) {
  if (windows) return inspectPathLauncher(launcher);
  const location = dirname(dirname(realpathSync(launcher)));
  const id = readFileSync(launcher, "utf8").match(/^GIGACODE_INSTALL_ID='([a-f0-9]{64})'$/m)?.[1];
  return inspect(id ? join(location, "app", id) : location);
}

export function findInstallation(env = process.env): Installation {
  const root = env.PI_GIGACODE_ROOT;
  if (root !== undefined) {
    const installation = isAbsolute(root) && installedAt(root);
    if (!installation) throw new Error("Set PI_GIGACODE_ROOT to the absolute path of your GigaCode CLI installation.");
    return installation;
  }

  if (windows && env.LOCALAPPDATA && isAbsoluteLocation(env.LOCALAPPDATA)) {
    const local = installedAt(join(env.LOCALAPPDATA, "Programs", "gigacode-cli"));
    if (local) return local;
  }

  const home = homeDirectory(env);
  const managed = isAbsoluteLocation(home) && installedAt(join(home, ".local", "opt", "gigacode-cli"));
  if (managed) return managed;

  // Standalone installers publish a launcher under ~/.gigacode/bin.
  const launcher = join(profileDirectory(env), "bin", executable);
  if (isAbsoluteLocation(launcher) && existsSync(launcher)) {
    const standalone = inspectStandalone(launcher);
    if (standalone) return standalone;
  }

  const path = env.PATH ?? (windows ? env.Path : undefined);
  for (const entry of path?.split(delimiter) ?? []) {
    const directory = windows ? entry.replace(/^"(.+)"$/, "$1") : entry;
    if (!isAbsoluteLocation(directory)) continue;
    const installation = inspectPathLauncher(join(directory, executable));
    if (installation) return installation;
  }
  throw new Error("GigaCode CLI not found. Install the CLI or set PI_GIGACODE_ROOT.");
}

// Pi has one model store entry per provider. Scope it to the selected profile
// and deployment without writing internal endpoints or paths to the store.
export function catalogueSource(env = process.env): string {
  const scope = [
    resolve(profileDirectory(env)),
    env.PI_GIGACODE_ROOT,
    env.GIGACODE_LLM_CONFIG_URL,
    env.GIGACODE_LLM_CONFIG_URL === undefined ? env.GIGACODE_LLM_BASE_URL : undefined,
  ];
  return "gigacode-cli-v2:" + createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

export function workerEnvironment({ root, launcher }: Installation, source = process.env): NodeJS.ProcessEnv {
  // Run only the model backend. Do not forward Pi keys, NODE_OPTIONS or project hooks.
  const env: NodeJS.ProcessEnv = {};
  for (const key of forwardedVariables) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  env.QWEN_CODE_CLI = launcher;
  env.QWEN_HOME = resolve(profileDirectory(source));
  if (source.GIGACODE_HOME) env.GIGACODE_HOME = env.QWEN_HOME;
  if (/^\d+\.\d+\.\d+$/.test(basename(root))) env.CLI_VERSION = basename(root);
  return env;
}
