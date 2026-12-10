import assert from "node:assert/strict";
import { test } from "node:test";
import { minutesText, phoneIsChanging, phoneProxies, phoneStateLabel, phoneTimeLeft, type Phone, type PoolProxy } from "./models.ts";

test("aPhonesStateReadsAsAPersonWouldSayIt", () => {
  assert.equal(phoneStateLabel("ready"), "Running");
  assert.equal(phoneStateLabel("stopped"), "Stopped");
  assert.equal(phoneStateLabel("creating"), "Starting");
  assert.equal(phoneStateLabel("assigned"), "Starting");
  assert.equal(phoneStateLabel("something-new"), "Unknown");
  assert.equal(phoneStateLabel("stopping"), "Stopping");
  assert.ok(phoneIsChanging("creating") && phoneIsChanging("resetting") && phoneIsChanging("stopping"));
  assert.ok(!phoneIsChanging("ready") && !phoneIsChanging("stopped") && !phoneIsChanging("terminated"));
});

test("onlySocks5ProxiesWithALoginAreOfferedToAPhone", () => {
  const pool = (address: string): PoolProxy => ({ id: address, address, change_url: "", created_at: "", check: null, used_by: [], name: "", mobilerun_id: "" });
  const offered = phoneProxies([
    pool("socks5://u:p@h:1080"), pool(" SOCKS5H://u:p@h:1081 "), pool("socks5://h:1080"), pool("http://u:p@h:8080"), pool("h:3128"),
  ]).map((p) => p.address.trim());
  assert.deepEqual(offered, ["socks5://u:p@h:1080", "SOCKS5H://u:p@h:1081"]);
});

test("aPhonesTimeLeftIsTheSoonerOfItsIdleStopAndItsEnd", () => {
  const now = Date.parse("2026-12-05T10:00:00Z");
  const phone = (p: Partial<Phone>): Phone => ({
    id: "a", name: "", state: "ready", state_message: "", platform: "android", device_type: "", stream_url: "", created_at: "", ...p,
  });
  // Used 10 minutes ago with a 30-minute idle stop: 20 minutes left.
  const idle = phone({ idle_timeout_minutes: 30, last_activity_at: "2026-12-05T09:50:00Z" });
  assert.deepEqual(phoneTimeLeft(idle, now), { kind: "idle", minutes: 20 });
  // Deleted sooner than that: the end wins.
  assert.deepEqual(phoneTimeLeft({ ...idle, terminates_at: "2026-12-05T10:05:30Z" }, now), { kind: "ends", minutes: 6 });
  // A stopped phone's idle clock doesn't run; one past due reads 0, not less.
  assert.equal(phoneTimeLeft({ ...idle, state: "stopped" }, now), null);
  assert.deepEqual(phoneTimeLeft(phone({ idle_timeout_minutes: 5, last_activity_at: "2026-12-05T09:00:00Z" }), now), { kind: "idle", minutes: 0 });
  // No timer, no end, or a date Masq can't read: no clock.
  assert.equal(phoneTimeLeft(phone({}), now), null);
  assert.equal(phoneTimeLeft(phone({ terminates_at: "soon" }), now), null);
  assert.deepEqual([minutesText(12), minutesText(60), minutesText(65), minutesText(3 * 24 * 60)], ["12 min", "1 h", "1 h 5 min", "3 days"]);
});
