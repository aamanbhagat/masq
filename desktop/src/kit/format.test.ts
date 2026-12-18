// Port of app/Tests/MasqKitTests/KitTests.swift: JSONTests and FormatTests (and the key case of ReviewFixTests.swift).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deepEqual, hasProxySession, isoString, keyUsage, clearcoteUsage, maskKey, parseDate, parseTable, proxyLabel, ruleText, timeAgo, updateNotice, withNewProxySession } from "./format.ts";
import { jsonText, parseJSON, setKey, textOf, type JSONObject } from "./json.ts";
import { decodeSchedule, newSchedule, profileFields, type Profile, type RuntimeInfo, type StatusInfo } from "./models.ts";

describe("JSONTests", () => {
  test("objectsKeepTheOrderKeysWereAddedIn", () => {
    const o: JSONObject = { zeta: 1, alpha: 2 };
    o.mid = 3;
    assert.deepEqual(Object.keys(o), ["zeta", "alpha", "mid"]);
    setKey(o, "alpha", undefined);
    o.zeta = "changed";
    assert.deepEqual(Object.keys(o), ["zeta", "mid"]);
    assert.deepEqual(Object.values(o), ["changed", 3]);
    assert.ok(deepEqual(o, { mid: 3, zeta: "changed" }), "the order of keys doesn't make two objects differ");
    assert.equal(jsonText(o), `{"mid":3,"zeta":"changed"}`, "as text, keys are sorted");
  });

  test("textRoundTripsEveryKindOfValue", () => {
    const text = `{"a":[1,2.5,true,null,"x"],"b":{"c":"d/e"}}`;
    assert.equal(jsonText(parseJSON(text)), text);
    assert.ok(textOf(3.0) === "3" && textOf(-2) === "-2" && textOf(null) === "");
  });

  test("profilesDecodeAndTheirFieldsEncodeBack", () => {
    const wire = `{"id":"p1","user_data_dir":"/tmp/p1","created_at":"x","updated_at":"x","last_launched_at":null,"name":"Shop","engine":"aliasmode-firefox","group_id":null,"fingerprint_seed":48213,"proxy":"","timezone":"","locale":"","geoip":true,"screen_w":1512,"screen_h":982,"gpu_mode":"auto","gpu_vendor":"","gpu_renderer":"","humanize":true,"human_preset":"default","auto_launch":false,"capture_preview":false,"restore_tabs":true,"allow_3p_cookies":true,"transparent_proxy":false,"portable_cookies":false,"search_engine":"google","tags":[{"tag":"vip","color":"#7c6cf6"}],"extension_paths":[],"launch_args":[],"start_urls":[],"notes":""}`;
    const p = JSON.parse(wire) as Profile;
    assert.ok(p.name === "Shop" && p.engine === "aliasmode-firefox" && p.fingerprint_seed === 48213 && p.allow_3p_cookies);
    const back = profileFields(p) as unknown as Record<string, unknown>;
    assert.ok(back.allow_3p_cookies === true && back.fingerprint_seed === 48213 && back.human_preset === "default");
    assert.ok(!("group_id" in back), "no group is sent as no key at all, which the core reads as none");
    assert.ok(!("id" in back) && !("created_at" in back), "only the fields");
  });

  test("schedulesKeepTheirRule", () => {
    const s = newSchedule("f1");
    s.rule = { kind: "every", minutes: 90 };
    const json = JSON.parse(JSON.stringify(s));
    assert.deepEqual(json.rule, { kind: "every", minutes: 90 });
    assert.deepEqual(decodeSchedule(json).rule, { kind: "every", minutes: 90 });
    assert.deepEqual(decodeSchedule({ ...json, rule: { kind: "daily", time: "09:00" } }).rule, { kind: "daily", time: "09:00", days: [] });
  });
});

