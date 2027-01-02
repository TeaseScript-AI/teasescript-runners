/** Kinds on their way along the links of one variable: what a line brings comes to every version that it leads to. */
import { NONE, type Version } from "../before/versions.js";
import type { Kinds, KindTable } from "../kinds.js";
import type { Line } from "./place.js";

export class Stream {
  readonly #at = new Map<Version, Kinds>();
  readonly #readers = new Map<Version, Set<Line>>();

  constructor(
    private readonly table: KindTable,
    private readonly wake: (line: Line) => void,
    /** Whether a test on the way holds back the sides that it does not let through. */
    private readonly minds: boolean,
  ) {}

  /** What has come to this version so far. */
  at(version: Version): Kinds {
    return this.#at.get(version) ?? this.table.none;
  }
  /** The reader is read again when more comes to it. */
  follow(version: Version, reader: Line): void {
    if (version === NONE) return;
    const own = this.#readers.get(version);
    if (own === undefined) this.#readers.set(version, new Set([reader]));
    else own.add(reader);
  }
  bring(from: Version, kinds: Kinds): void {
    const todo: [Version, Kinds][] = [[from, kinds]];
    for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
      const [version, more] = next;
      const had = this.at(version);
      const isCut = this.minds && version.cut !== null;
      const all = had.or(isCut ? more.allowed(version.cut) : more);
      if (all === had) continue;
      this.#at.set(version, all);
      for (const each of this.#readers.get(version) ?? []) this.wake(each);
      for (const each of version.out) todo.push([each, all]);
    }
  }
}
