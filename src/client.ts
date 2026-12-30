import { WorkerPool } from "./connection.ts";
import type { ChatRequest, Owner } from "./protocol.ts";

const REQUEST_TIMEOUT = 30_000;
const SIGN_IN_TIMEOUT = 5 * 60_000;

function withTimeout(signal?: AbortSignal, duration = REQUEST_TIMEOUT) {
  const timeout = AbortSignal.timeout(duration);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export class GigaCodeClient {
  private readonly workers = new WorkerPool();

  close() {
    this.workers.close();
  }

  async catalogue(signal: AbortSignal, onAuth?: (url: string) => void) {
    const deadline = withTimeout(signal, onAuth ? SIGN_IN_TIMEOUT : REQUEST_TIMEOUT);
    const reply = await this.workers.run({ type: "catalogue", login: Boolean(onAuth) }, deadline, onAuth);
    return reply.catalogue;
  }

  async accounts(signal?: AbortSignal) {
    const reply = await this.workers.run({ type: "accounts" }, withTimeout(signal));
    return reply.accounts;
  }

  async connect(owner: Owner, openBrowser: boolean, signal?: AbortSignal) {
    const reply = await this.workers.run({ type: "connect", owner, openBrowser }, withTimeout(signal));
    return reply.url;
  }

  async chat(request: ChatRequest, signal?: AbortSignal | null): Promise<Response> {
    try {
      const reply = await this.workers.run(request, signal);
      return reply.response;
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) throw error;
      // The SDK wraps exceptions from fetch as retriable connection errors.
      // Return local setup and authentication errors to Pi without retrying.
      const message = error instanceof Error ? error.message : "GigaCode CLI error";
      return Response.json({ error: { message } }, { status: 400 });
    }
  }
}
