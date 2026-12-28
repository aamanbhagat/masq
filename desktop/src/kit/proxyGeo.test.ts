import test from "node:test";
import assert from "node:assert/strict";
import {
  buildGeoProxyUrl,
  carriersFor,
  citiesFor,
  GEO_COUNTRIES,
  geoSlug,
  geoSummaryLabel,
  makeSessionId,
  providerPort,
  statesFor,
  type GeoProxyConfig,
} from "./proxyGeo.ts";

const base: GeoProxyConfig = {
  provider: "iproyal",
  scheme: "socks5",
  host: "geo.iproyal.com",
  port: 12321,
  username: "myuser",
  password: "mypass",
  zone: "residential",
  country: "in",
  state: "mh",
  city: "Mumbai",
  carrier: "jio",
  sessionMode: "sticky",
  sessionId: "abc12345",
  sessionMinutes: 1440,
};

test("geoSlug strips accents, spaces, and punctuation", () => {
  assert.equal(geoSlug("São Paulo"), "saopaulo");
  assert.equal(geoSlug("New Delhi"), "newdelhi");
  assert.equal(geoSlug("Baden-Württemberg"), "badenwurttemberg");
});

test("IPRoyal URL formats country, state, city, carrier, sticky session, and lifetime in password", () => {
  const url = buildGeoProxyUrl(base);
  assert.equal(
    url,
    "socks5://myuser:mypass_country-in_city-mumbai_isp-jio_session-abc12345_lifetime-1d@geo.iproyal.com:12321",
  );
});

test("Oxylabs URL formats targeting in username", () => {
  const url = buildGeoProxyUrl({
    ...base,
    provider: "oxylabs",
    host: "pr.oxylabs.io",
    port: 7777,
    username: "acme",
    password: "secret",
    sessionMinutes: 30,
  });
  assert.equal(
    url,
    "socks5://customer-acme-cc-IN-city-mumbai-asn-55836-sessid-abc12345-sesstime-30:secret@pr.oxylabs.io:7777",
  );
});

test("Bright Data URL includes zone and ASN for carrier", () => {
  const url = buildGeoProxyUrl({
    ...base,
    provider: "brightdata",
    host: "brd.superproxy.io",
    port: 33335,
    username: "hl_123",
    password: "pw",
    zone: "res1",
    country: "us",
    state: "ca",
    city: "Los Angeles",
    carrier: "verizon",
  });
  assert.equal(
    url,
    "socks5://brd-customer-hl_123-zone-res1-country-us-state-ca-city-losangeles-asn-701-session-abc12345:pw@brd.superproxy.io:33335",
  );
});

test("Decodo URL formats sticky session duration in minutes", () => {
  const url = buildGeoProxyUrl({
    ...base,
    provider: "decodo",
    host: "gate.decodo.com",
    port: 10001,
    username: "spuser",
    password: "pw",
    sessionMinutes: 60,
  });
  assert.equal(
    url,
    "socks5://user-spuser-country-in-state-maharashtra-city-mumbai-asn-55836-session-abc12345-sessionduration-60:pw@gate.decodo.com:10001",
  );
});

test("static session omits session params and rotating IPRoyal uses streaming-0", () => {
  const stat = buildGeoProxyUrl({ ...base, sessionMode: "static", carrier: "" });
  assert.equal(stat, "socks5://myuser:mypass_country-in_city-mumbai@geo.iproyal.com:12321");

  const rot = buildGeoProxyUrl({ ...base, sessionMode: "rotating", state: "", city: "", carrier: "" });
  assert.equal(rot, "socks5://myuser:mypass_country-in_streaming-0@geo.iproyal.com:12321");
});

test("returns empty string on invalid host or port", () => {
  assert.equal(buildGeoProxyUrl({ ...base, host: "" }), "");
  assert.equal(buildGeoProxyUrl({ ...base, port: 0 }), "");
  assert.equal(buildGeoProxyUrl({ ...base, port: 70000 }), "");
});

test("catalog lookups filter states, cities, and carriers correctly", () => {
  assert.ok(GEO_COUNTRIES.length >= 25);
  assert.ok(statesFor("in").some((s) => s.code === "mh"));
  assert.ok(citiesFor("in", "mh").includes("Mumbai"));
  assert.ok(citiesFor("in", "").includes("Bengaluru"));
  assert.ok(carriersFor("us").some((c) => c.slug === "verizon"));
  assert.equal(geoSummaryLabel(base), "Mumbai · India · Reliance Jio · Sticky");
  assert.match(makeSessionId(10), /^[a-z0-9]{10}$/);
});

test("US states and two-word cities are spelled the way each provider reads them", () => {
  const la = { ...base, country: "us", state: "ca", city: "Los Angeles", carrier: "" };
  assert.match(buildGeoProxyUrl({ ...la, provider: "iproyal" }), /_state-california_city-losangeles_/);
  assert.match(buildGeoProxyUrl({ ...la, provider: "oxylabs" }), /-st-us_california-city-los_angeles-/);
  assert.match(buildGeoProxyUrl({ ...la, provider: "decodo" }), /-state-us_california-city-los_angeles-/);
});

test("SOCKS5 and HTTP go to the provider's own ports", () => {
  assert.deepEqual([providerPort("iproyal", "socks5"), providerPort("iproyal", "http")], [32325, 12321]);
  assert.deepEqual([providerPort("brightdata", "socks5"), providerPort("brightdata", "http")], [22228, 33335]);
  assert.deepEqual([providerPort("oxylabs", "socks5"), providerPort("decodo", "socks5")], [7777, 7000]);
});
