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
  const node = join(root, "runtime", "node", "bin", windows ? "node.exe" : "node");
  const launcher = join(root, "bin", executable);
  if (![node, launcher, join(root, "lib", "cli.js")].every(existsSync)) return undefined;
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

function wrapperCommand(line: string) {
  const command = line.trim().replace(windows ? /^@?(?:call\s+)?/i : /^exec\s+/, "");
  const match = command.match(/^(?:"([^"]+)"|'([^']+)'|(\S+))(?=\s|$)/);
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

function inspectPathLauncher(path: string, followWrapper = true): Installation | undefined {
  try {
    const file = statSync(path, { throwIfNoEntry: false });
    if (!file?.isFile()) return;
    accessSync(path, constants.X_OK);
    const launcher = realpathSync(path);
    if (isBinLauncher(launcher)) {
      const installation = inspect(dirname(dirname(launcher)));
      if (installation) return installation;
    }

    // Follow at most one wrapper, without running a shell or expanding variables.
    if (!followWrapper || !file.size || file.size > 16 * 1024) return;
    const source = readFileSync(launcher, "utf8");
    if (source.includes("\0")) return;
    for (const line of source.split(/\r?\n/)) {
      const target = wrapperCommand(line);
      if (!target || !isAbsoluteLocation(target) || !isBinLauncher(target)) continue;
      const installation = inspectPathLauncher(target, false);
      if (installation) return installation;
    }
  } catch {
    // Broken links and unreadable launchers must not hide later PATH entries.
  }
  return undefined;
}

export function findInstallation(env = process.env): Installation {
  const root = env.PI_GIGACODE_ROOT;
  if (root !== undefined) {
    const installation = isAbsolute(root) && installedAt(root);
    if (!installation) throw new Error("Set PI_GIGACODE_ROOT to the absolute path of your GigaCode CLI installation.");
    return installation;
  }

  const home = homeDirectory(env);
  const managed = isAbsoluteLocation(home) && installedAt(join(home, ".local", "opt", "gigacode-cli"));
  if (managed) return managed;

  // Standalone installers publish a launcher under ~/.gigacode/bin.
  const launcher = join(profileDirectory(env), "bin", executable);
  if (isAbsolute(launcher) && existsSync(launcher)) {
    const location = dirname(dirname(realpathSync(launcher)));
    const id = readFileSync(launcher, "utf8").match(/^GIGACODE_INSTALL_ID='([a-f0-9]{64})'$/m)?.[1];
    const standalone = inspect(id ? join(location, "app", id) : location);
    if (standalone) return standalone;
  }

  for (const directory of env.PATH?.split(delimiter) ?? []) {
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
