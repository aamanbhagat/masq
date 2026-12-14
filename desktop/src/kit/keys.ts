// Keys that stay with the rows of a list kept as plain JSON (a condition's rows, a target's ways), so a pick or a
// picture still on its way lands in the row it was started for, or nowhere when that row was removed meanwhile.

export class StableKeys {
  private list: number[] = [];
  private next = 0;

  /** The keys for a list of `n` rows. A length this didn't make (undo, a change elsewhere) can't say which row went,
   *  so every row gets a new key: work still on its way for any of them is dropped rather than put in the wrong one. */
  sync(n: number): number[] {
    if (this.list.length !== n) this.list = Array.from({ length: n }, () => this.next++);
    return this.list;
  }

  /** Row `i` is being removed: the rows after it keep their keys. */
  remove(i: number): void {
    if (i >= 0 && i < this.list.length) this.list = [...this.list.slice(0, i), ...this.list.slice(i + 1)];
  }

  /** A row is being added at the end. */
  add(): void {
    this.list = [...this.list, this.next++];
  }
}
