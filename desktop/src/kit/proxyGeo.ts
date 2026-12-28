// Accurate proxy geo-location catalog and SOCKS5/HTTP URL builder.
// Formats Country -> State/Region -> City -> Carrier/ISP -> Sticky/Static/Rotating
// targeting parameters for providers that encode geo-targeting in proxy credentials
// (IPRoyal, Oxylabs, Bright Data, Decodo/Smartproxy, and custom templates).

export type ProxyProviderId = "iproyal" | "oxylabs" | "brightdata" | "decodo" | "custom";
export type ProxyScheme = "socks5" | "http";
export type SessionMode = "sticky" | "rotating" | "static";

export interface ProxyProviderSpec {
  id: ProxyProviderId;
  name: string;
  defaultHost: string;
  defaultPort: number;
  /** Where the provider takes SOCKS5, when that isn't the HTTP port. */
  socksPort?: number;
  userHint: string;
  passHint: string;
  note: string;
}

export interface GeoCarrier {
  /** Human-readable name shown in the dropdown. */
  name: string;
  /** Provider-friendly slug (lowercase, letters/digits). */
  slug: string;
  /** Optional primary ASN for providers like Bright Data that target carriers by ASN. */
  asn?: string;
}

export interface GeoState {
  /** Short display name. */
  name: string;
  /** Slug used in proxy auth strings. */
  slug: string;
  /** ISO/provider state code (e.g. "ca", "tx", "mh"). */
  code: string;
  cities: string[];
}

export interface GeoCountry {
  /** ISO 3166-1 alpha-2 lowercase code (e.g. "us", "in"). */
  code: string;
  name: string;
  states: GeoState[];
  carriers: GeoCarrier[];
}

export interface SessionLifetimeOption {
  /** Label shown in dropdown. */
  label: string;
  /** Duration in minutes. */
  minutes: number;
}

export interface GeoProxyConfig {
  provider: ProxyProviderId;
  scheme: ProxyScheme;
  host: string;
  port: number;
  username: string;
  password: string;
  /** Bright Data zone name (used when provider === "brightdata"). */
  zone?: string;
  /** ISO alpha-2 lowercase country code, or "" for any. */
  country: string;
  /** State code or slug from GeoState, or "" for any. */
  state: string;
  /** City name from GeoState.cities, or "" for any. */
  city: string;
  /** Carrier slug from GeoCarrier, or "" for any. */
  carrier: string;
  sessionMode: SessionMode;
  sessionId: string;
  /** Sticky session duration in minutes. */
  sessionMinutes: number;
}

export const PROXY_PROVIDERS: ProxyProviderSpec[] = [
  {
    id: "iproyal",
    name: "IPRoyal",
    defaultHost: "geo.iproyal.com",
    defaultPort: 12321,
    socksPort: 32325,
    userHint: "Proxy username",
    passHint: "Base proxy password",
    note: "Targeting is appended to the password (_country, _state, _city, _isp, _session, _lifetime). Supports SOCKS5 for Mobilerun phones.",
  },
  {
    id: "oxylabs",
    name: "Oxylabs",
    defaultHost: "pr.oxylabs.io",
    defaultPort: 7777,
    userHint: "Customer username (without customer-)",
    passHint: "Proxy password",
    note: "Targeting is appended to the username (-cc, -st, -city, -asn, -sessid, -sesstime). Supports SOCKS5/HTTP.",
  },
  {
    id: "brightdata",
    name: "Bright Data",
    defaultHost: "brd.superproxy.io",
    defaultPort: 33335,
    socksPort: 22228,
    userHint: "Customer ID (without brd-customer-)",
    passHint: "Zone password",
    note: "Targeting is appended to the username (-zone, -country, -state, -city, -asn, -session). Use a Residential/Mobile/ISP zone.",
  },
  {
    id: "decodo",
    name: "Decodo (Smartproxy)",
    defaultHost: "gate.decodo.com",
    defaultPort: 7000,
    userHint: "Proxy username (without user-)",
    passHint: "Proxy password",
    note: "Targeting is appended to the username (-country, -state, -city, -asn, -session, -sessionduration). Formerly Smartproxy.",
  },
  {
    id: "custom",
    name: "Custom SOCKS5 / HTTP",
    defaultHost: "",
    defaultPort: 1080,
    userHint: "Base username",
    passHint: "Base password",
    note: "Appends standard -country, -state, -city, -isp, and -session tokens to the username. Edit the host and port to match your provider.",
  },
];

export const SESSION_LIFETIMES: SessionLifetimeOption[] = [
  { label: "10 minutes", minutes: 10 },
  { label: "30 minutes", minutes: 30 },
  { label: "1 hour", minutes: 60 },
  { label: "6 hours", minutes: 360 },
  { label: "12 hours", minutes: 720 },
  { label: "24 hours", minutes: 1440 },
  { label: "7 days", minutes: 10080 },
];

export function providerSpec(id: ProxyProviderId): ProxyProviderSpec {
  return PROXY_PROVIDERS.find((p) => p.id === id) ?? PROXY_PROVIDERS[0];
}

/** The provider's port for this protocol. */
export function providerPort(id: ProxyProviderId, scheme: ProxyScheme): number {
  const spec = providerSpec(id);
  return scheme === "socks5" ? spec.socksPort ?? spec.defaultPort : spec.defaultPort;
}

/** IPRoyal and Oxylabs target states in the US only; elsewhere the state just narrows the city list. */
export function stateIsSent(id: ProxyProviderId, country: string): boolean {
  return country === "us" || (id !== "iproyal" && id !== "oxylabs");
}

/** Oxylabs and Decodo keep the words of a place apart: `los_angeles`. */
function underscored(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** Normalizes a city/state/carrier display name into a provider-safe slug. */
export function geoSlug(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .trim();
}

/** Generates a random alphanumeric session ID suitable for sticky proxies. */
export function makeSessionId(length = 8): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  const bytes = new Uint8Array(length);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  for (let i = 0; i < length; i++) out += chars[bytes[i] % chars.length];
  return out;
}

/** Formats minutes into IPRoyal's lifetime format (e.g. 30m, 6h, 7d; capped at 7d). */
function iproyalLifetime(minutes: number): string {
  const capped = Math.max(1, Math.min(minutes, 7 * 24 * 60));
  if (capped % (24 * 60) === 0) return `${capped / (24 * 60)}d`;
  if (capped % 60 === 0) return `${capped / 60}h`;
  return `${capped}m`;
}

