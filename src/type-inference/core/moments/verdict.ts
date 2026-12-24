import type { TypePlan } from "../../../plan/model.js";
import { SPEAKER_FIELD_DOMAINS, speakerFieldVerdict } from "../../../speaker-terms.js";
import type { ValueKind } from "../../../values/value-kinds.js";
import type { FunctionId, FunctionSignature, PlaceId, SourceSite, TypeTerm } from "../../graph.js";
import { defaultOf, termAt, writtenOf } from "../contract.js";
import type { Definition, DefinitionIndex } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import { type Arrived, arrivalsOf } from "../invocations/arrivals.js";
import { builtinResult, conversionCategory, methodCategory } from "../method-categories.js";
import { FRACTION, kindBits, NULL, tagBits, WHOLE } from "../narrowing/kind-bits.js";
import { type CoreConstraint, type CoreProgram, joinOperands, siteKey } from "../program.js";
import { propertyName, propertyStep } from "../projection-steps.js";
import { keyDeclaration, type LoadConstraint } from "../storage/key-index.js";
import { transferOf } from "../result.js";
import { type Given, type InCall, pathOf, STEPS } from "./in-call.js";
import { kindOf, kindOfEach, type Level, orNull, type PartType } from "./levels.js";
import { find, type Fold, folded, type Held, pairOf } from "./maps.js";
import { momentsOf } from "./moments.js";
import { orderOf } from "./script.js";
import { sourceOf, Trail } from "./takes.js";
import { typeValue } from "./types.js";
import {
  COLLECTIONS,
  EITHER,
  MIXED,
  kindsIn,
  OBJECT,
  OUTSIDE,
  PARTIAL,
  SUMMED,
  UNASKED,
  UNCHECKED,
  UNION,
  UNKNOWN,
  UNMET,
  UNSETTLED,
  type Value,
} from "./values.js";

/*
 * TRIAL (`pj-switch`). The one verdict on every value that a place takes: what the walk says stands there, against what
 * the place takes (`takes.ts`), level by level. `proved` says nothing, so only the other two words are given back.
 */

type Word = "proved" | "owed" | "wrong";

/**
 * How a place that gets a value ends: with a word, or with the reason that none is said. Every way through the verdict
 * gives one, and what it gives a store that may run is checked against what the store brings (`#sound`).
 */
type End =
  | Word
  /** It has no value, or none that a place here could be held to. */
  | "no value"
  | "no value comes"
  /** No way leads there. */
  | "never"
  /** Checked by the run itself, and told as such where it is a speaker's field (`#fields`). */
  | "the host's"
  | "a field"
  | "a handle's own"
  /** An argument of a parameter without a written type: each store of it in the body is judged. */
  | "each call's"
  /** The place takes what it brings. */
  | "decides"
  /** It goes into what only data from outside stands in, which has no type, so nor has a part of it. */
  | "no type around it"
  /** The result of a call has no type that all returns share. */
  | "no one result"
  /** The place it is read from takes nothing of it, which its own stores were told. */
  | "refused before";

interface Said {
  readonly word: Word;
  readonly why: string;
  readonly misfits: readonly ValueKind[];
  readonly path: readonly string[];
}

/** What the place takes at a path, as the verdict compares it. */
interface Room {
  /** `each call`: a value of `kinds` fits in every call, and of another nobody can say (`Taken`). */
  readonly word: "none" | "any" | "known" | "undecided" | "parts" | "not known" | "each call";
  readonly kinds: number;
  readonly written?: true;
  /** Whether a half does not fit, though the type of a place without a written one grows with each that is stored. */
  readonly whole?: boolean;
}

/** A level of what a place takes: of one without a written type, or of a written type, `null` where it has no such part. */
type Node = { readonly level: Level } | { readonly written: Value | null };

/** What a comparison says, with its path from the level it was made at, and whether it met a type that is not known. */
interface Met {
  readonly said: Said;
  readonly unsaid: boolean;
}

/** What a place takes, with the check of it that a plan can hold. */
interface Type {
  readonly node: Node;
  /** What a place without a written type takes, and which of its stores decided what. */
  readonly trail?: Trail;
  /** The check of a value stored at a path; `null` where no kind is decided there. */
  readonly plan: (path: readonly string[]) => TypePlan | null;
}

/** What a check has to ask of a value to settle an owed one. */
interface Asked {
  /** The type at the place's own path, as far down as stores decided it; `null` where none decided the place. */
  readonly check: TypePlan | null;
  /** The type of each part below a level that none decided, by its path in the value. */
  readonly parts: readonly PartType[];
  readonly needs: readonly Need[];
}
const NOTHING: Asked = { check: null, parts: [], needs: [] };
const asksNothing = ({ check, parts }: Asked): boolean => check === null && parts.length === 0;

/** What a place requires at a path of a value, whatever the check of it says. */
export interface Need {
  readonly path: readonly string[];
  readonly kinds: readonly ValueKind[];
}

export interface Judged extends Asked {
  /** What takes the value: a store's own form, or `literal cell`, `join`, `fallback`, `speaker field`, `call`. */
  readonly how: string;
  readonly site: SourceSite;
  readonly node: FlowNode | null;
  readonly place: PlaceId | null;
  readonly value: PlaceId | null;
  readonly word: "owed" | "wrong";
  readonly why: string;
  readonly misfits: readonly ValueKind[];
  /** The path in the place where it does not fit. */
  readonly path: readonly string[];
  /** The path in the place that takes the value. */
  readonly at: readonly string[];
  /** What the place requires of the value, by its path in the value: the finished plan is held to it. */
  readonly needs: readonly Need[];
  /** Why no check settles it, though it is owed. */
  readonly lacks: string | null;
  /** The kinds of which each call gives the place one, where what stands there can choose the check. */
  readonly chosen: readonly ValueKind[] | null;
  /** Where that is the first value of a variable of the call: its function, and the values of all its stores. */
  readonly first: { readonly fn: number; readonly stores: readonly SourceSite[] } | null;
  /** The calls that bring it, where these are wrong and the store is not so for every call. */
  readonly calls: readonly SourceSite[];
  readonly runs: boolean;
  /** Whether it is proved: its check only shows, when the script plays, that the proof holds (`CHECKS_PROVED`). */
  readonly isProved: boolean;
  /**
   * What the reads leave out where it is wrong (V30 §12): the definition that brings it, or the right side of a join.
   * `null` where there is none, and where the same store decides the place in another call.
   */
  readonly brings: Definition | PlaceId | null;
}

const DEEP = 14;

/** Whether the check of each proved value is laid too, without a word (TRIAL): a play that stops at one shows a false proof. */
const CHECKS_PROVED = false;

/**
 * The kinds of calls of one function that are judged each by itself: each store in it is judged for each. Of a function
 * that is called in more ways, what all calls together say decides, and what that does not say is owed (TRIAL).
 */
const MOST_CALLS = 64;
/** The returns that are held each to those beside it alone; of a program with more, all of a function are (TRIAL). */
const MOST_RETURNS = 4096;
/**
 * `proved` is earned: each says what it rests on. Whatever nobody knows, of a value or of a part that its place has a
 * type for, is owed.
 */
const proved = (why: string): Met => ({
  said: { word: "proved", why, misfits: [], path: [] },
  unsaid: false,
});
const FITS = proved("its kinds and all its parts are known and fit");
const TAKES_ANY = proved("the place takes anything");
const UNDECIDED = proved("nothing decides the place, nor a named part of it: it is read as data from outside");
const NO_VALUE = proved("no value comes");
const DECIDED_IT = proved("the script's own value, which decided the place");
const AMONG_CELLS = proved("the literal alone decided it, and its cells are held to each other");
const REFUSED = proved("refused or checked away where it was read from");
const worse = (a: Met, b: Met): Met =>
  b.said.word === "proved"
    ? a
    : a.said.word === "proved"
      ? b
      : { said: worst(a.said, b.said), unsaid: a.unsaid || b.unsaid };
/** What is said of a part, from its owner. */
const from = (step: string, met: Met): Met =>
  met.said.word === "proved"
    ? met
    : { ...met, said: { ...met.said, path: [step, ...met.said.path] } };
const RANK: Readonly<Record<Word, number>> = { proved: 0, owed: 1, wrong: 2 };
const bySource = (a: SourceSite, b: SourceSite): number => a.file - b.file || a.start - b.start;
// (what the place takes there is not known only where nothing else is owed)
const worst = (a: Said, b: Said): Said =>
  RANK[b.word] > RANK[a.word] || (b.word === a.word && a.why === UNTAKEN && b.why !== UNTAKEN)
    ? b
    : a;
const said = (
  word: Word,
  why: string,
  misfits = 0,
  path: readonly string[] = [],
): Said => ({ word, why, misfits: kindsIn(misfits), path });
const SAME = "each call has a type of its own";
const UNTAKEN = "taken not known";
const UNSAID = "the type of the place is not known";
const NOT_WHOLE = "a number, never whole";
const CHOSEN = "an argument's kind may choose between the returns";

export function judgeStores(
  program: CoreProgram,
  definitions: DefinitionIndex,
  written: (place: PlaceId, path: readonly string[]) => TypePlan | null,
  handleOf: (node: FlowNode) => ValueKind | "own" | null,
  planOfTerm: (term: TypeTerm) => TypePlan | null = () => null,
  mustAgree: (fn: FunctionId) => boolean = () => true,
): readonly Judged[] {
  return new Judge(program, definitions, written, handleOf, planOfTerm, mustAgree).all();
}

class Judge {
  readonly #found;
  readonly #takes;
  readonly #values;
  readonly #stores = new Map<PlaceId, Definition[]>();
  readonly #functions: ReadonlyMap<unknown, FunctionSignature>;
  readonly #arrivals;
  readonly #calls: InCall;
  readonly #written = new Map<PlaceId, Value>();
  readonly #factOf = new Map<string, Value>();
  readonly #reaching;
  /** The chains of calls that surely run, for an error. */
  readonly #sure;
  readonly #rows: Judged[] = [];
  /** The paths at which the last comparisons met a type that is not known. */
  #unsaid = false;

