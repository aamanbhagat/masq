// How the screens see the app's state change, the way SwiftUI's @Observable did.
//
// A model is a plain class instance wrapped by `observable()`. Anything that changes it (a method, a view's
// onChange, an answer arriving from the core) just assigns to it, at any depth, and every view that called
// `useStore()` draws again. There is nothing to call after a change.
//
// Rules that keep this working:
// - Call methods and assign on the model itself (`app.open = id`), never on a copy of it.
// - A Set or Map inside a model is not watched in place: assign a new one (`app.selection = new Set(...)`).
// - No `#private` fields in a model class (they don't pass through the proxy); use `private` instead.
// - A value that must not be watched (a timer, a DOM node) goes in `ref(...)`.
import { useSyncExternalStore } from "react";
import { proxy, ref, subscribe } from "valtio/vanilla";

export { ref };

let version = 0;
const listeners = new Set<() => void>();

/** Wraps a model so changes to it, at any depth, redraw the views. */
export function observable<T extends object>(model: T): T {
  const p = proxy(model);
  // In sync, so a text field's own change is drawn before the browser moves its caret.
  subscribe(p, () => {
    version++;
    for (const l of listeners) l();
  }, true);
  return p;
}

const sub = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const get = () => version;

/** Draws the calling view again whenever any model changes. */
export function useStore(): void {
  useSyncExternalStore(sub, get, get);
}