/** RFC 3986 percent-encoding for URL userinfo so special chars can't break proxy URLs. */
function encodeUserInfo(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Formats a complete GeoProxyConfig into a proxy URL (`socks5://...` or `http://...`). */
export function buildGeoProxyUrl(cfg: GeoProxyConfig): string {
  const host = cfg.host.trim();
  const port = Math.trunc(cfg.port);
  if (!host || !Number.isFinite(port) || port <= 0 || port > 65535) return "";

  const country = cfg.country.trim().toLowerCase();
  const countryObj = GEO_COUNTRIES.find((c) => c.code === country);
  const stateObj = countryObj?.states.find((s) => s.code === cfg.state || s.slug === cfg.state);
  const carrierObj = countryObj?.carriers.find((c) => c.slug === cfg.carrier);
  const citySlug = cfg.city.trim() ? geoSlug(cfg.city) : "";
  const stateSlug = stateObj?.slug ?? (cfg.state.trim() ? geoSlug(cfg.state) : "");
  const stateCode = stateObj?.code ?? stateSlug;
  const sessionId = cfg.sessionId.replace(/[^a-zA-Z0-9]/g, "");
  const sendState = stateIsSent(cfg.provider, country);
  const cityWords = underscored(cfg.city);
  const usState = country === "us" && stateObj ? `us_${underscored(stateObj.name)}` : "";

  let user = cfg.username.trim();
  let pass = cfg.password;

  switch (cfg.provider) {
    case "iproyal": {
      const parts: string[] = [];
      if (country) parts.push(`_country-${country}`);
      if (sendState && stateSlug) parts.push(`_state-${stateSlug}`);
      if (citySlug) parts.push(`_city-${citySlug}`);
      if (carrierObj) parts.push(`_isp-${carrierObj.slug}`);
      if (cfg.sessionMode === "sticky" && sessionId) {
        parts.push(`_session-${sessionId}`);
        parts.push(`_lifetime-${iproyalLifetime(cfg.sessionMinutes)}`);
      } else if (cfg.sessionMode === "rotating") {
        parts.push(`_streaming-0`);
      }
      pass = `${pass}${parts.join("")}`;
      break;
    }
    case "oxylabs": {
      const base = user.startsWith("customer-") ? user : `customer-${user}`;
      const parts: string[] = [base];
      if (country) parts.push(`cc-${country.toUpperCase()}`);
      if (usState) parts.push(`st-${usState}`);
      if (cityWords) parts.push(`city-${cityWords}`);
      if (carrierObj?.asn) parts.push(`asn-${carrierObj.asn}`);
      if (cfg.sessionMode === "sticky" && sessionId) {
        parts.push(`sessid-${sessionId}`);
        parts.push(`sesstime-${Math.max(1, Math.min(cfg.sessionMinutes, 1440))}`);
      }
      user = parts.join("-");
      break;
    }
    case "brightdata": {
      const base = user.startsWith("brd-customer-") ? user : `brd-customer-${user}`;
      const zone = (cfg.zone ?? "").trim();
      const parts: string[] = [base];
      if (zone) parts.push(`zone-${zone}`);
      if (country) parts.push(`country-${country}`);
      if (stateCode) parts.push(`state-${stateCode}`);
      if (citySlug) parts.push(`city-${citySlug}`);
      if (carrierObj?.asn) parts.push(`asn-${carrierObj.asn}`);
      if (cfg.sessionMode === "sticky" && sessionId) parts.push(`session-${sessionId}`);
      user = parts.join("-");
      break;
    }
    case "decodo": {
      const base = user.startsWith("user-") ? user : `user-${user}`;
      const parts: string[] = [base];
      if (country) parts.push(`country-${country}`);
      if (usState || stateSlug) parts.push(`state-${usState || stateSlug}`);
      if (cityWords) parts.push(`city-${cityWords}`);
      if (carrierObj?.asn) parts.push(`asn-${carrierObj.asn}`);
      if (cfg.sessionMode === "sticky" && sessionId) {
        parts.push(`session-${sessionId}`);
        parts.push(`sessionduration-${Math.max(1, Math.min(cfg.sessionMinutes, 1440))}`);
      }
      user = parts.join("-");
      break;
    }
    case "custom": {
      const parts: string[] = [user];
      if (country) parts.push(`country-${country}`);
      if (stateSlug) parts.push(`state-${stateSlug}`);
      if (citySlug) parts.push(`city-${citySlug}`);
      if (carrierObj) parts.push(`isp-${carrierObj.slug}`);
      if (cfg.sessionMode === "sticky" && sessionId) parts.push(`session-${sessionId}`);
      user = parts.filter(Boolean).join("-");
      break;
    }
  }

  const hostFmt = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const auth = user || pass ? `${encodeUserInfo(user)}:${encodeUserInfo(pass)}@` : "";
  return `${cfg.scheme}://${auth}${hostFmt}:${port}`;
}

/** Returns a short human label describing the chosen location & session mode. */
export function geoSummaryLabel(cfg: GeoProxyConfig): string {
  const countryObj = GEO_COUNTRIES.find((c) => c.code === cfg.country.toLowerCase());
  const stateObj = countryObj?.states.find((s) => s.code === cfg.state || s.slug === cfg.state);
  const carrierObj = countryObj?.carriers.find((c) => c.slug === cfg.carrier);
  const bits: string[] = [];
  if (cfg.city) bits.push(cfg.city);
  else if (stateObj) bits.push(stateObj.name);
  if (countryObj) bits.push(countryObj.name);
  if (carrierObj) bits.push(carrierObj.name);
  if (cfg.sessionMode === "sticky") bits.push("Sticky");
  else if (cfg.sessionMode === "static") bits.push("Static");
  else bits.push("Rotating");
  return bits.join(" · ");
}

/** Returns all cities available for a country + optional state filter. */
export function citiesFor(countryCode: string, stateCode: string): string[] {
  const country = GEO_COUNTRIES.find((c) => c.code === countryCode.toLowerCase());
  if (!country) return [];
  if (stateCode) {
    const st = country.states.find((s) => s.code === stateCode || s.slug === stateCode);
    return st ? [...st.cities] : [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const st of country.states) {
    for (const city of st.cities) {
      if (!seen.has(city)) {
        seen.add(city);
        out.push(city);
      }
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

export function statesFor(countryCode: string): GeoState[] {
  return GEO_COUNTRIES.find((c) => c.code === countryCode.toLowerCase())?.states ?? [];
}

export function carriersFor(countryCode: string): GeoCarrier[] {
  return GEO_COUNTRIES.find((c) => c.code === countryCode.toLowerCase())?.carriers ?? [];
}

/** Comprehensive curated catalog of Countries -> States/Regions -> Cities & Major Carriers/ISPs. */
export const GEO_COUNTRIES: GeoCountry[] = [
  {
    code: "in",
    name: "India",
    states: [
      { name: "Andhra Pradesh", slug: "andhrapradesh", code: "ap", cities: ["Visakhapatnam", "Vijayawada", "Guntur", "Nellore", "Tirupati", "Kurnool"] },
      { name: "Assam", slug: "assam", code: "as", cities: ["Guwahati", "Silchar", "Dibrugarh", "Jorhat"] },
      { name: "Bihar", slug: "bihar", code: "br", cities: ["Patna", "Gaya", "Bhagalpur", "Muzaffarpur"] },
      { name: "Chandigarh", slug: "chandigarh", code: "ch", cities: ["Chandigarh"] },
      { name: "Chhattisgarh", slug: "chhattisgarh", code: "cg", cities: ["Raipur", "Bhilai", "Bilaspur"] },
      { name: "Delhi", slug: "delhi", code: "dl", cities: ["New Delhi", "Delhi"] },
      { name: "Goa", slug: "goa", code: "ga", cities: ["Panaji", "Margao", "Vasco da Gama"] },
      { name: "Gujarat", slug: "gujarat", code: "gj", cities: ["Ahmedabad", "Surat", "Vadodara", "Rajkot", "Gandhinagar", "Bhavnagar"] },
      { name: "Haryana", slug: "haryana", code: "hr", cities: ["Gurugram", "Faridabad", "Panipat", "Ambala", "Karnal", "Hisar"] },
      { name: "Himachal Pradesh", slug: "himachalpradesh", code: "hp", cities: ["Shimla", "Dharamshala", "Manali"] },
      { name: "Jammu & Kashmir", slug: "jammuandkashmir", code: "jk", cities: ["Srinagar", "Jammu"] },
      { name: "Jharkhand", slug: "jharkhand", code: "jh", cities: ["Ranchi", "Jamshedpur", "Dhanbad"] },
      { name: "Karnataka", slug: "karnataka", code: "ka", cities: ["Bengaluru", "Mysuru", "Hubballi", "Mangaluru", "Belagavi"] },
      { name: "Kerala", slug: "kerala", code: "kl", cities: ["Kochi", "Thiruvananthapuram", "Kozhikode", "Thrissur", "Kollam"] },
      { name: "Madhya Pradesh", slug: "madhyapradesh", code: "mp", cities: ["Indore", "Bhopal", "Jabalpur", "Gwalior", "Ujjain"] },
      { name: "Maharashtra", slug: "maharashtra", code: "mh", cities: ["Mumbai", "Pune", "Nagpur", "Thane", "Nashik", "Navi Mumbai", "Aurangabad"] },
      { name: "Odisha", slug: "odisha", code: "od", cities: ["Bhubaneswar", "Cuttack", "Rourkela", "Puri"] },
      { name: "Punjab", slug: "punjab", code: "pb", cities: ["Ludhiana", "Amritsar", "Jalandhar", "Patiala", "Mohali"] },
      { name: "Rajasthan", slug: "rajasthan", code: "rj", cities: ["Jaipur", "Jodhpur", "Udaipur", "Kota", "Ajmer", "Bikaner"] },
      { name: "Tamil Nadu", slug: "tamilnadu", code: "tn", cities: ["Chennai", "Coimbatore", "Madurai", "Tiruchirappalli", "Salem"] },
      { name: "Telangana", slug: "telangana", code: "ts", cities: ["Hyderabad", "Warangal", "Nizamabad", "Karimnagar"] },
      { name: "Uttar Pradesh", slug: "uttarpradesh", code: "up", cities: ["Lucknow", "Noida", "Ghaziabad", "Kanpur", "Varanasi", "Agra", "Prayagraj", "Meerut"] },
      { name: "Uttarakhand", slug: "uttarakhand", code: "uk", cities: ["Dehradun", "Haridwar", "Haldwani", "Rishikesh"] },
      { name: "West Bengal", slug: "westbengal", code: "wb", cities: ["Kolkata", "Howrah", "Durgapur", "Siliguri", "Asansol"] },
    ],
    carriers: [
      { name: "Reliance Jio", slug: "jio", asn: "55836" },
      { name: "Bharti Airtel", slug: "airtel", asn: "45609" },
      { name: "Vodafone Idea (Vi)", slug: "vodafoneidea", asn: "38266" },
      { name: "BSNL", slug: "bsnl", asn: "9829" },
      { name: "ACT Fibernet", slug: "actfibernet", asn: "24309" },
      { name: "Hathway", slug: "hathway", asn: "17488" },
      { name: "Tata Play Fiber", slug: "tataplay", asn: "45820" },
      { name: "Excitel", slug: "excitel", asn: "132116" },
      { name: "Spectra", slug: "spectra", asn: "10029" },
    ],
  },
  {
    code: "us",
    name: "United States",
    states: [
      { name: "Alabama", slug: "alabama", code: "al", cities: ["Birmingham", "Montgomery", "Huntsville", "Mobile"] },
      { name: "Alaska", slug: "alaska", code: "ak", cities: ["Anchorage", "Fairbanks", "Juneau"] },
      { name: "Arizona", slug: "arizona", code: "az", cities: ["Phoenix", "Tucson", "Mesa", "Scottsdale", "Chandler"] },
      { name: "Arkansas", slug: "arkansas", code: "ar", cities: ["Little Rock", "Fayetteville", "Fort Smith"] },
      { name: "California", slug: "california", code: "ca", cities: ["Los Angeles", "San Francisco", "San Diego", "San Jose", "Sacramento", "Oakland", "Fresno", "Irvine"] },
      { name: "Colorado", slug: "colorado", code: "co", cities: ["Denver", "Colorado Springs", "Aurora", "Boulder"] },
      { name: "Connecticut", slug: "connecticut", code: "ct", cities: ["Bridgeport", "New Haven", "Hartford", "Stamford"] },
      { name: "Delaware", slug: "delaware", code: "de", cities: ["Wilmington", "Dover", "Newark"] },
      { name: "District of Columbia", slug: "districtofcolumbia", code: "dc", cities: ["Washington"] },
      { name: "Florida", slug: "florida", code: "fl", cities: ["Miami", "Orlando", "Tampa", "Jacksonville", "Fort Lauderdale", "St. Petersburg"] },
      { name: "Georgia", slug: "georgia", code: "ga", cities: ["Atlanta", "Savannah", "Augusta", "Columbus"] },
      { name: "Hawaii", slug: "hawaii", code: "hi", cities: ["Honolulu", "Hilo", "Kailua"] },
      { name: "Idaho", slug: "idaho", code: "id", cities: ["Boise", "Meridian", "Nampa"] },
      { name: "Illinois", slug: "illinois", code: "il", cities: ["Chicago", "Aurora", "Naperville", "Springfield", "Rockford"] },
      { name: "Indiana", slug: "indiana", code: "in", cities: ["Indianapolis", "Fort Wayne", "Evansville", "South Bend"] },
      { name: "Iowa", slug: "iowa", code: "ia", cities: ["Des Moines", "Cedar Rapids", "Davenport"] },
      { name: "Kansas", slug: "kansas", code: "ks", cities: ["Wichita", "Overland Park", "Kansas City", "Topeka"] },
      { name: "Kentucky", slug: "kentucky", code: "ky", cities: ["Louisville", "Lexington", "Bowling Green"] },
      { name: "Louisiana", slug: "louisiana", code: "la", cities: ["New Orleans", "Baton Rouge", "Shreveport"] },
      { name: "Maine", slug: "maine", code: "me", cities: ["Portland", "Lewiston", "Bangor"] },
      { name: "Maryland", slug: "maryland", code: "md", cities: ["Baltimore", "Rockville", "Silver Spring", "Annapolis"] },
      { name: "Massachusetts", slug: "massachusetts", code: "ma", cities: ["Boston", "Worcester", "Cambridge", "Springfield"] },
      { name: "Michigan", slug: "michigan", code: "mi", cities: ["Detroit", "Grand Rapids", "Ann Arbor", "Lansing"] },
      { name: "Minnesota", slug: "minnesota", code: "mn", cities: ["Minneapolis", "Saint Paul", "Rochester", "Duluth"] },
      { name: "Mississippi", slug: "mississippi", code: "ms", cities: ["Jackson", "Gulfport", "Biloxi"] },
      { name: "Missouri", slug: "missouri", code: "mo", cities: ["Kansas City", "St. Louis", "Springfield", "Columbia"] },
      { name: "Montana", slug: "montana", code: "mt", cities: ["Billings", "Missoula", "Bozeman"] },
      { name: "Nebraska", slug: "nebraska", code: "ne", cities: ["Omaha", "Lincoln", "Bellevue"] },
      { name: "Nevada", slug: "nevada", code: "nv", cities: ["Las Vegas", "Henderson", "Reno", "Sparks"] },
      { name: "New Hampshire", slug: "newhampshire", code: "nh", cities: ["Manchester", "Nashua", "Concord"] },
      { name: "New Jersey", slug: "newjersey", code: "nj", cities: ["Newark", "Jersey City", "Paterson", "Edison", "Hoboken"] },
      { name: "New Mexico", slug: "newmexico", code: "nm", cities: ["Albuquerque", "Las Cruces", "Santa Fe"] },
      { name: "New York", slug: "newyork", code: "ny", cities: ["New York", "Brooklyn", "Queens", "Buffalo", "Rochester", "Albany", "Syracuse"] },
      { name: "North Carolina", slug: "northcarolina", code: "nc", cities: ["Charlotte", "Raleigh", "Durham", "Greensboro", "Winston-Salem"] },
      { name: "North Dakota", slug: "northdakota", code: "nd", cities: ["Fargo", "Bismarck", "Grand Forks"] },
      { name: "Ohio", slug: "ohio", code: "oh", cities: ["Columbus", "Cleveland", "Cincinnati", "Toledo", "Akron"] },
      { name: "Oklahoma", slug: "oklahoma", code: "ok", cities: ["Oklahoma City", "Tulsa", "Norman"] },
      { name: "Oregon", slug: "oregon", code: "or", cities: ["Portland", "Eugene", "Salem", "Bend"] },
      { name: "Pennsylvania", slug: "pennsylvania", code: "pa", cities: ["Philadelphia", "Pittsburgh", "Allentown", "Harrisburg"] },
      { name: "Rhode Island", slug: "rhodeisland", code: "ri", cities: ["Providence", "Warwick", "Cranston"] },
      { name: "South Carolina", slug: "southcarolina", code: "sc", cities: ["Charleston", "Columbia", "Greenville"] },
      { name: "South Dakota", slug: "southdakota", code: "sd", cities: ["Sioux Falls", "Rapid City"] },
      { name: "Tennessee", slug: "tennessee", code: "tn", cities: ["Nashville", "Memphis", "Knoxville", "Chattanooga"] },
      { name: "Texas", slug: "texas", code: "tx", cities: ["Houston", "Dallas", "Austin", "San Antonio", "Fort Worth", "El Paso", "Plano"] },
      { name: "Utah", slug: "utah", code: "ut", cities: ["Salt Lake City", "Provo", "West Valley City"] },
      { name: "Vermont", slug: "vermont", code: "vt", cities: ["Burlington", "Montpelier"] },
      { name: "Virginia", slug: "virginia", code: "va", cities: ["Virginia Beach", "Richmond", "Arlington", "Alexandria", "Ashburn"] },
      { name: "Washington", slug: "washington", code: "wa", cities: ["Seattle", "Spokane", "Tacoma", "Bellevue"] },
      { name: "West Virginia", slug: "westvirginia", code: "wv", cities: ["Charleston", "Huntington", "Morgantown"] },
      { name: "Wisconsin", slug: "wisconsin", code: "wi", cities: ["Milwaukee", "Madison", "Green Bay"] },
      { name: "Wyoming", slug: "wyoming", code: "wy", cities: ["Cheyenne", "Casper"] },
    ],
    carriers: [
      { name: "AT&T", slug: "att", asn: "7018" },
      { name: "Verizon", slug: "verizon", asn: "701" },
      { name: "T-Mobile US", slug: "tmobile", asn: "21928" },
      { name: "Comcast Xfinity", slug: "comcast", asn: "7922" },
      { name: "Spectrum (Charter)", slug: "spectrum", asn: "20115" },
      { name: "Cox Communications", slug: "cox", asn: "22773" },
      { name: "Frontier", slug: "frontier", asn: "5650" },
      { name: "Optimum (Altice)", slug: "optimum", asn: "6128" },
      { name: "CenturyLink (Lumen)", slug: "centurylink", asn: "209" },
      { name: "Google Fiber", slug: "googlefiber", asn: "16591" },
    ],
  },
  {
    code: "gb",
    name: "United Kingdom",
    states: [
      { name: "England", slug: "england", code: "eng", cities: ["London", "Manchester", "Birmingham", "Leeds", "Liverpool", "Bristol", "Sheffield", "Newcastle", "Nottingham", "Brighton"] },
      { name: "Scotland", slug: "scotland", code: "sct", cities: ["Edinburgh", "Glasgow", "Aberdeen", "Dundee"] },
      { name: "Wales", slug: "wales", code: "wls", cities: ["Cardiff", "Swansea", "Newport"] },
      { name: "Northern Ireland", slug: "northernireland", code: "nir", cities: ["Belfast", "Derry", "Lisburn"] },
    ],
    carriers: [
      { name: "BT Broadband", slug: "bt", asn: "2856" },
      { name: "Virgin Media", slug: "virginmedia", asn: "5089" },
      { name: "Sky Broadband", slug: "sky", asn: "5607" },
      { name: "EE", slug: "ee", asn: "12576" },
      { name: "Vodafone UK", slug: "vodafone", asn: "5378" },
      { name: "O2 UK", slug: "o2", asn: "8426" },
      { name: "Three UK", slug: "three", asn: "206067" },
      { name: "TalkTalk", slug: "talktalk", asn: "9105" },
    ],
  },
  {
    code: "ca",
    name: "Canada",
    states: [
      { name: "Alberta", slug: "alberta", code: "ab", cities: ["Calgary", "Edmonton", "Red Deer", "Lethbridge"] },
      { name: "British Columbia", slug: "britishcolumbia", code: "bc", cities: ["Vancouver", "Victoria", "Surrey", "Burnaby", "Kelowna"] },
      { name: "Manitoba", slug: "manitoba", code: "mb", cities: ["Winnipeg", "Brandon"] },
      { name: "New Brunswick", slug: "newbrunswick", code: "nb", cities: ["Moncton", "Fredericton", "Saint John"] },
      { name: "Nova Scotia", slug: "novascotia", code: "ns", cities: ["Halifax", "Sydney"] },
      { name: "Ontario", slug: "ontario", code: "on", cities: ["Toronto", "Ottawa", "Mississauga", "Hamilton", "Brampton", "London", "Markham"] },
      { name: "Quebec", slug: "quebec", code: "qc", cities: ["Montreal", "Quebec City", "Laval", "Gatineau"] },
      { name: "Saskatchewan", slug: "saskatchewan", code: "sk", cities: ["Saskatoon", "Regina"] },
    ],
    carriers: [
      { name: "Rogers", slug: "rogers", asn: "812" },
      { name: "Bell Canada", slug: "bell", asn: "577" },
      { name: "Telus", slug: "telus", asn: "852" },
      { name: "Shaw", slug: "shaw", asn: "6327" },
      { name: "Videotron", slug: "videotron", asn: "5769" },
      { name: "Freedom Mobile", slug: "freedom", asn: "40092" },
    ],
  },
  {
    code: "au",
    name: "Australia",
    states: [
      { name: "New South Wales", slug: "newsouthwales", code: "nsw", cities: ["Sydney", "Newcastle", "Wollongong", "Parramatta"] },
      { name: "Victoria", slug: "victoria", code: "vic", cities: ["Melbourne", "Geelong", "Ballarat", "Bendigo"] },
      { name: "Queensland", slug: "queensland", code: "qld", cities: ["Brisbane", "Gold Coast", "Sunshine Coast", "Cairns", "Townsville"] },
      { name: "Western Australia", slug: "westernaustralia", code: "wa", cities: ["Perth", "Fremantle", "Bunbury"] },
      { name: "South Australia", slug: "southaustralia", code: "sa", cities: ["Adelaide"] },
      { name: "Tasmania", slug: "tasmania", code: "tas", cities: ["Hobart", "Launceston"] },
      { name: "ACT", slug: "act", code: "act", cities: ["Canberra"] },
    ],
    carriers: [
      { name: "Telstra", slug: "telstra", asn: "1221" },
      { name: "Optus", slug: "optus", asn: "4804" },
      { name: "TPG / Vodafone AU", slug: "tpg", asn: "7545" },
      { name: "Aussie Broadband", slug: "aussiebroadband", asn: "4764" },
      { name: "iiNet", slug: "iinet", asn: "4739" },
    ],
  },
  {
    code: "de",
    name: "Germany",
    states: [
      { name: "Baden-Württemberg", slug: "badenwurttemberg", code: "bw", cities: ["Stuttgart", "Mannheim", "Karlsruhe", "Freiburg"] },
      { name: "Bavaria", slug: "bavaria", code: "by", cities: ["Munich", "Nuremberg", "Augsburg", "Regensburg"] },
      { name: "Berlin", slug: "berlin", code: "be", cities: ["Berlin"] },
      { name: "Brandenburg", slug: "brandenburg", code: "bb", cities: ["Potsdam", "Cottbus"] },
      { name: "Bremen", slug: "bremen", code: "hb", cities: ["Bremen"] },
      { name: "Hamburg", slug: "hamburg", code: "hh", cities: ["Hamburg"] },
      { name: "Hesse", slug: "hesse", code: "he", cities: ["Frankfurt", "Wiesbaden", "Kassel", "Darmstadt"] },
      { name: "Lower Saxony", slug: "lowersaxony", code: "ni", cities: ["Hanover", "Braunschweig", "Osnabrück"] },
      { name: "North Rhine-Westphalia", slug: "northrhinewestphalia", code: "nw", cities: ["Cologne", "Düsseldorf", "Dortmund", "Essen", "Duisburg", "Bonn"] },
      { name: "Saxony", slug: "saxony", code: "sn", cities: ["Leipzig", "Dresden", "Chemnitz"] },
    ],
    carriers: [
      { name: "Deutsche Telekom", slug: "telekom", asn: "3320" },
      { name: "Vodafone DE", slug: "vodafone", asn: "3209" },
      { name: "O2 / Telefónica DE", slug: "o2", asn: "6805" },
      { name: "1&1 Versatel", slug: "1und1", asn: "8881" },
      { name: "PYUR", slug: "pyur", asn: "20880" },
    ],
  },
  {
    code: "fr",
    name: "France",
    states: [
      { name: "Île-de-France", slug: "iledefrance", code: "idf", cities: ["Paris", "Boulogne-Billancourt", "Versailles", "Saint-Denis"] },
      { name: "Auvergne-Rhône-Alpes", slug: "auvergnerhonealpes", code: "ara", cities: ["Lyon", "Grenoble", "Saint-Étienne"] },
      { name: "Provence-Alpes-Côte d'Azur", slug: "provencealpescotedazur", code: "pac", cities: ["Marseille", "Nice", "Toulon", "Aix-en-Provence"] },
      { name: "Occitanie", slug: "occitanie", code: "occ", cities: ["Toulouse", "Montpellier", "Nîmes"] },
      { name: "Nouvelle-Aquitaine", slug: "nouvelleaquitaine", code: "naq", cities: ["Bordeaux", "Limoges", "Poitiers"] },
      { name: "Hauts-de-France", slug: "hautsdefrance", code: "hdf", cities: ["Lille", "Amiens"] },
      { name: "Grand Est", slug: "grandest", code: "ges", cities: ["Strasbourg", "Reims", "Metz"] },
    ],
    carriers: [
      { name: "Orange", slug: "orange", asn: "3215" },
      { name: "Free", slug: "free", asn: "12322" },
      { name: "SFR", slug: "sfr", asn: "15557" },
      { name: "Bouygues Telecom", slug: "bouygues", asn: "5410" },
    ],
  },
  {
    code: "nl",
    name: "Netherlands",
    states: [
      { name: "North Holland", slug: "northholland", code: "nh", cities: ["Amsterdam", "Haarlem", "Alkmaar"] },
      { name: "South Holland", slug: "southholland", code: "zh", cities: ["Rotterdam", "The Hague", "Leiden", "Delft"] },
      { name: "Utrecht", slug: "utrecht", code: "ut", cities: ["Utrecht", "Amersfoort"] },
      { name: "North Brabant", slug: "northbrabant", code: "nb", cities: ["Eindhoven", "Tilburg", "Breda"] },
      { name: "Gelderland", slug: "gelderland", code: "ge", cities: ["Arnhem", "Nijmegen"] },
    ],
    carriers: [
      { name: "KPN", slug: "kpn", asn: "1136" },
      { name: "Ziggo", slug: "ziggo", asn: "33915" },
      { name: "Odido (T-Mobile NL)", slug: "odido", asn: "50266" },
    ],
  },
  {
    code: "es",
    name: "Spain",
    states: [
      { name: "Madrid", slug: "madrid", code: "md", cities: ["Madrid", "Getafe", "Alcalá de Henares"] },
      { name: "Catalonia", slug: "catalonia", code: "ct", cities: ["Barcelona", "Girona", "Tarragona", "Lleida"] },
      { name: "Andalusia", slug: "andalusia", code: "an", cities: ["Seville", "Málaga", "Granada", "Córdoba"] },
      { name: "Valencia", slug: "valencia", code: "vc", cities: ["Valencia", "Alicante", "Elche"] },
      { name: "Basque Country", slug: "basquecountry", code: "pv", cities: ["Bilbao", "San Sebastián", "Vitoria"] },
    ],
    carriers: [
      { name: "Movistar (Telefónica)", slug: "movistar", asn: "3352" },
      { name: "Orange ES", slug: "orange", asn: "12479" },
      { name: "Vodafone ES", slug: "vodafone", asn: "12430" },
      { name: "Digi Spain", slug: "digi", asn: "57269" },
    ],
  },
  {
    code: "it",
    name: "Italy",
    states: [
      { name: "Lombardy", slug: "lombardy", code: "lom", cities: ["Milan", "Brescia", "Bergamo", "Monza"] },
      { name: "Lazio", slug: "lazio", code: "laz", cities: ["Rome", "Latina"] },
      { name: "Campania", slug: "campania", code: "cam", cities: ["Naples", "Salerno"] },
      { name: "Piedmont", slug: "piemonte", code: "pie", cities: ["Turin", "Novara"] },
      { name: "Veneto", slug: "veneto", code: "ven", cities: ["Venice", "Verona", "Padua"] },
      { name: "Tuscany", slug: "tuscany", code: "tos", cities: ["Florence", "Pisa", "Siena"] },
      { name: "Emilia-Romagna", slug: "emiliaromagna", code: "emr", cities: ["Bologna", "Modena", "Parma"] },
    ],
    carriers: [
      { name: "TIM", slug: "tim", asn: "3269" },
      { name: "Vodafone IT", slug: "vodafone", asn: "30722" },
      { name: "WindTre", slug: "windtre", asn: "1267" },
      { name: "Fastweb", slug: "fastweb", asn: "12874" },
      { name: "Iliad Italia", slug: "iliad", asn: "204092" },
    ],
  },
  {
    code: "br",
    name: "Brazil",
    states: [
      { name: "São Paulo", slug: "saopaulo", code: "sp", cities: ["São Paulo", "Campinas", "Guarulhos", "Santos"] },
      { name: "Rio de Janeiro", slug: "riodejaneiro", code: "rj", cities: ["Rio de Janeiro", "Niterói"] },
      { name: "Minas Gerais", slug: "minasgerais", code: "mg", cities: ["Belo Horizonte", "Uberlândia"] },
      { name: "Paraná", slug: "parana", code: "pr", cities: ["Curitiba", "Londrina"] },
      { name: "Bahia", slug: "bahia", code: "ba", cities: ["Salvador", "Feira de Santana"] },
      { name: "Federal District", slug: "federaldistrict", code: "df", cities: ["Brasília"] },
      { name: "Rio Grande do Sul", slug: "riograndedosul", code: "rs", cities: ["Porto Alegre", "Caxias do Sul"] },
    ],
    carriers: [
      { name: "Vivo (Telefônica)", slug: "vivo", asn: "18881" },
      { name: "Claro Brasil", slug: "claro", asn: "28573" },
      { name: "TIM Brasil", slug: "tim", asn: "26615" },
      { name: "Oi", slug: "oi", asn: "7738" },
    ],
  },
  {
    code: "mx",
    name: "Mexico",
    states: [
      { name: "Mexico City", slug: "mexicocity", code: "cmx", cities: ["Mexico City"] },
      { name: "Jalisco", slug: "jalisco", code: "jal", cities: ["Guadalajara", "Zapopan"] },
      { name: "Nuevo León", slug: "nuevoleon", code: "nle", cities: ["Monterrey", "San Pedro Garza García"] },
      { name: "Puebla", slug: "puebla", code: "pue", cities: ["Puebla"] },
      { name: "Quintana Roo", slug: "quintanaroo", code: "roo", cities: ["Cancún", "Playa del Carmen"] },
      { name: "Baja California", slug: "bajacalifornia", code: "bcn", cities: ["Tijuana", "Mexicali"] },
    ],
    carriers: [
      { name: "Telmex", slug: "telmex", asn: "8151" },
      { name: "Telcel", slug: "telcel", asn: "28403" },
      { name: "Totalplay", slug: "totalplay", asn: "17072" },
      { name: "Izzi Telecom", slug: "izzi", asn: "28548" },
      { name: "AT&T Mexico", slug: "att", asn: "28509" },
    ],
  },
  {
    code: "jp",
    name: "Japan",
    states: [
      { name: "Tokyo", slug: "tokyo", code: "13", cities: ["Tokyo", "Shibuya", "Shinjuku", "Hachioji"] },
      { name: "Osaka", slug: "osaka", code: "27", cities: ["Osaka", "Sakai"] },
      { name: "Kanagawa", slug: "kanagawa", code: "14", cities: ["Yokohama", "Kawasaki"] },
      { name: "Aichi", slug: "aichi", code: "23", cities: ["Nagoya"] },
      { name: "Fukuoka", slug: "fukuoka", code: "40", cities: ["Fukuoka", "Kitakyushu"] },
      { name: "Hokkaido", slug: "hokkaido", code: "01", cities: ["Sapporo"] },
      { name: "Kyoto", slug: "kyoto", code: "26", cities: ["Kyoto"] },
    ],
    carriers: [
      { name: "NTT Docomo / OCN", slug: "ntt", asn: "4713" },
      { name: "SoftBank", slug: "softbank", asn: "17676" },
      { name: "KDDI (au)", slug: "kddi", asn: "2516" },
      { name: "Rakuten Mobile", slug: "rakuten", asn: "138384" },
    ],
  },
  {
    code: "sg",
    name: "Singapore",
    states: [
      { name: "Central Region", slug: "central", code: "01", cities: ["Singapore"] },
      { name: "East Region", slug: "east", code: "04", cities: ["Tampines", "Bedok", "Pasir Ris"] },
      { name: "West Region", slug: "west", code: "03", cities: ["Jurong East", "Clementi"] },
    ],
    carriers: [
      { name: "Singtel", slug: "singtel", asn: "7473" },
      { name: "StarHub", slug: "starhub", asn: "4657" },
      { name: "M1", slug: "m1", asn: "4773" },
      { name: "MyRepublic", slug: "myrepublic", asn: "56300" },
    ],
  },
  {
    code: "ae",
    name: "United Arab Emirates",
    states: [
      { name: "Dubai", slug: "dubai", code: "du", cities: ["Dubai"] },
      { name: "Abu Dhabi", slug: "abudhabi", code: "az", cities: ["Abu Dhabi", "Al Ain"] },
      { name: "Sharjah", slug: "sharjah", code: "sh", cities: ["Sharjah"] },
      { name: "Ajman", slug: "ajman", code: "aj", cities: ["Ajman"] },
    ],
    carriers: [
      { name: "Etisalat (e&)", slug: "etisalat", asn: "5384" },
      { name: "du (Emirates Integrated)", slug: "du", asn: "15802" },
    ],
  },
  {
    code: "id",
    name: "Indonesia",
    states: [
      { name: "Jakarta", slug: "jakarta", code: "jk", cities: ["Jakarta", "South Jakarta", "Central Jakarta"] },
      { name: "West Java", slug: "westjava", code: "jb", cities: ["Bandung", "Bekasi", "Depok", "Bogor"] },
      { name: "East Java", slug: "eastjava", code: "ji", cities: ["Surabaya", "Malang"] },
      { name: "Bali", slug: "bali", code: "ba", cities: ["Denpasar", "Ubud", "Kuta"] },
      { name: "North Sumatra", slug: "northsumatra", code: "su", cities: ["Medan"] },
    ],
    carriers: [
      { name: "Telkomsel / IndiHome", slug: "telkom", asn: "7713" },
      { name: "Indosat Ooredoo", slug: "indosat", asn: "4761" },
      { name: "XL Axiata", slug: "xlaxiata", asn: "24203" },
      { name: "Biznet", slug: "biznet", asn: "17451" },
    ],
  },
  {
    code: "ph",
    name: "Philippines",
    states: [
      { name: "Metro Manila", slug: "metromanila", code: "ncr", cities: ["Manila", "Quezon City", "Makati", "Taguig", "Pasig"] },
      { name: "Central Visayas", slug: "centralvisayas", code: "07", cities: ["Cebu City", "Mandaue"] },
      { name: "Davao Region", slug: "davaoregion", code: "11", cities: ["Davao City"] },
      { name: "Calabarzon", slug: "calabarzon", code: "40", cities: ["Antipolo", "Dasmariñas", "Calamba"] },
    ],
    carriers: [
      { name: "PLDT / Smart", slug: "pldt", asn: "9299" },
      { name: "Globe Telecom", slug: "globe", asn: "4775" },
      { name: "Converge ICT", slug: "converge", asn: "17639" },
      { name: "DITO Telecommunity", slug: "dito", asn: "139831" },
    ],
  },
  {
    code: "pl",
    name: "Poland",
    states: [
      { name: "Masovian", slug: "masovian", code: "14", cities: ["Warsaw", "Radom"] },
      { name: "Lesser Poland", slug: "lesserpoland", code: "12", cities: ["Kraków", "Tarnów"] },
      { name: "Lower Silesian", slug: "lowersilesian", code: "02", cities: ["Wrocław"] },
      { name: "Greater Poland", slug: "greaterpoland", code: "30", cities: ["Poznań"] },
      { name: "Pomeranian", slug: "pomeranian", code: "22", cities: ["Gdańsk", "Gdynia"] },
    ],
    carriers: [
      { name: "Orange Polska", slug: "orange", asn: "5617" },
      { name: "Play", slug: "play", asn: "39603" },
      { name: "Plus (Polkomtel)", slug: "plus", asn: "8374" },
      { name: "T-Mobile PL", slug: "tmobile", asn: "12912" },
    ],
  },
  {
    code: "tr",
    name: "Turkey",
    states: [
      { name: "Istanbul", slug: "istanbul", code: "34", cities: ["Istanbul"] },
      { name: "Ankara", slug: "ankara", code: "06", cities: ["Ankara"] },
      { name: "Izmir", slug: "izmir", code: "35", cities: ["Izmir"] },
      { name: "Antalya", slug: "antalya", code: "07", cities: ["Antalya"] },
      { name: "Bursa", slug: "bursa", code: "16", cities: ["Bursa"] },
    ],
    carriers: [
      { name: "Türk Telekom", slug: "turktelekom", asn: "9121" },
      { name: "Turkcell Superonline", slug: "turkcell", asn: "34984" },
      { name: "Vodafone TR", slug: "vodafone", asn: "15897" },
    ],
  },
  {
    code: "se",
    name: "Sweden",
    states: [
      { name: "Stockholm", slug: "stockholm", code: "ab", cities: ["Stockholm", "Solna"] },
      { name: "Västra Götaland", slug: "vastragotaland", code: "o", cities: ["Gothenburg"] },
      { name: "Skåne", slug: "skane", code: "m", cities: ["Malmö", "Lund", "Helsingborg"] },
      { name: "Uppsala", slug: "uppsala", code: "c", cities: ["Uppsala"] },
    ],
    carriers: [
      { name: "Telia", slug: "telia", asn: "3301" },
      { name: "Tele2", slug: "tele2", asn: "1257" },
      { name: "Telenor SE", slug: "telenor", asn: "2119" },
      { name: "Tre (Three SE)", slug: "tre", asn: "44034" },
    ],
  },
  {
    code: "ch",
    name: "Switzerland",
    states: [
      { name: "Zurich", slug: "zurich", code: "zh", cities: ["Zurich", "Winterthur"] },
      { name: "Geneva", slug: "geneva", code: "ge", cities: ["Geneva"] },
      { name: "Basel-Stadt", slug: "baselstadt", code: "bs", cities: ["Basel"] },
      { name: "Bern", slug: "bern", code: "be", cities: ["Bern"] },
      { name: "Vaud", slug: "vaud", code: "vd", cities: ["Lausanne"] },
    ],
    carriers: [
      { name: "Swisscom", slug: "swisscom", asn: "3303" },
      { name: "Sunrise", slug: "sunrise", asn: "6730" },
      { name: "Salt Mobile", slug: "salt", asn: "13030" },
    ],
  },
  {
    code: "kr",
    name: "South Korea",
    states: [
      { name: "Seoul", slug: "seoul", code: "11", cities: ["Seoul", "Gangnam"] },
      { name: "Gyeonggi", slug: "gyeonggi", code: "41", cities: ["Suwon", "Seongnam", "Incheon"] },
      { name: "Busan", slug: "busan", code: "26", cities: ["Busan"] },
      { name: "Daegu", slug: "daegu", code: "27", cities: ["Daegu"] },
    ],
    carriers: [
      { name: "KT Corporation", slug: "kt", asn: "4766" },
      { name: "SK Broadband", slug: "sk", asn: "9318" },
      { name: "LG Uplus", slug: "lguplus", asn: "17858" },
    ],
  },
  {
    code: "za",
    name: "South Africa",
    states: [
      { name: "Gauteng", slug: "gauteng", code: "gp", cities: ["Johannesburg", "Pretoria", "Sandton"] },
      { name: "Western Cape", slug: "westerncape", code: "wc", cities: ["Cape Town", "Stellenbosch"] },
      { name: "KwaZulu-Natal", slug: "kwazulunatal", code: "kzn", cities: ["Durban", "Pietermaritzburg"] },
    ],
    carriers: [
      { name: "Vodacom", slug: "vodacom", asn: "36994" },
      { name: "MTN SA", slug: "mtn", asn: "16637" },
      { name: "Telkom SA", slug: "telkom", asn: "37457" },
      { name: "Rain", slug: "rain", asn: "37105" },
    ],
  },
  {
    code: "ng",
    name: "Nigeria",
    states: [
      { name: "Lagos", slug: "lagos", code: "la", cities: ["Lagos", "Ikeja", "Lekki"] },
      { name: "Abuja (FCT)", slug: "abuja", code: "fc", cities: ["Abuja"] },
      { name: "Rivers", slug: "rivers", code: "ri", cities: ["Port Harcourt"] },
      { name: "Kano", slug: "kano", code: "kn", cities: ["Kano"] },
    ],
    carriers: [
      { name: "MTN Nigeria", slug: "mtn", asn: "29465" },
      { name: "Airtel Nigeria", slug: "airtel", asn: "36873" },
      { name: "Globacom (Glo)", slug: "glo", asn: "328299" },
      { name: "9mobile", slug: "9mobile", asn: "36925" },
    ],
  },
  {
    code: "sa",
    name: "Saudi Arabia",
    states: [
      { name: "Riyadh", slug: "riyadh", code: "01", cities: ["Riyadh"] },
      { name: "Makkah", slug: "makkah", code: "02", cities: ["Jeddah", "Mecca"] },
      { name: "Eastern Province", slug: "easternprovince", code: "04", cities: ["Dammam", "Khobar"] },
    ],
    carriers: [
      { name: "STC", slug: "stc", asn: "25019" },
      { name: "Mobily", slug: "mobily", asn: "35819" },
      { name: "Zain KSA", slug: "zain", asn: "43766" },
    ],
  },
  {
    code: "th",
    name: "Thailand",
    states: [
      { name: "Bangkok", slug: "bangkok", code: "10", cities: ["Bangkok"] },
      { name: "Chiang Mai", slug: "chiangmai", code: "50", cities: ["Chiang Mai"] },
      { name: "Phuket", slug: "phuket", code: "83", cities: ["Phuket"] },
      { name: "Chon Buri", slug: "chonburi", code: "20", cities: ["Pattaya", "Chon Buri"] },
    ],
    carriers: [
      { name: "AIS Fibre", slug: "ais", asn: "131445" },
      { name: "True Online", slug: "true", asn: "17552" },
      { name: "NT / 3BB", slug: "3bb", asn: "45629" },
    ],
  },
  {
    code: "vn",
    name: "Vietnam",
    states: [
      { name: "Ho Chi Minh", slug: "hochiminh", code: "sg", cities: ["Ho Chi Minh City"] },
      { name: "Hanoi", slug: "hanoi", code: "hn", cities: ["Hanoi"] },
      { name: "Da Nang", slug: "danang", code: "dn", cities: ["Da Nang"] },
    ],
    carriers: [
      { name: "Viettel", slug: "viettel", asn: "7552" },
      { name: "VNPT", slug: "vnpt", asn: "45899" },
      { name: "FPT Telecom", slug: "fpt", asn: "18403" },
    ],
  },
  {
    code: "my",
    name: "Malaysia",
    states: [
      { name: "Kuala Lumpur", slug: "kualalumpur", code: "14", cities: ["Kuala Lumpur"] },
      { name: "Selangor", slug: "selangor", code: "10", cities: ["Petaling Jaya", "Shah Alam", "Subang Jaya"] },
      { name: "Penang", slug: "penang", code: "07", cities: ["George Town", "Bayan Lepas"] },
      { name: "Johor", slug: "johor", code: "01", cities: ["Johor Bahru"] },
    ],
    carriers: [
      { name: "TM Unifi", slug: "unifi", asn: "4788" },
      { name: "Maxis", slug: "maxis", asn: "9534" },
      { name: "CelcomDigi", slug: "celcomdigi", asn: "10030" },
      { name: "TIME dotCom", slug: "time", asn: "9930" },
    ],
  },
  {
    code: "ar",
    name: "Argentina",
    states: [
      { name: "Buenos Aires", slug: "buenosaires", code: "ba", cities: ["Buenos Aires", "La Plata", "Mar del Plata"] },
      { name: "Córdoba", slug: "cordoba", code: "cb", cities: ["Córdoba"] },
      { name: "Santa Fe", slug: "santafe", code: "sf", cities: ["Rosario", "Santa Fe"] },
      { name: "Mendoza", slug: "mendoza", code: "mz", cities: ["Mendoza"] },
    ],
    carriers: [
      { name: "Personal (Telecom AR)", slug: "personal", asn: "7303" },
      { name: "Claro AR", slug: "claro", asn: "11664" },
      { name: "Movistar AR", slug: "movistar", asn: "22927" },
    ],
  },
  {
    code: "co",
    name: "Colombia",
    states: [
      { name: "Bogotá", slug: "bogota", code: "dc", cities: ["Bogotá"] },
      { name: "Antioquia", slug: "antioquia", code: "ant", cities: ["Medellín"] },
      { name: "Valle del Cauca", slug: "valledelcauca", code: "vac", cities: ["Cali"] },
      { name: "Atlántico", slug: "atlantico", code: "atl", cities: ["Barranquilla"] },
    ],
    carriers: [
      { name: "Claro CO", slug: "claro", asn: "10620" },
      { name: "Movistar CO", slug: "movistar", asn: "3816" },
      { name: "Tigo UNE", slug: "tigo", asn: "13489" },
    ],
  },
];
