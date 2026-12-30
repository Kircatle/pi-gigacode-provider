import type { ModelDescriptor, Owner, WireApi } from "./protocol.ts";

// Only the parts of the private GigaCode API that the adapter consumes.
// These objects stay in the worker. The narrower IPC types live in protocol.ts.
export interface CliCatalogue {
  features: string[];
  defaultModel: string;
  models: Array<Omit<ModelDescriptor, "image" | "reasoning"> & {
    capabilities: {
      modalities: string[];
      reasoning?: ModelDescriptor["reasoning"];
    };
  }>;
}

interface CliAccount {
  connected: boolean;
  hasConnectUrl: boolean;
  balance?: string | null;
  tierName?: string | null;
  error?: unknown;
}

interface Effects {
  openBrowser(url: string): Promise<unknown>;
}

interface Challenge {
  url: string;
  cancel(): void;
}

interface AccountParams {
  owner: Owner;
  authPresentation: "interactive";
}

export interface CliBackend {
  createProcessLocalBackendEffects(options: {
    loadUndici(): Promise<unknown>;
    openBrowserSecurely(url: string): Promise<void>;
  }): Effects;
  bootstrapProcessLocalBackend(effects: Effects): () => void | Promise<void>;
  registerBackendAuthChallengeHandler(handler: (challenge: Challenge) => void): () => void;
  loadBackendModelCatalogue(mode: "interactive", refresh?: boolean): Promise<CliCatalogue>;
  resolveBackendModelSource(catalogue: CliCatalogue, settings: object): unknown;
  hiddenBackendOwnerGroups(source: unknown): ReadonlySet<string>;
  backendProviderIdForOwner(owner: string): string;
  createBackendOpenAIFetch(session: string, mode: "interactive", api: WireApi): typeof fetch;
  requestBackend(method: "provider.getStatus", params: AccountParams, signal: AbortSignal): Promise<CliAccount>;
  requestBackend(method: "provider.signInUrl", params: AccountParams, signal: AbortSignal): Promise<{
    ok: boolean;
    url?: string;
  }>;
}
