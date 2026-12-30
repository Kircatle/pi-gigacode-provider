import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { GigaCodeClient } from "../src/client.ts";
import type { ChatRequest } from "../src/protocol.ts";
import { makeFixture } from "./fixture.ts";

const fixture = makeFixture();
Object.assign(process.env, fixture.env);
after(() => rmSync(fixture.root, { recursive: true, force: true, maxRetries: 5 }));

function setup(t: TestContext) {
  fixture.configure();
  const client = new GigaCodeClient();
  t.after(() => client.close());
  return client;
}

function chat(content: string): ChatRequest {
  return {
    type: "chat",
    api: "chat-completions",
    model: "test-chat",
    session: "test-session",
    body: JSON.stringify({ messages: [{ role: "user", content }] }),
  };
}

test("the worker only reads a chunk when the consumer asks for it", { timeout: 5000 }, async t => {
  const client = setup(t);
  const allow = (count: number) => writeFileSync(join(fixture.env.GIGACODE_HOME, "reads"), String(count));
  allow(0);
  const response = await client.chat(chat("paced"));
  assert.ok(response.body);
  const reader = response.body.getReader();
  for (const chunk of [1, 2, 3]) {
    allow(chunk);
    const { done, value } = await reader.read();
    assert.equal(done, false);
    assert.ok(value);
    assert.deepEqual([...value], [chunk]);
  }
  allow(4);
  assert.equal((await reader.read()).done, true);
});

test("completed requests reuse a worker and sensitive response headers stay in the CLI", async t => {
  const client = setup(t);
  const first = await client.chat(chat("headers"));
  assert.equal(first.headers.get("x-request-id"), "test-session");
  assert.doesNotMatch(JSON.stringify(Object.fromEntries(first.headers)), /private/);
  assert.equal(await first.text(), "ok");

  const empty = await client.chat(chat("empty"));
  assert.equal(empty.status, 204);
  assert.equal(empty.body, null);

  const last = await client.chat(chat("headers"));
  const pid = first.headers.get("x-worker-pid");
  assert.ok(pid);
  assert.equal(last.headers.get("x-worker-pid"), pid);
  assert.equal(await last.text(), "ok");
});

test("cancelling a response discards its worker and shutdown interrupts pending reads", { timeout: 5000 }, async t => {
  const client = setup(t);
  const first = await client.chat(chat("headers"));
  await first.body?.cancel();
  const next = await client.chat(chat("headers"));
  assert.notEqual(first.headers.get("x-worker-pid"), next.headers.get("x-worker-pid"));
  await next.text();

  const streaming = await client.chat(chat("hold"));
  assert.ok(streaming.body);
  const reader = streaming.body.getReader();
  await reader.read();
  await reader.read();
  const pending = reader.read();
  client.close();
  await assert.rejects(pending, { name: "AbortError" });
  client.close();
});

test("account cancellation propagates and a background challenge never launches sign-in", async t => {
  const client = setup(t);
  const aborted = AbortSignal.abort();
  await assert.rejects(client.accounts(aborted), { name: "AbortError" });
  await assert.rejects(client.connect("cloud", false, aborted), { name: "AbortError" });
  fixture.configure({ authorize: true });
  await assert.rejects(client.accounts(), /\/login/);
  fixture.configure();
  assert.deepEqual(await client.accounts(), []);
});
