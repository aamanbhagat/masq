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

/** The order of the reads of one list, for when their answers can come back in another order (the core answers each
 *  request on its own): an answer that comes after a later read's is dropped instead of putting older rows back. */
export class ReadOrder {
  private asked = 0;
  private shown = 0;

  /** Numbers a read as it is sent. */
  ask(): number {
    return ++this.asked;
  }

  /** Whether the answer of read `n` is to be shown: not when a later read, or a change made here, came before it. */
  take(n: number): boolean {
    if (n <= this.shown) return false;
    this.shown = n;
    return true;
  }

  /** A change made here now shows: every read still out was asked for before it, so what it brings is older. Says
   *  whether one was out, which is when the list is to be read again. */
  overtake(): boolean {
    const out = this.asked > this.shown;
    this.shown = this.asked;
    return out;
  }
}
