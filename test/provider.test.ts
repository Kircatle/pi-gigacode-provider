import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, beforeEach, test } from "node:test";
import {
  createModels, getSupportedThinkingLevels, InMemoryCredentialStore, InMemoryModelsStore,
  type AuthEvent, type Context,
} from "@earendil-works/pi-ai";
import { GigaCodeClient } from "../src/client.ts";
import { adaptPayload, ID, toModels } from "../src/models.ts";
import { createProvider } from "../src/provider.ts";
import { makeFixture } from "./fixture.ts";

const fixture = makeFixture();
Object.assign(process.env, fixture.env, { OPENAI_API_KEY: "must-not-reach-worker" });
beforeEach(() => fixture.configure());
after(() => rmSync(fixture.root, { recursive: true, force: true, maxRetries: 5 }));

function setup() {
  const credentials = new InMemoryCredentialStore();
  const modelsStore = new InMemoryModelsStore();
  const pi = createModels({ credentials, modelsStore });
  const client = new GigaCodeClient();
  const provider = createProvider(client);
  pi.setProvider(provider);
  const events: AuthEvent[] = [];
  const login = (signal?: AbortSignal) => pi.login(ID, "oauth", {
    signal, notify: event => events.push(event), prompt: async () => assert.fail("Unexpected prompt"),
  });
  return { client, pi, credentials, modelsStore, events, login };
}

async function signedIn() {
  const state = setup();
  await state.login();
  await state.pi.refresh({ allowNetwork: false });
  const model = state.pi.getModel(ID, "test-chat");
  assert.ok(model);
  return { ...state, model };
}

const prompt = (content: string): Context => ({
  systemPrompt: "You are an assistant.",
  messages: [{ role: "user", content, timestamp: 1 }],
});

test("explicit browser login, catalogue cache, failed refresh, recovery and logout", async t => {
  const { client, pi, events, login, credentials, modelsStore } = setup();
  t.after(() => client.close());
  fixture.configure({ authorize: true });
  await pi.refresh();
  assert.deepEqual(await pi.getAvailable(ID), []);
  assert.equal(events.length, 0);
  const credential = await login();
  assert.deepEqual(events.map(e => e.type), ["progress", "auth_url"]);
  assert.deepEqual(credential, { type: "oauth", access: ID, refresh: ID, expires: Number.MAX_SAFE_INTEGER });
  await pi.refresh({ allowNetwork: false });
  assert.equal(pi.getProvider(ID)?.getDefaultModelId?.(), "test-chat");
  assert.deepEqual((await pi.getAvailable(ID)).map(m => m.id), ["test-chat", "test-responses"]);
  const chat = pi.getModel(ID, "test-chat")!;
  assert.deepEqual(chat.input, ["text", "image"]);
  assert.deepEqual(getSupportedThinkingLevels(chat), ["off", "low", "high", "max"]);
  assert.equal(chat.maxTokens, 4096);
  assert.equal(chat.contextWindow, 64000);
  assert.equal(chat.samplingParams?.temperature, 0.4);

  const restored = createModels({ credentials, modelsStore });
  restored.setProvider(createProvider(client));
  await restored.refresh({ allowNetwork: false });
  assert.equal(restored.getModels(ID).length, 2);
  assert.equal(restored.getProvider(ID)?.getDefaultModelId?.(), "test-chat");
  const failed = await restored.refresh({ force: true });
  assert.match(failed.errors.get(ID)!.message, /\/login/);
  assert.equal(restored.getModels(ID).length, 2);
  fixture.configure({ features: [] });
  assert.equal((await restored.refresh({ force: true })).errors.size, 0);
  assert.equal(restored.getModels(ID).length, 1);
  assert.equal(restored.getModels(ID)[0]?.reasoning, false);
  await restored.logout(ID);
  await restored.refresh();
  assert.deepEqual(await restored.getAvailable(ID), []);
  assert.equal(await modelsStore.read(ID), undefined);
  assert.equal(await credentials.read(ID), undefined);
});

test("cancelling a pending login stores nothing and permits a fresh login", async t => {
  const { client, pi, credentials, login } = setup();
  t.after(() => client.close());
  fixture.configure({ authorize: true, wait: true });
  const controller = new AbortController();
  await assert.rejects(pi.login(ID, "oauth", {
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    prompt: async () => assert.fail(),
    notify(event) { if (event.type === "auth_url") controller.abort(); },
  }), { name: "AbortError" });
  assert.equal(await credentials.read(ID), undefined);
  fixture.configure();
  await login();
  assert.ok(await credentials.read(ID));
});

