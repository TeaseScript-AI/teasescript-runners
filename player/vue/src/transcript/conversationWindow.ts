/**
 * The conversation's window: which of its shown rows are mounted, and the room the others take. Each row counts the
 * height it was last drawn at, kept by its key, or {@link ROW_ESTIMATE} before it was drawn. Linear in the rows: a reset
 * (a removal, a replaced list); in the rows crossed: a move, a seek, a sum outside the window; in its rows: an update.
 */

/** The room a row takes before it was ever drawn. */
const ROW_ESTIMATE = 64;
/**
 * Half the ten spare rows the window's size allows beyond the view: {@link around} asks five above a row; a view that
 * travels keeps two behind and the rest ahead, where the window may stay once it stops.
 */
const BUFFER = 5;
/** The shortest row the window's size assumes until a shorter one is measured. */
const SHORTEST_ASSUMED = 32;
/** No measured row makes the window larger than one row in this many pixels of the view would. */
const SHORTEST_COUNTED = 8;

export class ConversationWindow {
  readonly #counted: number[] = [];
  readonly #known = new Map<string, number>();
  #shortest = SHORTEST_ASSUMED;
  #room = 0;
  #first = 0;
  /** The counted rows before `first`, and all of them. */
  #before = 0;
  #total = 0;

  get count(): number {
    return this.#counted.length;
  }
  get first(): number {
    return this.#first;
  }
  /** The position after the last mounted row. */
  get last(): number {
    return Math.min(this.count, this.#first + this.capacity);
  }
  /**
   * The most rows the window mounts: ceil(view / shortest counted height) + 10, the shortest counted starting at 32 px
   * and never less than 8 px.
   */
  get capacity(): number {
    return Math.ceil(this.#room / this.#shortest) + 2 * BUFFER;
  }
  /** The room the rows before the window take. */
  get before(): number {
    return this.#before;
  }
  /** The room the rows after the window take. */
  get after(): number {
    return this.#total - this.#before - this.sum(this.#first, this.last);
  }

  /** The view's height, which sets how many rows the window holds. */
  setRoom(room: number): void {
    this.#room = Math.max(0, room);
  }

  /** Counts every row again from `keys`, as after a removal or a replaced list: linear in the rows. */
  reset(count: number, keys: (position: number) => string): void {
    this.#counted.length = 0;
    this.#total = 0;
    for (let position = 0; position < count; position += 1) this.#push(keys(position));
    this.#first = Math.min(this.#first, Math.max(0, count - 1));
    this.#before = this.sum(0, this.#first);
  }

  /** The rows from `from` on are now `count - from` rows of `keys`, as an update appends or an answer's row moves. */
  replaceFrom(from: number, count: number, keys: (position: number) => string): void {
    const start = Math.min(from, this.count);
    for (let position = start; position < this.count; position += 1)
      this.#change(position, -this.#counted[position]!);
    this.#counted.length = start;
    for (let position = start; position < count; position += 1) {
      this.#push(keys(position));
      if (position < this.#first) this.#before += this.#counted[position]!;
    }
    if (this.#first > Math.max(0, count - 1)) this.setFirst(count - 1);
  }

  /** Row `key` at `position` was drawn `height` px high. */
  measured(position: number, key: string, height: number): void {
    if (position < 0 || position >= this.count || !(height > 0)) return;
    this.#known.set(key, height);
    this.#shortest = Math.min(this.#shortest, Math.max(height, SHORTEST_COUNTED));
    this.#change(position, height - this.#counted[position]!);
    this.#counted[position] = height;
  }

  /** Mounts the rows from `first` on, as many as the window holds, moved back where the list ends first. */
  setFirst(first: number): void {
    const next = Math.max(0, Math.min(Math.trunc(first), this.count - this.capacity));
    if (next > this.#first) this.#before += this.sum(this.#first, next);
    else this.#before -= this.sum(next, this.#first);
    this.#first = next;
  }

  /** Mounts the rows around `position`: {@link BUFFER} above it, the rest below. */
  around(position: number): void {
    this.setFirst(position - BUFFER);
  }

  /** Mounts the last rows. */
  atEnd(): void {
    this.setFirst(this.count);
  }

  /** Moves a window on towards the list's end, as far as two rows above row `top` stay mounted. */
  towardEnd(top: number): void {
    this.setFirst(Math.max(this.#first, Math.min(this.count - this.capacity, top - 2)));
  }

  /** Whether rows `top` to `bottom` are all mounted. */
  holds(top: number, bottom: number): boolean {
    return top >= this.#first && bottom < this.last;
  }

  /** Whether rows `top` to `bottom` are mounted with at least two more beyond each edge, or the list's own edge there. */
  covers(top: number, bottom: number): boolean {
    const first = this.#first;
    const last = this.last;
    return (top - first >= 2 || first === 0) && (last - bottom >= 3 || last === this.count);
  }

  /**
   * Keeps rows `top` to `bottom` mounted, the spare rows ahead of a view that travels (`travel` above 0 down, below 0
   * up): moved once less than half of them are left ahead, for a fast scroll crosses many rows before its next report.
   * Travelling up, {@link BUFFER} rows stay below, where updates arrive.
   */
  ahead(top: number, bottom: number, travel: number): void {
    const spare = this.capacity - (bottom - top + 1);
    if (travel > 0 && this.last - 1 - bottom < spare / 2) this.setFirst(top - 2);
    else if (travel < 0 && top - this.#first < spare / 2)
      this.setFirst(bottom + 1 + BUFFER - this.capacity);
    else if (!this.covers(top, bottom)) this.around(top);
  }

  /** The room rows `from` to `to` take: linear in their number. */
  sum(from: number, to: number): number {
    let sum = 0;
    for (let position = Math.max(0, from); position < Math.min(to, this.count); position += 1)
      sum += this.#counted[position]!;
    return sum;
  }

  /** The room row `position` takes. */
  height(position: number): number {
    return this.#counted[position] ?? 0;
  }

  /** How far below the list's top row `position` starts: linear in the rows between it and the window. */
  offsetOf(position: number): number {
    return position >= this.#first
      ? this.#before + this.sum(this.#first, position)
      : this.#before - this.sum(position, this.#first);
  }

  /** The row at `offset` px below the list's top, clamped to the list: linear in the rows between it and the window. */
  positionAt(offset: number): number {
    if (this.count === 0) return 0;
    let position = this.#first;
    let top = this.#before;
    while (position > 0 && top > offset) {
      position -= 1;
      top -= this.#counted[position]!;
    }
    while (position < this.count - 1 && top + this.#counted[position]! <= offset) {
      top += this.#counted[position]!;
      position += 1;
    }
    return position;
  }

  #push(key: string): void {
    const height = this.#known.get(key) ?? ROW_ESTIMATE;
    this.#counted.push(height);
    this.#total += height;
  }

  #change(position: number, delta: number): void {
    this.#total += delta;
    if (position < this.#first) this.#before += delta;
  }
}
