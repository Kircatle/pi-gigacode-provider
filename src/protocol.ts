// The only data shared by Pi and the CLI process. Keep this module type-only.
export type WireApi = "chat-completions" | "responses";
export type Owner = "cloud" | "red_mad_router";

export interface Account {
  owner: Owner;
  connected: boolean;
  canConnect: boolean;
  unavailable: boolean;
  balance?: string | null;
  tier?: string | null;
}

export interface ModelDescriptor {
  id: string;
  description: string;
  owner: string | null;
  wireApi?: WireApi;
  image: boolean;
  contextWindowSize: number;
  sampling: Record<string, number | boolean>;
  reasoning?: {
    toggleOnly?: boolean;
    efforts?: string[];
    canDisable?: boolean;
  };
}

export interface Catalogue {
  models: ModelDescriptor[];
  defaultModel: string;
}

export interface ChatRequest {
  type: "chat";
  model: string;
  api: WireApi;
  session: string;
  body: string;
}

export type Command =
  | { type: "catalogue"; login: boolean }
  | { type: "accounts" }
  | { type: "connect"; owner: Owner; openBrowser: boolean }
  | ChatRequest;

// Each pull authorizes one chunk. A worker handles one command at a time.
export type WorkerRequest = Command | { type: "pull" };

export type Result =
  | { type: "catalogue"; catalogue: Catalogue }
  | { type: "accounts"; accounts: Account[] }
  | { type: "connect"; url: string };

export type WorkerReply =
  | Result
  | { type: "auth"; url: string }
  | { type: "response"; status: number; headers: Record<string, string>; hasBody: boolean }
  | { type: "data"; data: string }
  | { type: "end" }
  | { type: "error"; message: string };
