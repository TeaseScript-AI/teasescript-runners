import type { Block, Expression, IfStatement, Statement } from "../../../ast.js";
import { compileChild, type CompileTask, runCompileTask } from "../../../compile-continuation.js";
import { writeJson } from "../../../compiler/javascript/json.js";
import type { TypePlan } from "../../../plan/model.js";
import { unwrap } from "../../../expression-children.js";
import { SPEAKER_FIELD_DOMAINS, speakerFieldVerdict } from "../../../speaker-terms.js";
import type { ValueKind } from "../../../values/value-kinds.js";
import { typeTerm } from "../../collector.js";
import type { FunctionId, FunctionSignature, PlaceId, SourceSite, TypeTerm } from "../../graph.js";
import { defaultOf, termAt, writtenOf } from "../contract.js";
import type { Definition, DefinitionIndex } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import { type Arrivals, arrivalsOf } from "../invocations/arrivals.js";
import { builtinResult, conversionCategory, methodCategory } from "../method-categories.js";
import { FRACTION, kindBits, NULL, tagBits, WHOLE } from "../narrowing/kind-bits.js";
import { type CoreConstraint, type CoreProgram, joinOperands, placeAt, siteKey } from "../program.js";
import { propertyStep } from "../projection-steps.js";
import { keyDeclaration, type LoadConstraint } from "../storage/key-index.js";
import { transferOf } from "../result.js";
import { type InCall, pathOf, STEPS } from "./in-call.js";
import { amongOf, kindOf, kindOfEach, type Level, type Levels, oneOf, orNull, type PartType } from "./levels.js";
import { find, type Fold, folded, type Held, pairOf } from "./maps.js";
import { momentsOf } from "./moments.js";
import { type Decider, lasting, type Takes, type Trail } from "./takes.js";
import { typeValue } from "./types.js";
import {
  COLLECTIONS,
  DEFAULTED,
  EITHER,
  MIXED,
  kindsIn,
  OBJECT,
  OPEN,
  OUTSIDE,
  PARTIAL,
  SUMMED,
  UNION,
  UNKNOWN,
  UNMET,
  UNSETTLED,
  type Value,
  type Values,
} from "./values.js";
import type { CallNumbers, Row, Rows, Views } from "./views.js";
import type { Found } from "./walk.js";

/*
 * TRIAL (`pj-switch`). The one verdict on every value that a place takes: what the walk says stands there, against what
 * the place takes (`takes.ts`), level by level. `proved` says nothing, so only the other two words are given back.
 *
 * Each question is asked of the views that `Views` names for it: one for each call that may come there, where it hangs on
 * what a call brings, else the one for all. One view answers for the store, for what it reads and for its check
 * (`#judged`); only what the views have answered is put together (`#together`).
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
  /**
   * `each call`: a value of `kinds` fits in every call, and of another nobody can say (`Taken`). `deeper`: a written
   * type that goes on below what a value is followed to (`DEEPEST`), so only a check of it can say what fits.
   */
  readonly word: "none" | "any" | "known" | "undecided" | "parts" | "not known" | "each call" | "deeper";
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
  readonly prefix?: Prefix;
}

interface Prefix {
  readonly step: string;
  readonly before: Prefix | undefined;
}

