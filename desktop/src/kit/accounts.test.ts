import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { accountCounts, ageOn, detailsMissing, filterAccounts, localDay, parseRescue, siteBlocked, siteHost, siteUrl, exportFileName } from "./accounts.ts";
import { emptySignupDetails, type AccountItem } from "./models.ts";

function acct(id: string, o: Partial<AccountItem>): AccountItem {
  return {
    id, profile_id: "p1", profile_name: "Shop A", site: "example.com", url: "https://example.com", email: "a@example.com", username: "", status: "created", note: "",
    screen: "", suggestion: "", country: "US", trail: [], health: "", checked_at: "", verified_at: "", has_totp: false, shots: [], created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z", ...o,
  };
}

describe("accounts", () => {
  const list = [
    acct("a1", { site: "notes.example", created_at: "2026-12-01T10:00:00Z", status: "verified" }),
    acct("a2", { site: "shop.example", profile_id: "p2", profile_name: "Shop B", created_at: "2026-12-03T10:00:00Z", status: "failed", note: "The site refused the address" }),
    acct("a3", { site: "forum.example", created_at: "2026-12-02T10:00:00Z", status: "needs_you", email: "maria@gmail.com" }),
    acct("a4", { site: "blog.example", created_at: "2026-12-04T10:00:00Z", status: "existing" }),
  ];

  test("filters by profile, status and words; needs-you first, then newest", () => {
    assert.deepEqual(filterAccounts(list, { profile: "", status: "all", search: "" }).map((a) => a.id), ["a3", "a4", "a2", "a1"]);
    assert.deepEqual(filterAccounts(list, { profile: "p2", status: "all", search: "" }).map((a) => a.id), ["a2"]);
    assert.deepEqual(filterAccounts(list, { profile: "", status: "done", search: "" }).map((a) => a.id), ["a4", "a1"]);
    assert.deepEqual(filterAccounts(list, { profile: "", status: "all", search: "MARIA" }).map((a) => a.id), ["a3"]);
    assert.deepEqual(filterAccounts(list, { profile: "", status: "all", search: "refused" }).map((a) => a.id), ["a2"], "the note is searched too");
    assert.deepEqual(filterAccounts(list, { profile: "", status: "failed", search: "notes" }), []);
  });

  test("counts", () => {
    assert.deepEqual(accountCounts(list), { done: 2, verified: 1, needs: 1, failed: 1, working: 0 });
  });

  test("site addresses", () => {
    assert.equal(siteUrl("example.com"), "https://example.com/");
    assert.equal(siteUrl(" https://shop.example.com/join?x=1 "), "https://shop.example.com/join?x=1");
    assert.equal(siteUrl("http://localhost:8080"), "http://localhost:8080/");
    assert.equal(siteUrl("not a site"), undefined);
    assert.equal(siteUrl("ftp://example.com"), undefined);
    assert.equal(siteUrl("example"), undefined);
    assert.equal(siteUrl(""), undefined);
    assert.equal(siteHost("https://www.example.com/x"), "example.com");
  });

  test("block list matches the site and its subdomains", () => {
    const blocks = ["example.com", " https://www.other.org/path ", ""];
    assert.ok(siteBlocked("example.com", blocks));
    assert.ok(siteBlocked("shop.example.com", blocks));
    assert.ok(siteBlocked("www.other.org", blocks));
    assert.ok(!siteBlocked("notexample.com", blocks));
    assert.ok(!siteBlocked("example.co", blocks));
  });

  test("a rescue in a run item's note or a paused event's message", () => {
    const msg = JSON.stringify({ screen: "details", why: "Two buttons say Continue", suggestion: "Press the blue Continue under the form", action: "click" });
    assert.deepEqual(parseRescue(msg), { screen: "details", why: "Two buttons say Continue", suggestion: "Press the blue Continue under the form", action: "click" });
    assert.deepEqual(parseRescue(`Paused: ${msg}`)?.suggestion, "Press the blue Continue under the form");
    assert.deepEqual(parseRescue(`The AI has an idea: ${msg}`)?.screen, "details");
    assert.equal(parseRescue("Paused: a bot check is showing"), undefined);
    assert.equal(parseRescue("Paused: {not json"), undefined);
    assert.equal(parseRescue({ screen: "survey", why: "stuck", suggestion: "Press Skip", action: "click" })?.suggestion, "Press Skip");
    assert.equal(parseRescue(null), undefined);
    assert.equal(parseRescue('Paused: {"a": 1}'), undefined, "an object without the rescue's words isn't one");
    assert.equal(parseRescue(null), undefined);
    assert.deepEqual(parseRescue('{"suggestion": "Close the pop-up"}'), { screen: "", why: "", suggestion: "Close the pop-up", action: "" });
  });

  test("age from a birthday", () => {
    const today = new Date(2026, 11, 16);
    assert.equal(ageOn("2008-12-16", today), 18);
    assert.equal(ageOn("2008-12-17", today), 17, "the day before the birthday");
    assert.equal(ageOn("1991-04-17", today), 35);
    assert.equal(ageOn("", today), undefined);
    assert.equal(ageOn("17/04/1991", today), undefined);
  });

  test("what a sign-up misses: the mailbox before the name, whoever asks for it", () => {
    const d = emptySignupDetails();
    assert.match(detailsMissing(undefined, "imap") ?? "", /IMAP/);
    assert.match(detailsMissing(d, "imap") ?? "", /IMAP/, "said before the missing name: nothing can be read without it");
    assert.match(detailsMissing({ ...d, mail: "imap" }, "profile") ?? "", /IMAP/, "the profile's own choice");
    assert.match(detailsMissing(d, "profile") ?? "", /no name/);
    const full = { ...d, first_name: "Ana", birthday: "1991-04-17" };
    assert.equal(detailsMissing(full, "profile"), undefined);
    assert.equal(detailsMissing({ ...full, mail: "imap", imap_host: "imap.example.com", imap_user: "ana@example.com" }, "profile"), undefined);
  });

  test("the day here, not the day in London", () => {
    assert.equal(localDay(new Date(2026, 11, 18, 0, 30)), "2026-12-18");
    assert.equal(localDay(new Date(2026, 11, 18, 23, 30)), "2026-12-18");
  });

  test("export file name", () => {
    assert.equal(exportFileName(new Date(2026, 0, 5)), "Masq accounts 2026-01-05.csv");
  });
});
