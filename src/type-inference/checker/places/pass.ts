/**
 * The pass for the kinds: which type each place has, by the text alone (ADR 0044, rules 1, 5, 6, 7 and 10). It never
 * asks whether a line runs. A function is read once for each set of argument kinds with which somebody calls it.
 *
 * It ends by how it is built: a place goes from open to settled and may lose its kind once, a call that waits is let go
 * once, and kinds and readings have a limit.
 */
import type { Before } from "../before/before.js";
import { changedBy } from "../changes.js";
import { type Body, type Call, isCalled, type Read, type Script, type Step } from "../graph.js";
import type { Kinds, KindTable } from "../kinds.js";
import { fitting, type Type } from "../fitting.js";
import type { Fixed } from "../literals.js";
import { defaultsIn, usersIn } from "../uses.js";
import { reachesEnd } from "../ways.js";
import { cellsTogether, eachOf, givenBy, goesInWith, putInto } from "../values.js";
import type { Around } from "./arrivals.js";
import { Copies } from "./copies.js";
import { type Given, type Line, Place, Reading, type Site } from "./place.js";
import { firstOf, isOnItsWay, isSame, isSurelyFirst, isUnread, sitesOf } from "./settling.js";
import { WorkList } from "./work-list.js";

/** How deep a kind nests that a call passes (`compiler.checker-kind-nesting`). */
const DEEPEST_PASSED = 40;
/** How many readings a function has (`compiler.checker-readings`). */
const MOST_READINGS = 5000;

export class Places {
  readonly readings: Reading[] = [];
  readonly main: Reading;
  /** The readings of what nothing starts yet, with arguments of which nobody knows anything. */
  readonly uncalled: readonly Reading[];
  /** A function with more readings than the limit. */
  tooMany: Body | null = null;
  readonly copies: Copies;
  /** The readings that the script makes in the end; `started` leaves out what nothing starts yet. */
  live: ReadonlySet<Reading> = new Set();
  started: ReadonlySet<Reading> = new Set();
  readonly #around: Around;
  readonly #work: WorkList;
  readonly #open = new Set<Place>();
  readonly #known = new Map<Body, Map<string, Reading>>();
  /** The calls of which an argument is on its way, and those that go on all the same. */
  readonly #waiting = new Set<Line>();
  readonly #released = new Set<Line>();
  readonly #begun: ReadonlySet<Body>;
  /** Nothing moves any more by itself: what is still on its way stays away. */
  #isLate = false;

