// Port of MasqKit/Picture.swift: a step's picture, how an element looks, for finding it on the screen when the page
// can't name it (runner/picture.py does the looking; this is the same JSON from the app's side).
//
// Swift's `StepPicture.from(file:)` read and re-saved the file with CoreGraphics. Here that is split: the part that
// needs a picture decoder (reading the file, turning it into PNG) lives with the screens (app/files.ts
// `pictureFromFile`), and this file holds the rules: `imageDPI` reads the resolution a PNG or JPEG file states, and
// `pictureFromImage` works out the scale and size and refuses pictures that are too small or too big.
import { asArray, asInt, asNumber, asString, cloneJSON, isJSONObject, setKey, textOf, type JSONObject, type JSONValue } from "./json.ts";

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export class StepPicture {
  /** Largest side, in CSS pixels, the runner takes (a bigger picture is a section of the page, not an element). */
  static readonly maxSide = 800;
  static readonly matches: { value: string; label: string }[] = [
    { value: "close", label: "Very closely" },
    { value: "normal", label: "Closely" },
    { value: "loose", label: "Roughly" },
  ];

  /** A copy of the value it was made from: changing it changes nothing else until `json` is stored. */
  object: JSONObject;
  constructor(value?: JSONValue) {
    this.object = isJSONObject(value) ? cloneJSON(value) : {};
  }
  get json(): JSONValue {
    return this.object;
  }

  get isEmpty(): boolean {
    return (asString(this.object.png) ?? "") === "";
  }
  /** The PNG's base64 text (Swift gave the decoded bytes). */
  get png(): string | undefined {
    const s = asString(this.object.png);
    return s ? s : undefined;
  }
  /** Its size in CSS pixels, as the page shows it. */
  get size(): Size {
    return { width: asNumber(this.object.w) ?? 0, height: asNumber(this.object.h) ?? 0 };
  }
  /** Where to press, as fractions of the picture from its top-left corner; undefined means anywhere near the middle. */
  get point(): Point | undefined {
    const a = asArray(this.object.point);
    if (!a || a.length !== 2) return undefined;
    const x = asNumber(a[0]), y = asNumber(a[1]);
    return x === undefined || y === undefined ? undefined : { x, y };
  }
  set point(p: Point | undefined) {
    const r = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
    setKey(this.object, "point", p ? [r(p.x), r(p.y)] : undefined);
  }
  /** Which of several look-alikes a run uses, from 1 in reading order; undefined means the first. */
  get nth(): number | undefined {
    const n = asInt(this.object.nth);
    if (n !== undefined) return n;
    const t = textOf(this.object.nth);
    return /^[+-]?\d+$/.test(t) ? Number(t) : undefined;
  }
  set nth(n: number | undefined) {
    setKey(this.object, "nth", n !== undefined && n > 1 ? n : undefined);
  }
  get match(): string {
    return asString(this.object.match) ?? "normal";
  }
  set match(m: string) {
    setKey(this.object, "match", m === "normal" ? undefined : m);
  }
  /** When it isn't in view: "scroll" (look for it by scrolling the page, the default) or "view" (only look at what
   *  the window shows). Kept on the picture of an element's way of finding it; a picture step has a field instead. */
  get seek(): string {
    return asString(this.object.seek) === "view" ? "view" : "scroll";
  }
  set seek(s: string) {
    setKey(this.object, "seek", s === "view" ? "view" : undefined);
  }
  static readonly seeks: { value: string; label: string }[] = [
    { value: "scroll", label: "Scroll to look for it" },
    { value: "view", label: "Only look at what's showing" },
  ];

  /** A new picture drops the old one's press point and look-alike number (they were about the old picture) and keeps
   *  how closely to match, and whether to scroll to look for it. */
  replace(taken: JSONValue): void {
    const keep = this.match, seek = this.seek;
    this.object = isJSONObject(taken) ? cloneJSON(taken) : {};
    this.match = keep;
    this.seek = seek;
  }
}

/** Why a picture file can't be a step's picture (Swift `StepPicture.Problem`); `message` is what to show. */
export class PictureProblem extends Error {
  readonly kind: "unreadable" | "tooSmall" | "tooBig";
  constructor(kind: "unreadable" | "tooSmall" | "tooBig", w = 0, h = 0) {
    super(
      kind === "unreadable"
        ? "That file isn't a picture Masq can read. Use a PNG or JPEG screenshot."
        : kind === "tooSmall"
          ? "That picture is too small to look for (under 4 pixels)."
          : `That picture is ${w} × ${h} pixels on the page; use one at most ${StepPicture.maxSide} on each side, cropped to just the element.`,
    );
    this.kind = kind;
    this.name = "PictureProblem";
  }
}

/** The resolution a PNG (pHYs) or JPEG (JFIF) file states, in dots per inch; undefined when it states none. */
export function imageDPI(bytes: Uint8Array): number | undefined {
  const u32 = (i: number) => ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length > 8 && png.every((b, i) => bytes[i] === b)) {
    let i = 8;
    while (i + 8 <= bytes.length) {
      const len = u32(i);
      const type = String.fromCharCode(bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]);
      if (type === "pHYs" && i + 8 + 9 <= bytes.length) {
        const ppu = u32(i + 8), unit = bytes[i + 16];
        return unit === 1 && ppu > 0 ? ppu * 0.0254 : undefined;
      }
      if (type === "IDAT" || type === "IEND") return undefined;
      i += 12 + len;
    }
    return undefined;
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 4 <= bytes.length && bytes[i] === 0xff) {
      const marker = bytes[i + 1];
      const len = (bytes[i + 2] << 8) | bytes[i + 3];
      if (marker === 0xe0 && i + 18 <= bytes.length && String.fromCharCode(...bytes.slice(i + 4, i + 9)) === "JFIF\0") {
        const unit = bytes[i + 11], x = (bytes[i + 12] << 8) | bytes[i + 13];
        if (x <= 0) return undefined;
        return unit === 1 ? x : unit === 2 ? x * 2.54 : undefined;
      }
      if (marker === 0xda) return undefined;
      i += 2 + len;
    }
  }
  return undefined;
}

/** Swift `StepPicture.from(file:)` once the file is decoded: `png` is the picture re-saved as PNG (base64), `width`
 *  and `height` its pixels, `dpi` what the file says (a Mac screenshot is 144 dpi, two pixels per point), so it is
 *  looked for at the size the page shows it. Throws PictureProblem. */
export function pictureFromImage(img: { png: string; width: number; height: number; dpi?: number }): JSONValue {
  if (!img.png || !(img.width > 0) || !(img.height > 0)) throw new PictureProblem("unreadable");
  const dpi = img.dpi !== undefined && img.dpi > 0 ? img.dpi : 72;
  // 72 dpi is one pixel per point on a Mac, 144 two. 96 dpi is what Windows writes for its ordinary 100% screen:
  // one pixel per point too, not 1.33.
  const scale = Math.abs(dpi - 96) < 1 ? 1 : Math.max(1, Math.round((dpi / 72) * 100) / 100);
  const w = Math.round(img.width / scale), h = Math.round(img.height / scale);
  if (w < 4 || h < 4) throw new PictureProblem("tooSmall");
  if (Math.max(w, h) > StepPicture.maxSide) throw new PictureProblem("tooBig", w, h);
  return { png: img.png, scale, w, h };
}
