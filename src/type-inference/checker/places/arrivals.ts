/**
 * What the lines have brought so far to one place: the kinds run along the links of the step in front, so that a read
 * sees what can stand there at that moment. Each kind of call has places of its own, so nothing of one goes into another.
 */
import { find, storesOf, type Version } from "../before/versions.js";
import type { Body, Step } from "../graph.js";
import type { Kinds, KindTable } from "../kinds.js";
import type { Line } from "./place.js";
import { Stream } from "./stream.js";

export interface Around {
  readonly table: KindTable;
  readonly leafOf: (step: Step) => Version;
  /** Whether something starts a body: nobody waits for a line of another one. */
  readonly isBegun: (body: Body) => boolean;
  readonly wake: (line: Line) => void;
}

export class Arrivals {
  readonly #brought = new Map<Step, Kinds>();
  readonly #stream: Stream;
  readonly #seen = new Set<Step>();
  /** The lines that came to nothing yet in some reading. */
  readonly #late = new Map<Step, Set<Line>>();
  readonly #watchers = new Map<Step, Set<Line>>();

  constructor(private readonly around: Around) {
    this.#stream = new Stream(around.table, around.wake, false);
  }

  of(step: Step): Kinds {
    return this.#brought.get(step) ?? this.around.table.none;
  }
  says(step: Step): boolean {
    return this.of(step).says;
  }
  /** What may have come along to this version. */
  at(version: Version): Kinds {
    return this.#stream.at(version);
  }
  /** The reader is read again when more comes along. */
  follow(version: Version, reader: Line): void {
    this.#stream.follow(version, reader);
  }
  sees(step: Step): void {
    if (this.#seen.has(step)) return;
    this.#seen.add(step);
    this.#wakes(this.#watchers.get(step));
  }
  /** What a line brings in one reading: nothing yet, or no more than this (`isAbsent`). */
  bring(line: Line, kinds: Kinds, isAbsent: boolean): void {
    const { step } = line;
    this.sees(step);
    const isLate = kinds.isEmpty && !isAbsent;
    const late = this.#late.get(step);
    if (isLate !== (late?.has(line) === true)) {
      if (isLate) add(this.#late, step, line);
      else late?.delete(line);
      if (!isLate) this.#wakes(this.#watchers.get(step));
    }
    const had = this.of(step);
    if (had.includes(kinds)) return;
    this.#brought.set(step, had.or(kinds));
    this.#wakes(this.#watchers.get(step));
    this.#stream.bring(this.around.leafOf(step), kinds);
  }
  #wakes(lines: ReadonlySet<Line> | undefined): void {
    for (const each of lines ?? []) this.around.wake(each);
  }
  /** Whoever asks is read again once this line brings something. */
  watch(step: Step, reader: Line): void {
    add(this.#watchers, step, reader);
  }
  /** Whether a line has brought nothing yet, in some reading or because nobody has read it. */
  #isLate(step: Step): boolean {
    return this.#seen.has(step)
      ? (this.#late.get(step)?.size ?? 0) > 0
      : this.around.isBegun(step.body);
  }
  /** A line behind this version that has brought nothing yet; the reader then waits for it. */
  lateAt(version: Version, reader: Line): Step | null {
    const late = find(version, (step) => this.#isLate(step));
    if (late !== null) this.watch(late, reader);
    return late;
  }
  /** A line behind this version that says no kind. */
  emptyAt(version: Version): Step | null {
    return find(version, (step) => !this.says(step));
  }
  storesAt(version: Version): ReadonlySet<Step> {
    return storesOf(version);
  }
}
function add<K>(all: Map<K, Set<Line>>, key: K, line: Line): void {
  const own = all.get(key);
  if (own === undefined) all.set(key, new Set([line]));
  else own.add(line);
}