  constructor(
    script: Script,
    private readonly before: Before,
    private readonly table: KindTable,
    fixed: Fixed,
    order: (() => number) | null,
  ) {
    this.#work = new WorkList(order);
    this.#begun = startedFrom(script.main);
    this.#around = {
      table,
      leafOf: before.leafOf,
      isBegun: (body) => this.#begun.has(body),
      wake: (line) => this.#work.add(line),
    };
    this.copies = new Copies(script, before, fixed);
    this.main = this.#read(script.main, null, []);
    this.#settleAll();
    // (what nothing starts yet settles nothing of the rest)
    const read = new Set(this.readings.map(({ body }) => body));
    this.uncalled = script.bodies
      .filter((body) => isCalled(body) && !read.has(body))
      .map((body) =>
        this.#readingFor(
          body,
          body.parameters.map(() => table.of("unknown")),
          [],
        ),
      );
    this.#settleAll();
  }

  // Readings.
  #read(body: Body, outer: Reading | null, given: readonly Given[]): Reading {
    const own = new Reading(body, outer, this.#around, this.readings.length, given);
    this.readings.push(own);
    for (const line of own.lines) this.#work.add(line);
    // (a function that comes to its end gives `null` there)
    if (isCalled(body) && !own.result.isWritten && reachesEnd(body.way))
      own.result.kinds = own.result.base = this.table.of("null");
    return own;
  }
  #readingFor(body: Body, given: readonly Given[], doubts: readonly Line[]): Reading {
    const key = given
      .map(
        (each, i) =>
          `${typeof each === "object" ? (each?.number ?? "-") : "x"}${doubts[i] ? "d" : ""}`,
      )
      .join();
    let all = this.#known.get(body);
    if (all === undefined) this.#known.set(body, (all = new Map()));
    const had = all.get(key);
    if (had !== undefined) return had;
    if (all.size >= MOST_READINGS) {
      this.tooMany = body;
      return [...all.values()][0]!;
    }
    const own = this.#read(body, this.main, given);
    all.set(key, own);
    for (const { index, variable } of body.parameters) {
      const place = own.placeOf(variable);
      const kinds = given[index];
      if (place.isWritten || kinds === null || kinds === undefined || kinds === "absent") continue;
      place.given = place.kinds = kinds;
      place.isSettled = kinds.says || kinds.isOpen;
      const by = doubts[index];
      if (by !== undefined) place.doubt = { by, copied: kinds };
    }
    return own;
  }
  #from(first: readonly Reading[]): ReadonlySet<Reading> {
    const all = new Set(first);
    for (const own of all)
      for (const next of [...own.calls.values(), ...own.shows.values()]) all.add(next);
    return all;
  }
  #reach(): void {
    this.started = this.#from([this.main]);
    this.live =
      this.uncalled === undefined ? this.started : this.#from([this.main, ...this.uncalled]);
  }

  // Settling.
  #settleAll(): void {
    for (let isMore = true; isMore;) {
      this.#settle();
      isMore = this.#doubts() || this.#looksBack();
    }
  }
  /** Reads until nothing moves; then the first store of the text that says a kind settles its place. */
  #settle(): void {
    for (;;) {
      for (let line = this.#work.next(); line !== undefined; line = this.#work.next())
        this.#evaluate(line);
      this.#reach();
      const { ready, waits } = this.#candidates();
      if (ready.length === 0) {
        // (a circle is left: first the call in it that stands first is read with what its arguments have by then, then
        // the store that stands first settles its place)
        const call = earliest([...this.#waiting], (line) => line);
        const store = earliest(waits, ({ first }) => first.line);
        if (call !== undefined) {
          this.#waiting.delete(call);
          this.#released.add(call);
          this.#work.add(call);
        } else if (store !== undefined) ready.push(store);
        else if (this.#isLate) return;
        else {
          this.#isLate = true;
          for (const { lines } of this.live) for (const line of lines) this.#work.add(line);
        }
      }
      for (const { place, first } of ready) this.#decide(place, first);
    }
  }
  /** The open places with the store that would settle each; `ready` where no store above it can still come. */
  #candidates(): Record<"ready" | "waits", Candidate[]> {
    const found: Record<"ready" | "waits", Candidate[]> = { ready: [], waits: [] };
    for (const place of this.#open) {
      if (place.isSettled) {
        this.#open.delete(place);
        continue;
      }
      const sites = this.sitesOf(place);
      const first = firstOf(sites);
      if (first === undefined) {
        if (!place.isQuiet && !isUnread(place, first, this.#begun) && !sites.some(isOnItsWay))
          this.#quiets(place);
        continue;
      }
      const isReady =
        !isUnread(place, first, this.#begun) &&
        !sites.slice(0, sites.indexOf(first)).some(isOnItsWay);
      found[isReady ? "ready" : "waits"].push({ place, first });
    }
    return found;
  }
  /** No store into it says a kind: who reads it goes on with that. */
  #quiets(place: Place): void {
    place.isQuiet = true;
    for (const reader of place.readers) this.#work.add(reader);
  }
  /** What nothing starts yet decides nothing of the rest. */
  sitesOf(place: Place): readonly Site[] {
    const all = sitesOf(place, (reading) => this.live.has(reading));
    if (!this.started.has(place.home)) return all;
    const own = all.filter(({ line }) => this.started.has(line.reading));
    return own.some(({ kinds }) => kinds.speaks) ? own : all;
  }
  #decide(place: Place, { line, kinds }: Site): void {
    place.isSettled = true;
    place.by = line;
    this.#open.delete(place);
    this.#workOut(place, kinds);
  }
  /** What a settled place holds: what settled it, and what the others add to that. */
  #workOut(place: Place, first: Kinds): void {
    const type = { kinds: first.knownInside, isWritten: false };
    let all = type.kinds.or(place.base);
    for (const { line, kinds } of place.sites.values())
      if (!line.isOpen) all = all.or(this.#more(kinds, place, type));
    this.#set(place, all);
  }
  /** What a later store adds. A value from outside adds nothing: the place has its kind. */
  #more(kinds: Kinds, place: Place, type: Type = place): Kinds {
    if (place.doubt !== null || place.isLost) return kinds;
    const good = fitting(kinds, type);
    return type.kinds.says ? good.knownInside : good;
  }
  #grow(place: Place, kinds: Kinds): void {
    this.#set(place, place.kinds.or(kinds));
  }
  #set(place: Place, kinds: Kinds): void {
    if (place.kinds === kinds) return;
    place.kinds = kinds;
    for (const reader of place.readers) this.#work.add(reader);
  }
  /**
   * Where the text does not show what is in the source of a copy, the kind of the copy is not known: its place then takes
   * every kind, and a store of another one than the source may hold gets a warning.
   */
  #doubts(): boolean {
    let isMore = false;
    for (const reading of this.readings)
      for (const { step } of reading.lines) {
        if (step.kind !== "store") continue;
        const place = reading.placeOf(step.variable);
        const isOpen = place.by?.step === step && !place.isWritten && place.doubt === null;
        if (!isOpen || !this.copies.isDoubt(reading.at(step.value))) continue;
        place.doubt = { by: place.by!, copied: place.kinds };
        for (const site of place.sites.values()) this.#grow(place, site.kinds);
        for (const reader of place.readers) this.#work.add(reader);
        isMore = true;
      }
    return isMore;
  }
  /**
   * The last look: is the store that settled a place still the first one, among the readings that are made in the end? If
   * not, its place loses its kind. That happens to a place once at most.
   */
  #looksBack(): boolean {
    let isMore = false;
    for (const reading of this.live)
      for (const place of reading.places) {
        if (place.isWritten || place.isLost || place.by === null || place.sites.size === 0)
          continue;
        const sites = this.sitesOf(place);
        const by = sites.find(({ line }) => line === place.by);
        const first = firstOf(sites);
        if (by !== undefined && (first === undefined || isSame(first.kinds, by.kinds))) continue;
        if (by !== undefined && place.doubt !== null) continue;
        place.isLost = true;
        place.doubt = null;
        for (const site of sites) this.#grow(place, site.kinds);
        isMore = true;
      }
    return isMore;
  }

  // The lines.
  #evaluate(line: Line): void {
    const { step, reading } = line;
    const changed = changedBy(step);
    if (changed !== null) reading.placeOf(changed.variable).arrivals.sees(step);
    const had = [line.kinds, line.isAbsent, line.isOpen] as const;
    line.isAbsent = line.isOpen = false;
    line.kinds = this.#isSkipped(line) ? this.#absent(line) : this.#kindsOf(line);
    if (line.kinds !== had[0] || line.isAbsent !== had[1] || line.isOpen !== had[2])
      for (const user of usersIn(step.body)[step.number]!) this.#work.add(reading.at(user));
    this.#effects(line);
  }
  /** The steps of a default that this kind of call does not use. */
  #isSkipped({ step, reading }: Line): boolean {
    const index = defaultsIn(reading.body).get(step);
    return index !== undefined && !reading.leavesOut(index);
  }
  #absent(line: Line): Kinds {
    line.isAbsent = true;
    return this.table.none;
  }
  /** Whether this value may still become another one. */
  #isMoving({ kinds, isAbsent, isOpen }: Line): boolean {
    return isOpen || (kinds.isEmpty && !isAbsent && !this.#isLate);
  }
  /** What a line that takes these values gives: nothing where its kind hangs on one that never comes. */
  #hangsOn(line: Line, on: readonly Step[], work: () => Kinds): Kinds {
    const given = on.map((step) => line.reading.at(step));
    line.isOpen = given.some((each) => this.#isMoving(each));
    if (given.some(({ isAbsent }) => isAbsent)) {
      const isAbsent = line.step.kind !== "known" || work().isEmpty;
      if (isAbsent) return this.#absent(line);
    }
    return work();
  }
  #kindsOf(line: Line): Kinds {
    const { step, reading } = line;
    const { table } = this;
    const of = (each: Step): Kinds => reading.at(each).kinds;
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
        return givenBy(step, of, table);
      case "ask":
      case "known":
        return this.#hangsOn(line, step.inputs, () => givenBy(step, of, table));
      case "sum":
        return this.#hangsOn(line, [step.left, step.right], () => givenBy(step, of, table));
      case "either":
        return this.#hangsOn(line, [step.of], () => {
          line.isOpen ||= this.#isMoving(reading.at(step.other));
          return givenBy(step, of, table);
        });
      case "part": {
        const cell = this.copies.cellOf(step);
        return this.#hangsOn(line, [step.of], () =>
          cell === undefined ? givenBy(step, of, table) : of(cell),
        );
      }
      case "list": {
        const cells = step.cells.map(of);
        const isOnItsWay =
          cells.length > 0 &&
          step.cells.every((cell) => of(cell).isEmpty && !reading.at(cell).isAbsent);
        if (isOnItsWay) return table.none;
        line.isOpen = step.cells.some((cell) => this.#isMoving(reading.at(cell)));
        const { goesInto } = step;
        const into = goesInto?.kind === "store" ? reading.placeOf(goesInto.variable) : null;
        into?.readers.add(line);
        return cellsTogether(step, cells, into?.kinds ?? table.none).in(step.shape);
      }
      case "read":
        return this.#readAt(line, step);
      case "call":
        return this.#callAt(line, step);
      case "show":
        if (!reading.shows.has(step)) reading.shows.set(step, this.#read(step.block, reading, []));
        return table.none;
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
        return table.none;
    }
  }
  #see(place: Place, line: Line): Kinds {
    place.readers.add(line);
    if (!place.isSettled && !place.isQuiet && !this.#isLate && this.#open.has(place))
      line.isOpen = true;
    return place.kinds;
  }

  /** What a read takes along: what the variable holds, less what the tests before it rule out. */
  #readAt(line: Line, step: Read): Kinds {
    const { reading } = line;
    const place = reading.placeOf(step.variable);
    const parameter = step.variable.parameter;
    const isNotGiven = parameter !== null && reading.given[parameter.index] === "absent";
    const held = this.#held(line, step, this.#see(place, line));
    if (held.isEmpty) return isNotGiven ? this.#absent(line) : held;
    const tests = this.before.tested.get(step);
    const left = tests === undefined ? held : held.allowed(tests);
    return left.isEmpty ? this.#absent(line) : left;
  }
  /**
   * Where all that can have been put in by then says no kind, such as `null` or `[]`, a copy takes only that along; else,
   * and with a type that somebody wrote, the whole kind of the variable.
   */
  #held(line: Line, step: Read, type: Kinds): Kinds {
    const found = this.before.found.get(step);
    if (found === undefined || line.reading.placeOf(step.variable).isWritten) return type;
    const { all } = found;
    const { arrivals } = line.reading.placeOf(step.variable);
    arrivals.follow(all, line);
    const brought = arrivals.at(all);
    if (all.only === null) return type;
    const isApart = brought.says && this.copies.isApart(line, step, found);
    // (as long as the kind of what was put in is on its way, nobody decides on less)
    const isDecided = type.says && brought.says && !isApart;
    if (!isDecided && !this.#isLate && arrivals.lateAt(all, line) !== null) return this.table.none;
    if (isApart) return this.copies.emptinessOf(found, step, line, this.table.none);
    if (brought.isOpen) return type;
    if (!brought.says) return brought;
    return type.says || this.#isLate ? type : this.table.none;
  }

  /** What stands in an argument at this line: of what the variable ever holds, what the stores before it bring. */
  #standsAt(arg: Step, call: Line): Kinds {
    const { kinds, isOpen, reading } = call.reading.at(arg);
    const isFree = this.#isLate || this.#released.has(call);
    const { none } = this.table;
    // (nobody takes along what a store may still change)
    if (!isFree && isOpen) return none;
    if (arg.kind !== "read") return kinds;
    const { variable } = arg;
    const place = reading.placeOf(variable);
    const found = this.before.found.get(arg);
    if (found === undefined || place.isWritten || found.all.only === null) return kinds;
    const { all } = found;
    const { arrivals } = place;
    const isLate = arrivals.lateAt(all, call) !== null;
    // (nor what a line may have filled of which nobody knows yet what it brings)
    if (!isFree && isLate) return none;
    arrivals.follow(all, call);
    const brought = arrivals.at(all);
    const mayBeNull = isLate || brought.has("null") || brought.isOpen;
    return mayBeNull ? kinds : kinds.drop("null");
  }
  #callAt(line: Line, step: Call): Kinds {
    const { callee, args } = step;
    const { reading } = line;
    const isFree = this.#isLate || this.#released.has(line);
    const given = callee.parameters.map(({ fallback }, i): Given => {
      const arg = args[i];
      if (arg === undefined) return fallback === null ? this.table.of("null") : null;
      if (reading.at(arg).isAbsent) return "absent";
      return this.table.cut(this.#standsAt(arg, line), DEEPEST_PASSED);
    });
    if (!isFree && given.some((each) => typeof each === "object" && each?.isEmpty === true)) {
      this.#waiting.add(line);
      return this.table.none;
    }
    this.#waiting.delete(line);
    const doubts: Line[] = [];
    for (const [i, arg] of args.entries()) {
      const isUnwritten = callee.parameters[i]?.variable.written === null;
      if (arg !== undefined && isUnwritten && this.copies.isDoubt(reading.at(arg)))
        doubts[i] = line;
    }
    const own = this.#readingFor(callee, given, doubts);
    reading.calls.get(step)?.callers.delete(line);
    own.callers.add(line);
    reading.calls.set(step, own);
    const kinds = this.#see(own.result, line);
    return kinds.isEmpty && isResultAbsent(own) ? this.#absent(line) : kinds;
  }

  /** What a line does to a place. */
  #effects(line: Line): void {
    const { step, reading } = line;
    switch (step.kind) {
      case "store":
        this.#copiesType(step, reading);
        this.#bring(line, reading.placeOf(step.variable), reading.at(step.value));
        return;
      case "each": {
        const of = reading.at(step.of);
        this.#bring(line, reading.placeOf(step.variable), { ...of, kinds: eachOf(step, of.kinds) });
        return;
      }
      case "put":
        this.#puts(line);
        return;
      case "known": {
        const [of] = step.inputs;
        if (step.row.change === "clears" && of?.kind === "read")
          reading.placeOf(of.variable).arrivals.bring(line, reading.at(of).kinds.emptied, false);
        return;
      }
      case "return":
        this.#bringResult(line);
        return;
      default:
        this.#bringDefault(line);
    }
  }
  /** A copy takes a type along that somebody wrote, and no other (rule 10). */
  #copiesType(step: Extract<Step, { kind: "store" }>, reading: Reading): void {
    if (!step.isDeclaration || step.value.kind !== "read") return;
    const source = reading.placeOf(step.value.variable);
    const place = reading.placeOf(step.variable);
    if (!source.isWritten || place.isWritten) return;
    place.isWritten = place.isSettled = true;
    this.#open.delete(place);
    this.#set(place, source.kinds);
  }
  #bring(line: Line, place: Place, value: Pick<Line, "kinds" | "isAbsent" | "isOpen">): void {
    const { kinds, isAbsent, isOpen } = value;
    place.arrivals.bring(line, kinds, isAbsent);
    Object.assign(line, { isAbsent, isOpen });
    this.#stores(line, place, kinds);
  }
  /** What goes into a collection belongs to its kind: the first item says which it is (rule 7). */
  #puts(line: Line): void {
    const { step, reading } = line;
    if (step.kind !== "put") return;
    const { kinds, isAbsent, isOpen } = reading.at(step.value);
    const items = goesInWith(step, kinds);
    Object.assign(line, { isAbsent, isOpen });
    if (step.variable === null) return;
    const place = reading.placeOf(step.variable);
    place.arrivals.bring(line, kinds, isAbsent);
    const holds = place.kinds;
    place.readers.add(line);
    if (!items.isEmpty) this.#stores(line, place, putInto(holds, step.depth, items));
  }
  #bringResult(line: Line): void {
    const { step, reading } = line;
    if (step.kind !== "return") return;
    const value = step.value === null ? null : reading.at(step.value);
    line.isAbsent = value?.isAbsent === true;
    line.isOpen = value?.isOpen === true;
    this.#stores(line, reading.result, value?.kinds ?? this.table.of("null"));
  }
  /** The value of a default is what the parameter starts with in this kind of call. */
  #bringDefault(line: Line): void {
    const { step, reading } = line;
    for (const { index, variable, fallback } of reading.body.parameters)
      if (fallback?.value === step && reading.leavesOut(index))
        this.#stores(line, reading.placeOf(variable), line.kinds);
  }
  #stores(line: Line, place: Place, kinds: Kinds): void {
    if (place.isWritten) return;
    const site = { line, kinds };
    const had = place.sites.get(line)?.kinds;
    place.sites.set(line, site);
    if (!place.isSettled) this.#open.add(place);
    // (what may still become another kind is not in the place yet)
    if (line.isOpen) return;
    const settled = place.by === null ? place.given : (place.sites.get(place.by)?.kinds ?? null);
    // (a line that brought something else before takes that back)
    if (place.isSettled && settled !== null && had !== undefined && !kinds.includes(had))
      this.#workOut(place, settled);
    else if (place.isSettled) this.#grow(place, this.#more(kinds, place));
    else if (this.#settles(site, place)) this.#decide(place, site);
    // (a place that is not settled shows only that it is empty)
    else if (!kinds.says) this.#grow(place, kinds);
  }
  /** Whether nobody has to wait to see that this store settles a place of its own body. */
  #settles(site: Site, place: Place): boolean {
    const { step, reading } = site.line;
    if (place.home !== reading) return false;
    // (a value from outside is the type of what starts with it, and of nothing else)
    const isStart = step.kind === "store" ? step.isDeclaration : isParameterStart(step, place);
    return (site.kinds.says || (isStart && site.kinds.isOpen)) && isSurelyFirst(place, site);
  }
}
type Candidate = { readonly place: Place; readonly first: Site };
const isParameterStart = (step: Step, { variable }: Place): boolean =>
  variable?.parameter?.fallback?.value === step;
const earliest = <T>(all: readonly T[], lineOf: (each: T) => Line): T | undefined =>
  all.reduce<T | undefined>((first, each) => {
    if (first === undefined) return each;
    const [a, b] = [lineOf(first), lineOf(each)];
    const isEarlier =
      b.step.at < a.step.at || (b.step.at === a.step.at && b.reading.number < a.reading.number);
    return isEarlier ? each : first;
  }, undefined);
/** Whether this kind of call comes to no value that it gives back, though each way ends with a `return`. */
function isResultAbsent({ lines, result }: Reading): boolean {
  const returns = lines.filter(({ step }) => step.kind === "return");
  return !result.isWritten && returns.length > 0 && returns.every(({ isAbsent }) => isAbsent);
}
/** What something starts, by the text alone. */
function startedFrom(main: Body): ReadonlySet<Body> {
  const all = new Set([main]);
  for (const { steps } of all)
    for (const step of steps)
      if (step.kind === "call") all.add(step.callee);
      else if (step.kind === "show") all.add(step.block);
  return all;
}
