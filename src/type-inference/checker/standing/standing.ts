/**
 * What may stand at each line in each kind of call, such as `null` or one side of a written union (ADR 0044, rules 2 to
 * 4): never too little, and where it is too much the following looks whether it comes. A line behind a test that none of
 * the values passes is not reached, and brings nothing.
 */
import type { Before } from "../before/before.js";
import type { Guard, Guards } from "../before/guards.js";
import type { Version } from "../before/versions.js";
import { fitting } from "../fitting.js";
import { isCalled, type Read, type Step } from "../graph.js";
import type { Kinds, KindTable } from "../kinds.js";
import type { Places } from "../places/pass.js";
import type { Line, Place, Reading } from "../places/place.js";
import { Stream } from "../places/stream.js";
import { WorkList } from "../places/work-list.js";
import { defaultsIn, usersIn } from "../uses.js";
import { eachOf, givenBy, goesInWith, type PlainStep, putInto } from "../values.js";

/** What one reading knows of its own steps, by their number. */
interface Row {
  readonly kinds: Kinds[];
  readonly reached: boolean[];
  readonly open: Set<Guard>;
}
/** What has been put into a place by any line. */
interface Holds {
  all: Kinds;
  readonly stream: Stream;
  readonly readers: Set<Line>;
}

export class Standing {
  readonly #rows = new Map<Reading, Row>();
  readonly #holds = new Map<Place, Holds>();
  readonly #work: WorkList;

  /** `roots` are the readings that something starts from: the main file, or what nothing starts yet. */
  constructor(
    private readonly before: Before,
    private readonly places: Places,
    private readonly table: KindTable,
    private readonly roots: readonly Reading[],
    order: (() => number) | null,
  ) {
    this.#work = new WorkList(order);
    for (const root of roots) {
      for (const { variable } of root.body.parameters) {
        const place = root.placeOf(variable);
        this.#bring(place, before.givenTo(variable), place.kinds);
      }
      this.#starts(root);
    }
    for (let line = this.#work.next(); line !== undefined; line = this.#work.next())
      this.#evaluate(line);
  }

  /** Whether the script can come to this line in this kind of call, as far as one value at a time says. */
  isReached({ reading, step }: Line): boolean {
    return this.#rows.get(reading)?.reached[step.number] === true;
  }
  /** What may come out of a step where it is reached; nothing where no play comes by it. */
  at(line: Line): Kinds {
    return this.#rows.get(line.reading)?.kinds[line.step.number] ?? this.table.none;
  }
  /** Whether a call of this kind can come to the end without a `return`. */
  endsIn(reading: Reading): boolean {
    return this.#rows.get(reading)?.open.has(this.#guardsOf(reading).end) === true;
  }

  // Which lines are reached.
  #guardsOf({ body }: Reading): Guards {
    return this.before.guards.get(body)!;
  }
  #starts(reading: Reading): void {
    if (this.#rows.has(reading)) return;
    const row: Row = { kinds: [], reached: [], open: new Set() };
    this.#rows.set(reading, row);
    this.#opens(reading, row, this.#guardsOf(reading).start);
  }
  #opens(reading: Reading, row: Row, first: Guard): void {
    const unused = defaultsIn(reading.body);
    const todo = [first];
    for (let guard = todo.pop(); guard !== undefined; guard = todo.pop()) {
      if (row.open.has(guard)) continue;
      row.open.add(guard);
      for (const step of guard.steps) {
        const index = unused.get(step);
        if (index !== undefined && !reading.leavesOut(index)) continue;
        row.reached[step.number] = true;
        this.#work.add(reading.at(step));
      }
      if (guard === this.#guardsOf(reading).end && isCalled(reading.body)) {
        const { result } = reading;
        this.#bring(result, null, this.#goesInto(result, this.table.of("null")));
      }
      todo.push(...guard.inner.filter((inner) => this.#passes(row, inner)));
    }
  }
  #passes({ kinds }: Row, { test }: Guard): boolean {
    const own = test === null ? undefined : kinds[test.of.number];
    return own !== undefined && test !== null && !own.allowed(test.leaves).isEmpty;
  }