describe("FormatTests", () => {
  test("proxyLabelsHideTheLogin", () => {
    assert.equal(proxyLabel("socks5://user:pw@gate.example.com:1080")?.host, "gate.example.com:1080");
    assert.equal(proxyLabel("socks5://user:pw@gate.example.com:1080")?.scheme, "SOCKS5");
    assert.equal(proxyLabel("host.example:8080")?.scheme, "HTTP");
    assert.equal(proxyLabel("  "), undefined);
    // An IPv6 host keeps its brackets beside a port: without them the port reads as part of the address.
    assert.equal(proxyLabel("socks5://u:p@[2001:db8::1]:1080")?.host, "[2001:db8::1]:1080");
    assert.equal(proxyLabel("http://[2001:db8::1]")?.host, "2001:db8::1");
  });

  test("aStickySessionGetsANewIdOfTheSameKind", () => {
    const oxy = "http://customer-me-cc-us-sessid-0123456789-sesstime-10:pw@pr.example.com:7777";
    assert.ok(hasProxySession(oxy));
    const next = withNewProxySession(oxy);
    assert.ok(next !== oxy && next.length === oxy.length);
    assert.ok(next.startsWith("http://customer-me-cc-us-sessid-") && next.endsWith("-sesstime-10:pw@pr.example.com:7777"));
    const id = next.slice("http://customer-me-cc-us-sessid-".length, "http://customer-me-cc-us-sessid-".length + 10);
    assert.match(id, /^[0-9]{10}$/);
    assert.ok(!hasProxySession("http://user:session-abc@host:1"), "only the user name is searched");
    assert.equal(withNewProxySession("socks5://host:1"), "socks5://host:1");
  });

  test("timeAgoPicksTheLargestUnit", () => {
    const now = new Date(1_800_000_000 * 1000);
    const ago = (seconds: number) => timeAgo(isoString(new Date(now.getTime() - seconds * 1000)), now);
    assert.ok(ago(5) === "just now" && ago(60) === "1 minute ago" && ago(7300) === "2 hours ago" && ago(86400 * 3) === "3 days ago");
    assert.ok(timeAgo(undefined) === undefined && timeAgo("not a date") === undefined);
    assert.notEqual(parseDate("2026-11-29T02:18:39.123456Z"), undefined);
  });

  test("keysAreMaskedAndCounted", () => {
    assert.ok(maskKey("cb_1097e7280000000000008ebb") === "cb_1097…8ebb" && maskKey("short") === "•••••");
    const info = JSON.parse(`{"licenses":[{"valid":true},{"valid":true},{"valid":false}],"clearcote_licenses":[{"valid":true,"limit":1},{"valid":null}]}`) as RuntimeInfo;
    const statuses = JSON.parse(`{"a":{"id":"a","status":"running","license_key":"cb_1…1"},"b":{"id":"b","status":"running","license_key":"cc_lic_…x"},"c":{"id":"c","status":"stopped","license_key":"cb_2…2"}}`) as Record<string, StatusInfo>;
    const keys = keyUsage(info, statuses);
    assert.ok(keys);
    assert.ok(keys.total === 3 && keys.valid === 2 && keys.used === 1 && keys.free === 1);
    const cc = clearcoteUsage(info, statuses, []);
    assert.ok(cc);
    assert.ok(cc.valid === 2 && cc.capacity === 2 && cc.free === 2, "a key that couldn't be checked counts as one seat");
    assert.equal(keyUsage({}, {}), undefined);
  });

  test("aKeyThatCouldntBeCheckedStillCountsAsUsable", () => {
    const info = JSON.parse(`{"licenses":[{"plan":null,"valid":null},{"plan":"pro","valid":false}]}`) as RuntimeInfo;
    assert.equal(keyUsage(info, {})?.valid, 1);
  });

  test("updateNoticesListWhatChangedAndWhatFailed", () => {
    assert.equal(updateNotice({ cloak: { status: "current" } }), undefined);
    const n = updateNotice({ clearcote_sdk: { status: "updated", version: "2.1" }, "aliasmode-firefox": { status: "failed", message: "no network" } });
    assert.ok(n?.text === "Clearcote SDK updated to 2.1.\nAliasMode Firefox: no network" && n.isError === true);
    assert.equal(updateNotice({ error: "offline" })?.text, "Couldn't check for browser updates: offline");
    assert.equal(updateNotice({ old_builds: { removed: [], kept: ["x"], freed: 0 } }), undefined);
    assert.equal(updateNotice({ old_builds: { removed: ["a", "b"], freed: 1_600_000_000 } })?.text, "Deleted 2 old browser versions (1.60 GB freed).");
    assert.equal(updateNotice({ old_builds: { removed: ["a"], freed: 0 } })?.text, "Deleted an old browser version.");
  });

  test("pastedTablesSplitOnTabsOrCommas", () => {
    assert.deepEqual(parseTable("Profile 1\tshoes\nProfile 2\thats\n"), [["Profile 1", "shoes"], ["Profile 2", "hats"]]);
    assert.deepEqual(parseTable(`name,term\r\n"Shop, A","say ""hi"""\r\n\r\n`), [["name", "term"], ["Shop, A", `say "hi"`]]);
  });

  test("rulesReadAsSentences", () => {
    assert.ok(ruleText({ kind: "every", minutes: 180 }) === "Every 3 hours" && ruleText({ kind: "every", minutes: 90 }) === "Every 90 minutes");
    assert.equal(ruleText({ kind: "daily", time: "09:00", days: [] }), "Every day at 09:00");
    assert.equal(ruleText({ kind: "daily", time: "18:30", days: [0, 4] }), "Mon, Fri at 18:30");
  });

  test("deepEqualIsSwiftEquality", () => {
    assert.ok(deepEqual({ a: 1, b: undefined }, { a: 1 }), "a key set to nothing is no key");
    assert.ok(!deepEqual({ a: null }, {}), "null is a value");
    assert.ok(!deepEqual([1, 2], [2, 1]), "lists keep their order");
    assert.ok(deepEqual(new Set(["a", "b"]), new Set(["b", "a"])));
  });
});
