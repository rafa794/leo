/**
 * The shared undo / redo stack of the photo tools: `push(before)` before a change, `undo(now)` / `redo(now)` swap the
 * current state with the previous / next one, `back` / `fwd` are what the UndoPill badges show. A new change clears
 * the redo side. `limit` keeps memory bounded on phones (pictures are big).
 */
export class Steps<T> {
  private past: T[] = [];
  private future: T[] = [];
  constructor(private limit = 50) {}
  get back() {
    return this.past.length;
  }
  get fwd() {
    return this.future.length;
  }
  push(before: T) {
    this.past.push(before);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  /** returns the state to go back to (and remembers `now` for redo), or undefined */
  undo(now: T): T | undefined {
    const prev = this.past.pop();
    if (prev !== undefined) this.future.push(now);
    return prev;
  }
  redo(now: T): T | undefined {
    const next = this.future.pop();
    if (next !== undefined) this.past.push(now);
    return next;
  }
  /** drops the newest undo step without a redo (a stroke that was cancelled) */
  drop(): T | undefined {
    return this.past.pop();
  }
  clear() {
    this.past = [];
    this.future = [];
  }
}
