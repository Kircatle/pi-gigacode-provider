import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findInstallation, workerEnvironment } from "./installation.ts";
import type { Command, Result, WorkerReply, WorkerRequest } from "./protocol.ts";

type CommandResult = Result | { type: "chat"; response: Response };
type ReplyFor<C extends Command> = Extract<CommandResult, { type: C["type"] }>;

function matches<C extends Command>(command: C, result: CommandResult | WorkerReply): result is ReplyFor<C> {
  return result.type === command.type;
}

function spawnWorker() {
  const installation = findInstallation();
  return fork(fileURLToPath(new URL("./worker.mjs", import.meta.url)), [installation.root], {
    cwd: installation.root,
    execPath: installation.node,
    execArgv: [],
    env: workerEnvironment(installation),
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
}

function stop(child: ChildProcess) {
  if (child.connected) child.disconnect();
  if (child.exitCode !== null || child.signalCode !== null) return;

  // Give the CLI time to cancel sign-in or an outstanding network request.
  const timer = setTimeout(() => child.kill("SIGKILL"), 2_000);
  timer.unref();
  child.once("exit", () => clearTimeout(timer));
}

/** One command owns the worker until its response body ends or is cancelled. */
function exchange<C extends Command>(
  child: ChildProcess,
  command: C,
  signal: AbortSignal,
  release: (reusable: boolean) => void,
  onAuth?: (url: string) => void,
): Promise<ReplyFor<C>> {
  const { promise, resolve, reject } = Promise.withResolvers<ReplyFor<C>>();
  let body: ReadableStreamDefaultController<Uint8Array> | undefined;
  let reading = false;
  let finished = false;

  function finish(error?: Error) {
    if (finished) return;
    finished = true;
    signal.removeEventListener("abort", abort);
    child.off("message", receive);
    child.off("error", finish);
    child.off("disconnect", disconnect);
    release(!error);
    if (error) {
      body?.error(error);
      reject(error);
    } else {
      body?.close();
    }
  }

  function abort() {
    const reason = signal.reason;
    finish(reason instanceof Error ? reason : new DOMException("Cancelled", "AbortError"));
  }

  function disconnect() {
    finish(new Error("GigaCode CLI exited before the response was complete."));
  }

  function send(message: WorkerRequest) {
    try {
      child.send(message, error => { if (error) finish(error); });
    } catch (error) {
      finish(error instanceof Error ? error : new Error("Could not send a request to GigaCode CLI."));
    }
  }

  function openResponse(reply: Extract<WorkerReply, { type: "response" }>) {
    const stream = reply.hasBody ? new ReadableStream<Uint8Array>({
      start(controller) { body = controller; },
      pull() {
        if (reading || finished) return;
        reading = true;
        send({ type: "pull" });
      },
      cancel: abort,
    }, { highWaterMark: 0 }) : null;
    return new Response(stream, { status: reply.status, headers: reply.headers });
  }

  function receive(reply: WorkerReply) {
    try {
      if (reply.type === "error") throw new Error(reply.message);
      if (body) {
        if (reply.type === "end") return finish();
        if (reply.type !== "data" || !reading) throw new Error("Unexpected GigaCode stream message.");
        reading = false;
        body.enqueue(Buffer.from(reply.data, "base64"));
        return;
      }
      if (reply.type === "auth" && onAuth) return onAuth(reply.url);
      const result = reply.type === "response" ? { type: "chat" as const, response: openResponse(reply) } : reply;
      if (!matches(command, result)) throw new Error("Unexpected GigaCode CLI reply.");
      resolve(result);
      if (!body) finish();
    } catch (error) {
      finish(error instanceof Error ? error : new Error("Could not communicate with GigaCode CLI."));
    }
  }

  signal.addEventListener("abort", abort, { once: true });
  child.on("message", receive);
  child.once("error", finish);
  child.once("disconnect", disconnect);
  send(command);
  return promise;
}

// Reuse one warm process. Concurrent requests use independent processes, so
// cancelling one turn never interrupts another turn's stream or sign-in.
export class WorkerPool {
  private idle?: ChildProcess;
  private readonly active = new Set<AbortController>();

  close() {
    if (this.idle) stop(this.idle);
    this.idle = undefined;
    for (const operation of this.active) operation.abort();
  }

  async run<C extends Command>(command: C, signal?: AbortSignal | null, onAuth?: (url: string) => void) {
    signal?.throwIfAborted();
    const child = this.idle?.connected ? this.idle : spawnWorker();
    this.idle = undefined;
    child.ref();
    child.channel?.ref();

    const operation = new AbortController();
    this.active.add(operation);
    const combined = signal ? AbortSignal.any([signal, operation.signal]) : operation.signal;
    return exchange(child, command, combined, reusable => {
      this.active.delete(operation);
      if (!reusable || this.idle || !child.connected) {
        stop(child);
        return;
      }
      child.channel?.unref();
      child.unref();
      this.idle = child;
    }, onAuth);
  }
}
