import { readFileSync } from "node:fs";
import { join } from "node:path";
import "./network.js";

let onChallenge;

function start() {
  if (process.env.OPENAI_API_KEY) throw new Error("Unexpected inherited API key");
  return () => {};
}
export { start as bootstrapProcessLocalBackend };
export const createProcessLocalBackendEffects = () => ({ openBrowser: async () => false });
export const hiddenBackendOwnerGroups = () => new Set(["restricted"]);
export const resolveBackendModelSource = value => value;
export const backendProviderIdForOwner = value => value;
export async function requestBackend(method, {owner}) {
  if (method === "provider.getStatus") {
    return { connected: owner === "red_mad_router", balance: owner === "cloud" ? null : "125.25",
      hasConnectUrl: true, tierName: null, email: "private@example.invalid" };
  }
  if (method === "provider.signInUrl") return { ok: true, url: "https://example.invalid/" + owner };
  throw new Error("Unexpected account operation");
}
export function registerBackendAuthChallengeHandler(handler) {
  onChallenge = handler;
  return () => { onChallenge = undefined; };
}

export async function loadBackendModelCatalogue() {
  const config = JSON.parse(readFileSync(join(process.env.GIGACODE_HOME, "fixture.json"), "utf8"));
  if (config.fail) throw new Error(config.fail);
  if (config.authorize) {
    let cancelled = false;
    onChallenge({ url: "https://login.example.invalid/device", cancel() { cancelled = true; } });
    if (cancelled) throw new Error("Auth cancelled");
    if (config.wait) await new Promise(() => {});
  }
  return config;
}

export function createBackendOpenAIFetch(session, presentation, api) {
  return async (_, init) => {
    const body = JSON.parse(init.body);
    if (init.headers || !session || presentation !== "interactive") throw new Error("Invalid transport");
    const { messages } = body;
    const last = messages?.at(-1);
    const text = Array.isArray(last?.content) ? last.content[0]?.text : last?.content;
    if (text === "fail") return Response.json({ error: { message: "context_length_exceeded" } }, { status: 400 });
    if (text === "disconnect") process.exit(1);
    if (text === "empty") return new Response(null, { status: 204 });
    if (text === "paced") {
      // The consumer grants permission for exactly one read at a time.
      let index = 0;
      return new Response(new ReadableStream({
        pull(controller) {
          const allowed = Number(readFileSync(join(process.env.GIGACODE_HOME, "reads"), "utf8"));
          if (++index > allowed) throw new Error("Read ahead of the consumer");
          if (index === 4) controller.close();
          else controller.enqueue(Uint8Array.of(index));
        },
      }, { highWaterMark: 0 }));
    }
    if (text === "headers") {
      return new Response("ok", { headers: {
        "x-worker-pid": String(process.pid),
        "x-request-id": session,
        "set-cookie": "private-session",
        "authorization": "Bearer private-token",
        "x-signin-gitverse": "https://example.invalid/private",
      } });
    }
    const events = [];
    if (api === "responses") {
      const item = { id: "msg_1", type: "message", role: "assistant", content: [] };
      const part = { type: "output_text", text: "", annotations: [] };
      events.push(
        { type: "response.created", response: { id: "r1" } },
        { type: "response.output_item.added", item },
        { type: "response.content_part.added", part },
        { type: "response.output_text.delta", delta: "Done" },
        { type: "response.output_item.done", item: { ...item, content: [{ ...part, text: "Done" }] } },
        { type: "response.completed", response: { id: "r1", status: "completed", usage: {
          input_tokens: 60, output_tokens: 5, total_tokens: 65,
        } } },
      );
    } else {
      const push = (delta, reason = null) => events.push({
        id: "a", choices: [{ index: 0, delta, finish_reason: reason }],
      });
      if (text === "call") {
        push({ tool_calls: [{ id: "c1", index: 0, type: "function", function: { name: "read", arguments: '{"path":' } }] });
        push({ tool_calls: [{ index: 0, function: { arguments: '"file"}' } }] }, "tool_calls");
      } else {
        push({ reasoning_content: "Thinking…" });
        push({ content: "Hello" });
        if (text !== "truncated") push({ content: last?.role === "tool" ? " " + text : "!" }, "stop");
      }
      events.push({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35,
        prompt_tokens_details: { cached_tokens: 8 } } });
    }
    const data = events.map(item => "data: " + JSON.stringify(item) + "\n\n").join("") +
      (text === "hold" ? "" : "data: [DONE]\n\n");
    const bytes = Buffer.from(data);
    // Split the UTF-8 ellipsis across two stream chunks when present.
    const ellipsis = bytes.indexOf("…");
    const offset = ellipsis === -1 ? 10 : ellipsis + 1;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, offset));
        controller.enqueue(bytes.subarray(offset));
        if (text !== "hold") controller.close();
      },
    }), { headers: { "content-type": "text/event-stream", "x-request-id": session } });
  };
}
