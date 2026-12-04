// Reading and writing files the person chose: what the Swift app did with `Data(contentsOf:)` and `write(to:)`
// (FlowModel.swift's flow import and export) and the CoreGraphics half of Picture.swift's `StepPicture.from(file:)`.
//
// The web page can't touch files itself, so these ask the Tauri shell, which must answer three commands:
//   read_text_file   { path }            -> the file's text (UTF-8)
//   write_text_file  { path, contents }  -> nothing
//   read_file_base64 { path }            -> the file's bytes as base64 text
// Outside Tauri (screens drawn in a plain browser) they fail with a sentence that says so.
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../backend";
import type { JSONValue } from "../kit/json";
import { imageDPI, PictureProblem, pictureFromImage } from "../kit/picture";

const noFiles = "Files can't be opened here. Use the Masq app.";

function failed(e: unknown): Error {
  return new Error(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
}

export async function readTextFile(path: string): Promise<string> {
  if (!inTauri) throw new Error(noFiles);
  try {
    return await invoke<string>("read_text_file", { path });
  } catch (e) {
    throw failed(e);
  }
}

export async function writeTextFile(path: string, contents: string): Promise<void> {
  if (!inTauri) throw new Error(noFiles);
  try {
    await invoke("write_text_file", { path, contents });
  } catch (e) {
    throw failed(e);
  }
}

export async function readFileBytes(path: string): Promise<Uint8Array> {
  if (!inTauri) throw new Error(noFiles);
  let b64: string;
  try {
    b64 = await invoke<string>("read_file_base64", { path });
  } catch (e) {
    throw failed(e);
  }
  return Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
}

/** A picture file's bytes as a step's picture: re-saved as PNG, with its scale read from the file's own resolution
 *  (a Mac screenshot is 144 dpi, two pixels per point), so it is looked for at the size the page shows it.
 *  Throws PictureProblem (its `message` is what to show). */
export async function pictureFromBytes(bytes: Uint8Array): Promise<JSONValue> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
  } catch {
    throw new PictureProblem("unreadable");
  }
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new PictureProblem("unreadable");
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const url = canvas.toDataURL("image/png");
  return pictureFromImage({ png: url.slice(url.indexOf(",") + 1), width: canvas.width, height: canvas.height, dpi: imageDPI(bytes) });
}

/** Swift `StepPicture.from(file:)`. */
export async function pictureFromFile(path: string): Promise<JSONValue> {
  return pictureFromBytes(await readFileBytes(path));
}

/** Makes a folder (and the ones above it) if it isn't there; answers its full path, with a leading `~` expanded. */
export async function makeFolder(path: string): Promise<string> {
  if (!inTauri) throw new Error(noFiles);
  try {
    return await invoke<string>("make_folder", { path });
  } catch (e) {
    throw failed(e);
  }
}

/** Which of these files are there, in the same order. Outside Tauri none are. */
export async function filesExist(paths: string[]): Promise<boolean[]> {
  if (!inTauri || paths.length === 0) return paths.map(() => false);
  try {
    return await invoke<boolean[]>("files_exist", { paths });
  } catch {
    return paths.map(() => false);
  }
}