test("Chat Completions streams text, Unicode, reasoning, usage, images and Pi hooks", async t => {
  const { client, model, pi } = await signedIn();
  t.after(() => client.close());
  const context = prompt("Hello");
  context.messages.push({ role: "user", content: [{ type: "image", mimeType: "image/png", data: "YWJj" }], timestamp: 2 });
  let observed = 0;
  const stream = pi.streamSimple(model, context, {
    sessionId: "pi-session", reasoning: "medium",
    onPayload(body) {
      const json = JSON.parse(JSON.stringify(body));
      assert.equal(json.messages[0].role, "system");
      assert.equal(json.messages[1].content, "Hello");
      assert.match(json.messages[2].content[0].image_url.url, /^data:image\/png/);
      assert.deepEqual(json.reasoning, { effort: "high" });
      assert.equal(json.max_tokens, 4096);
      assert.equal(json.reasoning_effort, undefined);
      return { ...json, messages: [{ role: "user", content: "hello" }] };
    },
    onResponse(response) { assert.equal(response.headers["x-request-id"], "pi-session"); },
    onProviderStreamEvent() { observed++; },
  });
  const events = [];
  for await (const event of stream) events.push(event.type);
  const reply = await stream.result();
  assert.equal(reply.stopReason, "stop", reply.errorMessage);
  assert.equal(reply.provider, ID);
  assert.equal(events[0], "start");
  assert.ok(events.includes("thinking_delta"));
  assert.ok(events.includes("text_delta"));
  assert.equal(events.at(-1), "done");
  assert.equal(observed, 4);
  assert.equal(reply.content.find(c => c.type === "thinking")?.thinking, "Thinking…");
  assert.equal(reply.content.find(c => c.type === "text")?.text, "Hello!");
  assert.equal(reply.usage.input, 22);
  assert.equal(reply.usage.cacheRead, 8);
  assert.equal(reply.usage.output, 5);
  assert.equal(reply.usage.totalTokens, 35);
});

test("tool arguments stream in fragments and the result goes back into the transcript", async t => {
  const { pi, client, model } = await signedIn();
  t.after(() => client.close());
  const context = prompt("call");
  context.tools = [{ name: "read", description: "Read a file", parameters: {
    type: "object", properties: { path: { type: "string" } }, required: ["path"],
  } }];
  const reply = await pi.completeSimple(model, context, { onPayload(body) {
    const json = JSON.parse(JSON.stringify(body));
    assert.equal(json.tools[0].function.name, "read");
    assert.equal(json.reasoning, false);
  } });
  assert.equal(reply.stopReason, "toolUse", reply.errorMessage);
  const call = reply.content[0];
  assert.ok(call?.type === "toolCall");
  assert.deepEqual(call.arguments, { path: "file" });
  context.messages.push(reply, { role: "toolResult", toolCallId: call.id, toolName: call.name,
    content: [{ type: "text", text: "from the file" }], isError: false, timestamp: 2 });
  const final = await pi.completeSimple(model, context, { onPayload(body) {
    const json = JSON.parse(JSON.stringify(body));
    assert.equal(json.messages.at(-1).tool_call_id, call.id);
  } });
  assert.equal(final.stopReason, "stop", final.errorMessage);
  assert.equal(final.content.find(c => c.type === "text")?.text, "Hello from the file");
});

test("Responses uses stateless input, mandatory reasoning and usage", async t => {
  const { pi, client } = await signedIn();
  t.after(() => client.close());
  const model = pi.getModel(ID, "test-responses")!;
  assert.deepEqual(getSupportedThinkingLevels(model), ["low", "high"]);
  const reply = await pi.complete(model, prompt("test"), {
    onPayload(body) {
      const json = JSON.parse(JSON.stringify(body));
      assert.ok(Array.isArray(json.input));
      assert.equal(json.store, false);
      assert.equal(json.include, undefined);
      assert.deepEqual(json.reasoning, { effort: "low" });
    },
  });
  assert.equal(reply.stopReason, "stop", reply.errorMessage);
  assert.equal(reply.content.find(c => c.type === "text")?.text, "Done");
  assert.equal(reply.usage.totalTokens, 65);
});

test("stream errors preserve context limits and reject truncated data", async t => {
  const { client, model, pi } = await signedIn();
  t.after(() => client.close());
  for (const [input, message] of [["fail", /context_length_exceeded/], ["truncated", /finish|stop/i],
    ["disconnect", /GigaCode CLI/]] as const) {
    const result = await pi.completeSimple(model, prompt(input), { maxRetries: 0 });
    assert.equal(result.stopReason, "error", input);
    assert.match(result.errorMessage!, message);
  }
  fixture.configure({ fail: "Bearer private-value https://test.invalid/?code=123" });
  const result = await pi.completeSimple(model, prompt("hello"), { maxRetries: 0 });
  assert.equal(result.stopReason, "error");
  assert.doesNotMatch(result.errorMessage!, /private-value|123/);
});