  // What a place holds.
  #holdsOf(place: Place): Holds {
    let own = this.#holds.get(place);
    if (own === undefined) {
      const stream = new Stream(this.table, (line) => this.#work.add(line), true);
      this.#holds.set(place, (own = { all: this.table.none, stream, readers: new Set() }));
    }
    return own;
  }
  #bring(place: Place, to: Version | null, kinds: Kinds): void {
    const own = this.#holdsOf(place);
    if (to !== null) own.stream.bring(to, kinds);
    const all = own.all.or(kinds);
    if (all === own.all) return;
    own.all = all;
    for (const reader of own.readers) this.#work.add(reader);
  }
  #allIn(place: Place, reader: Line): Kinds {
    const own = this.#holdsOf(place);
    own.readers.add(reader);
    return own.all;
  }
  /**
   * What goes on where this value goes into a place: behind a value that does not go in the play has stopped, and behind
   * one that nobody knew it has looked.
   */
  #goesInto(place: Place, kinds: Kinds): Kinds {
    if (place.isLost || place.doubt !== null) return kinds;
    const type = place.kinds.known.drop("null");
    return kinds.each.reduce((all, side) => {
      if (side.isOpen && !place.kinds.isOpen && place.kinds.says)
        return all.or(place.isWritten ? place.kinds : type);
      if (fitting(side, place) === side) return all.or(side);
      return side.has("null") ? all : all.or(type);
    }, this.table.none);
  }

  // The lines.
  #evaluate(line: Line): void {
    const { step, reading } = line;
    const row = this.#rows.get(reading)!;
    const had = row.kinds[step.number] ?? this.table.none;
    const kinds = had.or(this.#kindsOf(line));
    if (kinds !== had) {
      row.kinds[step.number] = kinds;
      for (const user of usersIn(step.body)[step.number]!)
        if (row.reached[user.number]) this.#work.add(reading.at(user));
      for (const guard of this.#guardsOf(reading).by.get(step) ?? [])
        if (row.open.has(guard.outer!) && this.#passes(row, guard))
          this.#opens(reading, row, guard);
    }
    this.#effects(line);
  }
  #of(reading: Reading, step: Step): Kinds {
    return this.#rows.get(reading)!.kinds[step.number] ?? this.table.none;
  }
  #kindsOf(line: Line): Kinds {
    const { step, reading } = line;
    const of = (each: Step): Kinds => this.#of(reading, each);
    switch (step.kind) {
      case "literal":
      case "text":
      case "host":
      case "handle":
      case "compare":
      case "nullTest":
      case "same":
      case "kindTest":
      case "anyOf":
      case "logic":
      case "range":
      case "either":
        return givenBy(step, of, this.table);
      case "ask":
      case "known":
        return this.#bySides(step, step.inputs, of);
      case "sum":
        return this.#bySides(step, [step.left, step.right], of);
      case "part": {
        const cell = this.places.copies.cellOf(step);
        const kinds = cell === undefined ? givenBy(step, of, this.table) : of(cell);
        const tests = this.before.tested.get(step);
        return tests === undefined ? kinds : kinds.allowed(tests);
      }
      case "list": {
        // (of each cell what the text takes into the list)
        const cells = step.cells.map(of);
        if (cells.some(({ isEmpty }) => isEmpty)) return this.table.none;
        const type = { kinds: line.kinds.items, isWritten: true };
        return cells
          .reduce((all, kinds) => all.or(fitting(kinds, type)), this.table.none)
          .in(step.shape);
      }
      case "read":
        return this.#readAt(line, step);
      case "call":
        return this.#callAt(line, step);
      case "show": {
        const own = reading.shows.get(step);
        if (own !== undefined) this.#starts(own);
        return this.table.none;
      }
      case "store":
      case "each":
      case "put":
      case "say":
      case "wait":
      case "gone":
      case "stir":
      case "condition":
      case "count":
      case "return":
      case "exit":
        return this.table.none;
    }
  }
  /** By one side of each input at a time, so that what more of them give never leaves out what fewer gave. */
  #bySides(step: PlainStep, inputs: readonly Step[], of: (step: Step) => Kinds): Kinds {
    let picks: readonly ReadonlyMap<Step, Kinds>[] = [new Map()];
    for (const input of inputs)
      picks = picks.flatMap((pick) => of(input).each.map((side) => new Map(pick).set(input, side)));
    return picks.reduce(
      (all, pick) => all.or(givenBy(step, (each) => pick.get(each) ?? of(each), this.table)),
      this.table.none,
    );
  }
  #readAt(line: Line, step: Read): Kinds {
    const held = this.#heldAt(line, step);
    const tests = this.before.tested.get(step);
    return tests === undefined ? held : held.allowed(tests);
  }
  #heldAt(line: Line, step: Read): Kinds {
    const place = line.reading.placeOf(step.variable);
    // (what nothing starts yet finds in the variables of the rest whatever they may ever hold)
    if (!this.roots.includes(this.places.main) && place.home === this.places.main)
      return place.kinds;
    const version = this.before.stands.get(step);
    if (version === undefined) return this.#allIn(place, line);
    const { stream } = this.#holdsOf(place);
    stream.follow(version, line);
    return stream.at(version);
  }
  #callAt(line: Line, step: Extract<Step, { kind: "call" }>): Kinds {
    const { callee, args } = step;
    const own = line.reading.calls.get(step);
    const given = args.map((arg) => (arg === undefined ? null : this.#of(line.reading, arg)));
    if (own === undefined || given.some((kinds) => kinds?.isEmpty === true)) return this.table.none;
    for (const { index, variable, fallback } of callee.parameters) {
      const kinds = given[index] ?? (fallback === null ? this.table.of("null") : null);
      const place = own.placeOf(variable);
      if (kinds !== null)
        this.#bring(place, this.before.givenTo(variable), this.#goesInto(place, kinds));
    }
    this.#starts(own);
    return this.#allIn(own.result, line);
  }

  /** What a line brings to a place. */
  #effects(line: Line): void {
    const { step, reading } = line;
    const into = (place: Place, to: Version | null, kinds: Kinds): void =>
      this.#bring(place, to, this.#goesInto(place, kinds));
    switch (step.kind) {
      case "store": {
        const kinds = this.#of(reading, step.value);
        into(reading.placeOf(step.variable), this.before.leafOf(step), kinds);
        return;
      }
      case "each": {
        const kinds = eachOf(step, this.#of(reading, step.of));
        into(reading.placeOf(step.variable), this.before.leafOf(step), kinds);
        return;
      }
      case "put": {
        if (step.variable === null) return;
        const place = reading.placeOf(step.variable);
        const items = goesInWith(step, this.#of(reading, step.value));
        if (!items.isEmpty)
          into(place, this.before.leafOf(step), putInto(place.kinds, step.depth, items));
        return;
      }
      case "known": {
        const [of] = step.inputs;
        if (step.row.change !== "clears" || of?.kind !== "read") return;
        const place = reading.placeOf(of.variable);
        this.#bring(place, this.before.leafOf(step), place.kinds.emptied);
        return;
      }
      case "return": {
        const kinds = step.value === null ? this.table.of("null") : this.#of(reading, step.value);
        into(reading.result, null, kinds);
        return;
      }
      default:
        for (const { index, variable, fallback } of reading.body.parameters)
          if (fallback?.value === step && reading.leavesOut(index))
            into(reading.placeOf(variable), this.before.givenTo(variable), this.#of(reading, step));
    }
  }
}
