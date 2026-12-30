// Optional integration check. Run the installed CLI's own modules in its Node
// runtime. Only synthetic config and SSE responses, with no network or browser.
import assert from "node:assert/strict";
import { loadBackend } from "../src/loader.mjs";
import { projectCatalogue, providerAccounts, providerSignIn } from "../src/backend.mjs";

const { backend, configure, effects } = await loadBackend(process.argv[2]);
const origin = "https://stub.example.invalid";
const browserUrl = "https://sso.example.invalid/browser";
const modelOrigin = "https://models.example.invalid";
const config = {
  features: ["ai_factory", "responses", "reasoning_controls"],
  infra: { account: { connect_ai_factory_url: { url: origin + "/link" } } },
  chat: {
    default_model: "test",
    models: [
      { model: "disabled", owner: "red_mad_router", description: "Disabled" },
      { model: "test", description: "Chat", plugin_side: { context_window_size: 65536 },
        capabilities: { modalities: ["image"], reasoning: {
          thinking: true, efforts: ["low", "high"], disableField: "enable_thinking",
        } } },
      { model: "responses", description: "Responses", owner: "cloud", wire_api: "responses" },
    ],
  },
  responses: { url: modelOrigin + "/responses" },
};
let needsLogin = true;
let challenged = false;
let firstRequest = true;
const requests = [];
const endpoints = [];
const close = backend.bootstrapProcessLocalBackend({
  ...effects,
  openBrowser: async () => assert.fail("The backend attempted to open a browser"),
  fetchRequest: async (url, init) => {
    const { origin: requestOrigin, pathname: path, href } = new URL(url);
    if (path === "/api/v2/config") {
      assert.equal(requestOrigin, origin);
      if (!needsLogin) return Response.json(config);
      return new Response("", { status: 401, headers: { "x-authorization-url": origin + "/sign-in" } });
    }
    if (path === "/sign-in") {
      assert.equal(requestOrigin, origin);
      return Response.json({ error: "authorization_pending" }, {
        status: 401, headers: { "x-signin-gitverse": browserUrl },
      });
    }
    assert.equal(init.headers["x-session-id"], "test-session");
    endpoints.push(href);
    requests.push(JSON.parse(init.body));
    if (firstRequest) {
      firstRequest = false;
      return new Response("", { status: 401 });
    }
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  },
});

const unsubscribe = backend.registerBackendAuthChallengeHandler(challenge => {
  challenged = challenge.url === browserUrl;
  challenge.cancel();
});

try {
  configure();
  await assert.rejects(backend.loadBackendModelCatalogue("interactive"), { name: "AbortError" });
  assert.ok(challenged);
  needsLogin = false;
  const catalogue = await backend.loadBackendModelCatalogue("interactive");
  const projected = projectCatalogue(backend, catalogue);
  assert.deepEqual(projected.models.map(m => m.id), ["test", "responses"]);
  assert.equal(projected.models[0].contextWindowSize, 65536);
  assert.equal(projected.models[0].image, true);
  assert.equal(projected.models[1].wireApi, "responses");
  const signal = AbortSignal.timeout(3000);
  const accounts = await providerAccounts(backend, catalogue, signal);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].connected, true);
  const link = await providerSignIn(backend, "cloud", signal);
  assert.equal(new URL(link).pathname, "/link");

  async function checkRequest(api, payload) {
    const fetch = backend.createBackendOpenAIFetch("test-session", "interactive", api);
    const response = await fetch("https://unused.invalid", {
      method: "POST", body: JSON.stringify({ ...payload, stream: true }), signal,
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "data: [DONE]\n\n");
  }
  await checkRequest("chat-completions", {
    model: "test", messages: [{ role: "user", content: "Hello" }], reasoning: { effort: "high" },
  });
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(requests[0].reasoning_effort, "high");
  assert.equal(requests[0].enable_thinking, true);
  await checkRequest("responses", {
    model: "responses", input: [{ role: "user", content: "Hello" }], store: false,
  });
  assert.equal(requests.length, 3);

  // A private deployment can move both model APIs to a dedicated host.
  config.chat.url = modelOrigin + "/chat/completions";
  await backend.loadBackendModelCatalogue("interactive", true);
  await checkRequest("chat-completions", {
    model: "test", messages: [{ role: "user", content: "Hello" }],
  });
  assert.deepEqual(endpoints, [
    origin + "/api/v2/chat/completions",
    origin + "/api/v2/chat/completions", // Retry after a 401.
    config.responses.url,
    config.chat.url,
  ]);
} finally {
  unsubscribe();
  await close();
}