  public constructor(
    private readonly program: CoreProgram,
    private readonly definitions: DefinitionIndex,
    private readonly writtenPlan: (place: PlaceId, path: readonly string[]) => TypePlan | null,
    private readonly handleOf: (node: FlowNode) => ValueKind | "own" | null,
    private readonly planOfTerm: (term: TypeTerm) => TypePlan | null,
    /** Whether no argument's kind may choose between a function's returns (`FunctionSummaries.returnsMustAgree`). */
    private readonly mustAgree: (fn: FunctionId) => boolean,
  ) {
    const moments = momentsOf(program, definitions);
    this.#found = moments.found;
    this.#takes = moments.takes;
    this.#calls = moments.calls;
    this.#values = this.#found.values;
    for (const defs of definitions.byKey.values())
      for (const d of defs) {
        if (d.how === "no-value") this.#noValues.push(d);
        if (d.value !== undefined && d.how !== "argument" && (d.kind === "whole" || d.kind === "add")) {
          const list = this.#stores.get(d.place);
          if (list === undefined) this.#stores.set(d.place, [d]);
          else list.push(d);
        }
      }
    for (const list of this.#stores.values()) list.sort((a, b) => orderOf(a) - orderOf(b));
    this.#functions = new Map(program.functions.map((each) => [program.functionRegion(each.id), each]));
    this.#arrivals = arrivalsOf(program);
    // (what each chain of calls brings, grouped by the walk's own values)
    const keyOf = (value: Value): string => {
      const key = `v${value.id}`;
      this.#factOf.set(key, value);
      return key;
    };
    // (an argument is as the place it is read from holds it, as any other store is: `#brought`)
    const fact = (place: PlaceId): string | null => {
      const value = this.#calls.seen(place);
      return value === undefined || value.from >= 0
        ? null
        : keyOf(this.#takes.leaf(place, value, false));
    };
    this.#sure = this.#arrivals.reacher<string>(fact, null, MOST_CALLS);
    this.#reaching = this.#arrivals.reacher<string>(
      (place) => {
        const value = this.#calls.seen(place);
        return value === undefined || value === this.#values.nothing ? "" : fact(place);
      },
      {
        relay: (place) => {
          const from = this.#calls.seen(place)?.from ?? -1;
          return from < 0 ? null : this.#values.originOf(from).parameter;
        },
        whole: (place) => {
          const from = this.#calls.seen(place)?.from ?? -1;
          if (from < 0) return null;
          const { parameter, path } = this.#values.originOf(from);
          // (one with a written type holds that, whatever the call brings: `through`)
          const written = writtenOf(program.place(parameter).kind);
          return path.length === 0 && written === null ? parameter : null;
        },
        through: (place, given) => {
          const value = this.#calls.seen(place)!;
          const { parameter } = this.#values.originOf(value.from);
          const own = this.#calls.of(value, (at) => (at === parameter ? this.#factOf.get(given) : undefined));
          return own === this.#values.nothing ? "" : keyOf(own);
        },
      },
      MOST_CALLS,
    );
  }

  public all(): readonly Judged[] {
    this.#reads();
    for (const d of this.#noValues) this.#withoutValue(d);
    const { definitions, program } = this;
    // (what goes once through each definition, each constraint and the nodes)
    program.work.charge("momentSteps", definitions.byKey.size + program.constraints.length);
    for (const d of [...this.definitions.storeDefs, ...this.definitions.transferDefs])
      this.#sound(d, this.#store(d));
    this.#cells();
    this.#joins();
    this.#fallbacks();
    this.#fields();
    return this.#rows;
  }

  // What stands there

  #seen(d: Definition): Value | "none" | undefined {
    const value =
      this.#calls.seen(d.value!) ??
      (d.how === "parameter default" ? this.#found.stood.get(d.value!) : undefined);
    if (value === undefined || d.how !== "elements") return value;
    // (data from outside has elements of which nobody says anything)
    return value.element === null && (value.marks & (UNKNOWN | OUTSIDE)) === 0
      ? "none"
      : this.#calls.elementOf(value);
  }

  #offered(value: Value): Value {
    const own = this.#values.copied(this.#values.stored(value));
    return (own.marks & UNMET) !== 0 ? own : this.#values.timeless(own);
  }

  /** The variable or part that a value is read from; `null` for any other value and for a place with a written type. */
  #readOf(value: PlaceId): ReturnType<typeof pathOf> {
    return pathOf(this.program, value);
  }

