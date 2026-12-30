// @ts-check
/** @import { CliBackend, CliCatalogue } from "./cli.ts" */
/** @import { ChatRequest, Command, WorkerRequest, WorkerReply } from "./protocol.ts" */
import { on } from "node:events";
import { isSignInUrl, projectCatalogue, providerAccounts, providerSignIn } from "./backend.mjs";
import { loadBackend } from "./loader.mjs";

// This file runs in the CLI's Node runtime, including when installed in node_modules.
// Keep it dependency-free and use type-only imports for the IPC contract.
const shutdown = new AbortController();
const { signal } = shutdown;
process.once("disconnect", () => shutdown.abort());

/** @param {WorkerReply} reply */
function send(reply) {
  if (process.connected) {
    process.send?.(reply, (/** @type {Error | null} */ error) => {
      if (error) shutdown.abort(error);
    });
  }
}

/** @param {unknown} error */
function failure(error) {
  const message = error instanceof Error ? error.message : "GigaCode CLI error";
  if (message === "fetch failed") {
    return "Could not reach GigaCode. Check your network, proxy, and certificates.";
  }
  return message.replace(/https?:\/\/\S+|bearer\s+\S+/gi, "[redacted]").slice(0, 500);
}

/**
 * @param {CliBackend} backend
 * @param {CliCatalogue} config
 * @param {ChatRequest} request
 */
async function chat(backend, config, request) {
  const { models } = projectCatalogue(backend, config);
  const model = models.find(item => item.id === request.model);
  if (!model || (model.wireApi ?? "chat-completions") !== request.api) {
    throw new Error("This GigaCode model changed or is unavailable. Run /gigacode refresh, then select a model with /model.");
  }

  const fetch = backend.createBackendOpenAIFetch(request.session, "interactive", request.api);
  const response = await fetch("https://gigacode.invalid", { method: "POST", body: request.body, signal });
  const headers = new Headers(response.headers);
  for (const name of ["set-cookie", "authorization", "proxy-authorization", "x-authorization-url", "x-signin-gitverse"]) {
    headers.delete(name);
  }
  send({
    type: "response",
    status: response.status,
    headers: Object.fromEntries(headers),
    hasBody: response.body !== null,
  });
  return response.body?.getReader();
}

/**
 * Register a handler for this operation only. A background refresh must never
 * present an interactive sign-in link to another command.
 * @param {Awaited<ReturnType<typeof loadBackend>>} runtime
 * @param {Command} request
 * @param {boolean} refresh
 */
async function execute({ backend, effects }, request, refresh) {
  let needsLogin = false;
  const challenges = new AbortController();
  const unregister = backend.registerBackendAuthChallengeHandler(challenge => {
    if (request.type !== "catalogue" || !request.login || !isSignInUrl(challenge.url)) {
      needsLogin = true;
      challenge.cancel();
      return;
    }
    signal.addEventListener("abort", () => challenge.cancel(), { once: true, signal: challenges.signal });
    send({ type: "auth", url: challenge.url });
  });

  try {
    const config = await backend.loadBackendModelCatalogue("interactive", refresh);
    signal.throwIfAborted();
    switch (request.type) {
      case "catalogue":
        send({ type: "catalogue", catalogue: projectCatalogue(backend, config) });
        return;
      case "accounts":
        send({ type: "accounts", accounts: await providerAccounts(backend, config, signal) });
        return;
      case "connect": {
        const url = await providerSignIn(backend, request.owner, signal);
        if (request.openBrowser) await effects.openBrowser(url);
        send({ type: "connect", url });
        return;
      }
      case "chat":
        return await chat(backend, config, request);
    }
  } catch (error) {
    if (needsLogin) throw new Error("GigaCode requires sign-in. Run /login and select GigaCode.");
    throw error;
  } finally {
    challenges.abort();
    unregister();
  }
}

/** @param {string} root */
async function run(root) {
  // Register before the first await so even an immediate request is queued.
  const messages = on(process, "message", { signal });
  const runtime = await loadBackend(root);
  const dispose = runtime.backend.bootstrapProcessLocalBackend(runtime.effects);
  /** @type {ReadableStreamDefaultReader<Uint8Array> | undefined} */
  let reader;
  let initialized = false;
  try {
    runtime.configure();
    for await (const [message] of messages) {
      /** @type {WorkerRequest} */
      const request = message;
      if (request.type === "pull") {
        if (!reader) throw new Error("No active GigaCode stream.");
        const chunk = await reader.read();
        if (chunk.done) {
          reader.releaseLock();
          reader = undefined;
          send({ type: "end" });
        } else {
          send({ type: "data", data: Buffer.from(chunk.value).toString("base64") });
        }
        continue;
      }

      if (reader) throw new Error("The previous GigaCode stream is still open.");
      // The first catalogue load already performs discovery.
      reader = await execute(runtime, request, initialized && request.type === "catalogue");
      initialized = true;
    }
  } finally {
    await reader?.cancel().catch(() => {});
    await dispose();
  }
}

const root = process.argv[2];
if (!root || !process.send) throw new Error("Start the GigaCode worker from Pi.");
run(root).catch(error => {
  if (!signal.aborted) send({ type: "error", message: failure(error) });
});
