// Port of MasqKit/JSON.swift: a JSON value for data the app passes along without a fixed shape (a step's settings,
// a variable's value, a run's outputs), and the accessors Swift had on `JSONValue`.
//
// In TS a JSON object is a plain object. Swift's JSONObject kept the order keys were added in; a plain object does
// too (except keys that look like whole numbers, which JS puts first). Two objects are equal whatever their key
// order (`deepEqual` in format.ts). A key set to `undefined` counts as no key at all, as Swift's `o[k] = nil`.

export type JSONValue = null | boolean | number | string | JSONValue[] | JSONObject;
export interface JSONObject {
  [key: string]: JSONValue;
}

export function isJSONObject(v: unknown): v is JSONObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Swift `value.string`. */
export function asString(v: JSONValue | undefined): string | undefined {
  return typeof v === "string" ? v : undefined;
}
/** Swift `value.bool`. */
export function asBool(v: JSONValue | undefined): boolean | undefined {
  return typeof v === "boolean" ? v : undefined;
}
/** Swift `value.number`. */
export function asNumber(v: JSONValue | undefined): number | undefined {
  return typeof v === "number" ? v : undefined;
}
/** Swift `value.int`: a whole number (a double that is whole counts). */
export function asInt(v: JSONValue | undefined): number | undefined {
  return typeof v === "number" && Number.isInteger(v) && Math.abs(v) < 1e15 ? v : undefined;
}
/** Swift `value.array`. */
export function asArray(v: JSONValue | undefined): JSONValue[] | undefined {
  return Array.isArray(v) ? v : undefined;
}
/** Swift `value.object`. */
export function asObject(v: JSONValue | undefined): JSONObject | undefined {
  return isJSONObject(v) ? v : undefined;
}
/** Swift `value[key]`: the key's value when `v` is an object. */
export function member(v: JSONValue | undefined, key: string): JSONValue | undefined {
  return isJSONObject(v) ? v[key] : undefined;
}

/** Swift `value.text` (and `Optional<JSONValue>.text`): the value as a person would type it into a field: text as is,
 *  numbers plain, lists and objects as JSON, nothing and null as "". */
export function textOf(v: JSONValue | undefined): string {
  if (v === undefined || v === null) return "";
  switch (typeof v) {
    case "boolean":
      return v ? "true" : "false";
    case "number":
      return String(v);
    case "string":
      return v;
    default:
      return jsonText(v);
  }
}

/** Swift `value.json`: compact JSON text, keys sorted. */
export function jsonText(v: unknown): string {
  return JSON.stringify(sortKeys(v)) ?? "null";
}

/** JSON text with sorted keys and two-space indents (Swift's `.prettyPrinted, .sortedKeys`). */
export function prettyJSONText(v: unknown): string {
  return JSON.stringify(sortKeys(v), null, 2) ?? "null";
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : sortKeys(x)));
  if (typeof v === "object" && v !== null) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = sortKeys(x);
    }
    return out;
  }
  return v;
}

/** Swift `JSONValue(json:)`: nil (here undefined) when the text isn't JSON. */
export function parseJSON(text: string): JSONValue | undefined {
  try {
    return JSON.parse(text) as JSONValue;
  } catch {
    return undefined;
  }
}

/** A deep, plain copy: what Swift's value types gave for free. Works on the app's observable models too (it reads
 *  through them), and leaves out keys whose value is undefined. Use it whenever a value is put in two places that
 *  may be changed apart (a draft and what is saved). */
export function cloneJSON<T>(v: T): T {
  if (Array.isArray(v)) return v.map((x) => cloneJSON(x)) as T;
  if (typeof v === "object" && v !== null) {
    if (v instanceof Date) return new Date(v.getTime()) as T;
    if (v instanceof Set) return new Set(v) as T;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v)) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = cloneJSON(x);
    }
    return out as T;
  }
  return v;
}

/** Swift `o[key] = value` on a JSONObject, in place: undefined removes the key. */
export function setKey(o: JSONObject, key: string, value: JSONValue | undefined): void {
  if (value === undefined) delete o[key];
  else o[key] = value;
}

/** A copy of `o` with `key` set (undefined: removed). */
export function withKey(o: JSONObject, key: string, value: JSONValue | undefined): JSONObject {
  const out: JSONObject = { ...o };
  setKey(out, key, value);
  return out;
}