test("cancellation of a streaming request leaves concurrent turns usable", { timeout: 5000 }, async t => {
  const { pi, client, model } = await signedIn();
  t.after(() => client.close());
  const controller = new AbortController();
  const hung = pi.streamSimple(model, prompt("hold"), { signal: controller.signal });
  const other = pi.completeSimple(model, prompt("ok"));
  for await (const event of hung) if (event.type === "text_delta") controller.abort();
  assert.equal((await hung.result()).stopReason, "aborted");
  assert.equal((await other).stopReason, "stop");
});

test("toggle-only models and fallback output limits", () => {
  const [model] = toModels({ defaultModel: "old", models: [{
    id: "toggle", owner: null, description: "", contextWindowSize: 8192, image: false,
    reasoning: { toggleOnly: true }, sampling: {},
  }] });
  assert.ok(model);
  assert.equal(model.name, "toggle");
  assert.deepEqual(getSupportedThinkingLevels(model), ["off", "medium"]);
  assert.deepEqual(adaptPayload(model, {}, "high"), { reasoning: {} });
  assert.deepEqual(adaptPayload(model, {}, "off"), { reasoning: false });
  assert.equal(model.maxTokens, 8192);
  assert.throws(() => toModels({ defaultModel: "", models: [] }), /empty/);
});

test("optional accounts are feature-gated and account details stay in the CLI", async t => {
  const { client } = await signedIn();
  t.after(() => client.close());
  assert.deepEqual(await client.accounts(), []);
  fixture.configure({ features: ["ai_factory", "rmr"] });
  const accounts = await client.accounts();
  assert.equal(accounts.length, 2);
  const [cloud, router] = accounts;
  assert.ok(cloud && router);
  assert.equal(router.balance, "125.25");
  assert.equal(cloud.canConnect, true);
  assert.equal(cloud.connected, false);
  assert.equal(router.connected, true);
  assert.doesNotMatch(JSON.stringify(accounts), /private|email/);
  assert.equal(await client.connect("cloud", false), "https://example.invalid/cloud");
});

test("different deployments cannot restore each other's models or expose the endpoint in the cache", async t => {
  const previous = process.env.GIGACODE_LLM_CONFIG_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.GIGACODE_LLM_CONFIG_URL;
    else process.env.GIGACODE_LLM_CONFIG_URL = previous;
  });
  process.env.GIGACODE_LLM_CONFIG_URL = "https://private.example.invalid/config?tenant=private";
  const { credentials, modelsStore, client } = await signedIn();
  t.after(() => client.close());
  const first = await modelsStore.read(ID);
  assert.ok(first?.source);
  assert.doesNotMatch(JSON.stringify(first), /private|tenant/);

  process.env.GIGACODE_LLM_CONFIG_URL = "https://second.example.invalid/config";
  const second = createModels({ credentials, modelsStore });
  const other = new GigaCodeClient();
  t.after(() => other.close());
  second.setProvider(createProvider(other));
  await second.refresh({ allowNetwork: false });
  assert.deepEqual(second.getModels(ID), []);

  fixture.configure({ features: [] });
  const refreshed = await second.refresh();
  assert.equal(refreshed.errors.size, 0);
  assert.deepEqual(second.getModels(ID).map(model => model.id), ["test-chat"]);
  assert.notEqual((await modelsStore.read(ID))?.source, first.source);
});

test("a forced refresh validates the catalog before replacing the last working models", async t => {
  const { pi, client, modelsStore } = await signedIn();
  t.after(() => client.close());
  const original = await modelsStore.read(ID);
  fixture.configure({ models: [{
    id: "bad", description: "Invalid", contextWindowSize: -1, sampling: {}, capabilities: { modalities: [] },
  }] });

  assert.equal((await pi.refresh()).errors.size, 0, "a fresh cache skips network requests");
  const forced = await pi.refresh({ force: true });
  assert.match(forced.errors.get(ID)?.message ?? "", /context window/);
  assert.deepEqual(await modelsStore.read(ID), original);
  assert.equal(pi.getProvider(ID)?.getDefaultModelId?.(), "test-chat");
});

test("invalid token limits fall back to the next supported field and payload edits preserve the original", () => {
  const [model] = toModels({ defaultModel: "test", models: [{
    id: "test", owner: null, description: "Test", contextWindowSize: 1024, image: false,
    sampling: { max_output_tokens: -1, max_completion_tokens: 0, max_tokens: 512, top_p: 0.8 },
    reasoning: { efforts: ["unknown"] },
  }] });
  assert.ok(model);
  assert.equal(model.maxTokens, 512);
  assert.equal(model.reasoning, false);
  assert.deepEqual(model.samplingParams, { top_p: 0.8 });
  const payload = Object.freeze({ reasoning: true, reasoning_effort: "high", include: [], input: "hello" });
  assert.deepEqual(adaptPayload(model, payload), { input: "hello" });
  assert.throws(() => adaptPayload(model, []), /JSON object/);
});
