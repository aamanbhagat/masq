import assert from "node:assert/strict";
import { test } from "node:test";
import { phoneIsChanging, phoneProxies, phoneStateLabel, type PoolProxy } from "./models.ts";

test("aPhonesStateReadsAsAPersonWouldSayIt", () => {
  assert.equal(phoneStateLabel("ready"), "Running");
  assert.equal(phoneStateLabel("stopped"), "Stopped");
  assert.equal(phoneStateLabel("creating"), "Starting");
  assert.equal(phoneStateLabel("assigned"), "Starting");
  assert.equal(phoneStateLabel("something-new"), "Unknown");
  assert.ok(phoneIsChanging("creating") && phoneIsChanging("resetting"));
  assert.ok(!phoneIsChanging("ready") && !phoneIsChanging("stopped") && !phoneIsChanging("terminated"));
});

test("onlySocks5ProxiesWithALoginAreOfferedToAPhone", () => {
  const pool = (address: string): PoolProxy => ({ id: address, address, change_url: "", created_at: "", check: null, used_by: [] });
  const offered = phoneProxies([
    pool("socks5://u:p@h:1080"), pool(" SOCKS5H://u:p@h:1081 "), pool("socks5://h:1080"), pool("http://u:p@h:8080"), pool("h:3128"),
  ]).map((p) => p.address.trim());
  assert.deepEqual(offered, ["socks5://u:p@h:1080", "SOCKS5H://u:p@h:1081"]);
});