function planAt({ plan, prefix }: Type, path: readonly string[]): TypePlan | null {
  if (prefix === undefined) return plan(path);
  const steps: string[] = [];
  for (let at: Prefix | undefined = prefix; at !== undefined; at = at.before) steps.push(at.step);
  return plan(steps.reverse().concat(path));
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

export interface WrongCall extends SourceSite {
  readonly takes: readonly ValueKind[];
  readonly misfits: readonly ValueKind[];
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
  /** What each kind of call has to check, where these differ and every call is known. */
  readonly byCall: ByCall | null;
  /** The calls that bring it, where these are wrong and the store is not so for every call. */
  readonly calls: readonly WrongCall[];
  /**
   * The store that decided what the place takes at `path`: `null` where a written type says that, where the calls do not
   * agree on it, and where it is not known. A parameter's own value stands at its declaration.
   */
  readonly decider: Decider | null;
  /** Of each of `calls`, the store that decided it in that call, where that is known. */
  readonly deciders: ReadonlyMap<SourceSite, SourceSite>;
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
const NO_DECIDERS: ReadonlyMap<SourceSite, SourceSite> = new Map();

/** The checks of a value that hang on the call, by the numbers that the calls hand on. */
export interface ByCall {
  readonly fn: FunctionId;
  /**
   * For each number of the function what stands to be checked in such a call, `null` for nothing. `undefined` where the
   * tests of its arguments keep it from there: only where a play is to show that the proofs hold, else `null` too.
   */
  readonly asks: readonly (Asked | null | undefined)[];
  /** The same for all rows. */
  readonly numbers: CallNumbers;
}

/** What stands where, as far as every row says it; the rest only where it is so. */
type Placed = Pick<Judged, "how" | "site" | "node" | "place" | "value"> &
  Partial<Pick<Judged, "at" | "calls" | "decider" | "deciders" | "parts" | "needs" | "brings">> & {
    /** What each call says of it, by which a check can be chosen where they ask different ones (`SAME`). */
    readonly each?: Together["each"];
  };

/** Whether the check of each proved value is laid too, without a word (TRIAL): a play that stops at one shows a false proof. */
const CHECKS_PROVED = false;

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
const FITTING = { word: "proved", why: "each call", misfits: [], path: [] } as const satisfies Said;
const SAME = "each call has a type of its own";
const NO_TYPE = "nothing decides the type of the place";
const UNTAKEN = "taken not known";
const UNSAID = "the type of the place is not known";
const NOT_WHOLE = "a number, never whole";
/** A way brings it itself, with no test since: where none fits, a `null` that may come is an error (V30 §18). */
const BARE = "bare";
const CHOSEN = "an argument's kind may choose between the returns";
/** The variable that a store reads from refused what comes, and of no store into it something was said. */
const UNTOLD = "refused before, and not told";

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
  readonly #found: Found;
  readonly #views: Views;
  /** The view for all calls together. */
  readonly #shared: Takes;
  readonly #levels: Levels;
  readonly #values: Values;
  readonly #functions: ReadonlyMap<unknown, FunctionSignature>;
  readonly #arrivals: Arrivals;
  readonly #calls: InCall;
  readonly #written = new Map<PlaceId, Value>();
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
    this.#calls = moments.calls;
    this.#views = moments.views;
    this.#shared = moments.views.shared;
    this.#levels = this.#shared.levels;
    this.#values = this.#found.values;
    for (const defs of definitions.byKey.values())
      for (const d of defs) if (d.how === "no-value") this.#noValues.push(d);
    this.#functions = new Map(program.functions.map((each) => [program.functionRegion(each.id), each]));
    this.#arrivals = arrivalsOf(program);
  }

  public all(): readonly Judged[] {
    for (const d of this.#noValues) this.#withoutValue(d);
    const { definitions, program } = this;
    // (what goes once through each definition, each constraint and the nodes)
    program.work.charge("momentSteps", definitions.byKey.size + program.constraints.length);
    // (a call that never comes back does enter its function: its arguments are stores as any others)
    const dead = [...definitions.deadArguments.values()].flat();
    for (const d of [...definitions.storeDefs, ...definitions.transferDefs, ...dead])
      this.#sound(d, runCompileTask(this.#store(d)));
    this.#cells();
    this.#joins();
    this.#fallbacks();
    this.#fields();
    this.#untold();
    this.#number();
    return this.#rows;
  }

  // What stands there

  #seen(d: Definition, view: Takes): Value | "none" | undefined {
    const value =
      view.seen(d.value!) ??
      (d.how === "parameter default" ? this.#found.stood.get(d.value!) : undefined);
    if (value === undefined || d.how !== "elements") return value;
    // (data from outside has elements of which nobody says anything)
    return value.element === null && (value.marks & (UNKNOWN | OUTSIDE)) === 0
      ? "none"
      : this.#calls.elementOf(value);
  }

  /** The variable or part that a value is read from; `null` for any other value and for a place with a written type. */
  #readOf(value: PlaceId): ReturnType<typeof pathOf> {
    return pathOf(this.program, value);
  }

  #partOf(whole: Value, step: string): Value | null {
    const value = this.#values.opened(whole);
    if (step === "element") return value.element;
    const name = this.#found.names.get(step);
    return name === undefined ? null : find(value.parts, name);
  }

  // What a place takes

  #typeOf(level: Level, trail?: Trail): Type {
    return {
      node: { level },
      ...(trail === undefined ? {} : { trail }),
      plan: (path) => this.#levels.planOf(this.#shared.downTo(level, path)),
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
    if ("level" in node) return { level: this.#levels.down(node.level, step) };
    const { written } = node;
    if (written === null || (written.marks & (UNKNOWN | OUTSIDE)) !== 0) return node;
    const part = this.#partOf(written, step);
    // (what a written type leaves open takes anything: `object` says nothing of its properties)
    return {
      written: part === null && (written.marks & PARTIAL) !== 0 ? this.#values.outside : part,
    };
  }

  #downTo(node: Node, path: readonly string[]): Node {
    return path.reduce((at, step) => this.#down(at, step), node);
  }

  #room(node: Node): Room {
    if ("level" in node) {
      const { taken } = node.level;
      if (taken.answer === "nothing") {
        const among = amongOf(taken);
        if (this.#levels.hasParts(node.level)) return { word: "parts", kinds: 0 };
        return among === 0 ? { word: "undecided", kinds: 0 } : { word: "known", kinds: among | NULL };
      }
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
    if ((written.marks & OUTSIDE) !== 0) return { word: "any", kinds: 0 };
    if ((written.marks & UNKNOWN) !== 0) return { word: "deeper", kinds: 0 };
    return { word: "known", kinds: written.kinds, written: true };
  }

  #type(place: PlaceId, view: Takes): Type {
    return this.#writtenType(place) ?? this.#typeOf(view.at(place, [])!, view.trailOf(place));
  }

  // The comparison

  /** What a value is against the level of a place that takes it at `path`. */
  #met(value: Value, node: Node, path: readonly string[] = []): Said {
    if (this.#isDecider(value, node)) return DECIDED_IT.said;
    const room = this.#room(node);
    let met = this.#here(value, room);
    met ??= this.#own === null ? this.#comparedBelow(value, node) : this.#belowOwn(value, node, path);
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
    if (room.word === "deeper") return { said: said("owed", "deeper than a value is followed"), unsaid: false };
    if (room.word === "each call") {
      const open = UNKNOWN | SUMMED | OUTSIDE | UNMET | EITHER;
      room = { ...room, word: (marks & open) === 0 && (kinds & ~room.kinds) === 0 ? "known" : "not known" };
    }
    const owed = (why: string, misfits = 0): Met => ({ said: said("owed", why, misfits), unsaid });
    const wrong = (why: string): Met => ({ said: said("wrong", why, bad), unsaid });
    const unsaid = room.word === "not known";
    const bad = kinds & ~room.kinds;
    if ((marks & (UNKNOWN | SUMMED)) !== 0) return owed("not known");
    // (of data from outside nobody knows the parts that the place has a type for, whatever stands beside it)
    if (room.word === "parts") return (marks & OUTSIDE) !== 0 ? owed("outside") : null;
    if (room.word !== "known") return owed(UNTAKEN);
    let good = kinds & room.kinds & ~NULL;
    // (a number is what a whole number's place never takes, whatever it holds: V30 §12. Another way may bring a whole one)
    const mixed = (marks & (MIXED | EITHER)) !== 0;
    if ((bad & FRACTION) !== 0 && !mixed) good &= ~WHOLE;
    if ((marks & OUTSIDE) !== 0 && ((marks & DEFAULTED) === 0 || good !== 0)) return owed("outside", bad);
    if (kinds === 0) return NO_VALUE;
    if (bad !== 0) {
      if ((marks & UNMET) !== 0) return owed("unmet", bad);
      if (good === 0)
        return wrong((kinds & room.kinds & WHOLE) !== 0 ? NOT_WHOLE : kinds === (NULL & bare) ? BARE : "none fits");
      if (
        (marks & UNSETTLED) !== 0 ||
        ((marks & UNION) !== 0 && room.written !== true && kindsIn(kinds & ~NULL).length > 1)
      )
        return owed("unsettled", bad);
      const never = mixed ? bad & ~FRACTION : bad;
      if ((never & bare) !== 0) return wrong(BARE);
      // (a half does not fit a whole number's place either, though it makes it a `number` where the script brings one)
      return owed("several", room.whole === true && (marks & EITHER) !== 0 ? bad | (kinds & FRACTION) : bad);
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
  #asked(type: Type, path: readonly string[]): Asked {
    const at = this.#downTo(type.node, path);
    return {
      check: planAt(type, path),
      parts: "level" in at ? this.#levels.partsOf(at.level) : [],
      needs: runCompileTask(this.#needsOf(at)),
    };
  }

  /** All that a place requires, level by level, read off what the verdict compares with and not off a check of it. */
  *#needsOf(node: Node): CompileTask<readonly Need[]> {
    const key = "level" in node ? `l${node.level.id}` : `w${node.written?.id ?? 0}`;
    const known = this.#needs.get(key);
    if (known !== undefined) return known;
    let kinds: readonly ValueKind[] = [];
    let steps: readonly string[] = [];
    if ("level" in node) {
      const { taken, nullable } = node.level;
      const own = kindOf(taken);
      const all = own === null ? oneOf(amongOf(taken)) : [own];
      if (all.length > 0) kinds = nullable ? [...all, "null"] : all;
      steps = this.#levels.stepsBelow(node.level);
    } else if (this.#room(node).word === "known") {
      const { trees } = this.#values;
      const { element, parts } = node.written!;
      kinds = kindsIn(node.written!.kinds);
      steps = [...trees.entries(parts)].map(([name]) => this.#values.nameOf(name));
      if (element !== null) steps = ["element", ...steps];
    }
    const made: Need[] = kinds.length === 0 ? [] : [{ path: [], kinds }];
    for (const step of steps) {
      const below = yield* compileChild(this.#needsOf(this.#down(node, step)));
      this.program.work.charge("momentSteps", below.length + 1);
      for (const each of below) made.push({ ...each, path: [step, ...each.path] });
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
        ? this.#levels.stepsSaid(node.level)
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

  /** What the views that `rows` name say of one value that comes to `node`; `judge` gives `null` where one has no say. */
  #together(
    rows: Rows,
    node: FlowNode,
    judge: (view: Takes) => Answer | null,
    { shared, named }: { readonly shared: boolean; readonly named: boolean },
  ): Together {
    const answers: { readonly row: Row; readonly own: Answer }[] = [];
    for (const row of rows.list) {
      // (a call that the tests of its arguments keep from there has no say, nor in the check)
      const own = row.view.comesTo(node) ? judge(row.view) : null;
      if (own !== null) answers.push({ row, own });
    }
    let all: Said = FITTING;
    for (const { own } of answers) all = worst(all, own.said);
    const each = answers.every(({ row }) => row.given !== null) ? { rows, node, answers } : undefined;
    if (all.word === "proved") {
      const ends = answers.map(({ own }) => own.end);
      const end = answers.length === 0 ? "never" : ends.includes(null) ? null : ends[0]!;
      // (a check is made only where one is owed: a type may be as large as the program)
      const asks = CHECKS_PROVED ? this.#asksOf(answers) : [];
      const ask = asks.length === 1 ? asks[0]! : NOTHING;
      const lacks = asks.length > 1 ? SAME : null;
      return { ...ask, said: all, end, lacks, bad: [], decider: null, deciders: NO_DECIDERS, each, answers };
    }
    let bad: readonly WrongCall[] = [];
    const deciders = new Map<SourceSite, SourceSite>();
    const wrong = answers.filter(({ own }) => own.said.word === "wrong");
    if (wrong.length > 0 && answers.length > 1) {
      const every =
        wrong.length === answers.length ||
        wrong.some(({ own: { said } }) => said.why === BARE && said.misfits.every((kind) => kind === "null"));
      // (as on two ways: one call brings a whole number, another a number)
      if ((named || every) && all.why !== NOT_WHOLE) bad = this.#surely(rows, node, judge, shared, deciders);
      if (bad.length === 0 && !every) all = { ...all, word: "owed" };
    }
    let asks = this.#asksOf(answers);
    if (asks.length > 1) {
      // (the check that some calls ask may stand where it lets through whatever the others bring)
      const open = answers.filter(({ own }) => own.said.word !== "proved");
      const theirs = this.#asksOf(open);
      const held = open[0]!.own.held?.type;
      if (theirs.length === 1 && held !== undefined && answers.every((each) => open.includes(each) || this.#fits(each.own, held)))
        asks = theirs;
    }
    const [ask = NOTHING] = asks;
    const lacks = answers.some(({ own }) => own.unsaid)
      ? UNSAID
      : asks.length > 1
        ? SAME
        : asksNothing(ask)
          ? NO_TYPE
          : null;
    const by = new Map<SourceSite | undefined, Decider | null>();
    for (const { own } of answers) {
      if (own.said.word === "proved") continue;
      const one = own.held?.type.trail?.decider(own.said.path) ?? null;
      by.set(one?.call ?? one?.site, one);
    }
    const decider = by.size === 1 ? [...by.values()][0]! : null;
    return { ...(lacks === null ? ask : NOTHING), said: all, end: null, lacks, bad, decider, deciders, each, answers };
  }

  /** Whether what one view brings passes the check that another asks, whatever it is. */
  #fits({ end, held }: Answer, type: Type): boolean {
    if (held === null) return end === "no value comes";
    this.#unsaid = false;
    return this.#met(held.value, this.#downTo(type.node, held.path)).word === "proved" && !this.#unsaid;
  }

  /** What the views ask of a value, each once. */
  #asksOf(answers: Together["answers"]): readonly Asked[] {
    const asks = new Map<string, Asked>();
    for (const { own } of answers) {
      const ask = own.ask();
      asks.set(this.#keyOf(ask), ask);
    }
    return [...asks.values()];
  }

  /**
   * The calls that surely come to `node` and bring there what does not fit, by their outermost calls (V30 §11), with the
   * store that decided it in each (`deciders`).
   */
  #surely(
    rows: Rows,
    node: FlowNode,
    judge: (view: Takes) => Answer | null,
    shared: boolean,
    deciders: Map<SourceSite, SourceSite>,
  ): readonly WrongCall[] {
    const fn = this.#views.around(node);
    const at = node.statement ?? node.enclosing?.statement;
    if (fn === null || at === undefined || (shared && runCompileTask(this.#mayLeave(fn.id)))) return [];
    const guards = this.#guardsIn(fn).get(at);
    if (guards === undefined) return [];
    const wrong: WrongCall[] = [];
    const needed = this.#views.withValues(fn, rows.needed, guards.map(({ value }) => value));
    for (const { view, sites } of this.#views.surely(fn, needed)) {
      const own = view.comesTo(node) ? judge(view) : null;
      if (own?.said.word !== "wrong" || !guards.every((guard) => this.#passes(guard, view))) continue;
      const takes = own.held === null ? [] : this.#takenAt(this.#downTo(own.held.type.node, own.said.path));
      const by = own.held?.type.trail?.decider(own.said.path) ?? null;
      for (const site of sites()) {
        const call = { ...site, takes, misfits: own.said.misfits };
        wrong.push(call);
        if (by !== null) deciders.set(call, by.site);
      }
    }
    return wrong.sort(bySource);
  }

  /** The kinds that a level takes. */
  #takenAt(node: Node): readonly ValueKind[] {
    if ("written" in node) return node.written === null ? [] : kindsIn(node.written.kinds);
    const { taken, nullable } = node.level;
    const kind = kindOf(taken) ?? kindOfEach(taken);
    return [...(kind === null ? [] : [kind]), ...(nullable ? (["null"] as const) : [])];
  }

  #bodyOf(node: FlowNode): FunctionSignature | null {
    const { flow } = this.program;
    return this.#functions.get(node.region < 0 ? null : flow.callableOf(node.region)) ?? null;
  }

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
  *#mayLeave(id: number): CompileTask<boolean> {
    let known = this.#leaves.get(id);
    if (known !== undefined) return known;
    this.#leaves.set(id, false);
    const { program } = this;
    const own = program.functionOf(id).parameters.some((parameter) => {
      const given = program.parameterDefaults.get(parameter);
      const site = given === undefined ? undefined : program.callSites.get(given);
      return site !== undefined && this.#mayEnd(site.call.fn);
    });
    known = own;
    if (!known) {
      for (const { caller } of this.#arrivals.callsOf(id)) {
        if (caller !== null && (yield* compileChild(this.#mayLeave(caller)))) {
          known = true;
          break;
        }
      }
    }
    this.#leaves.set(id, known);
    return known;
  }

  /** The stores that decide in a view with `d` what its place takes: those that may run, or all where nothing runs `d`. */
  #storesBeside(d: Definition, view: Takes): readonly Definition[] {
    let known = this.#storesIn.get(view);
    if (known === undefined) this.#storesIn.set(view, (known = new Map()));
    const key = `${d.place} ${d.node.mayRun}`;
    let list = known.get(key);
    if (list === undefined) {
      const every = view.storesInto(d.place);
      this.program.work.charge("momentSteps", every.length + 1);
      list = every.filter(
        ({ how, node }) => how !== "parameter default" && (node.mayRun || !d.node.mayRun) && view.comesTo(node),
      );
      known.set(key, list);
    }
    return list;
  }
  readonly #storesIn = new Map<Takes, Map<string, readonly Definition[]>>();

  readonly #askKeys = new Map<TypePlan | readonly PartType[] | null, string>();
  /** The text of a check, by which two are the same. */
  #keyOf({ check, parts }: Asked): string {
    const [own, theirs] = [check, parts].map((each) => {
      let key = this.#askKeys.get(each);
      if (key === undefined) this.#askKeys.set(each, (key = writeJson(each)));
      return key;
    });
    return `${own} ${theirs}`;
  }

  // The places

  /**
   * The statements that surely run in each call of a function whose arguments pass the tests around them, each with those
   * tests: of the body in order, up to one that may leave or stop it, and so of each branch of an `if` that tests a
   * variable's kind (V30 §11: the call that brings what does not fit there is an error).
   */
  #guardsIn({ id }: FunctionSignature): ReadonlyMap<Statement, readonly Guard[]> {
    let made = this.#guards.get(id);
    if (made !== undefined) return made;
    this.#guards.set(id, (made = new Map()));
    const region = this.program.functionRegion(id);
    const pending: { readonly statements: readonly Statement[]; readonly guards: readonly Guard[] }[] = [];
    if (region !== undefined) pending.push({ statements: region.declaration.body.statements, guards: [] });
    for (let next = pending.pop(); next !== undefined; next = pending.pop())
      for (const statement of next.statements) {
        this.program.work.charge("momentSteps");
        (made as Map<Statement, readonly Guard[]>).set(statement, next.guards);
        let { guards } = next;
        let branch: Statement | null = statement;
        while (branch?.kind === "ifStatement") {
          const guard = this.#guard(region!.file, branch.condition);
          if (guard === null) break;
          pending.push({ statements: branch.thenBlock.statements, guards: [...guards, guard] });
          guards = [...guards, { ...guard, negated: !guard.negated }];
          const other: IfStatement["elseBlock"] = branch.elseBlock;
          branch = other?.kind === "ifStatement" ? other : null;
          if (other !== null && branch === null)
            pending.push({ statements: (other as Block).statements, guards });
        }
        if (!this.#arrivals.straight(statement)) break;
      }
    return made;
  }
  readonly #guards = new Map<number, ReadonlyMap<Statement, readonly Guard[]>>();

  /** The test of a variable's kind that a condition is, or of whether it is `null`; `null` for any other. */
  #guard(file: number, condition: Expression): Guard | null {
    const test = unwrap(condition);
    const tests = test.kind === "typeTestExpression" ? [test.value] : [];
    if (test.kind === "binaryExpression" && (test.operator === "==" || test.operator === "!="))
      if (unwrap(test.right).kind === "nullLiteral") tests.push(test.left);
    const tested = tests.length === 0 ? null : unwrap(tests[0]!);
    const value = tested?.kind === "identifier" ? placeAt(this.program, file, tested.span) : undefined;
    if (value === undefined) return null;
    return test.kind === "typeTestExpression"
      ? { value, type: typeValue(this.#values, typeTerm(test.type)), negated: test.negated }
      : { value, type: this.#values.of(NULL), negated: test.kind === "binaryExpression" && test.operator === "!=" };
  }

  /** Whether what one call brings a tested variable surely passes the test. */
  #passes({ value, type, negated }: Guard, view: Takes): boolean {
    const raw = view.seen(value);
    if (raw === undefined) return false;
    const own = view.resolved(raw);
    if (own.kinds === 0 || (own.marks & (UNKNOWN | OUTSIDE | SUMMED | UNMET | EITHER)) !== 0) return false;
    return negated
      ? (own.kinds & type.kinds) === 0 && (type.marks & (UNKNOWN | OUTSIDE)) === 0
      : this.#values.failing(own, type) === this.#values.nothing;
  }

  #put(row: Placed & Pick<Judged, "check" | "lacks">, one: Said): Word {
    if (one.word === "proved") {
      if (one.why === "") throw new Error(`A store at ${row.site.file}:${row.site.start} is proved by nothing.`);
      return "proved";
    }
    const { word, why, misfits, path } = one;
    const { each, ...own } = row;
    if (each !== undefined && row.lacks === SAME) this.#apart.push({ at: this.#rows.length, ...each });
    this.#rows.push({
      byCall: null,
      calls: [],
      decider: null,
      deciders: NO_DECIDERS,
      parts: [],
      needs: [],
      at: [],
      brings: null,
      isProved: false,
      ...own,
      word,
      why,
      misfits,
      path,
      runs: row.node?.mayRun !== false,
    });
    return word;
  }

  /** The rows of which each kind of call asks a check of its own. */
  readonly #apart: (NonNullable<Together["each"]> & { readonly at: number })[] = [];

  /** Says of each row of which the calls ask different checks which kind of call asks which (`ByCall`). */
  #number(): void {
    const asked = new Map<FunctionId, Set<PlaceId>>();
    const inside = this.#apart.map((one) => ({ ...one, fn: this.#views.around(one.node)!.id }));
    for (const { fn, rows } of inside) {
      const own = asked.get(fn) ?? new Set();
      for (const each of rows.needed) own.add(each);
      asked.set(fn, own);
    }
    const { numbers, rowsOf } = this.#views.numbered(asked);
    for (const { at, fn, node, rows, answers } of inside) {
      const row = this.#rows[at]!;
      const asks = rowsOf(fn)?.map(({ facts, view }): Asked | null | undefined => {
        this.program.work.charge("momentSteps");
        const theirs = answers.find(({ row }) => [...rows.needed].every((each) => row.facts.get(each) === facts.get(each)));
        if (theirs === undefined) return CHECKS_PROVED && !view.comesTo(node) ? undefined : null;
        if (theirs.own.said.word !== "proved") return theirs.own.ask();
        const ask = CHECKS_PROVED || row.why === UNTOLD ? theirs.own.ask() : NOTHING;
        return asksNothing(ask) ? null : ask;
      });
      if (asks !== undefined) this.#rows[at] = { ...row, byCall: { fn, asks, numbers } };
    }
  }

  /** The end of a proved value, with what a check of it would ask. */
  #proved(
    row: Pick<Judged, "how" | "site" | "node" | "place" | "value"> & Partial<Pick<Judged, "at">>,
    { check, parts, needs, lacks, each }: Together,
  ): "proved" {
    if (CHECKS_PROVED && row.node?.mayRun !== false && (lacks !== null || !asksNothing({ check, parts, needs }))) {
      this.#put({ ...row, check, parts, needs, lacks, each }, said("owed", "proved"));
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

  *#store(d: Definition & { readonly cellOf?: Definition }): CompileTask<End> {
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
    const at = pathIn(d);
    const whole = d.cellOf ?? d;
    const row = { how: d.how, site, node: d.node, place: d.place, value: d.value, at, brings: whole };
    const node = this.#views.standing(d);
    const rows = this.#views.about(node, [d.value], [d.place]);
    const all = this.#together(rows, node, (view) => this.#judged(d, handle, view), {
      shared: !this.#views.isOwn(d.place),
      named: !typed,
    });
    let { said: one } = all;
    if (one.word === "proved" && all.answers.some(({ own }) => own.end === "refused before"))
      this.#trusting.push({ row, all, from: this.#readOf(d.value)?.root });
    // (where a play is to show that the proofs hold, it shows that one too)
    if (all.end !== null && !(CHECKS_PROVED && all.end === "refused before")) return all.end;
    if (one.word === "proved") return this.#proved(row, all);
    const returned = kind.kind === "result" && !typed;
    // (a cell that does not fit stops the script before the next is worked out: V30 §5)
    if (one.path.length > at.length && !returned && program.hasOf.has(d.value)) {
      const ends: End[] = [];
      for (const cell of this.#cellsOf(d, at, whole)) ends.push(yield* compileChild(this.#store(cell)));
      if (ends.includes("wrong")) return "wrong";
      if (ends.includes("owed")) return "owed";
    }
    // (a call gives one result: with no type for all calls there is none it can miss, and who reads it is not sure of it)
    if (kind.kind === "result" && all.lacks !== null && one.word === "owed") return "no one result";
    // (and a `return` of an unknown type leaves that call's result unknown: V30 §17)
    if (returned && one.word === "owed" && /(outside|not known)$/.test(one.why)) return "no one result";
    if (returned && one.word === "wrong" && !this.mustAgree(kind.fn))
      return this.#put({ ...row, check: null, lacks: CHOSEN }, { ...one, word: "owed" });
    const decides = all.answers.some(
      ({ row: { view }, own }) =>
        own.said.word !== "wrong" && view.trailOf(d.place)?.decides(one.path, d.site) === true,
    );
    if (all.answers.length > 1) one = { ...one, why: `per call ${one.why}` };
    const { check, parts, needs, lacks, bad, decider, deciders, each } = all;
    const brings = bad.length > 0 && decides ? null : whole;
    return this.#put({ ...row, each, check, parts, needs, lacks, calls: bad, decider, deciders, brings }, one);
  }

  /** What one view says of a store: what the value is there, against what the place takes there. */
  #judged(d: Definition, handle: ValueKind | null, view: Takes): Answer {
    const { kind } = this.program.place(d.place);
    const typed = writtenOf(kind) !== null;
    const path = pathIn(d);
    const raw = this.#seen(d, view) ?? this.#standsApart(d, view);
    if (raw === "none" || (raw === undefined && !d.node.mayRun)) return ending("no value comes");
    if (raw === undefined) return this.#unseen(d, view);
    if (handle !== null) {
      const type = this.#ofValue(this.#values.of(kindBits(handle)), () => ({ kind: handle }) as TypePlan);
      this.#unsaid = false;
      const { value } = view.brought(d.value!, raw);
      const one = this.#met(value, type.node);
      const held = { value, type, path: [] };
      return { said: one, end: null, held, ask: () => ({ ...NOTHING, check: planAt(type, []) }), unsaid: this.#unsaid };
    }
    const { value, late } = view.brought(d.value!, raw, d.how === "elements");
    const type =
      kind.kind === "result" && !typed ? this.#returnedBeside(d, kind.fn, view) : this.#type(d.place, view);
    if (this.#lacksType(type.node, path)) return ending("no type around it");
    // (the place it was read from refused or checked away all of it, which was told there)
    if (late) return { ...ending("refused before"), ask: () => this.#asked(type, path) };
    this.#unsaid = false;
    // (the cells of a literal that alone decides the place are held to each other: `#cells`)
    this.#own =
      !typed && this.program.hasOf.has(d.value!) && type.trail !== undefined
        ? { literal: d.value!, from: path.length, trail: type.trail, site: d.site }
        : null;
    let one = this.#met(value, this.#downTo(type.node, path), path);
    this.#own = null;
    if (!typed && one.word !== "proved") {
      // (where nothing before it decided, the place takes what this store brings)
      const list = this.#storesBeside(d, view);
      const room = this.#room(this.#downTo(type.node, one.path));
      if (
        kind.kind !== "parameter" &&
        room.word === "not known" &&
        (list[0] === d || (list.length < 2 && !list.includes(d))) &&
        // (what comes from outside in it decides nothing, so a later store may)
        (((raw.has | value.has) & OPEN) === 0 || view.storesInto(d.place).length === 1)
      )
        return ending("decides");
      // (of a variable that every call shares, one call may have decided what another then brings)
      if ((view === this.#shared || this.#views.isOwn(d.place)) && type.trail?.decides(one.path, d.site) === true)
        one = { ...one, word: one.word === "wrong" ? "owed" : one.word, why: `own ${one.why}` };
    }
    const held = { value, type, path };
    return { said: one, end: null, held, ask: () => this.#asked(type, path), unsaid: this.#unsaid };
  }

  /** The stores of which nothing was said since the variable they read refused what comes, with that variable. */
  readonly #trusting: { readonly row: Placed; readonly all: Together; readonly from: PlaceId | undefined }[] = [];

  /** Of a value that the variable it is read from refused, the store into that variable tells; where none did, this one does. */
  #untold(): void {
    const told = new Set(this.#rows.map(({ place }) => place));
    for (const { row, all, from } of this.#trusting) {
      if (from !== undefined && told.has(from)) continue;
      const asks = this.#asksOf(all.answers);
      const [ask = NOTHING] = asks;
      const lacks = asks.length > 1 ? SAME : asksNothing(ask) ? NO_TYPE : null;
      this.#put({ ...row, ...(lacks === null ? ask : NOTHING), lacks, each: all.each }, said("owed", UNTOLD));
    }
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
      this.#met(this.#values.of(NULL), this.#type(place, this.#shared).node),
    );
  }

  /** The ways out of functions that give no value. */
  readonly #noValues: Definition[] = [];

  /**
   * What a store brings to which the walk found no way, as in a block behind an `exit` or in the code after one: what the
   * script itself writes there is that on any way, so a place of a known type can judge it. Else `undefined`.
   */
  #standsApart(d: Definition, view: Takes): Value | undefined {
    const value = this.#found.stood.get(d.value!);
    if (value === undefined || value === this.#values.nothing) return undefined;
    if (d.how === "elements" || !this.#values.closed(value)) return undefined;
    return this.#room(this.#downTo(this.#type(d.place, view).node, pathIn(d))).word === "known" ? value : undefined;
  }

  /** What a `return` is held to: the returns to which one call may come beside it (V30 §17). */
  #returnedBeside(d: Definition, fn: FunctionId, view: Takes): Type {
    const list = this.#storesBeside(d, view);
    const { parameters } = this.program.functionOf(fn);
    let known = this.#beside.get(view);
    if (known === undefined) this.#beside.set(view, (known = new Map()));
    const key = `${d.place} ${d.node.mayRun} ${this.#calls.testedBefore(d.node, parameters)}`;
    let made = known.get(key);
    if (made === undefined) {
      const theirs =
        known.size > MOST_RETURNS ? list : list.filter((s) => this.#calls.meet(s.node, d.node, parameters));
      if (theirs.length === list.length) made = this.#type(d.place, view);
      else {
        const trail = view.ofStores(
          theirs.flatMap((s) => {
            const value = view.offered(s);
            return value === null ? [] : [{ path: s.path, value, site: s.site }];
          }),
        );
        made = this.#typeOf(trail.level, trail);
      }
      known.set(key, made);
    }
    return made;
  }
  readonly #beside = new Map<Takes, Map<string, Type>>();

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
  #amongCells(literal: PlaceId, path: readonly string[]): boolean {
    let at = literal;
    for (const step of path) {
      const type = this.program.hasOf.get(at)?.[0]?.type;
      if (type === undefined) return false;
      const cell =
        type.kind === "object"
          ? type.properties?.find(({ name }) => propertyStep(name) === step)?.type
          : "element" in type && step === "element"
            ? type.element
            : undefined;
      if (cell?.kind !== "ref") return false;
      const defs = this.definitions.cellDefs.get(cell.place) ?? [];
      if (step === "element" && defs.length > 1) return true;
      if (defs.length !== 1 || defs[0]?.value === undefined) return false;
      at = defs[0].value;
    }
    return false;
  }

  /** Whether the stored literal itself decided all that its place takes at a path and below, by cells held to each other. */
  #ownFrom(path: readonly string[]): boolean {
    if (this.#own === null) return false;
    const { literal, from, trail, site } = this.#own;
    return this.#amongCells(literal, path.slice(from)) && trail.decidesAll(path, site);
  }

  /** A store that may run, and of which the walk does not say what it brings. */
  #unseen(d: Definition, view: Takes): Answer {
    const type = this.#type(d.place, view);
    const path = pathIn(d);
    const room = this.#room(this.#downTo(type.node, path));
    if (room.word === "any" || room.word === "undecided") return ending("decides");
    const ask = this.#asked(type, path);
    // (what stands behind code that always ends the script is checked where that can be, and stops no compile)
    if (asksNothing(ask) && !this.#found.came(d.node)) return ending("never");
    const held = { value: this.#values.unknown, type, path };
    return { said: said("owed", "no way", 0, path), end: null, held, ask: () => ask, unsaid: asksNothing(ask) };
  }

  /** Whether a value lands in a place whose written type says what it is, through the literals around it. */
  #lands(value: PlaceId): boolean {
    const type = this.#landing(value, this.#shared);
    return type !== null && this.#room(type.node).word !== "any";
  }

  /**
   * The part of a written type in which a value lands directly: by a store, an argument, a `return` or an `add`, through
   * the literals and defaults around it (ADR 0021 rule 7.3); `null` where it lands in none. With `any`, what a place
   * without a written type takes there counts too; with `beside`, before that, what the cells of a literal made of it.
   */
  // DEPTH: `DEEP`: each call goes to the literal around
  #landing(
    value: PlaceId,
    view: Takes,
    path: readonly string[] = [],
    depth = 0,
    any: boolean | "beside" = false,
  ): Type | null {
    if (depth >= DEEP) return null;
    const cell = any === "beside" ? this.#cellTypes.get(value)?.(view) : undefined;
    if (cell !== undefined) return path.reduce((at, step) => this.#partType(at, step), cell);
    const into = this.#standsFor(value);
    const through = into === undefined ? null : this.#landing(into, view, path, depth + 1, any);
    if (through !== null) return through;
    for (const { place, kind: does, how, path: own } of this.definitions.byValue.get(value) ?? []) {
      const { kind } = this.program.place(place);
      // (a list of which each element is added lands in the list itself)
      const each = how === "elements" ? [] : ["element"];
      if (kind.kind === "cell" || kind.kind === "property") {
        const step = kind.kind === "cell" ? each : [propertyStep(kind.name)];
        const around = this.#landing(kind.owner, view, [...step, ...path], depth + 1, any);
        if (around !== null) return around;
      } else {
        const level = any ? view.at(place, []) : null;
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

  /** What the elements of a literal take beside those that stand with it in a literal which itself lands nowhere. */
  #besideIn(literal: PlaceId, view: Takes): Type | null {
    const { top, path } = this.#outermost(literal);
    const seen = top === literal ? undefined : view.seen(top);
    const site = this.program.place(top).site;
    if (seen === undefined || site === null) return null;
    const { level } = view.ofStores([{ path: [], value: lasting(this.#values, seen), site }]);
    return this.#typeOf(view.downTo(level, [...path, "element"]));
  }

  /** The literal around all others in which a value stands, and the path to it in there; itself where it stands in none. */
  #outermost(value: PlaceId): { readonly top: PlaceId; readonly path: readonly string[] } {
    const path: string[] = [];
    let top = value;
    for (let depth = 0; depth < DEEP; depth += 1) {
      const kind = this.definitions.byValue.get(top)?.map(({ place }) => this.program.place(place).kind)[0];
      if (kind?.kind !== "cell" && kind?.kind !== "property") break;
      path.unshift(kind.kind === "cell" ? "element" : propertyStep(kind.name));
      top = kind.owner;
    }
    return { top, path };
  }

  /** The places into which a value comes directly, through the literals and defaults around it. */
  // DEPTH: `DEEP`: each call goes to the literal around
  #into(value: PlaceId, depth = 0): readonly PlaceId[] {
    if (depth >= DEEP) return [];
    const into = this.#standsFor(value);
    return [
      ...(into === undefined ? [] : this.#into(into, depth + 1)),
      ...(this.definitions.byValue.get(value) ?? []).flatMap(({ place }) => {
        const { kind } = this.program.place(place);
        return kind.kind === "cell" || kind.kind === "property" ? this.#into(kind.owner, depth + 1) : [place];
      }),
    ];
  }

  /** Whether a place takes every value of a type, `null` apart; one that nothing decides is of any. */
  #holds(place: Type, { node }: Type): boolean {
    if (this.#room(node).word === "undecided") return this.#room(place.node).word === "known";
    const value = "level" in node ? this.#levels.valueOf(node.level) : node.written;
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
  /** What the cells of a literal make in a view, by the value of each. */
  readonly #cellTypes = new Map<PlaceId, (view: Takes) => Type | undefined>();

  /** The cells of a literal, or the two sides of a join: each after the first is held to it. */
  #hold(
    parts: readonly {
      /** What it brings in a view; `null` for nothing. */
      readonly value: (view: Takes) => Value | null;
      readonly id: PlaceId;
      readonly site: SourceSite;
      readonly brings: Judged["brings"];
    }[],
    how: string,
    result: PlaceId,
    node: FlowNode,
    /** Whether a view has anything to hold to each other. */
    holds: (view: Takes) => boolean = () => true,
  ): void {
    if (parts.length < 2) return;
    // (what the cells make in a view, for every cell the same)
    const known = new Map<Takes, { readonly values: readonly (Value | null)[]; readonly trail: Trail; readonly type: Type } | null>();
    const heldIn = (view: Takes) => {
      let held = known.get(view);
      if (held === undefined) {
        const values = holds(view) ? parts.map(({ value }) => value(view)) : [];
        if (values.filter((value) => value !== null).length < 2) held = null;
        else {
          const trail = view.ofStores(
            values.flatMap((value, at) =>
              value === null ? [] : [{ path: [], value: lasting(this.#values, value), site: parts[at]!.site }],
            ),
          );
          // (the place that the whole comes to may take halves and `null` of another store: rule 1.2)
          const around = (this.#landing(result, view, ["element"], 0, true) ?? this.#besideIn(result, view))?.node;
          const level =
            around !== undefined && "level" in around ? this.#levels.pull(trail.level, around.level) : trail.level;
          held = { values, trail, type: this.#typeOf(level) };
        }
        known.set(view, held);
      }
      return held;
    };
    const rows = this.#views.about(node, parts.map(({ id }) => id), this.#into(result));
    for (const [at, part] of parts.entries()) {
      if (how === "literal cell") this.#cellTypes.set(part.id, (view) => heldIn(view)?.type);
      const all = this.#together(
        rows,
        node,
        (view) => {
          const held = heldIn(view);
          const value = held?.values[at] ?? null;
          if (held === null || value === null) return null;
          this.#unsaid = false;
          const brings = view.resolved(value);
          // (only the script's own value fits what it decided, and only where it decided all of it)
          const one =
            held.trail.decidesAll([], part.site) && this.#values.closed(value)
              ? DECIDED_IT.said
              : this.#met(brings, held.type.node);
          return {
            said: one,
            end: null,
            held: { value: brings, type: held.type, path: [] },
            ask: () => this.#asked(held.type, []),
            unsaid: this.#unsaid,
          };
        },
        { shared: true, named: true },
      );
      const row = { how, site: part.site, node, place: null, value: part.id };
      if (all.end !== null) continue;
      if (all.said.word === "proved") {
        this.#proved(row, all);
        continue;
      }
      const { check, parts: below, needs, lacks, bad, each } = all;
      const brings = at === 0 ? null : part.brings;
      this.#put({ ...row, each, check, parts: below, needs, lacks, calls: bad, brings }, all.said);
    }
  }

  #cells(): void {
    const { program, definitions } = this;
    for (const [cell, defs] of definitions.cellDefs) {
      const { kind } = program.place(cell);
      const [first] = defs;
      if (first === undefined || kind.kind !== "cell" || this.#lands(kind.owner)) continue;
      this.#hold(
        defs.flatMap((d) =>
          d.value === undefined
            ? []
            : [{ id: d.value, site: d.site, brings: d, value: (view: Takes) => this.#cellIn(d, view) }],
        ),
        "literal cell",
        kind.owner,
        first.node,
      );
    }
  }

  /** What a cell of a literal brings in a view, without what the place it is read from refused; `null` for nothing. */
  #cellIn(d: Definition, view: Takes): Value | null {
    const seen = this.#seen(d, view);
    if (seen === "none") return null;
    // (a cell that may be made and of which the walk says nothing is one of an unknown kind)
    if (seen === undefined) return d.node.mayRun && this.#found.came(d.node) ? this.#values.unknown : null;
    if (view.brought(d.value!, seen, d.how === "elements").late) return this.#values.nothing;
    return d.how === "elements" ? seen : view.leaf(d.value!, seen, false);
  }

  #joins(): void {
    const { program } = this;
    for (const c of program.constraints) {
      const sides = c.kind === "operation" ? joinOperands(c) : null;
      if (sides === null || c.kind !== "operation" || this.#lands(c.result)) continue;
      const node = program.exprAt(c.site);
      if (node === null) continue;
      const side = (id: PlaceId, view: Takes): Value | undefined => {
        const raw = view.seen(id);
        return raw === undefined ? undefined : view.brought(id, raw).value;
      };
      this.#hold(
        sides.map((id) => ({
          id,
          value: (view: Takes) => this.#calls.elementOf(side(id, view)!),
          site: program.place(id).site ?? c.site,
          brings: id,
        })),
        "join",
        c.result,
        node,
        (view) => {
          const kindsOf = sides.map((id) => {
            const whole = side(id, view);
            if (whole === undefined) return "none";
            const { kinds, marks } = view.resolved(whole);
            return (kinds & COLLECTIONS) !== 0 ? "one" : (marks & (OUTSIDE | UNKNOWN)) !== 0 ? "maybe" : "none";
          });
          return !kindsOf.includes("none") && kindsOf.includes("one");
        },
      );
    }
  }

  #partType({ node, plan, prefix }: Type, step: string): Type {
    return { node: this.#down(node, step), plan, prefix: { step, before: prefix } };
  }

  /**
   * The type of the place that a value comes from, whatever stands there now (V30 §18): a variable or a part of one, a
   * written result, a load's declared key, an element that a `get` or a removal gives; else what its own kinds make.
   * `null` for a value that the walk does not know.
   */
  *#typeBehind(value: PlaceId, view: Takes): CompileTask<Type | null> {
    const { program } = this;
    this.program.work.charge("momentSteps");
    const variable = program.occurrenceOf.get(value);
    if (variable !== undefined && !program.isHost(variable)) return this.#type(variable, view);
    const result = program.callSites.get(value)?.knownResult();
    if (result !== undefined && writtenOf(program.place(result).kind) !== null) return this.#type(result, view);
    const load = program.opOf.get(value);
    const declared = load?.kind === "load" ? this.#declaredType(load) : null;
    if (declared !== null) return declared;
    const step = this.#stepBehind(value);
    if (step !== null) {
      const owner = yield* compileChild(this.#typeBehind(step.owner, view));
      // (of what only data from outside stands in, its own kinds say as much)
      if (owner !== null && this.#room(owner.node).word === "known") return this.#partType(owner, step.step);
    }
    const seen = view.seen(value);
    if (seen === undefined) return null;
    const site = program.place(value).site!;
    return this.#typeOf(view.ofStores([{ path: [], value: lasting(this.#values, seen), site }]).level);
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
    const { node } = type;
    if ("level" in node) return this.#typeOf(this.#levels.maybeAny(node.level));
    if (node.written === null) return type;
    return this.#ofValue(
      this.#values.with(node.written, { kinds: node.written.kinds | NULL }),
      (path) => {
        const own = planAt(type, path);
        return own === null || path.length > 0 ? own : orNull(own);
      },
    );
  }

  /** What stands in for a value that is not there: it is held to what that value's place takes, else to its own kind. */
  #fallbacks(): void {
    const { program } = this;
    const wrong = new Set(this.#rows.flatMap(({ word, value }) => (word === "wrong" ? [value] : [])));
    for (const c of program.constraints) {
      const right = standsIn(c);
      // (where the store of it is an error, that says it all)
      if (right === undefined || !("result" in c) || wrong.has(c.result)) continue;
      const node = program.exprAt(c.site);
      const site = program.place(right).site ?? c.site;
      const about = (values: readonly PlaceId[], places: readonly PlaceId[]): Rows =>
        node === null
          ? { list: [{ view: this.#shared, given: null, facts: new Map(), first: null, sites: () => [] }], needed: new Set() }
          : this.#views.about(node, values, places);
      const at = node ?? program.flow.nodes[0]!;
      const row = { how: "fallback", site, node, place: null, value: right };
      // (a computed key decides nothing, so its default is held to what the others made of the place: V30 §§12, 25, #8505)
      if (c.kind === "load" && c.key === null) {
        const received = this.#together(
          about([right, this.#outermost(c.result).top], this.#into(c.result)),
          at,
          (view) => this.#received(c.result, right, view),
          { shared: true, named: true },
        );
        if (received.said.word === "wrong") {
          const { check, parts, needs, bad, each } = received;
          this.#put({ ...row, each, check, parts, needs, lacks: null, calls: bad }, received.said);
          continue;
        }
      }
      const left = c.kind === "fallback" ? c.left : c.kind === "get" ? c.receiver : null;
      const rows = about(left === null ? [right] : [right, left], []);
      const ask = (always: boolean): Together =>
        this.#together(rows, at, (view) => this.#standsInFor(c, right, left, view, always), { shared: true, named: true });
      let all = ask(false);
      // (where no call needs it, it is still an error where it fits in none: V30 §18)
      if (all.answers.length === 0) {
        all = ask(true);
        if (all.said.word !== "wrong" || all.answers.some(({ own }) => own.said.word !== "wrong")) continue;
      }
      if (all.end !== null) continue;
      if (all.said.word === "proved") {
        this.#proved(row, all);
        continue;
      }
      const { check, parts, needs, bad, each } = all;
      const lacks = c.kind === "operation" && all.lacks === NO_TYPE ? null : all.lacks === NO_TYPE ? UNSAID : all.lacks;
      this.#put({ ...row, each, check, parts, needs, lacks, calls: bad }, all.said);
    }
  }

  /** What one view says of the default of a load with a computed key, by the type of the place that receives it. */
  #received(loaded: PlaceId, right: PlaceId, view: Takes): Answer | null {
    const raw = view.seen(right);
    if (raw === undefined) return null;
    const type = this.#landing(loaded, view) ?? this.#landing(loaded, view, [], 0, "beside");
    if (type === null) return ending("no type around it");
    const { node } = type;
    const value = this.#widened(right, view.brought(right, raw).value);
    // (what the others made of it holds as if it were written: a default widens nothing)
    const one = this.#met(value, "level" in node ? { written: this.#levels.valueOf(node.level) } : node);
    if (one.word !== "wrong") return ending("no type around it");
    return { said: one, end: null, held: { value, type, path: [] }, ask: () => this.#asked(type, []), unsaid: false };
  }

  /** The default of a load, where it is a parameter: a fractional argument makes that a number in every call (V30 §11). */
  #widened(right: PlaceId, value: Value): Value {
    const { program } = this;
    const variable = program.occurrenceOf.get(right);
    return variable !== undefined &&
      program.place(variable).kind.kind === "parameter" &&
      (value.marks & (MIXED | EITHER)) === MIXED &&
      value.kinds === (WHOLE | FRACTION)
      ? this.#values.with(value, { marks: value.marks & ~MIXED })
      : value;
  }

  /** What one view says of the value that stands in for the result of `c`; `null` where it never does, but for `always`. */
  #standsInFor(
    c: CoreConstraint & { readonly result: PlaceId },
    right: PlaceId,
    left: PlaceId | null,
    view: Takes,
    always: boolean,
  ): Answer | null {
    const landing = this.#landing(c.result, view);
    let reads = c.kind === "load";
    let type: Type | null = null;
    if (c.kind === "fallback" || c.kind === "get") {
      const behind = runCompileTask(this.#typeBehind(left!, view));
      type = behind === null || c.kind === "fallback" ? behind : this.#partType(behind, "element");
    } else if (c.kind === "load") type = this.#declaredType(c);
    else if (c.kind === "operation") {
      const { family, name } = c.contract;
      const conversion = family === "conversion" ? conversionCategory(name) : undefined;
      reads = conversion?.kind === "parses";
      if (reads) type = landing;
      const result =
        conversion?.kind === "converts" ? conversion.result : family === "builtin" ? builtinResult(name) : undefined;
      if (type === null && result === undefined) return null;
      type ??= this.#ofValue(this.#values.of(tagBits(result!), { element: this.#values.outside }), () => null);
    }
    const raw = view.seen(right);
    if (type === null || raw === undefined) return null;
    const brought = view.brought(right, raw).value;
    const value = c.kind === "load" ? this.#widened(right, brought) : brought;
    const open = UNKNOWN | OUTSIDE | SUMMED;
    const stood = c.kind === "fallback" ? view.seen(left!) : undefined;
    // (nothing stands in for a value that a call surely has there)
    if (stood !== undefined && view !== this.#shared && !always) {
      const { kinds, marks } = view.resolved(stood);
      if ((kinds & NULL) === 0 && (marks & open) === 0) return null;
    }
    // (a written place that holds what it stands in for says itself what it takes: ADR 0021 rule 7.3)
    const lands =
      landing !== null &&
      (c.kind !== "load" || c.key === null || planAt(landing, [])?.kind === "union") &&
      this.#holds(landing, type);
    const taken = this.#standIn(lands ? landing : type);
    this.#unsaid = false;
    let one = this.#met(value, taken.node);
    const unsaid = this.#unsaid;
    const held = { value, type: taken, path: [] };
    const answer = (said: Said): Answer => ({ said, end: null, held, ask: () => this.#asked(taken, []), unsaid });
    if (one.word === "proved") return answer(one);
    // (a `null` stands in for a value of any type)
    if (value.kinds === NULL && (value.marks & open) === 0) return ending("no value");
    if (unsaid) {
      // (a written type that takes what stands in says so itself: what it stands in for is judged where that is stored)
      this.#unsaid = false;
      if (landing !== null && this.#met(value, this.#standIn(landing).node).word === "proved" && !this.#unsaid)
        return ending("no value");
      // (what stands in for a value of an unknown type is of any: the result holds it, and who takes that judges it, V30 §18)
      return one.why === UNTAKEN ? ending("no type around it") : answer({ ...one, word: "owed" });
    }
    if (one.why === "not known" && (value.marks & SUMMED) === 0) one = { ...one, word: "owed" };
    // (code that no value passes the test before never runs: ADR 0021 rule 1.11)
    if (stood !== undefined && (stood.marks & UNMET) !== 0) one = { ...one, word: "owed" };
    // (the store into that place is judged itself, and checks the same; that of a load says nothing of its default)
    if (lands && !reads && one.word === "owed") return ending("no value");
    return answer(one);
  }

  /** A speaker's built-in fields, by their domains; the run checks each where it is set. */
  #fields(): void {
    const { program } = this;
    for (const c of program.constraints) {
      if (c.kind !== "speakerStore" || c.role === "start value") continue;
      if (!program.fieldStores.has(siteKey(c.site))) continue;
      const domain = SPEAKER_FIELD_DOMAINS.get(c.property);
      const raw = this.#shared.seen(c.value);
      if (domain === undefined || raw === undefined) continue;
      const { value } = this.#shared.brought(c.value, raw);
      const kindsOf = (one: Value | null): readonly string[] =>
        one === null
          ? []
          : [
              ...kindsIn(one.kinds),
              ...((one.marks & (UNKNOWN | OUTSIDE | SUMMED)) === 0 ? [] : ["unknown"]),
            ];
      const judge = (v: Value) => speakerFieldVerdict(domain, kindsOf(v), kindsOf(v.element));
      let found = judge(value);
      const load = program.opOf.get(c.value);
      if (load?.kind === "load" && load.key === null && load.fallback !== null) {
        const given = this.#shared.seen(load.fallback);
        if (given !== undefined && judge(this.#shared.brought(load.fallback, given).value) === "outside")
          found = "outside";
      }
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

/** What one view says of a value. */
interface Answer {
  readonly said: Said;
  /** How it ends where that is no word; it counts as proved. */
  readonly end: End | null;
  /** The value, the type that it was held to, and the path at which it comes into that; `null` where it was not. */
  readonly held: { readonly value: Value; readonly type: Type; readonly path: readonly string[] } | null;
  /** What a check of it has to ask in this view. */
  readonly ask: () => Asked;
  /** Whether the type that it was held to is not known. */
  readonly unsaid: boolean;
}
const ending = (end: End): Answer => ({ said: FITTING, end, held: null, ask: () => NOTHING, unsaid: false });

/** What all views that have a say in it say of a value. */
interface Together extends Asked {
  readonly said: Said;
  readonly end: End | null;
  /** Why no one check settles it for all of them. */
  readonly lacks: string | null;
  /** The calls that bring what does not fit, where others do not. */
  readonly bad: readonly WrongCall[];
  readonly decider: Judged["decider"];
  readonly deciders: Judged["deciders"];
  /** What each call says, where all are known. */
  readonly each: { readonly rows: Rows; readonly node: FlowNode; readonly answers: Together["answers"] } | undefined;
  readonly answers: readonly { readonly row: Row; readonly own: Answer }[];
}

/** The path in its place at which a store lands. */
const pathIn = ({ kind, path }: Pick<Definition, "kind" | "path">): readonly string[] =>
  kind === "add" ? [...path, "element"] : path;

/** What stands in for the result of a constraint where that is not there. */
function standsIn(c: CoreConstraint): PlaceId | undefined {
  if (c.kind === "fallback") return c.right;
  if (c.kind === "get" || c.kind === "load") return c.fallback ?? undefined;
  return c.kind === "operation" ? defaultOf(c) : undefined;
}

/** A test of the kind of what a variable holds (`Judge.#guardsIn`). */
interface Guard {
  readonly value: PlaceId;
  readonly type: Value;
  /** Whether the code behind it runs where the test does not hold. */
  readonly negated: boolean;
}

/** The part of a written type at a path, for a check. */
export const writtenAt = termAt;
