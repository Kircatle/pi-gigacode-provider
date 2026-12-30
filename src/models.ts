import {
  clampThinkingLevel,
  type Model,
  type ModelThinkingLevel,
  type ThinkingLevelMap,
} from "@earendil-works/pi-ai";
import type { Catalogue, ModelDescriptor } from "./protocol.ts";

export const ID = "gigacode";
// Pi requires a base URL. The CLI alone resolves the actual API endpoints.
export const BASE_URL = "https://gigacode.invalid/v1";
export type GigaApi = "openai-completions" | "openai-responses";
export type GigaModel = Model<GigaApi>;

const DEFAULT_OUTPUT_LIMIT = 8192;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const SAMPLING_KEYS = [
  "temperature", "top_p", "top_k", "presence_penalty", "frequency_penalty", "repetition_penalty",
] as const;

function thinkingLevels(capabilities: ModelDescriptor["reasoning"]): ThinkingLevelMap | undefined {
  if (!capabilities) return undefined;
  const { toggleOnly, efforts, canDisable } = capabilities;
  if (!toggleOnly && !EFFORTS.some(level => efforts?.includes(level))) return undefined;

  const map: ThinkingLevelMap = { minimal: null };
  if (canDisable === false) map.off = null;
  for (const level of EFFORTS) {
    if (toggleOnly) map[level] = level === "medium" ? "enabled" : null;
    else map[level] = efforts?.includes(level) ? level : null;
  }
  return map;
}

function isTokenLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function samplingParams(sampling: ModelDescriptor["sampling"]) {
  const params: Record<string, number> = {};
  for (const key of SAMPLING_KEYS) {
    const value = sampling[key];
    if (typeof value === "number" && Number.isFinite(value)) params[key] = value;
  }
  return params;
}

function toModel(entry: ModelDescriptor): GigaModel {
  const { id, description, owner, contextWindowSize, sampling, image } = entry;
  if (!id.trim() || !isTokenLimit(contextWindowSize)) {
    throw new Error("GigaCode returned an invalid model ID or context window.");
  }

  const responses = entry.wireApi === "responses";
  const thinkingLevelMap = thinkingLevels(entry.reasoning);
  const limit = [sampling.max_output_tokens, sampling.max_completion_tokens, sampling.max_tokens].find(isTokenLimit);
  return {
    type: "chat",
    id,
    name: description || id,
    provider: ID,
    baseUrl: BASE_URL,
    api: responses ? "openai-responses" : "openai-completions",
    ...(owner ? { label: owner } : {}),
    input: image ? ["text", "image"] : ["text"],
    contextWindow: contextWindowSize,
    maxTokens: Math.min(limit ?? DEFAULT_OUTPUT_LIMIT, contextWindowSize),
    reasoning: Boolean(thinkingLevelMap),
    thinkingLevelMap,
    samplingParams: samplingParams(sampling),
    // Pi reports USD. GigaCode does not publish a per-token USD price here.
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    compat: responses
      ? { supportsStrictMode: false, promptCacheKeyMode: "disabled", supportsMaxOutputTokens: true }
      : {
          supportsStore: false,
          supportsDeveloperRole: false,
          supportsStrictMode: false,
          supportsReasoningEffort: false,
          requiresNonNullAssistantContent: true,
          maxTokensField: isTokenLimit(sampling.max_completion_tokens) ? "max_completion_tokens" : "max_tokens",
        },
  };
}

export function toModels({ models, defaultModel }: Catalogue): GigaModel[] {
  if (!models.length) throw new Error("The GigaCode model catalog is empty.");
  const result = models.map(toModel);
  // Store the default first so an offline restore preserves the account preference.
  const index = result.findIndex(model => model.id === defaultModel);
  if (index > 0) result.unshift(...result.splice(index, 1));
  return result;
}

export function adaptPayload(model: GigaModel, payload: unknown, requested: ModelThinkingLevel = "off") {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Expected a JSON object for the GigaCode request.");
  }

  // The backend translates this neutral selection to the model's wire format.
  const body: Record<string, unknown> = { ...payload };
  delete body.reasoning_effort;
  delete body.reasoning;
  delete body.include;
  if (!model.reasoning) return body;

  const level = clampThinkingLevel(model, requested);
  if (level === "off") body.reasoning = false;
  else if (model.thinkingLevelMap?.[level] === "enabled") body.reasoning = {};
  else body.reasoning = { effort: level };
  return body;
}
