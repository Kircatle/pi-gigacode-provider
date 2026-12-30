import { randomUUID } from "node:crypto";
import type {
  AnyModel,
  OAuthCredential,
  Provider,
  StreamOptions,
  ThinkingLevel,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi, openAIResponsesApi } from "@earendil-works/pi-ai/compat";
import type { GigaCodeClient } from "./client.ts";
import { catalogueSource } from "./installation.ts";
import { adaptPayload, BASE_URL, ID, toModels, type GigaApi, type GigaModel } from "./models.ts";

type Client = Pick<GigaCodeClient, "chat" | "catalogue" | "close">;

const CACHE_TTL_MS = 15 * 60_000;
const apis = {
  "openai-completions": { sdk: openAICompletionsApi(), wire: "chat-completions" },
  "openai-responses": { sdk: openAIResponsesApi(), wire: "responses" },
} as const;

function isGigaModel(model: AnyModel): model is GigaModel {
  return model.provider === ID && (!model.type || model.type === "chat") && Object.hasOwn(apis, model.api);
}

// Only a link marker goes into Pi's credential store. The CLI owns the tokens.
function linkedAccount(): OAuthCredential {
  return { type: "oauth", access: ID, refresh: ID, expires: Number.MAX_SAFE_INTEGER };
}

function transport(client: Client, model: GigaModel, options: StreamOptions = {}, level?: ThinkingLevel) {
  const session = options.sessionId || randomUUID();
  return {
    ...options,
    apiKey: ID,
    // Discard SDK headers and URLs. The CLI chooses the endpoint and authenticates.
    fetch: async (_url, init) => {
      if (init?.method !== "POST" || typeof init.body !== "string") {
        throw new Error("Expected a POST request with a JSON body for GigaCode.");
      }
      return client.chat({
        type: "chat",
        model: model.id,
        api: apis[model.api].wire,
        session,
        body: init.body,
      }, init.signal);
    },
    onPayload: async (payload, current) => {
      const body = adaptPayload(model, payload, level);
      const replacement = await options.onPayload?.(body, current);
      return replacement === undefined ? body : replacement;
    },
  } satisfies StreamOptions;
}

export function createProvider(client: Client): Provider<GigaApi> {
  const source = catalogueSource();
  let models: GigaModel[] = [];
  let pendingLogin: GigaModel[] | undefined;

  return {
    id: ID,
    name: "GigaCode",
    baseUrl: BASE_URL,
    chatApis: Object.keys(apis),
    auth: {
      oauth: {
        name: "GigaCode",
        loginLabel: "GigaCode CLI",
        async login({ signal, notify }) {
          notify({ type: "progress", message: "Checking your GigaCode CLI session…" });
          const catalogue = await client.catalogue(signal, url => notify({
            type: "auth_url", url, instructions: "Use your browser to sign in, then return to Pi.",
          }));
          signal.throwIfAborted();
          pendingLogin = toModels(catalogue);
          return linkedAccount();
        },
        async refresh(_credential, signal) {
          await client.catalogue(signal);
          return linkedAccount();
        },
        async toAuth() { return { apiKey: ID }; },
      },
    },
    getModels: () => models,
    getDefaultModelId: () => models[0]?.id,

    async refreshModels({ allowNetwork, credential, stored, force, publish, signal }) {
      if (credential?.type !== "oauth") {
        if (!models.length && !stored && !pendingLogin) return;
        await publish({
          persist: null,
          update() {
            models = [];
            pendingLogin = undefined;
            client.close();
          },
        });
        return;
      }

      // Pi runs a cache-only phase before each network refresh. A successful
      // sign-in already fetched the catalog and takes precedence in either phase.
      const cached = stored?.source === source ? stored : undefined;
      if (!pendingLogin) {
        if (!allowNetwork) {
          if (cached) await publish({ update() { models = cached.models.filter(isGigaModel); } });
          return;
        }
        const age = Date.now() - (cached?.checkedAt ?? 0);
        if (!force && models.length && age >= 0 && age < CACHE_TTL_MS) return;
      }

      const next = pendingLogin ?? toModels(await client.catalogue(signal));
      await publish({
        persist: { models: next, checkedAt: Date.now(), source },
        update() {
          models = next;
          if (pendingLogin === next) pendingLogin = undefined;
        },
      });
    },

    stream(model, context, options) {
      const { sdk } = apis[model.api];
      return sdk.stream(model, context, transport(client, model, options, options?.reasoningEffort));
    },
    streamSimple(model, context, options) {
      const { sdk } = apis[model.api];
      return sdk.streamSimple(model, context, transport(client, model, options, options?.reasoning));
    },
  };
}