  /** What a store brings once the references are followed, without what the place it was read from refused. */
  #brought(value: PlaceId, raw: Value, elements = false): { readonly value: Value; readonly late: boolean } {
    const whole = this.#takes.resolved(raw);
    if (elements) return { value: whole, late: false };
    // (what an operator makes is worked out once, however many of its operators ask)
    const again = this.#calls.after(
      value,
      (leaf, own) =>
        leaf === value && !this.program.hasOf.has(leaf) ? own : this.#takes.leaf(leaf, own),
      this.#made,
    );
    if (again !== undefined && again !== this.#calls.seen(value))
      return { value: this.#takes.resolved(again), late: false };
    const from = this.#readOf(value);
    if (
      from === null ||
      elements ||
      this.program.isHost(from.root) ||
      writtenOf(this.program.place(from.root).kind) !== null
    )
      return { value: whole, late: false };
    const level = this.#takes.at(from.root, from.path);
    const own = level === null ? whole : this.#takes.levels.fitted(whole, level);
    return { value: own, late: own === this.#values.nothing && whole !== own };
  }

  /** A value without what the place it is read from refused. */
  #kept(place: PlaceId, value: Value): Value {
    const own = this.#brought(place, value);
    return own.late ? own.value : value;
  }

  readonly #made = new Map<PlaceId, Value | undefined>();
  /** The parameters on which the stores of a place hang, and what it takes in each call of its function. */
  readonly #neededBy = new Map<string, Set<PlaceId>>();
  readonly #inCalls = new Map<string, Type>();

  #partOf(whole: Value, step: string): Value | null {
    const value = this.#values.opened(whole);
    if (step === "element") return value.element;
    const name = this.#found.names.get(step);
    return name === undefined ? null : find(value.parts, name);
  }

  /** What the variable or part that `value` reads may ever hold. */
  #held(value: PlaceId): number {
    const from = this.#readOf(value);
    if (from === null) return 0;
    let took: Value | null = this.#found.took.get(from.root) ?? null;
    for (const step of from.path) took = took === null ? null : this.#partOf(took, step);
    return took?.kinds ?? 0;
  }

  // What a place takes

  #typeOf(level: Level, trail?: Trail): Type {
    const { levels } = this.#takes;
    return {
      node: { level },
      ...(trail === undefined ? {} : { trail }),
      plan: (path) => levels.planOf(this.#takes.downTo(level, path)),
    };
  }

  #writtenType(place: PlaceId): Type | null {
    const term = writtenOf(this.program.place(place).kind);
    if (term === null) return null;
    let type = this.#written.get(place);
    if (type === undefined) this.#written.set(place, (type = typeValue(this.#values, term)));
    return this.#ofValue(type, (path) => this.writtenPlan(place, path));
  }

  #ofValue(written: Value, plan: Type["plan"]): Type {
    return { node: { written }, plan };
  }

  #down(node: Node, step: string): Node {
    if ("level" in node) return { level: this.#takes.levels.down(node.level, step) };
    const { written } = node;
    if (written === null || (written.marks & UNKNOWN) !== 0) return node;
    const part = this.#partOf(written, step);
    // (what a written type leaves open takes anything: `object` says nothing of its properties)
    return {
      written: part === null && (written.marks & PARTIAL) !== 0 ? this.#values.unknown : part,
    };
  }

  #downTo(node: Node, path: readonly string[]): Node {
    return path.reduce((at, step) => this.#down(at, step), node);
  }

  #room(node: Node): Room {
    if ("level" in node) {
      const { taken } = node.level;
      if (taken.answer === "nothing")
        return { word: this.#takes.levels.hasParts(node.level) ? "parts" : "undecided", kinds: 0 };
      const kind = kindOf(taken) ?? kindOfEach(taken);
      if (kind === null) return { word: "not known", kinds: 0 };
      const kinds = kindBits(kind);
      return {
        word: taken.answer === "decided" ? "known" : "each call",
        kinds: kinds | NULL | ((kinds & WHOLE) !== 0 ? FRACTION : 0),
        whole: kind === "integer",
      };
    }
    const { written } = node;
    if (written === null) return { word: "none", kinds: 0 };
    if ((written.marks & (UNKNOWN | OUTSIDE)) !== 0) return { word: "any", kinds: 0 };
    return { word: "known", kinds: written.kinds, written: true };
  }

  #type(place: PlaceId): Type {
    const written = this.#writtenType(place);
    if (written !== null) return written;
    const level = this.#takes.at(place, [])!;
    const shared = this.#takes.levels.isOpen(level) ? this.#sharedLevel(place) : null;
    return shared === null || shared.level.taken.answer === "not known"
      ? this.#typeOf(level, this.#takes.trailOf(place))
      : this.#typeOf(shared.level, shared);
  }

  /**
   * What one variable for every call takes: its stores in source order, each as often as its function is called. `null`
   * where it is no such variable; not known where a call that is not followed may come first.
   */
  #sharedLevel(place: PlaceId): Trail | null {
    let trail = this.#shared.get(place);
    if (trail === undefined) this.#shared.set(place, (trail = this.#shareOut(place)));
    return trail;
  }
  readonly #shared = new Map<PlaceId, Trail | null>();

  #shareOut(place: PlaceId): Trail | null {
    if (this.program.place(place).kind.kind !== "binding") return null;
    const every = this.#stores.get(place) ?? [];
    const live = every.filter((s) => s.node.mayRun);
    const list = live.length > 0 ? live : every;
    const starts = (s: Definition): boolean => s.how === "initializer" || s.how === "loop variable";
    if (list.some((s) => starts(s) && this.#around(s.node) !== null)) return null;
    const all: { path: readonly string[]; value: Value; site: SourceSite }[] = [];
    let complete = true;
    for (const s of list) {
      const brought = this.#seen(s);
      const body = this.#around(s.node);
      if (brought === undefined || brought === "none") continue;
      const offer = (value: Value): void =>
        void all.push({
          path: s.kind === "add" ? [...s.path, "element"] : s.path,
          value: this.#offered(value),
          site: s.site,
        });
      const needed = this.#needed(s, brought);
      if (needed.size === 0) {
        offer(brought);
        continue;
      }
      const calls = body === null ? null : this.#callsOf(body, needed);
      for (const { facts } of calls?.list ?? []) offer(this.#inCall(s, brought, facts));
      if (calls?.whole !== true) {
        complete = false;
        break;
      }
    }
    const trail = this.#takes.ofStores(all);
    const { levels } = this.#takes;
    // (a call that is not followed may still bring a half)
    if (!complete) {
      if (trail.level.taken.answer === "nothing") return new Trail(levels, levels.unknown);
      trail.level = levels.widened(trail.level);
    }
    return trail;
  }

  // The comparison

  /**
   * What a value is against the level of a place that takes it at `path`. `may`: what the variable it is read from may
   * hold.
   */
  #met(
    value: Value,
    node: Node,
    path: readonly string[] = [],
    { may = 0 }: { readonly may?: number } = {},
  ): Said {
    if (this.#isDecider(value, node)) return DECIDED_IT.said;
    const room = this.#room(node);
    let met = this.#here(value, room);
    if (met === null) {
      met =
        this.#own === null
          ? this.#comparedBelow(value, node)
          : this.#belowOwn(value, node, path);
      const { marks } = value;
      const misses = may & ~room.kinds;
      if ((marks & (UNASKED | UNCHECKED)) !== 0 && misses !== 0) {
        const one = said((marks & UNCHECKED) !== 0 ? "wrong" : "owed", "unasked", misses);
        met = worse({ said: one, unsaid: false }, met);
      }
    }
    this.#unsaid ||= met.unsaid;
    return { ...met.said, path: [...path, ...met.said.path] };
  }

  /** Whether a closed value like this one decided what is taken there: it fits as it is. */
  #isDecider(value: Value, node: Node): boolean {
    if (!("level" in node) || node.level.source === null || !this.#values.closed(value)) return false;
    return node.level.source === this.#values.plain(value);
  }

  /** What the kinds of a value say against a level, or `null` where they fit: then its parts decide. */
  #here({ kinds, marks, bare }: Value, room: Room): Met | null {
    if (room.word === "any") return TAKES_ANY;
    if (room.word === "undecided") return UNDECIDED;
    if (room.word === "each call") {
      const open = UNKNOWN | SUMMED | OUTSIDE | UNMET | EITHER;
      room = { ...room, word: (marks & open) === 0 && (kinds & ~room.kinds) === 0 ? "known" : "not known" };
    }
    const owed = (why: string, misfits = 0): Met => ({ said: said("owed", why, misfits), unsaid });
    const wrong = (why: string): Met => ({ said: said("wrong", why, bad), unsaid });
    const unsaid = room.word === "not known";
    const bad = kinds & ~room.kinds;
    if ((marks & (UNKNOWN | SUMMED)) !== 0) return owed("not known");
    if (room.word === "parts") return null;
    if (room.word !== "known") return owed(UNTAKEN);
    let good = kinds & room.kinds & ~NULL;
    // (a number is what a whole number's place never takes, whatever it holds: V30 §12. Another way may bring a whole one)
    const mixed = (marks & (MIXED | EITHER)) !== 0;
    if ((bad & FRACTION) !== 0 && !mixed) good &= ~WHOLE;
    if ((marks & OUTSIDE) !== 0) return owed("outside", bad);
    if (kinds === 0) return NO_VALUE;
    if (bad !== 0) {
      if ((marks & UNMET) !== 0) return owed("unmet", bad);
      if (good === 0) return wrong((kinds & room.kinds & WHOLE) !== 0 ? NOT_WHOLE : "none fits");
      if (
        (marks & UNSETTLED) !== 0 ||
        ((marks & UNION) !== 0 && room.written !== true && kindsIn(kinds & ~NULL).length > 1)
      )
        return owed("unsettled", bad);
      const never = mixed ? bad & ~FRACTION : bad;
      return (never & bare) !== 0 ? wrong("bare") : owed("several", bad);
    }
    if (room.whole === true && (kinds & FRACTION) !== 0 && (marks & EITHER) !== 0)
      return owed("whole or not", FRACTION);
    return null;
  }

  readonly #comparedWith = { level: new Map<number, Met>(), written: new Map<number, Met>() };

  /** What a value is against a level, by their contents alone: worked out once, however many places take it. */
  // DEPTH: `DEEPEST` times a map's 33: each call compares one level down
  #compared(whole: Value, node: Node): Met {
    if (this.#isDecider(whole, node)) return DECIDED_IT;
    const here = this.#here(whole, this.#room(node));
    if (here !== null) return here;
    if (whole.depth === 1 && (whole.marks & (PARTIAL | OUTSIDE)) === 0) return FITS;
    const value = this.#values.bareOfRefs(whole);
    const known = "level" in node ? this.#comparedWith.level : this.#comparedWith.written;
    const pair = pairOf(value, "level" in node ? node.level : node.written!);
    let made = known.get(pair);
    if (made === undefined) {
      this.program.work.charge("momentSteps");
      made = this.#comparedBelow(value, node);
      known.set(pair, made);
    }
    return made;
  }

  /** The memories for the parts of a value, by what is taken of a part that the place's own have none of. */
  readonly #folds = new Map<string, Map<number, Met>>();

  #fold(key: string, each: Fold<Value, Held, Met>["each"]): Fold<Value, Held, Met> {
    let known = this.#folds.get(key);
    if (known === undefined) this.#folds.set(key, (known = new Map()));
    return { none: FITS, join: worse, known, each };
  }

  // DEPTH: `DEEPEST` times a map's 33: each call compares one level down
  #comparedBelow(value: Value, node: Node): Met {
    const { kinds, element, cells, parts, length } = value;
    let all = this.#unsaidParts(value, node);
    if ((kinds & COLLECTIONS) !== 0 && element !== null) {
      const down = this.#down(node, "element");
      const key = "level" in down ? `cells ${down.level.id}` : `written cells ${down.written?.id ?? 0}`;
      all = worse(
        all,
        length > 0 && cells !== null
          ? folded<Value, Held, Met>(cells, null, this.#fold(key, (cell) => from("element", this.#compared(cell, down))))
          : from("element", this.#compared(element, down)),
      );
    }
    if (((kinds & OBJECT) === 0 && (value.marks & OUTSIDE) === 0) || parts === null) return all;
    const stepOf = (key: number): string => this.#values.nameOf(key);
    const each =
      (own: (step: string) => Node): Fold<Value, Held, Met>["each"] =>
      (part, _, key) => {
        const step = stepOf(key);
        return from(step, this.#compared(part, own(step)));
      };
    // (two owners whose parts are the same up to here take the same of them)
    const [key, theirs]: [string, Parameters<typeof folded<Value, Held, Met>>[1]] =
      "level" in node
        ? [`parts ${JSON.stringify(node.level.rest)}`, node.level.below]
        : [
            `written parts ${(node.written?.marks ?? 0) & (PARTIAL | UNKNOWN)} ${node.written === null}`,
            node.written?.parts ?? null,
          ];
    return worse(all, folded(parts, theirs, this.#fold(key, each((step) => this.#down(node, step)))));
  }

  /** What a check of a value that comes to `path` has to ask of it, for whatever the comparison held it to. */
  #asked({ node, plan }: Type, path: readonly string[]): Asked {
    const at = this.#downTo(node, path);
    return {
      check: plan(path),
      parts: "level" in at ? this.#takes.levels.partsOf(at.level) : [],
      needs: this.#needsOf(at),
    };
  }

  /** All that a place requires, level by level, read off what the verdict compares with and not off a check of it. */
  // DEPTH: the levels of what a place takes
  #needsOf(node: Node): readonly Need[] {
    const key = "level" in node ? `l${node.level.id}` : `w${node.written?.id ?? 0}`;
    let made = this.#needs.get(key);
    if (made !== undefined) return made;
    let kinds: readonly ValueKind[] = [];
    let steps: readonly string[] = [];
    if ("level" in node) {
      const { taken, nullable } = node.level;
      const own = kindOf(taken);
      if (own !== null) kinds = nullable ? [own, "null"] : [own];
      steps = this.#takes.levels.stepsBelow(node.level);
    } else if (this.#room(node).word === "known") {
      const { trees } = this.#values;
      const { element, parts } = node.written!;
      kinds = kindsIn(node.written!.kinds);
      steps = [...trees.entries(parts)].map(([name]) => this.#values.nameOf(name));
      if (element !== null) steps = ["element", ...steps];
    }
    made = kinds.length === 0 ? [] : [{ path: [], kinds }];
    for (const step of steps) {
      const below = this.#needsOf(this.#down(node, step));
      this.program.work.charge("momentSteps", below.length + 1);
      made = [...made, ...below.map((each) => ({ ...each, path: [step, ...each.path] }))];
    }
    this.#needs.set(key, made);
    return made;
  }
  readonly #needs = new Map<string, readonly Need[]>();

  /** The parts that a place has a type for and of which nobody knows what the value has there. */
  #unsaidParts({ kinds, marks, element, parts }: Value, node: Node): Met {
    if ((marks & (PARTIAL | OUTSIDE)) === 0) return FITS;
    const { trees } = this.#values;
    const has = (step: string): boolean => {
      if (step === "element") return (kinds & COLLECTIONS) !== 0 || element !== null;
      const name = this.#found.names.get(step);
      return name !== undefined && find(parts, name) !== null;
    };
    const steps =
      "level" in node
        ? this.#takes.levels.stepsSaid(node.level)
        : [...trees.entries(node.written?.parts ?? null)].flatMap(([name, { marks }]) =>
            (marks & (UNKNOWN | OUTSIDE)) === 0 ? [this.#values.nameOf(name)] : [],
          );
    this.program.work.charge("momentSteps", steps.length + 1);
    // (an object whose own properties are open may still lack them, and a collection has none)
    const missing = steps.find(
      (step) => !has(step) && ((marks & OUTSIDE) !== 0 || step !== "element"),
    );
    return missing === undefined
      ? FITS
      : { said: said("owed", "nobody knows this part of it", 0, [missing]), unsaid: false };
  }

  /** As `#comparedBelow`, where the literal being stored may itself have decided what its cells are held to. */
  // DEPTH: `DEEPEST`: each call compares one level down
  #belowOwn(value: Value, node: Node, path: readonly string[]): Met {
    const all = this.#comparedBelow(value, node);
    if (all.said.word === "proved") return all;
    this.program.work.charge("momentSteps");
    const each = (part: Value, step: string): Met => {
      const own = this.#down(node, step);
      const at = [...path, step];
      const met = this.#compared(part, own);
      if (met.said.word === "proved") return met;
      const room = this.#room(own);
      const told = (part.marks & (UNKNOWN | SUMMED)) === 0 && room.word === "known";
      const misses = (part.kinds & ~room.kinds) !== 0 || (part.marks & OUTSIDE) !== 0;
      if (told && misses && this.#ownFrom(at)) return AMONG_CELLS;
      return from(step, this.#here(part, room) ?? this.#belowOwn(part, own, at));
    };
    const { trees } = this.#values;
    const { kinds, element, cells, parts, length } = value;
    const held =
      (kinds & COLLECTIONS) === 0 || element === null
        ? []
        : length > 0 && cells !== null
          ? [...trees.entries(cells)].map(([, cell]) => cell)
          : [element];
    const named = (kinds & OBJECT) === 0 ? [] : [...trees.entries(parts)];
    return [
      ...held.map((cell) => each(cell, "element")),
      ...named.map(([id, part]) => each(part, this.#values.nameOf(id))),
    ].reduce(worse, this.#unsaidParts(value, node));
  }

  // Call by call

  #factsOf(facts: ReadonlyMap<PlaceId, string>): Given {
    return (parameter) => {
      const key = facts.get(parameter);
      return key === undefined ? undefined : this.#factOf.get(key);
    };
  }

  /** The parameters on which what a store brings hangs. */
  #needed(d: Definition, value: Value | "none" | undefined, into = new Set<PlaceId>()): Set<PlaceId> {
    if (value === undefined || value === "none") return into;
    return d.how === "elements" ? this.#calls.copied(value, into) : this.#calls.hangsOn(d.value!, into);
  }

  /** What a store brings in one call; `own` is what its place takes in that call, for an operation that reads it. */
  #inCall(
    d: Definition,
    value: Value,
    facts: ReadonlyMap<PlaceId, string>,
    own: () => Level | undefined = () => undefined,
  ): Value {
    const given = this.#factsOf(facts);
    if (d.how === "elements") return this.#calls.of(value, given);
    const made = this.#calls.after(d.value!, (leaf, raw) => {
      const here = this.#calls.of(raw, given);
      if (leaf === d.value) return here;
      const source = sourceOf(this.program, leaf);
      const level = source?.root === d.place ? own() : undefined;
      return level === undefined
        ? this.#takes.leaf(leaf, here)
        : this.#takes.resolved(
            this.#takes.levels.fitted(here, this.#takes.downTo(level, source!.path)),
          );
    });
    return made ?? value;
  }

  #bodyOf(node: FlowNode): FunctionSignature | null {
    const { flow } = this.program;
    return this.#functions.get(node.region < 0 ? null : flow.callableOf(node.region)) ?? null;
  }

  /** The function in which a node stands, also in a block of it. */
  #around(node: FlowNode): FunctionSignature | null {
    const { flow } = this.program;
    for (let at: number | null = node.region; at !== null && at >= 0; at = flow.regions[at]!.parent) {
      const fn = this.#functions.get(flow.regions[at]);
      if (fn !== undefined) return fn;
    }
    return null;
  }

  /**
   * The calls of `fn` by what they bring, in the source's order of the first outermost call of each, and whether they are
   * all: each that may run, or with `sure` each that surely does. Calls that bring the same get the same answer.
   */
  #callsOf(fn: FunctionSignature, needed: ReadonlySet<PlaceId>, sure = false) {
    const reaching = sure ? this.#sure : this.#reaching;
    const found = reaching(fn.id, [...needed].sort((a, b) => a - b));
    let known = this.#grouped.get(found);
    if (known === undefined) {
      const list = [...found.arrived].sort((a, b) => bySource(a.first.call.site, b.first.call.site));
      this.#grouped.set(found, (known = { list, whole: found.incomplete.size === 0 }));
    }
    return known;
  }
  readonly #grouped = new Map<
    object,
    { readonly list: readonly Arrived<string>[]; readonly whole: boolean }
  >();

  /** The functions that may end the script, or go to another file for good, in their own body or in one they call. */
  #mayEnd(id: number): boolean {
    return (this.#ending ??= this.#findEnding()).has(id);
  }
  #ending: ReadonlySet<number> | undefined;

  #findEnding(): ReadonlySet<number> {
    const { program } = this;
    program.work.charge("momentSteps", program.flow.nodes.length + program.callSites.size);
    const ending = new Set<number>();
    for (const { id } of program.functions)
      if (program.functionRegion(id) === undefined) ending.add(id);
    for (const node of program.flow.nodes) {
      if (!/^(exit|goto)/.test(node.statement?.kind ?? "")) continue;
      const fn = this.#bodyOf(node);
      if (fn !== null) ending.add(fn.id);
    }
    const callers = new Map<number, number[]>();
    for (const { node, call } of program.callSites.values()) {
      const fn = node === null ? null : this.#bodyOf(node);
      if (fn === null) continue;
      const own = callers.get(call.fn);
      if (own === undefined) callers.set(call.fn, [fn.id]);
      else own.push(fn.id);
    }
    // (a set gives what is added while it is gone through)
    for (const id of ending) for (const caller of callers.get(id) ?? []) ending.add(caller);
    return ending;
  }

  readonly #leaves = new Map<number, boolean>();
  /** Whether a default of the function or of one that calls it may end the script before the body begins (V30 §11). */
  #mayLeave(id: number): boolean {
    let known = this.#leaves.get(id);
    if (known !== undefined) return known;
    this.#leaves.set(id, false);
    const { program } = this;
    const own = program.functionOf(id).parameters.some((parameter) => {
      const given = program.parameterDefaults.get(parameter);
      const site = given === undefined ? undefined : program.callSites.get(given);
      return site !== undefined && this.#mayEnd(site.call.fn);
    });
    known =
      own ||
      this.#arrivals.callsOf(id).some(({ caller }) => caller !== null && this.#mayLeave(caller));
    this.#leaves.set(id, known);
    return known;
  }

  /**
   * The verdict call by call; `null` where no call decides what the place takes or what comes. `takes` makes of the type
   * of the place what is taken there, for a value that only stands in for one from it.
   */
  #apart(d: Definition, takes: (type: Type) => Type = (type) => type): Calls | null {
    const { program } = this;
    const fn = this.#around(d.node);
    const value = this.#seen(d);
    if (
      fn === null ||
      value === undefined ||
      value === "none" ||
      d.how === "argument" ||
      d.how === "parameter default"
    )
      return null;
    const { kind } = program.place(d.place);
    // (a result is judged by the call only where all calls together do not say what it takes)
    if (kind.kind === "result") {
      const level = this.#takes.at(d.place, []);
      if (level !== null && !this.#takes.levels.isOpen(level)) return null;
    }
    const type = this.#writtenType(d.place);
    const parameter = kind.kind === "parameter";
    const parameters = kind.kind === "result" && type === null ? fn.parameters : [];
    const tested = this.#calls.testedBefore(d.node, parameters);
    const pathOf = (s: Definition): readonly string[] =>
      s.kind === "add" ? [...s.path, "element"] : s.path;
    const offer = (s: Definition, brought: Value) => ({
      path: pathOf(s),
      value: this.#offered(brought),
      site: s.site,
    });
    const own = this.#needed(d, value);
    const { list, within, startsIn } = this.#storesFrom(d);
    // (a variable that other code stores into too, and that no call begins for itself)
    if (type === null && !parameter && (within.get(fn) ?? 0) < list.length && !startsIn.has(fn)) {
      // One variable for every call: the stores in source order, each as often as it is called.
      if (own.size === 0) return null;
      const trail = this.#sharedLevel(d.place);
      if (trail === null || trail.level.taken.answer === "not known")
        return {
          said: said("owed", "not every call"),
          ...NOTHING,
          lacks: SAME,
          bad: [],
          chosen: null,
          nullable: false,
        };
      const shared = takes(this.#typeOf(trail.level, trail));
      return this.#each(d, value, fn, () => shared, own, pathOf(d), true, false);
    }
    const needed = new Set(own);
    if (type === null) {
      if (parameter) needed.add(d.place);
      const key = `${d.place} ${d.node.mayRun}`;
      let theirs = this.#neededBy.get(key);
      if (theirs === undefined) {
        this.#neededBy.set(key, (theirs = new Set()));
        for (const s of list) this.#needed(s, this.#seen(s), theirs);
      }
      for (const each of theirs) needed.add(each);
    }
    if (needed.size === 0) return null;
    return this.#each(
      d,
      value,
      fn,
      (facts) => {
        if (type !== null) return type;
        // (each store of the place asks the same calls what it takes in them)
        const key = `${d.place} ${d.node.mayRun} ${tested} ${[...facts].join(" ")}`;
        const known = this.#inCalls.get(key);
        if (known !== undefined) return takes(known);
        const given = parameter ? this.#factOf.get(facts.get(d.place)!) : undefined;
        const row = this.#takes.inRow();
        if (given !== undefined) row.add({ path: [], value: this.#offered(given), site: d.site });
        for (const s of list) {
          const brought = this.#seen(s);
          if (brought === undefined || brought === "none" || this.#around(s.node) !== fn) continue;
          if (parameters.length > 0 && !this.#calls.meet(s.node, d.node, parameters)) continue;
          row.add(offer(s, this.#inCall(s, brought, facts, () => row.trail().level)));
        }
        const made = this.#typeOf(row.trail().level);
        this.#inCalls.set(key, made);
        return takes(made);
      },
      needed,
      pathOf(d),
      false,
      type !== null,
    );
  }

  /** The stores that decide with `d` what its place takes: those that may run, or all where nothing runs `d`. */
  #storesFrom({ place, node }: Definition): StoresFrom {
    const key = `${place} ${node.mayRun}`;
    let known = this.#storesOf.get(key);
    if (known === undefined) {
      const every = this.#stores.get(place) ?? [];
      this.program.work.charge("momentSteps", every.length + 1);
      const list = every.filter(
        (s) => s.how !== "parameter default" && (s.node.mayRun || !node.mayRun),
      );
      const within = new Map<FunctionSignature | null, number>();
      const startsIn = new Set<FunctionSignature | null>();
      for (const { how, node: at } of list) {
        const fn = this.#around(at);
        within.set(fn, (within.get(fn) ?? 0) + 1);
        if (how === "initializer" || how === "loop variable") startsIn.add(fn);
      }
      this.#storesOf.set(key, (known = { list, within, startsIn }));
    }
    return known;
  }
  readonly #storesOf = new Map<string, StoresFrom>();

  #each(
    d: Definition,
    value: Value,
    fn: FunctionSignature,
    typeOf: (facts: ReadonlyMap<PlaceId, string>) => Type,
    needed: ReadonlySet<PlaceId>,
    path: readonly string[],
    shared: boolean,
    typed: boolean,
  ): Calls | null {
    const { list, whole } = this.#callsOf(fn, needed);
    const at = d.node.statement ?? d.node.enclosing?.statement;
    const sure =
      at !== undefined &&
      this.#arrivals.certainIn(fn.id, at) &&
      !(shared && this.#mayLeave(fn.id));
    let all = said("proved", "each call");
    const bad: SourceSite[] = [];
    const asks = new Map<string, Asked>();
    this.#unsaid = false;
    const judge = (facts: ReadonlyMap<PlaceId, string>, type: Type): Said =>
      this.#lacksType(type.node, path) ||
      !this.#calls.reaches(d.node, [...facts.keys()], this.#factsOf(facts))
        ? said("proved", "no type around it")
        : this.#met(
            this.#takes.resolved(
              this.#inCall(d, value, facts, () =>
                "level" in type.node ? type.node.level : undefined,
              ),
            ),
            this.#downTo(type.node, path),
            path,
          );
    for (const { facts } of list) all = worst(all, judge(facts, typeOf(facts)));
    // (a check is made only where one is owed: a type may be as large as the program)
    for (const { facts } of all.word === "proved" ? [] : list) {
      const ask = this.#asked(typeOf(facts), path);
      asks.set(this.#keyOf(ask), ask);
    }
    if (all.word === "wrong") {
      if (sure && !typed)
        for (const { facts, calls } of this.#callsOf(fn, needed, true).list)
          if (judge(facts, typeOf(facts)).word === "wrong")
            bad.push(...calls().map(({ call }) => call.site));
      bad.sort(bySource);
      if (bad.length === 0) all = { ...all, word: "owed" };
    }
    if (all.word === "proved" && (!whole || list.length === 0)) return null;
    const [one = NOTHING] = asks.values();
    const lacks =
      (whole || shared || typed) && asks.size === 1 && !asksNothing(one) && !this.#unsaid
        ? null
        : this.#unsaid
          ? UNSAID
          : SAME;
    const chosen = lacks === SAME && whole ? chosenOf([...asks.values()]) : null;
    return {
      said: all,
      ...(lacks === null ? one : NOTHING),
      lacks,
      bad,
      chosen: chosen?.kinds ?? null,
      nullable: chosen?.nullable ?? false,
    };
  }

  readonly #askKeys = new Map<TypePlan | readonly PartType[] | null, string>();
  /** The text of a check, by which two are the same. */
  #keyOf({ check, parts }: Asked): string {
    const [own, theirs] = [check, parts].map((each) => {
      let key = this.#askKeys.get(each);
      if (key === undefined) this.#askKeys.set(each, (key = JSON.stringify(each)));
      return key;
    });
    return `${own} ${theirs}`;
  }

  // The places

  #put(
    row: Omit<
      Judged,
      | "runs"
      | "word"
      | "why"
      | "misfits"
      | "path"
      | "at"
      | "chosen"
      | "first"
      | "calls"
      | "parts"
      | "needs"
      | "brings"
      | "isProved"
    > &
      Partial<Pick<Judged, "at" | "chosen" | "first" | "calls" | "parts" | "needs" | "brings">>,
    one: Said,
  ): Word {
    if (one.word === "proved") {
      if (one.why === "") throw new Error(`A store at ${row.site.file}:${row.site.start} is proved by nothing.`);
      return "proved";
    }
    const { word, why, misfits, path } = one;
    this.#rows.push({
      chosen: null,
      first: null,
      calls: [],
      parts: [],
      needs: [],
      at: [],
      brings: null,
      isProved: false,
      ...row,
      word,
      why,
      misfits,
      path,
      runs: row.node?.mayRun !== false,
    });
    return word;
  }

  /** The end of a proved value, with what a check of it would ask. */
  #proved(
    row: Pick<Judged, "how" | "site" | "node" | "place" | "value"> & Partial<Pick<Judged, "at">>,
    ask: () => Asked | null,
  ): "proved" {
    const asked = CHECKS_PROVED && row.node?.mayRun !== false ? ask() : null;
    if (asked !== null && !asksNothing(asked)) {
      this.#put({ ...row, ...asked, lacks: null }, said("owed", "proved"));
      this.#rows.push({ ...this.#rows.pop()!, isProved: true });
    }
    return "proved";
  }

  /** Stops the run where a store that may run ends without a word though it brings something (`End`). */
  #sound(d: Definition, end: End): void {
    if (!d.node.mayRun || (end !== "no value" && end !== "no value comes")) return;
    const value = d.value === undefined ? undefined : this.#calls.seen(d.value);
    if (d.value === undefined || (d.kind !== "whole" && d.kind !== "add")) return;
    if (
      value === undefined ||
      (value.marks & (UNKNOWN | OUTSIDE)) !== 0 ||
      (d.how === "elements" ? value.element !== null : value !== this.#values.nothing)
    )
      throw new Error(`A store at ${d.site.file}:${d.site.start} ended without a verdict: ${end}.`);
  }

  #store(d: Definition & { readonly cellOf?: Definition }): End {
    const { program } = this;
    if (d.value === undefined || (d.kind !== "whole" && d.kind !== "add")) return "no value";
    if (program.isHost(d.place)) return "the host's";
    const { kind } = program.place(d.place);
    if (kind.kind === "speakerProperty") return "a field";
    const handle = this.handleOf(d.node);
    if (handle === "own") return "a handle's own";
    const typed = writtenOf(kind) !== null;
    if (!typed && (d.how === "argument" || d.how === "parameter default")) return "each call's";
    const site = program.place(d.value).site ?? d.site;
    const at = d.kind === "add" ? [...d.path, "element"] : d.path;
    const whole = d.cellOf ?? d;
    const row = { how: d.how, site, node: d.node, place: d.place, value: d.value, at, brings: whole };
    const raw = this.#seen(d) ?? this.#standsApart(d);
    if (raw === "none") return "no value comes";
    if (raw === undefined) {
      if (!d.node.mayRun) return "no value comes";
      return this.#owedUnseen(d, row);
    }
    if (handle !== null) {
      const type = this.#ofValue(this.#values.of(kindBits(handle)), () => ({ kind: handle }) as TypePlan);
      this.#unsaid = false;
      const one = this.#met(this.#brought(d.value, raw).value, type.node, [], {
        may: this.#held(d.value),
      });
      return this.#put({ ...row, check: type.plan([]), lacks: null }, one);
    }
    const { value, late } = this.#brought(d.value, raw, d.how === "elements");
    const returned = kind.kind === "result" && !typed;
    const type = returned ? this.#returnedBeside(d, kind.fn) : this.#type(d.place);
    const path = d.kind === "add" ? [...d.path, "element"] : d.path;
    if (this.#lacksType(type.node, path)) return "no type around it";
    this.#unsaid = false;
    // (the cells of a literal that alone decides the place are held to each other: `#cells`)
    this.#own =
      !typed && program.hasOf.has(d.value) && type.trail !== undefined
        ? { literal: d.value, from: path.length, trail: type.trail, site: d.site }
        : null;
    let one = late
      ? REFUSED.said
      : this.#met(value, this.#downTo(type.node, path), path, { may: this.#held(d.value) });
    this.#own = null;
    // (the place it was read from refused or checked away all of it, which was told there)
    if (late) return "refused before";
    if (!typed && one.word !== "proved") {
      // (where nothing before it decided, the place takes what this store brings)
      const { list } = this.#storesFrom(d);
      const room = this.#room(this.#downTo(type.node, one.path));
      if (
        kind.kind !== "parameter" &&
        room.word === "not known" &&
        (list[0] === d || (list.length < 2 && !list.includes(d))) &&
        ((value.marks & OUTSIDE) === 0 || this.#stores.get(d.place)?.length === 1)
      )
        return "decides";
      if (type.trail?.decides(one.path, d.site) === true)
        one = { ...one, word: one.word === "wrong" ? "owed" : one.word, why: `own ${one.why}` };
    }
    const unsaid = this.#unsaid;
    const calls = this.#apart(d);
    if (one.word === "proved" && (calls === null || calls.said.word === "proved"))
      return this.#proved(row, () =>
        !unsaid ? this.#asked(type, path) : calls?.lacks === null ? calls : null,
      );
    // (a cell that does not fit stops the script before the next is worked out: V30 §5)
    const misfit = one.word === "proved" ? calls!.said : one;
    if (misfit.path.length > path.length && !returned && program.hasOf.has(d.value)) {
      const ends = this.#cellsOf(d, path, whole).map((cell) => this.#store(cell));
      if (ends.includes("wrong")) return "wrong";
      if (ends.includes("owed")) return "owed";
    }
    let ask = this.#asked(type, path);
    let lacks = unsaid
      ? UNSAID
      : asksNothing(ask)
        ? "nothing decides the type of the place"
        : null;
    let chosen: Judged["chosen"] = null;
    let first: Judged["first"] = null;
    const inBlock =
      d.node.region >= 0 && program.flow.regions[d.node.region]?.kind === "handler";
    let wrongCalls: readonly SourceSite[] = [];
    if (calls !== null) {
      const theirs = calls.said;
      // (as on two ways: one call brings a whole number, another a number)
      const half = theirs.word === "wrong" && theirs.why === NOT_WHOLE && one.word !== "wrong";
      // (a block starts without the checks made around it, which what a call brings does not show)
      const unasked =
        inBlock &&
        (value.marks & (UNASKED | UNCHECKED)) !== 0 &&
        ((this.#held(d.value) & NULL) !== 0 || lacks === null);
      const takes =
        one.word === "wrong" ? theirs.word === "proved" && !inBlock : !unasked || theirs.word === "wrong";
      if (takes) {
        if (theirs.word === "wrong" && !half) wrongCalls = calls.bad;
        one = { ...theirs, word: half ? "owed" : theirs.word, why: `per call ${theirs.why}` };
        ({ lacks, chosen } = calls);
        ask = calls;
        if (chosen !== null) {
          first = this.#allOf(d);
          if (first === null && (calls.nullable || !this.#holdsItsOwn(d))) chosen = null;
        }
      } else if (lacks !== null && calls.lacks === null) {
        ({ lacks } = calls);
        ask = calls;
      }
    }
    // (a call gives one result: with no type for all calls there is none it can miss, and who reads it is not sure of it)
    if (kind.kind === "result" && lacks !== null && one.word === "owed") return "no one result";
    // (and a `return` of an unknown type leaves that call's result unknown: V30 §17)
    if (kind.kind === "result" && !typed && one.word === "owed" && /(outside|not known)$/.test(one.why))
      return "no one result";
    if (returned && one.word === "wrong" && !this.mustAgree(kind.fn))
      return this.#put({ ...row, check: null, lacks: CHOSEN }, { ...one, word: "owed" });
    const { check, parts, needs } = lacks === null ? ask : NOTHING;
    const decides = wrongCalls.length > 0 && type.trail?.decides(one.path, d.site) === true;
    return this.#put(
      {
        ...row,
        check,
        parts,
        needs,
        lacks,
        chosen,
        first,
        calls: wrongCalls,
        brings: decides ? null : whole,
      },
      one,
    );
  }

  /** The cells of a literal that is stored, each as a store of its own at its part of the place. */
  #cellsOf(
    d: Definition,
    path: readonly string[],
    whole: Definition,
  ): readonly (Definition & { readonly cellOf: Definition })[] {
    const type = this.program.hasOf.get(d.value!)?.[0]?.type;
    if (type === undefined) return [];
    // (the elements of a list that is added whole stand at the path itself)
    const down = d.how === "elements" ? [] : ["element"];
    const parts =
      type.kind === "object"
        ? (type.properties ?? []).map(({ name, type }) => ({ step: [propertyStep(name)], type }))
        : "element" in type
          ? [{ step: down, type: type.element }]
          : [];
    return parts.flatMap(({ step, type }) =>
      type?.kind !== "ref"
        ? []
        : (this.definitions.cellDefs.get(type.place) ?? []).flatMap((cell) =>
            cell.value === undefined
              ? []
              : [
                  {
                    ...cell,
                    kind: "whole",
                    how: "literal cell",
                    place: d.place,
                    path: [...path, ...step],
                    site: whole.site,
                    cellOf: whole,
                  } as Definition & { readonly cellOf: Definition },
                ],
          ),
    );
  }

  /** A way out of a function that gives no value gives `null`, which a written result may not take (V30 §17). */
  #withoutValue(d: Definition): void {
    const { flow, work } = this.program;
    if (this.#writtenType(d.place) === null) return;
    const bare = transferOf(d.site)?.kind === "bare";
    const comes = flow.predecessors(d.node).some((from) => {
      work.charge("momentSteps");
      const isReturn = from.statement?.kind === "returnStatement";
      return (
        isReturn === bare &&
        (!bare || from.span?.start.offset === d.site.start) &&
        !flow.isDeadEdge(from, d.node) &&
        (!d.node.mayRun || this.#found.came(from))
      );
    });
    // (behind a test that holds for every value there comes none)
    if (!comes || (d.node.mayRun && !this.#found.passes(d.node))) return;
    const { how, site, node, place } = d;
    this.#put(
      { how, site, node, place, value: null, check: null, lacks: null },
      this.#met(this.#values.of(NULL), this.#type(place).node),
    );
  }

  /** The ways out of functions that give no value. */
  readonly #noValues: Definition[] = [];

  /**
   * What a store brings to which the walk found no way, though it may run, as in a block behind an `exit`: what the script
   * itself writes there is that on any way, so a place of a known type can judge it. Else `undefined`.
   */
  #standsApart(d: Definition): Value | undefined {
    const value = this.#found.stood.get(d.value!);
    if (value === undefined || value === this.#values.nothing) return undefined;
    if (!d.node.mayRun || d.how === "elements" || !this.#values.closed(value)) return undefined;
    const path = d.kind === "add" ? [...d.path, "element"] : d.path;
    return this.#room(this.#downTo(this.#type(d.place).node, path)).word === "known" ? value : undefined;
  }

  /** What a `return` is held to: the returns to which one call may come beside it (V30 §17). */
  #returnedBeside(d: Definition, fn: FunctionId): Type {
    const { list } = this.#storesFrom(d);
    const { parameters } = this.program.functionOf(fn);
    const key = `${d.place} ${d.node.mayRun} ${this.#calls.testedBefore(d.node, parameters)}`;
    let made = this.#beside.get(key);
    if (made === undefined) {
      const theirs =
        this.#beside.size > MOST_RETURNS
          ? list
          : list.filter((s) => this.#calls.meet(s.node, d.node, parameters));
      if (theirs.length === list.length) made = this.#type(d.place);
      else {
        const trail = this.#takes.ofStores(
          theirs.flatMap((s) => {
            const value = this.#seen(s);
            return value === undefined || value === "none"
              ? []
              : [{ path: s.path, value: this.#offered(value), site: s.site }];
          }),
        );
        made = this.#typeOf(trail.level, trail);
      }
      this.#beside.set(key, made);
    }
    return made;
  }
  readonly #beside = new Map<string, Type>();

  /** Whether no store decides what stands around the part at `path`. */
  #lacksType(node: Node, path: readonly string[]): boolean {
    return path.length > 0 && this.#room(this.#downTo(node, path)).word === "undecided";
  }

  /** The literal being stored, where it decides what its place takes. */
  #own: {
    readonly literal: PlaceId;
    readonly from: number;
    readonly trail: Trail;
    readonly site: SourceSite;
  } | null = null;

  /** Whether a path in a literal goes through one of several cells, which are held to each other there (`#cells`). */
  // DEPTH: the literals of one expression, one within the other
  #amongCells(literal: PlaceId, path: readonly string[]): boolean {
    const [step, ...rest] = path;
    const type = this.program.hasOf.get(literal)?.[0]?.type;
    if (step === undefined || type === undefined) return false;
    const cell =
      type.kind === "object"
        ? type.properties?.find(({ name }) => propertyStep(name) === step)?.type
        : "element" in type && step === "element"
          ? type.element
          : undefined;
    if (cell?.kind !== "ref") return false;
    const defs = this.definitions.cellDefs.get(cell.place) ?? [];
    if (step === "element" && defs.length > 1) return true;
    const [only] = defs;
    return defs.length === 1 && only!.value !== undefined && this.#amongCells(only!.value, rest);
  }

  /** Whether the stored literal itself decided all that its place takes at a path and below, by cells held to each other. */
  #ownFrom(path: readonly string[]): boolean {
    if (this.#own === null) return false;
    const { literal, from, trail, site } = this.#own;
    return this.#amongCells(literal, path.slice(from)) && trail.decidesAll(path, site);
  }

  /** The values of all stores of a variable that each call has of its own, each a whole one; else `null`. */
  #allOf(d: Definition): Judged["first"] {
    const { program } = this;
    const fn = this.#around(d.node);
    if (fn === null) return null;
    const key = `${d.place} ${fn.id}`;
    const known = this.#wholeOf.get(key);
    if (known !== undefined) return known;
    this.#wholeOf.set(key, null);
    const sites: SourceSite[] = [];
    for (const s of this.#stores.get(d.place) ?? []) {
      program.work.charge("momentSteps");
      if (s.how === "argument" || s.how === "parameter default") continue;
      if (s.kind !== "whole" || s.path.length > 0 || s.value === undefined || this.#around(s.node) !== fn)
        return null;
      sites.push(program.place(s.value).site ?? s.site);
    }
    const made = { fn: fn.id, stores: sites };
    this.#wholeOf.set(key, made);
    return made;
  }
  readonly #wholeOf = new Map<string, Judged["first"]>();

  /** A store that may run, and of which the walk does not say what it brings. */
  #owedUnseen(d: Definition, row: Pick<Judged, "how" | "site" | "node" | "place" | "value">): End {
    const type = this.#type(d.place);
    const path = d.kind === "add" ? [...d.path, "element"] : d.path;
    const room = this.#room(this.#downTo(type.node, path));
    if (room.word === "any" || room.word === "undecided") return "decides";
    const ask = this.#asked(type, path);
    // (what stands behind code that always ends the script is checked where that can be, and stops no compile)
    if (asksNothing(ask) && !this.#found.came(d.node)) return "never";
    return this.#put(
      { ...row, ...ask, lacks: asksNothing(ask) ? UNSAID : null },
      said("owed", "no way", 0, path),
    );
  }

  /** Whether a value lands in a place whose written type says what it is, through the literals around it. */
  #lands(value: PlaceId): boolean {
    const type = this.#landing(value);
    return type !== null && this.#room(type.node).word !== "any";
  }

  /**
   * The part of a written type in which a value lands directly: by a store, an argument, a `return` or an `add`, through
   * the literals and defaults around it (ADR 0021 rule 7.3); `null` where it lands in none. With `any`, what a place
   * without a written type takes there counts too.
   */
  // DEPTH: `DEEP`: each call goes to the literal around
  #landing(value: PlaceId, path: readonly string[] = [], depth = 0, any = false): Type | null {
    if (depth >= DEEP) return null;
    const into = this.#standsFor(value);
    const through = into === undefined ? null : this.#landing(into, path, depth + 1, any);
    if (through !== null) return through;
    for (const { place, kind: does, how, path: own } of this.definitions.byValue.get(value) ?? []) {
      const { kind } = this.program.place(place);
      // (a list of which each element is added lands in the list itself)
      const each = how === "elements" ? [] : ["element"];
      if (kind.kind === "cell" || kind.kind === "property") {
        const step = kind.kind === "cell" ? each : [propertyStep(kind.name)];
        const around = this.#landing(kind.owner, [...step, ...path], depth + 1, any);
        if (around !== null) return around;
      } else {
        const level = any ? this.#takes.at(place, []) : null;
        const type = this.#writtenType(place) ?? (level === null ? null : this.#typeOf(level));
        if (type !== null)
          return [...own, ...(does === "add" ? each : []), ...path].reduce<Type>(
            (at, step) => this.#partType(at, step),
            type,
          );
      }
    }
    return null;
  }

  /** Whether a place takes every value of a type, `null` apart; one that nothing decides is of any. */
  #holds(place: Type, { node }: Type): boolean {
    if (this.#room(node).word === "undecided") return this.#room(place.node).word === "known";
    const value = "level" in node ? this.#takes.levels.valueOf(node.level) : node.written;
    return (
      value !== null &&
      this.#met(this.#values.with(value, { kinds: value.kinds & ~NULL }), place.node).word === "proved"
    );
  }

  /** The result that a default or the right side of an `otherwise` gives. */
  #standsFor(value: PlaceId): PlaceId | undefined {
    if (this.#results === undefined) {
      this.#results = new Map();
      for (const c of this.program.constraints) {
        if (c.kind === "fallback") this.#results.set(c.right, c.result);
        else if ((c.kind === "get" || c.kind === "load") && c.fallback !== null)
          this.#results.set(c.fallback, c.result);
        else if (c.kind === "operation") {
          const given = defaultOf(c);
          if (given !== undefined) this.#results.set(given, c.result);
        }
      }
    }
    return this.#results.get(value);
  }
  #results: Map<PlaceId, PlaceId> | undefined;

  /** Whether what stands in a variable before `d` is surely a value of a kind of the script's own, so that it can choose. */
  #holdsItsOwn(d: Definition): boolean {
    const fn = this.#around(d.node);
    const own = (value: Value | "none" | undefined): boolean =>
      value !== undefined &&
      value !== "none" &&
      (value.kinds & NULL) === 0 &&
      (value.marks & (OUTSIDE | UNKNOWN | SUMMED | UNMET)) === 0;
    if (this.program.place(d.place).kind.kind === "parameter")
      if (fn === null || this.#callsOf(fn, new Set([d.place])).list.some(({ facts }) => !own(this.#factOf.get(facts.get(d.place)!))))
        return false;
    let others = this.#notOwn.get(d.place);
    if (others === undefined) {
      const every = this.#stores.get(d.place) ?? [];
      this.program.work.charge("momentSteps", every.length);
      others = every.filter((s) => s.node.mayRun && !own(this.#seen(s)));
      this.#notOwn.set(d.place, others);
    }
    return others.length === 0 || (others.length === 1 && others[0] === d);
  }
  readonly #notOwn = new Map<PlaceId, readonly Definition[]>();

  /** The cells of a literal, or the two sides of a join: each after the first is held to it. */
  #hold(
    parts: readonly {
      readonly value: Value;
      readonly id: PlaceId;
      readonly site: SourceSite;
      readonly node: FlowNode;
      readonly brings: Judged["brings"];
    }[],
    how: string,
    result: PlaceId,
  ): void {
    if (parts.length < 2) return;
    const offer = (value: Value, site: SourceSite) => ({ path: [], value: this.#offered(value), site });
    const joined = this.#takes.ofStores(parts.map(({ value, site }) => offer(value, site)));
    // (the place that the whole comes to may take halves and `null` of another store: rule 1.2)
    const around = this.#landing(result, ["element"], 0, true)?.node;
    const wide = (level: Level): Type =>
      this.#typeOf(
        around !== undefined && "level" in around ? this.#takes.levels.pull(level, around.level) : level,
      );
    const type = wide(joined.level);
    const { node } = parts[0]!;
    const fn = this.#bodyOf(node);
    const needed = new Set<PlaceId>();
    for (const { value } of parts) this.#calls.copied(value, needed);
    const calls = fn === null || needed.size === 0 ? null : this.#callsOf(fn, needed);
    const statement = node.statement ?? node.enclosing?.statement;
    const sure =
      fn !== null &&
      statement !== undefined &&
      this.#arrivals.certainIn(fn.id, statement) &&
      !this.#mayLeave(fn.id);
    // (what the cells make in each call, for every cell the same)
    const inCalls = (calls?.list ?? []).map(({ facts }) => {
      const given = this.#factsOf(facts);
      const trail = this.#takes.ofStores(
        parts.map(({ value, site }) => offer(this.#calls.of(value, given), site)),
      );
      return { given, trail, type: wide(trail.level) };
    });
    // (only the script's own value fits what it decided, and only where it decided all of it)
    const decided = (trail: Trail, value: Value, site: SourceSite): boolean =>
      trail.decidesAll([], site) && this.#values.closed(value);
    for (const [at, part] of parts.entries()) {
      this.#unsaid = false;
      let one = decided(joined, part.value, part.site)
        ? DECIDED_IT.said
        : this.#met(this.#takes.resolved(part.value), type.node);
      let lacks = this.#unsaid ? UNSAID : null;
      let ask = this.#asked(type, []);
      let chosen: Judged["chosen"] = null;
      if (calls !== null) {
        let all = said("proved", "each call");
        this.#unsaid = false;
        for (const { given, trail, type: own } of inCalls) {
          const value = this.#calls.of(part.value, given);
          if (!decided(trail, value, part.site))
            all = worst(all, this.#met(this.#takes.resolved(value), own.node));
        }
        if (all.word === "wrong")
          one = { ...all, word: sure ? "wrong" : "owed", why: `per call ${all.why}` };
        else if (all.word === "owed" && one.word === "proved") one = all;
        else if (all.word === "proved" && calls.whole && calls.list.length > 0) one = all;
        const asks = new Map<string, Asked>();
        for (const own of inCalls) {
          const its = this.#asked(own.type, []);
          asks.set(this.#keyOf(its), its);
        }
        [ask = NOTHING] = asks.values();
        lacks = this.#unsaid ? UNSAID : asks.size === 1 && calls.whole ? null : SAME;
        // (one kind for all cells, whichever it is in this call)
        const among = lacks === SAME ? chosenOf([...asks.values()]) : null;
        if (among !== null) chosen = among.nullable ? [...among.kinds, "null"] : among.kinds;
      }
      if (one.word === "proved") {
        this.#proved({ how, site: part.site, node: part.node, place: null, value: part.id }, () =>
          lacks === null ? ask : null,
        );
        continue;
      }
      if (asksNothing(ask)) lacks ??= "nothing decides the type of the place";
      this.#put(
        {
          how,
          site: part.site,
          node: part.node,
          place: null,
          value: part.id,
          ...ask,
          lacks,
          chosen,
          brings: at === 0 ? null : part.brings,
        },
        one,
      );
    }
  }

  #cells(): void {
    const { program, definitions } = this;
    for (const [cell, defs] of definitions.cellDefs) {
      const { kind } = program.place(cell);
      if (kind.kind !== "cell" || this.#lands(kind.owner)) continue;
      this.#hold(
        defs.flatMap((d) => {
          const seen = d.value === undefined ? undefined : this.#seen(d);
          // (a cell that may be made and of which the walk says nothing is one of an unknown kind)
          const comes = d.value !== undefined && d.node.mayRun && this.#found.came(d.node);
          const value = seen ?? (comes ? this.#values.unknown : "none");
          return value === "none"
            ? []
            : [{ value: this.#kept(d.value!, value), id: d.value!, site: d.site, node: d.node, brings: d }];
        }),
        "literal cell",
        kind.owner,
      );
    }
  }

  #joins(): void {
    const { program } = this;
    for (const c of program.constraints) {
      const sides = c.kind === "operation" ? joinOperands(c) : null;
      if (sides === null || c.kind !== "operation" || this.#lands(c.result)) continue;
      const parts = sides.map((id) => {
        const raw = this.#calls.seen(id);
        return { id, whole: raw === undefined ? undefined : this.#brought(id, raw).value };
      });
      const node = program.exprAt(c.site);
      if (node === null) continue;
      const kindsOf = parts.map(({ whole }) => {
        const { kinds, marks } = this.#takes.resolved(whole ?? this.#values.unknown);
        return (kinds & COLLECTIONS) !== 0 ? "one" : (marks & (OUTSIDE | UNKNOWN)) !== 0 ? "maybe" : "none";
      });
      if (
        parts.some(({ whole }) => whole === undefined) ||
        kindsOf.includes("none") ||
        !kindsOf.includes("one")
      )
        continue;
      this.#hold(
        parts.map(({ id, whole }) => ({
          id,
          value: this.#calls.elementOf(whole!),
          site: program.place(id).site ?? c.site,
          node,
          brings: id,
        })),
        "join",
        c.result,
      );
    }
  }

  /**
   * The type by which the walk took a saved or parsed value to be read: its key's, its place's or its default's (V30
   * §25). The plan has to read it by that type, or what every later place takes for proved is no more than a guess.
   */
  #reads(): void {
    const { program } = this;
    for (const c of program.constraints) {
      const parses =
        c.kind === "operation" &&
        c.contract.family === "conversion" &&
        conversionCategory(c.contract.name)?.kind === "parses";
      if (!parses && (c.kind !== "load" || c.key === null)) continue;
      const seen = this.#calls.seen(c.result);
      const check = seen === undefined ? null : this.#planOf(this.#takes.resolved(seen));
      if (check === null) continue;
      this.#put(
        {
          how: "read",
          site: program.place(c.result).site ?? c.site,
          node: program.exprAt(c.site),
          place: null,
          value: c.result,
          check,
          lacks: null,
        },
        said("owed", "read by this type"),
      );
    }
  }

  /** The type of all that a value may be; a part of which that is not known stays open. */
  // DEPTH: `DEEPEST`: each call reads a value one level down
  #planOf({ kinds, marks, element, parts }: Value): TypePlan | null {
    if ((marks & (UNKNOWN | OUTSIDE | SUMMED)) !== 0 || kinds === 0) return null;
    const { trees } = this.#values;
    const members = kindsIn(kinds).map((kind): TypePlan => {
      if (kind === "list" || kind === "set" || kind === "dict")
        return { kind, element: element === null ? null : this.#planOf(element) };
      if (kind !== "object") return { kind };
      const properties = [...trees.entries(parts)].flatMap(([key, part]) => {
        const type = this.#planOf(part);
        return type === null ? [] : [{ name: propertyName(this.#values.nameOf(key)), type }];
      });
      return { kind, properties };
    });
    return members.length === 1 ? members[0]! : { kind: "union", members };
  }

  #partType({ node, plan }: Type, step: string): Type {
    return { node: this.#down(node, step), plan: (path) => plan([step, ...path]) };
  }

  /**
   * The type of the place that a value comes from, whatever stands there now (V30 §18): a variable or a part of one, a
   * written result, a load's declared key, an element that a `get` or a removal gives; else what its own kinds make.
   * `null` for a value that the walk does not know.
   */
  // DEPTH: the reads of one expression, one within the other
  #typeBehind(value: PlaceId): Type | null {
    const { program } = this;
    this.program.work.charge("momentSteps");
    const variable = program.occurrenceOf.get(value);
    if (variable !== undefined && !program.isHost(variable)) return this.#type(variable);
    const result = program.callSites.get(value)?.knownResult();
    if (result !== undefined && writtenOf(program.place(result).kind) !== null) return this.#type(result);
    const load = program.opOf.get(value);
    const declared = load?.kind === "load" ? this.#declaredType(load) : null;
    if (declared !== null) return declared;
    const step = this.#stepBehind(value);
    if (step !== null) {
      const owner = this.#typeBehind(step.owner);
      // (of what only data from outside stands in, its own kinds say as much)
      if (owner !== null && this.#room(owner.node).word === "known") return this.#partType(owner, step.step);
    }
    const seen = this.#found.seen.get(value);
    if (seen === undefined) return null;
    const site = program.place(value).site!;
    return this.#typeOf(this.#takes.ofStores([{ path: [], value: this.#offered(seen), site }]).level);
  }

  /** The type that a load's key has, whichever load says it (ADR 0021 rule 6.2); `null` where none does. */
  #declaredType(load: LoadConstraint): Type | null {
    const declared = load.receiver ?? keyDeclaration(this.program, load);
    return declared === null
      ? null
      : this.#ofValue(typeValue(this.#values, declared), (path) => {
          const at = termAt(declared, path);
          return at === null ? null : this.planOfTerm(at);
        });
  }

  /** The value that `value` is a part of, and the step to it. */
  #stepBehind(value: PlaceId): { readonly owner: PlaceId; readonly step: string } | null {
    const { program } = this;
    const read = program.projOf.get(value);
    if (read !== undefined) {
      const step = STEPS.get(read.step.op);
      return step === undefined ? null : { owner: read.owner, step: step === "" ? read.step.stored : step };
    }
    const c = program.opOf.get(value);
    if (c?.kind === "get") return { owner: c.receiver, step: "element" };
    if (c?.kind !== "operation" || c.receiver === null) return null;
    const gives = methodCategory(c.contract.name)?.gives;
    return gives?.kind === "removed" ? { owner: c.receiver, step: "element" } : null;
  }

  /**
   * What may stand in for a value of a type: that type or `null`, for the comparison and the check alike (ADR 0021 rule 7).
   * A written type is strict; one without takes numbers for whole ones, as it would from a store (rule 1.2, r4-484).
   */
  #standIn(type: Type): Type {
    const { node, plan } = type;
    if ("level" in node) return this.#typeOf(this.#takes.levels.maybeAny(node.level));
    if (node.written === null) return type;
    return this.#ofValue(
      this.#values.with(node.written, { kinds: node.written.kinds | NULL }),
      (path) => {
        const own = plan(path);
        return own === null || path.length > 0 ? own : orNull(own);
      },
    );
  }

  /** What stands in for a value that is not there: it is held to what that value's place takes, else to its own kind. */
  #fallbacks(): void {
    const { program } = this;
    const wrong = new Set(this.#rows.flatMap(({ word, value }) => (word === "wrong" ? [value] : [])));
    for (const c of program.constraints) {
      // (where the store of it is an error, that says it all)
      if ("result" in c && wrong.has(c.result)) continue;
      const landing = "result" in c ? this.#landing(c.result) : null;
      let reads = c.kind === "load";
      let type: Type | null = null;
      let right: PlaceId | undefined;
      if (c.kind === "fallback" || c.kind === "get") {
        right = c.kind === "fallback" ? c.right : c.fallback;
        const behind = this.#typeBehind(c.kind === "fallback" ? c.left : c.receiver);
        type = behind === null || c.kind === "fallback" ? behind : this.#partType(behind, "element");
      } else if (c.kind === "load") {
        right = c.fallback ?? undefined;
        type = this.#declaredType(c);
      } else if (c.kind === "operation") {
        const { family, name } = c.contract;
        right = defaultOf(c);
        const conversion = family === "conversion" ? conversionCategory(name) : undefined;
        reads = conversion?.kind === "parses";
        if (reads) type = landing;
        const result =
          conversion?.kind === "converts"
            ? conversion.result
            : family === "builtin"
              ? builtinResult(name)
              : undefined;
        if (right === undefined || (type === null && result === undefined)) continue;
        type ??= this.#ofValue(this.#values.of(tagBits(result!)), () => null);
      }
      if (type === null || right === undefined || !("result" in c)) continue;
      const raw = this.#found.seen.get(right);
      if (raw === undefined) continue;
      const { value } = this.#brought(right, raw);
      // (a written place that holds what it stands in for says itself what it takes: ADR 0021 rule 7.3)
      const lands = landing !== null && this.#holds(landing, type);
      type = this.#standIn(lands ? landing : type);
      this.#unsaid = false;
      let one = this.#met(value, type.node);
      const site = program.place(right).site ?? c.site;
      const node = program.exprAt(c.site);
      const row = { how: "fallback", site, node, place: null, value: right };
      const ask = this.#asked(type, []);
      if (one.word === "proved") {
        this.#proved(row, () => ask);
        continue;
      }
      // (a `null` stands in for a value of any type)
      if (value.kinds === NULL && (value.marks & (UNKNOWN | OUTSIDE | SUMMED)) === 0) continue;
      if (this.#unsaid && node !== null) {
        const calls = this.#standsInCalls(c, right, node, site);
        if (calls === null) this.#put({ ...row, ...NOTHING, lacks: UNSAID }, { ...one, word: "owed" });
        else if (calls.said.word !== "proved")
          this.#put({ ...row, check: calls.check, parts: calls.parts, lacks: calls.lacks, calls: calls.bad }, calls.said);
        continue;
      }
      if (one.why === "not known" && (value.marks & SUMMED) === 0) one = { ...one, word: "owed" };
      // (the store into that place is judged itself, and checks the same; that of a load says nothing of its default)
      if (lands && !reads && one.word === "owed") continue;
      const own = c.kind === "operation";
      this.#put({ ...row, ...ask, lacks: own || !asksNothing(ask) ? null : UNSAID }, one);
    }
  }

  /** The verdict call by call on what stands in for a value of a place whose type each call decides (V30 §11, §18). */
  #standsInCalls(c: CoreConstraint, right: PlaceId, node: FlowNode, site: SourceSite): Calls | null {
    if (c.kind !== "fallback" && c.kind !== "get") return null;
    const from = this.#readOf(c.kind === "fallback" ? c.left : c.receiver);
    if (from === null) return null;
    const path = c.kind === "fallback" ? from.path : [...from.path, "element"];
    const store = { kind: "whole", how: "fallback", place: from.root, path, value: right, node, site };
    return this.#apart(store as unknown as Definition, (type) => this.#standIn(type));
  }

  /** A speaker's built-in fields, by their domains; the run checks each where it is set. */
  #fields(): void {
    const { program } = this;
    for (const c of program.constraints) {
      if (c.kind !== "speakerStore" || c.role === "start value") continue;
      if (!program.fieldStores.has(siteKey(c.site))) continue;
      const domain = SPEAKER_FIELD_DOMAINS.get(c.property);
      const raw = this.#found.seen.get(c.value);
      if (domain === undefined || raw === undefined) continue;
      const { value } = this.#brought(c.value, raw);
      const kindsOf = (one: Value | null): readonly string[] =>
        one === null
          ? []
          : [
              ...kindsIn(one.kinds),
              ...((one.marks & (UNKNOWN | OUTSIDE | SUMMED)) === 0 ? [] : ["unknown"]),
            ];
      const found = speakerFieldVerdict(domain, kindsOf(value), kindsOf(value.element));
      if (found === "fits") continue;
      this.#put(
        {
          how: "speaker field",
          site: c.site,
          node: program.effectNode(c.site),
          place: null,
          value: c.value,
          check: null,
          lacks: null,
        },
        said(found === "outside" ? "wrong" : "owed", "field", value.kinds),
      );
    }
  }
}

