import assert from "node:assert/strict";
import { test } from "node:test";
import { manageAccounts } from "../src/accounts.ts";
import type { Account } from "../src/protocol.ts";

const cloud: Account = { owner: "cloud", connected: false, canConnect: true, unavailable: false };

test("the sign-in link appears only in the confirmation dialog, and a confirmed account triggers refresh", async () => {
  const signal = new AbortController().signal;
  const notifications: string[] = [];
  const link = "https://login.example.invalid/link?code=private";
  let connected = false;

  const refresh = await manageAccounts({
    async accounts(current) {
      assert.equal(current, signal);
      return [{ ...cloud, connected }];
    },
    async connect(owner, openBrowser, current) {
      assert.equal(owner, "cloud");
      assert.equal(openBrowser, true);
      assert.equal(current, signal);
      return link;
    },
  }, {
    signal, hasUI: true, mode: "tui",
    ui: {
      async select(summary, choices, options) {
        assert.equal(options?.signal, signal);
        assert.equal(summary, "Cloud.ru · not connected");
        assert.deepEqual(choices, ["Connect Cloud.ru", "Close"]);
        return choices[0];
      },
      async confirm(_title, message, options) {
        assert.equal(options?.blockedKind, "auth");
        assert.equal(options.signal, signal);
        assert.ok(message.includes(link));
        connected = true;
        return true;
      },
      notify(message) { notifications.push(message); },
    },
  });
  assert.equal(refresh, true);
  assert.deepEqual(notifications, ["Cloud.ru · connected"]);
});

test("closing the menu, an unverified account, and noninteractive status never trigger a refresh", async () => {
  for (const action of ["close", "unverified", "status"]) {
    let links = 0;
    const refresh = await manageAccounts({
      async accounts() { return [cloud]; },
      async connect() { links++; return "https://example.invalid/private"; },
    }, {
      signal: undefined, hasUI: action !== "status", mode: "rpc",
      ui: {
        async select() { return action === "close" ? undefined : "Connect Cloud.ru"; },
        async confirm() { return true; },
        notify(message) { assert.doesNotMatch(message, /private/); },
      },
    });
    assert.equal(refresh, false);
    assert.equal(links, action === "unverified" ? 1 : 0);
  }
});
