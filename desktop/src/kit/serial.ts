// Work that must not overlap with itself, such as a save: a call made while one runs waits for it, then runs. A save
// pressed twice saves once (the second finds nothing left unsaved), and edits made while the first was out are saved
// by the second.

export interface Queue {
  last: Promise<unknown>;
}

export function newQueue(): Queue {
  return { last: Promise.resolve() };
}

/** Runs `work` after everything queued on `q` before it has finished (failed or not). */
export function queued<T>(q: Queue, work: () => Promise<T>): Promise<T> {
  const next = q.last.then(work, work);
  q.last = next.catch(() => undefined);
  return next;
}