/** What the calls say of a store, each by itself. */
interface Calls extends Asked {
  readonly said: Said;
  readonly lacks: string | null;
  readonly bad: readonly SourceSite[];
  readonly chosen: Judged["chosen"];
  /** Whether what stands there may be `null` in a call, which chooses nothing. */
  readonly nullable: boolean;
}

const CHOOSES: ReadonlySet<string> = new Set(["integer", "number", "string", "boolean"]);

interface StoresFrom {
  readonly list: readonly Definition[];
  /** How many of them each function has, and in which one the variable begins. */
  readonly within: ReadonlyMap<FunctionSignature | null, number>;
  readonly startsIn: ReadonlySet<FunctionSignature | null>;
}
/** The kinds among which what stands in a place can choose; `null` where one call's type is no single such kind. */
function chosenOf(
  asks: readonly Asked[],
): { readonly kinds: readonly ValueKind[]; readonly nullable: boolean } | null {
  const kinds = new Set<ValueKind>();
  let nullable = false;
  for (const { check, parts } of asks) {
    if (parts.length > 0) return null;
    for (const { kind } of check?.kind === "union" ? check.members : [check ?? { kind: "unknown" }]) {
      if (kind === "null") nullable = true;
      else if (CHOOSES.has(kind)) kinds.add(kind as ValueKind);
      else return null;
    }
  }
  if (kinds.size === 0) return null;
  if (kinds.has("number")) kinds.delete("integer");
  return { kinds: [...kinds], nullable };
}

/** The part of a written type at a path, for a check. */
export const writtenAt = termAt;
