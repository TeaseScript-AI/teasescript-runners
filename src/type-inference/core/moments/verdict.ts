import { compileChild, type CompileTask, runCompileTask } from "../../../compile-continuation.js";
import { writeJson } from "../../../compiler/javascript/json.js";
import type { TypePlan } from "../../../plan/model.js";
import { SPEAKER_FIELD_DOMAINS, SPEAKER_FIELD_TAKES, SPEAKER_NAME_LISTS, speakerFieldVerdict } from "../../../speaker-terms.js";
import { ANY_VALUE, kindPlan } from "../../../type-plans.js";
import type { ValueKind } from "../../../values/value-kinds.js";
import type { FunctionId, PlaceId, SourceSite, TypeTerm } from "../../graph.js";
import { keepText } from "../budget.js";
import { defaultOf, termAt, writtenOf } from "../contract.js";
import type { Definition, DefinitionIndex } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import { builtinResult, conversionCategory, methodCategory } from "../method-categories.js";
import { FRACTION, kindBits, NULL, tagBits, WHOLE } from "../narrowing/kind-bits.js";
import { type CoreConstraint, type CoreProgram, joinOperands, siteKey } from "../program.js";
import { propertyStep } from "../projection-steps.js";
import { keyDeclaration, type LoadConstraint, storageKeyIndex } from "../storage/key-index.js";
import { transferOf } from "../result.js";
import {
  Account,
  Decided,
  Elsewhere,
  type End,
  Ledger,
  Nothing,
  type Openness,
  type Storing,
  Unasked,
  Unreached,
} from "./evidence.js";
import type { InCall } from "./in-call.js";
import { amongOf, kindOf, kindOfEach, type Level, type Levels, oneOf, orNull, type PartType } from "./levels.js";
import { find, type Fold, folded, type Held, pairOf } from "./maps.js";
import { momentsOf } from "./moments.js";
import { pathOf, STEPS } from "./paths.js";
import type { Lacking } from "./speakers.js";
import { CopyUses, type Decider, lasting, type Takes, type Trail } from "./takes.js";
import { typeValue } from "./types.js";
import {
  COLLECTIONS,
  DEFAULTED,
  DICT,
  EITHER,
  LIST,
  MIXED,
  kindsIn,
  NULLED,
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
  isOnly,
  namedKinds,
  namedBare,
} from "./values.js";
import type { CallNumbers, Row, Rows, Views } from "./views.js";
import type { Found } from "./walk.js";

/*
 * TRIAL (`pj-switch`). The one verdict on every value that a place takes: what the walk says stands there, against what
 * the place takes (`takes.ts`), level by level. What goes without a word has an account (`evidence.ts`), so only what is
 * owed or wrong is given back.
 *
 * Each question is asked of the views that `Views` names for it: one for each call that may come there, where it hangs on
 * what a call brings, else the one for all. One view answers for the store, for what it reads and for its check
 * (`#judged`); only what the views have answered is put together (`#together`).
 */

type Word = "owed" | "wrong";

/** That a value does not fit, or that nobody can say that it does. */
interface Short {
  readonly word: Word;
  readonly why: string;
  readonly misfits: readonly ValueKind[];
  readonly path: readonly string[];
}
type Said = Account | Short;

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
  /** Whether nobody can say what some part of it takes: a check lets through whatever a value has there. */
  readonly isLost?: boolean;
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

/** What takes a value where no definition does: a definition has a form of its own (`Definition.how`). */
export type JudgedForm = "literal cell" | "join" | "fallback" | "speaker field" | "key";

export interface Judged extends Asked {
  /** A speaker initializer or an add through a temporary speaker can lack a surrounding variable store. */
  readonly onSpeaker?: boolean;
  /** The speakers the store may reach whose blocks do not declare the property `name`. */
  readonly undeclared?: { readonly name: string; readonly speakers: Lacking["speakers"] };
  /** First direct use of a conflict that reaches this path only on a later lap (V30 §12). */
  readonly firstUse?: SourceSite;
  /** What takes the value: a definition's own form, or a `JudgedForm`. */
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
  /** The calls that need this check, grouped by the view that judged them. */
  readonly warningCalls: readonly Row["sites"][];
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
  /** Of a default that a call gives the load of a key: the key, what the default makes of it, and `check` what it was. */
  readonly key: { readonly name: string; readonly loaded: TypePlan; readonly earlier: SourceSite } | null;
}

const DEEP = 14;
const NO_DECIDERS: ReadonlyMap<SourceSite, SourceSite> = new Map();

/** What has a value stored: a definition that takes something away brings nothing. */
type Store = Definition & { readonly value: PlaceId };
const isStore = (d: Definition): d is Store => d.value !== undefined && (d.kind === "whole" || d.kind === "add");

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
  Partial<Pick<Judged, "at" | "calls" | "decider" | "deciders" | "parts" | "needs" | "brings" | "key" | "onSpeaker" | "undeclared" | "firstUse">> & {
    /** What each call says of it, by which a check can be chosen where they ask different ones (`SAME`). */
    readonly each?: Together["each"];
  };

/** Whether the check of each proved value is laid too, without a word (TRIAL): a play that stops at one shows a false proof. */
const CHECKS_PROVED = false;

/** The returns that are held each to those beside it alone; of a program with more, all of a function are (TRIAL). */
const MOST_RETURNS = 4096;
/** Whatever nobody knows, of a value or of a part that its place has a type for, is owed. */
const proved = (said: Account): Met => ({ said, unsaid: false });
const open = (why: Openness): Account => Account.of("open", why);
const fits = (value: Value, node: Node): Met =>
  proved(Account.of("fits", { value, takes: "level" in node ? node.level : node.written }));
const worse = (a: Met, b: Met): Met =>
  b.said.word === "proved"
    ? a
    : a.said.word === "proved"
      ? b
      : { said: worst(a.said, b.said), unsaid: a.unsaid || b.unsaid };
/** What is said of a part, from its owner. */
const from = (step: string, met: Met): Met => {
  const { said } = met;
  return said.word === "proved" ? met : { ...met, said: { ...said, path: [step, ...said.path] } };
};
const RANK: Readonly<Record<Said["word"], number>> = { proved: 0, owed: 1, wrong: 2 };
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
): Short => ({ word, why, misfits: kindsIn(misfits), path });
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
  readonly #calls: InCall;
  readonly #written = new Map<PlaceId, Value>();
  readonly #rows: Judged[] = [];
  /** The paths at which the last comparisons met a type that is not known. */
  #unsaid = false;
  readonly #ledger = new Ledger();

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
  }

  public all(): readonly Judged[] {
    const { definitions, program } = this;
    const every = [...definitions.byKey.values()].flat();
    for (const d of every) if (d.how === "no-value") this.#ledger.enter(d, [], this.#withoutValue(d));
    // (what goes once through each definition, each constraint and the nodes)
    program.work.charge("momentSteps", definitions.byKey.size + program.constraints.length);
    // (a call that never comes back does enter its function: its arguments are stores as any others)
    const dead = [...definitions.deadArguments.values()].flat();
    const { spender } = program.work;
    for (const d of [...definitions.storeDefs, ...definitions.transferDefs, ...dead]) {
      if (!isStore(d)) continue;
      program.work.spender = program.spenderOf(d.node);
      this.#enter(d);
    }
    program.work.spender = spender;
    this.#cells();
    this.#joins();
    this.#fallbacks();
    this.#keys();
    this.#untold();
    this.#ledger.settle(every.filter((d) => isStore(d) && d.orig === undefined));
    this.#number();
    return this.#rows;
  }

  // What stands there

  #seen(d: Store, view: Takes): Value | Nothing | undefined {
    const value =
      view.seen(d.value) ?? (d.how === "parameter default" ? this.#found.stood.get(d.value) : undefined);
    if (value === undefined || d.how !== "elements") return value;
    // (data from outside has elements of which nobody says anything)
    return Nothing.elementsOf(value) ?? this.#calls.elementOf(value);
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
    if (written === null || !written.known) return node;
    const part = this.#partOf(written, step);
    // (what a written type leaves open takes anything: `object` says nothing of its properties)
    return {
      written: part === null && (written.marks & PARTIAL) !== 0 ? this.#values.fromOutside("of a type that takes any value") : part,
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
        isLost: this.#levels.isLost(node.level),
      };
    }
    const { written } = node;
    if (written === null) return { word: "none", kinds: 0 };
    if (written.outside) return { word: "any", kinds: 0 };
    if (written.unknown) return { word: "deeper", kinds: 0 };
    return { word: "known", kinds: written.kinds, written: true };
  }

  #type(place: PlaceId, view: Takes): Type {
    return this.#writtenType(place) ?? this.#typeOf(view.at(place, [])!, view.trailOf(place));
  }

  // The comparison

  /** Compare exact record levels without converting a deep copy back to a bounded value. */
  #recordFits(source: Level, target: Level): Said | null {
    const pending: { source: Level; target: Level; prefix?: Prefix }[] = [{ source, target }];
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      this.#levels.charge();
      if (at.source === at.target) continue;
      const { taken } = at.source;
      if (taken.answer !== "decided" || at.target.taken.answer !== "decided") return null;
      const value = this.#values.of(kindBits(taken.kind));
      const met = this.#here(value, this.#room({ level: at.target }));
      if (met !== null) {
        if (met.said.word !== "wrong") return null;
        const path: string[] = [];
        for (let p = at.prefix; p !== undefined; p = p.before) path.push(p.step);
        return { ...met.said, path: path.reverse() };
      }
      for (const key of this.#levels.stepsBelow(at.source))
        pending.push({
          source: this.#levels.down(at.source, key),
          target: this.#levels.down(at.target, key),
          prefix: { step: key, before: at.prefix },
        });
    }
    return Account.of("fits", { value: source, takes: target });
  }

  /** What a value is against the level of a place that takes it at `path`. */
  #met(value: Value, node: Node, path: readonly string[] = []): Said {
    if (this.#isDecider(value, node)) return fits(value, node).said;
    const room = this.#room(node);
    let met = this.#here(value, room);
    if (met?.said.why === "outside" && value.parts !== null)
      met = worse(met, this.#comparedBelow(value, node));
    met ??= this.#own === null ? this.#comparedBelow(value, node) : this.#belowOwn(value, node, path);
    this.#unsaid ||= met.unsaid;
    const { said } = met;
    return said.word === "proved" ? said : { ...said, path: [...path, ...said.path] };
  }

  /** Whether a closed value like this one decided what is taken there: it fits as it is. */
  #isDecider(value: Value, node: Node): boolean {
    if (!("level" in node) || node.level.source === null || !this.#values.closed(value)) return false;
    return node.level.source === this.#values.plain(value);
  }

  /** What the kinds of a value say against a level, or `null` where they fit: then its parts decide. */
  // NOT KNOWN (value): asked below, before a kind proves anything
  #here(value: Value, room: Room): Met | null {
    const { marks } = value;
    const [kinds, bare] = value.unknown ? [0, 0] : [namedKinds(value), namedBare(value)];
    if (room.word === "any") return proved(open("takes anything"));
    if (room.word === "undecided") return proved(open("nothing decides it"));
    if (room.word === "deeper") return { said: said("owed", "deeper than a value is followed"), unsaid: false };
    if (room.word === "each call") {
      const unsure = UNKNOWN | SUMMED | OUTSIDE | UNMET | EITHER;
      room = { ...room, word: (marks & unsure) === 0 && (kinds & ~room.kinds) === 0 ? "known" : "not known" };
    }
    const owed = (why: string, misfits = 0): Met => ({ said: said("owed", why, misfits), unsaid });
    const wrong = (why: string): Met => ({ said: said("wrong", why, bad), unsaid });
    // (past a limit neither the value nor the type says what stands there: no check would, and a limit is no permission)
    const unsaid = room.word === "not known" || (room.isLost === true && value.unknown);
    const bad = kinds & ~room.kinds;
    if (value.unknown || (marks & SUMMED) !== 0) return owed("not known");
    // (its parts say it: `#unsaidParts`)
    if (room.word === "parts") return null;
    if (room.word !== "known") return owed(UNTAKEN);
    let good = kinds & room.kinds & ~NULL;
    // (a number is what a whole number's place never takes, whatever it holds: V30 §12. Another way may bring a whole one)
    const mixed = (marks & (MIXED | EITHER)) !== 0;
    if ((bad & FRACTION) !== 0 && !mixed) good &= ~WHOLE;
    // (where a `null` of the script's own and one from outside can both reach it, the written one decides: V30 §12)
    if ((marks & (NULLED | UNMET)) === NULLED && (bad & bare & NULL) !== 0) return wrong(BARE);
    if (value.outside && ((marks & DEFAULTED) === 0 || good !== 0)) return owed("outside", bad);
    if (kinds === 0) {
      const nothing = Nothing.in(value);
      return nothing === null ? owed("outside") : proved(Account.of("brings nothing", nothing));
    }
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
    if (this.#isDecider(whole, node)) return fits(whole, node);
    const here = this.#here(whole, this.#room(node));
    // A test can prove a field conflict even while the rest of the record still needs a check.
    if (here !== null && (here.said.why !== "outside" || whole.parts === null)) return here;
    if (whole.depth === 1 && !whole.outside && (whole.marks & PARTIAL) === 0) return fits(whole, node);
    const value = this.#values.bareOfRefs(whole);
    const known = "level" in node ? this.#comparedWith.level : this.#comparedWith.written;
    const pair = pairOf(value, "level" in node ? node.level : node.written!);
    let made = known.get(pair);
    if (made === undefined) {
      this.program.work.charge("momentSteps");
      made = this.#comparedBelow(value, node);
      if (here !== null) made = worse(here, made);
      known.set(pair, made);
    }
    return made;
  }

  /** The memories for the parts of a value, by what is taken of a part that the place's own have none of. */
  readonly #folds = new Map<string, Map<number, Met>>();

  #fold(key: string, none: Met, each: Fold<Value, Held, Met>["each"]): Fold<Value, Held, Met> {
    let known = this.#folds.get(key);
    if (known === undefined) this.#folds.set(key, (known = new Map()));
    return { none, join: worse, known, each };
  }

  // NOT KNOWN (value): `#here` has judged the value itself; this compares its parts
  // DEPTH: `DEEPEST` times a map's 33: each call compares one level down
  #comparedBelow(value: Value, node: Node): Met {
    const { element, cells, parts, length } = value;
    const kinds = value.unknown ? 0 : namedKinds(value);
    const own = fits(value, node);
    let all = this.#unsaidParts(value, node) ?? own;
    if ((kinds & COLLECTIONS) !== 0 && element !== null) {
      const down = this.#down(node, "element");
      const key = "level" in down ? `cells ${down.level.id}` : `written cells ${down.written?.id ?? 0}`;
      all = worse(
        all,
        length !== null && cells !== null
          ? folded<Value, Held, Met>(
              cells,
              null,
              this.#fold(key, own, (cell) => from("element", this.#compared(cell, down))),
            )
          : from("element", this.#compared(element, down)),
      );
    }
    if (((kinds & OBJECT) === 0 && !value.outside) || parts === null) return all;
    const stepOf = (key: number): string => this.#values.nameOf(key);
    const each =
      (into: (step: string) => Node): Fold<Value, Held, Met>["each"] =>
      (part, _, key) => {
        const step = stepOf(key);
        return from(step, this.#compared(part, into(step)));
      };
    // (two owners whose parts are the same up to here take the same of them)
    const [key, theirs]: [string, Parameters<typeof folded<Value, Held, Met>>[1]] =
      "level" in node
        ? [`parts ${JSON.stringify(node.level.rest)}`, node.level.below]
        : [
            `written parts ${(node.written?.marks ?? 0) & (PARTIAL | UNKNOWN)} ${node.written === null}`,
            node.written?.parts ?? null,
          ];
    return worse(all, folded(parts, theirs, this.#fold(key, own, each((step) => this.#down(node, step)))));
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
  // NOT KNOWN (written): the kinds of a written type are its whole type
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
      const written = node.written!;
      const { element, parts } = written;
      kinds = written.unknown ? [] : kindsIn(namedKinds(written));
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

  /** A part that a place has a type for and of which nobody knows what the value has there; `null` where there is none. */
  #unsaidParts(value: Value, node: Node): Met | null {
    const { marks, element, parts } = value;
    if (!value.outside && (marks & PARTIAL) === 0) return null;
    const { trees } = this.#values;
    const has = (step: string): boolean => {
      // (beside data from outside, what is known of the elements is not all of them)
      if (step === "element") return value.known && ((value.kinds & COLLECTIONS) !== 0 || element !== null);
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
      (step) => !has(step) && (value.outside || step !== "element"),
    );
    return missing === undefined
      ? null
      : value.outside
        ? { said: said("owed", "outside"), unsaid: false }
        : { said: said("owed", "nobody knows this part of it", 0, [missing]), unsaid: false };
  }

  /** As `#comparedBelow`, where the literal being stored may itself have decided what its cells are held to. */
  // NOT KNOWN (value): `#here` has judged the value itself; this compares its parts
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
      const misses = !part.unknown && (part.outside || (part.kinds & ~room.kinds) !== 0);
      const decided =
        misses && (part.marks & SUMMED) === 0 && room.word === "known" ? this.#ownFrom(at) : null;
      if (decided !== null) return proved(Account.of("its cells decide", decided));
      return from(step, this.#here(part, room) ?? this.#belowOwn(part, own, at));
    };
    const { trees } = this.#values;
    const { element, cells, parts, length } = value;
    const held =
      value.unknown || (namedKinds(value) & COLLECTIONS) === 0 || element === null
        ? []
        : length !== null && cells !== null
          ? [...trees.entries(cells)].map(([, cell]) => cell)
          : [element];
    const named = value.unknown || (namedKinds(value) & OBJECT) === 0 ? [] : [...trees.entries(parts)];
    return [
      ...held.map((cell) => each(cell, "element")),
      ...named.map(([id, part]) => each(part, this.#values.nameOf(id))),
    ].reduce(worse, this.#unsaidParts(value, node) ?? fits(value, node));
  }

  // Call by call

  /**
   * What the views that `rows` name say of one value that comes to `node`; `judge` gives an account alone where one has no
   * part in it, and says nothing of the others.
   */
  #together(
    rows: Rows,
    node: FlowNode,
    judge: (view: Takes) => Answer | Account,
    /** Whether a call that brings what does not fit is an error, where others do not. */
    named = true,
  ): Together {
    const answers: { readonly row: Row; readonly own: Answer }[] = [];
    const apart: { readonly row: Row; readonly account: Account }[] = [];
    let all: Said | undefined;
    for (const row of rows.list) {
      // (a call that the tests of its arguments keep from there has no say, nor in the check)
      const own = this.#sayIn(row.view, node, judge);
      if (own instanceof Account) apart.push({ row, account: own });
      else {
        answers.push({ row, own });
        all = all === undefined ? own.said : worst(all, own.said);
      }
    }
    all ??= apart[0]!.account;
    const accounts = [
      ...answers.flatMap(({ own: { said } }) => (said.word === "proved" ? [said] : [])),
      ...apart.map(({ account }) => account),
    ];
    const each = answers.every(({ row }) => row.given !== null) ? { rows, answers, apart, node } : undefined;
    const alone = (said: Short): Together =>
      ({ ...NOTHING, said, lacks: null, bad: [], decider: null, deciders: NO_DECIDERS, each: undefined, answers, accounts });
    const left = all.word === "wrong" ? null : this.#leftOut(rows, node, judge);
    if (left !== null) return alone(left);
    if (all.word === "proved") {
      // (a check is made only where one is owed: a type may be as large as the program)
      const asks = CHECKS_PROVED ? this.#asksOf(answers) : [];
      const ask = asks.length === 1 ? asks[0]! : NOTHING;
      const lacks = asks.length > 1 ? SAME : null;
      return { ...ask, said: all, lacks, bad: [], decider: null, deciders: NO_DECIDERS, each, answers, accounts };
    }
    let bad: readonly WrongCall[] = [];
    const deciders = new Map<SourceSite, SourceSite>();
    const wrong = answers.filter(({ own }) => own.said.word === "wrong");
    if (wrong.length > 0 && answers.length > 1) {
      const every =
        wrong.length === answers.length ||
        wrong.some(({ own: { said } }) => said.why === BARE && [...said.misfits].every((kind) => kind === "null"));
      // (as on two ways: one call brings a whole number, another a number)
      if ((named || every) && all.why !== NOT_WHOLE) bad = this.#surely(rows, node, judge, deciders);
      if (bad.length === 0 && !every) {
        const left = this.#leftOut(rows, node, judge);
        if (left !== null) return alone(left);
        all = { ...all, word: "owed" };
      }
    }
    let asks = this.#asksOf(answers);
    if (asks.length > 1) {
      // (the check that some calls ask may stand where it lets through whatever the others bring)
      const asking = answers.filter(({ own }) => own.said.word !== "proved");
      const theirs = this.#asksOf(asking);
      const held = asking[0]!.own.held?.type;
      const passes = (own: Answer): boolean => this.#fits(own, held!) && this.#passes(own, theirs[0]!);
      if (theirs.length === 1 && held !== undefined && answers.every((each) => asking.includes(each) || passes(each.own)))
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
      const one = own.held?.type.trail?.decider(this.#levels, own.said.path) ?? null;
      by.set(one?.call?.first ?? one?.site, one);
    }
    const decider = by.size === 1 ? [...by.values()][0]! : null;
    return { ...(lacks === null ? ask : NOTHING), said: all, lacks, bad, decider, deciders, each, answers, accounts };
  }

  /**
   * What the default of a parameter does wrong where a call that leaves it out would come to `node`, whether or not there
   * is one: a default is checked once, at its function, against what the body needs (V30 §11). A place without a written
   * type needs its one kind, `null` and a half apart, where no call has a say in it.
   */
  #leftOut(rows: Rows, node: FlowNode, judge: (view: Takes) => Answer | Account): Short | null {
    const fn = rows.needed.size === 0 ? null : this.#views.around(node);
    if (fn === null) return null;
    for (const view of this.#views.leavingOut(fn, rows.needed)) {
      const own = this.#sayIn(view, node, judge);
      if (own instanceof Account || own.said.word !== "wrong" || own.held === null) continue;
      const { misfits, path } = own.said;
      const { node: taken, trail } = own.held.type;
      const isTyped = "written" in taken;
      if (!isTyped && (!rows.isFixed || (trail?.decider(this.#levels, path)?.call ?? null) !== null)) continue;
      if (!isTyped && misfits.some((kind) => kind === "null" || kind === "number")) continue;
      // (what may be `null` needs its check on every way: ADR 0021 rule 1.9)
      if ((isTyped && misfits.every((kind) => kind === "null")) || view.surelyComesTo(node)) return own.said;
    }
    return null;
  }

  /** What a view says of a value that comes to `node`: the account of the test that keeps its calls from there, if one does. */
  #sayIn(view: Takes, node: FlowNode, judge: (view: Takes) => Answer | Account): Answer | Account {
    const failed = view.keptFrom(node);
    return failed === null ? judge(view) : Account.of("the call does not come", failed);
  }

  /** Whether what one view brings passes the check that another asks, whatever it is. */
  #fits({ said, held }: Answer, type: Type): boolean {
    if (held === null) return said.why === "brings nothing" || said.why === "nobody comes";
    this.#unsaid = false;
    return this.#met(held.value, this.#downTo(type.node, held.path)).word === "proved" && !this.#unsaid;
  }

  /** Whether that check lets it through as a plan has it: `null`, and a half, only where it names them. */
  // NOT KNOWN (part): `#fits` stands beside it and asks the marks
  #passes({ held }: Answer, { needs }: Asked): boolean {
    return needs.every(({ path, kinds }) => {
      const part = path.reduce<Value | null>((at, step) => (at === null ? at : this.#partOf(at, step)), held?.value ?? null);
      const named = kinds.reduce((all, kind) => all | kindBits(kind), 0);
      return part === null || (!part.unknown && (namedKinds(part) & ~named) === 0);
    });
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
    judge: (view: Takes) => Answer | Account,
    deciders: Map<SourceSite, SourceSite>,
  ): readonly WrongCall[] {
    const fn = this.#views.around(node);
    if (fn === null) return [];
    const wrong: WrongCall[] = [];
    for (const { view, sites } of this.#views.surely(fn, rows.needed)) {
      const own = this.#sayIn(view, node, judge);
      if (own instanceof Account || own.said.word !== "wrong") continue;
      if (!view.surelyComesTo(node)) continue;
      const takes = own.held === null ? [] : this.#takenAt(this.#downTo(own.held.type.node, own.said.path));
      const by = own.held?.type.trail?.decider(this.#levels, own.said.path) ?? null;
      for (const site of sites()) {
        const call = { ...site, takes, misfits: own.said.misfits };
        wrong.push(call);
        if (by !== null) deciders.set(call, by.site);
      }
    }
    return wrong.sort(bySource);
  }

  /** The kinds that a level takes. */
  // NOT KNOWN (node.written): the kinds of a written type are its whole type
  #takenAt(node: Node): readonly ValueKind[] {
    if ("written" in node)
      return node.written === null || node.written.unknown ? [] : kindsIn(namedKinds(node.written));
    const { taken, nullable } = node.level;
    const kind = kindOf(taken) ?? kindOfEach(taken);
    return [...(kind === null ? [] : [kind]), ...(nullable ? (["null"] as const) : [])];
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
      if (key === undefined) {
        this.#askKeys.set(each, (key = writeJson(each)));
        keepText(this.program.work, key.length);
      }
      return key;
    });
    return `${own} ${theirs}`;
  }

  // The places

  #put(row: Placed & Pick<Judged, "check" | "lacks">, one: Short): Word {
    const { word, why, misfits, path } = one;
    const { each, ...own } = row;
    if (each !== undefined && row.lacks === SAME) this.#apart.push({ at: this.#rows.length, ...each });
    this.#rows.push({
      byCall: null,
      calls: [],
      warningCalls:
        word === "owed" && each !== undefined
          ? each.answers.filter(({ own }) => own.said.word !== "proved").map(({ row }) => row.sites)
          : [],
      decider: null,
      deciders: NO_DECIDERS,
      parts: [],
      needs: [],
      at: [],
      brings: null,
      key: null,
      isProved: false,
      ...own,
      word,
      why,
      misfits,
      path,
      // (a default is checked once, at its function, also where nothing calls that: ADR 0021 rule 1.11)
      runs: row.node?.mayRun !== false || (word === "wrong" && row.how === "parameter default"),
    });
    return word;
  }

  /** The rows of which each kind of call asks a check of its own. */
  readonly #apart: (NonNullable<Together["each"]> & { readonly at: number })[] = [];

  readonly #readers: {
    fn: FunctionId;
    result: PlaceId;
    rows: Rows;
    node: FlowNode;
    types: ReadonlyMap<Row, TypePlan | Account>;
  }[] = [];

  /** Without a written reader the default's own type decides, down to its elements and properties. */
  #reader(node: FlowNode, rows: Rows, result: PlaceId, fallback: PlaceId): void {
    if (rows.list.length < 2 || rows.list.some((row) => row.given === null)) return;
    for (
      let next = this.#calls.readerDefault(fallback);
      next !== undefined;
      next = this.#calls.readerDefault(next)
    )
      fallback = next;
    const types = new Map<Row, TypePlan | Account>();
    const distinct = new Set<string>();
    for (const row of rows.list) {
      const failed = row.view.keptFrom(node);
      if (failed !== null) {
        types.set(row, Account.of("the call does not come", failed));
        continue;
      }
      const behind = runCompileTask(this.#typeBehind(fallback, row.view, true));
      const type =
        behind === null
          ? null
          : "level" in behind.node
            ? this.#levels.planOf(behind.node.level, true)
            : planAt(behind, []);
      const reader = type === null || type.kind === "null" ? ANY_VALUE : type;
      types.set(row, reader);
      distinct.add(writeJson(reader));
    }
    if (distinct.size > 1)
      this.#readers.push({ fn: this.#views.around(node)!.id, result, rows, types, node });
  }

  #matches(rows: Rows, call: Row, row: Row): boolean {
    return [...rows.needed].every((each) => row.facts.get(each) === call.facts.get(each));
  }

  /** Says of each row of which the calls ask different checks which kind of call asks which (`ByCall`). */
  #number(): void {
    const asked = new Map<FunctionId, Set<PlaceId>>();
    const inside = this.#apart.map((one) => ({ ...one, fn: this.#views.around(one.node)!.id }));
    for (const { fn, rows } of [...inside, ...this.#readers]) {
      const own = asked.get(fn) ?? new Set();
      for (const each of rows.needed) own.add(each);
      asked.set(fn, own);
    }
    const { numbers, rowsOf } = this.#views.numbered(asked);
    const { readers } = momentsOf(this.program, this.definitions);
    for (const { fn, result, rows, types, node } of this.#readers) {
      const byNumber = rowsOf(fn)?.map((call) => {
        this.program.work.charge("momentSteps");
        const row = rows.list.find((one) => this.#matches(rows, call, one));
        const type = row && types.get(row);
        return type instanceof Account ? undefined : (type ?? "not judged");
      });
      if (byNumber === undefined || byNumber.includes("not judged")) {
        this.#put(
          { how: "fallback", site: this.program.place(result).site!, node, place: null, value: result, check: null, lacks: SAME },
          said("owed", "no reader for this call"),
        );
      } else readers.set(result, { numbers, types: byNumber as (TypePlan | undefined)[] });
    }
    for (const { at, fn, ...each } of inside) {
      const row = this.#rows[at]!;
      const asks = rowsOf(fn)?.map((kind) => this.#askIn(kind, each, row.why === UNTOLD));
      // (of a kind of call that nobody judged no check is known, so the row keeps saying that no one check settles it)
      if (asks !== undefined && !asks.includes("not judged"))
        this.#rows[at] = { ...row, byCall: { fn, asks: asks as ByCall["asks"], numbers } };
    }
  }

  /** What stands to be checked in one kind of call (`ByCall.asks`); with `all`, also where it was found to fit. */
  #askIn(
    call: Row,
    { rows, answers, apart }: NonNullable<Together["each"]>,
    all: boolean,
  ): ByCall["asks"][number] | "not judged" {
    this.program.work.charge("momentSteps");
    const isOf = ({ row }: { readonly row: Row }): boolean => this.#matches(rows, call, row);
    const own = answers.find(isOf)?.own;
    if (own === undefined) {
      const account = apart.find(isOf)?.account;
      if (account === undefined) return "not judged";
      return CHECKS_PROVED && account.why === "the call does not come" ? undefined : null;
    }
    if (own.said.word !== "proved") return own.ask();
    const ask = CHECKS_PROVED || all ? own.ask() : NOTHING;
    return asksNothing(ask) ? null : ask;
  }

  /** The accounts of a value that needs no check, with what one would ask. */
  #proved(
    row: Pick<Judged, "how" | "site" | "node" | "place" | "value"> & Partial<Pick<Judged, "at">>,
    account: Account,
    { check, parts, needs, lacks, each, accounts }: Together,
  ): End {
    if (CHECKS_PROVED && row.node?.mayRun !== false && (lacks !== null || !asksNothing({ check, parts, needs }))) {
      this.#put({ ...row, check, parts, needs, lacks, each }, said("owed", "proved"));
      this.#rows.push({ ...this.#rows.pop()!, isProved: true });
    }
    return [account, ...accounts];
  }

  #enter(d: Store): void {
    const { fields } = this.#calls;
    const targets = fields.destinations(d);
    const end = runCompileTask(this.#store(fields.takers(d)[0]! as Store));
    this.#ledger.enter(d, pathIn(d), end);
    for (const target of targets) if (target !== d) this.#ledger.enter(target, pathIn(target), end);
  }

  *#store(d: Store & { readonly cellOf?: Definition }): CompileTask<End> {
    const { program } = this;
    if (program.isHost(d.place)) return [Account.of("the run checks it", "a host variable")];
    const { kind } = program.place(d.place);
    const fields = this.#calls.fields;
    const name = fields.field(d);
    if (fields.mixed(d))
      return this.#put(
        { how: d.how, site: d.site, node: d.node, place: d.place, value: d.value, check: null, lacks: UNSAID },
        said("owed", "the receiver may be a speaker or another value"),
      );
    const lacking = name === undefined ? undefined : fields.lacking(d, name);
    if (name !== undefined && lacking !== undefined) {
      const row = {
        how: d.how, site: d.site, node: d.node, place: d.place, value: d.value, check: null, lacks: null,
        undeclared: { name, speakers: lacking.speakers },
      };
      if (lacking.all) return this.#put(row, said("wrong", "undeclared speaker property"));
      // (a deeper store and an add read the property first, and that read is warned of)
      if ((d.how === "property" || d.how === "compound") && d.kind === "whole" && pathIn(d).length === 0)
        this.#put(row, said("owed", "undeclared speaker property"));
    }
    if (name !== undefined && SPEAKER_FIELD_DOMAINS.has(name) && pathIn(d).length === 0)
      return this.#field(d, name);
    const handle = name !== undefined && SPEAKER_NAME_LISTS.has(name) && pathIn(d)[0] === "element"
      ? "string" : this.handleOf(d.node);
    if (handle === "own") return [Account.of("the run checks it", "a handle's own property")];
    const typed = writtenOf(kind) !== null;
    if (!typed && (d.how === "argument" || d.how === "parameter default")) return [open("each call types it")];
    const site = program.place(d.value).site ?? d.site;
    const at = pathIn(d);
    const whole = d.cellOf ?? d;
    const row = { how: d.how, site, node: d.node, place: d.place, value: d.value, at, brings: whole, onSpeaker: name !== undefined };
    const node = this.#views.standing(d);
    const receiver = fields.receiver(whole);
    const rows = this.#views.about(node, receiver === null ? [d.value] : [d.value, receiver], [d.place]);
    const all = this.#together(rows, node, (view) => {
      if (name === undefined) return this.#judged(d, handle, view);
      const choices = fields.takers(whole, (id) => view.seen(id));
      const answers = choices.map(({ place }) =>
        this.#judged(place === d.place ? d : { ...d, place }, handle, view),
      );
      const first = answers[0]!;
      if (answers.length === 1 || answers.every((answer) => answer.said.word === "proved")) return first;
      const same = answers.every((answer) => this.#keyOf(answer.ask()) === this.#keyOf(first.ask()));
      if (same) return answers.find((answer) => answer.said.word !== "proved")!;
      return { ...first, said: said("owed", "different speaker fields"), unsaid: true };
    }, !typed);
    let { said: one } = all;
    if (one.word === "proved") {
      const refused = all.accounts.flatMap(({ elsewhere }) => (elsewhere?.refusedAt == null ? [] : [elsewhere]));
      if (refused.length > 0) this.#trusting.push({ row, all, refused });
      return this.#proved(row, one, all);
    }
    if (!typed && d.cellOf === undefined && all.answers.length === 1 && d.node.mayRun && d.kind === "whole") {
      const { own, row: call } = all.answers[0]!;
      const later = this.#laterLap(d, own, call.view);
      if (later instanceof Account) return [later, ...all.accounts];
      if (later !== undefined)
        return this.#put({ ...row, firstUse: later.site, check: null, lacks: null, needs: all.needs }, later.said);
    }
    const returned = kind.kind === "result" && !typed;
    // (a cell that does not fit stops the script before the next is worked out: V30 §5)
    // A closed literal compared below the walk's cut has already answered for all of its cells.
    const exactConflict = one.word === "wrong" && this.#shared.ground.records.has(d.value);
    const compareCells = one.path.length > at.length || d.how === "elements";
    if (!exactConflict && compareCells && !returned && program.hasOf.has(d.value)) {
      const ends: End[] = [];
      for (const cell of this.#cellsOf(d, at, whole)) ends.push(yield* compileChild(this.#store(cell)));
      if (ends.includes("wrong")) return "wrong";
      if (ends.includes("owed")) return "owed";
    }
    // (a call gives one result: with no type for all calls there is none it can miss, and who reads it is not sure of it)
    const isOwn = (): End => [open("each call's result is its own"), ...all.accounts];
    if (kind.kind === "result" && all.lacks !== null && one.word === "owed") return isOwn();
    // (and a `return` of an unknown type leaves that call's result unknown: V30 §17)
    if (returned && one.word === "owed" && /(outside|not known)$/.test(one.why)) return isOwn();
    if (returned && one.word === "wrong" && !this.mustAgree(kind.fn))
      return this.#put({ ...row, check: null, lacks: CHOSEN }, { ...one, word: "owed" });
    const decides = all.answers.some(
      ({ row: { view }, own }) =>
        own.said.word !== "wrong" && view.trailOf(d.place)?.decides(this.#levels, one.path, d.site) === true,
    );
    if (all.answers.length > 1) one = { ...one, why: `per call ${one.why}` };
    const { check, parts, needs, lacks, bad, decider, deciders, each } = all;
    const brings = bad.length > 0 && decides ? null : whole;
    return this.#put({ ...row, each, check, parts, needs, lacks, calls: bad, decider, deciders, brings }, one);
  }

  #uses?: CopyUses;

  /** Compare the first copy separately. The walk joins later laps, whose conflicts belong at first use (V30 §12). */
  // NOT KNOWN (first): a part of a `closed` value, which is known down to its last part
  #laterLap(d: Definition, { held }: Answer, view: Takes): { site: SourceSite; said: Short } | Account | undefined {
    if (held === null || d.value === undefined || d.weak || !("level" in held.type.node)) return undefined;
    const from = this.#readOf(d.value);
    if (from?.root !== d.place || Math.abs(d.path.length - from.path.length) !== 1) return undefined;
    const deeper = d.path.length > from.path.length;
    const [short, long] = deeper ? [from.path, d.path] : [d.path, from.path];
    if (long.includes("element") || !short.every((step, i) => step === long[i])) return undefined;
    const stores = this.#shared.storesInto(d.place);
    const initial = stores.find((s) => s.how === "initializer");
    if (initial?.value === undefined || !this.program.hasOf.has(initial.value)) return undefined;
    const seed = this.#shared.seen(initial.value);
    if (seed === undefined || !this.#values.closed(seed)) return undefined;
    const part = (at: Value | null, step: string) => at === null ? null : this.#partOf(at, step);
    const first = from.path.reduce<Value | null>(part, seed);
    if (first === null || first.unknown || namedKinds(first) !== OBJECT) return undefined;
    const levelOf = (value: Value) =>
      runCompileTask(this.#levels.brought(this.#levels.nothing, value, this.#shared.ofRef));
    for (const other of stores) {
      // Rechecking a refused store may use another definition index over the same source sites.
      if (other === initial || siteKey(other.site) === siteKey(d.site)) continue;
      if (deeper || other.weak || other.path.length === 0 || other.node.loops.length !== 0) return undefined;
      const before = other.path.reduce<Value | null>(part, seed);
      const actual = other.value === undefined ? undefined : this.#shared.seen(other.value);
      if (before === null || actual === undefined || !this.#values.closed(actual) ||
          this.#compared(actual, { level: levelOf(before) }).said.word !== "proved") return undefined;
    }
    const level = this.#shared.downTo(deeper ? levelOf(seed) : held.type.node.level, d.path);
    const now = this.#compared(first, { level }).said;
    if (now.word === "wrong" && deeper)
      return { site: d.site, said: { ...now, path: [...d.path, ...now.path] } };
    if (now.word !== "proved" || (!deeper && !this.#values.closed(held.value))) return undefined;
    const step = long.at(-1)!;
    const conflicts: Short[] = [];
    // A downward move adds one step to the source path on each lap. The reverse move consumes one.
    const pending: { level: Level; path: string[] }[] = [{ level, path: [] }];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const { level: own, path } = next;
      this.#levels.charge();
      for (const key of this.#levels.stepsBelow(own))
        pending.push({ level: this.#levels.down(own, key), path: [...path, key] });
      if (own.taken.answer !== "decided" || path.length === 0) continue;
      let suffix = path;
      let whole: Value | null = first;
      for (;;) {
        this.#levels.charge();
        if (deeper) {
          if (suffix[0] !== step) break;
          suffix = suffix.slice(1);
        } else {
          whole = part(whole, step);
          if (whole === null) break;
        }
        const value = suffix.reduce<Value | null>(part, whole);
        if (value === null) continue;
        const met = this.#here(value, this.#room({ level: own }));
        if (met === null || met.said.word === "proved") continue;
        if (met.said.word !== "wrong") return undefined;
        conflicts.push({ ...met.said, path: [...d.path, ...path] });
        break;
      }
    }
    if (conflicts.length === 0) return deeper ? now : undefined;
    const use = (this.#uses ??= new CopyUses(this.#shared)).first(d, conflicts);
    return use === null
      ? Account.of("later copies are unread", { store: d, view, first: now, paths: conflicts.map((c) => c.path) })
      : use;
  }

  /** What one view says of a store: what the value is there, against what the place takes there. */
  #judged(d: Store, handle: ValueKind | null, view: Takes): Answer {
    const { kind } = this.program.place(d.place);
    const typed = writtenOf(kind) !== null;
    const path = pathIn(d);
    const raw = this.#seen(d, view) ?? this.#standsApart(d, view);
    if (raw instanceof Nothing) return ending(Account.of("brings nothing", raw));
    if (raw === undefined) return this.#unseen(d, view);
    if (handle !== null) {
      const type = this.#ofValue(this.#values.of(kindBits(handle)), () => ({ kind: handle }) as TypePlan);
      this.#unsaid = false;
      const { value } = view.brought(d.value, raw);
      const one = this.#met(value, type.node);
      const held = { value, type, path: [] };
      return { said: one, held, ask: () => ({ ...NOTHING, check: planAt(type, []) }), unsaid: this.#unsaid };
    }
    const { value, late } = view.brought(d.value, raw, d.how === "elements");
    const type =
      kind.kind === "result" && !typed ? this.#returnedBeside(d, kind.fn, view) : this.#type(d.place, view);
    if (this.#lacksType(type.node, path)) return ending(open("nothing decides what stands around it"));
    // (the place it was read from refused or checked away all of it, which was told there)
    if (late) {
      const refused = Elsewhere.refusedBy(this.#readOf(d.value)!);
      return { ...ending(Account.of("another row says it", refused)), ask: () => this.#asked(type, path) };
    }
    this.#unsaid = false;
    // (the cells of a literal that alone decides the place are held to each other: `#cells`)
    this.#own =
      !typed && this.program.hasOf.has(d.value) && type.trail !== undefined
        ? { literal: d.value, from: path.length, trail: type.trail, site: d.site, view }
        : null;
    const record = path.length === 0 ? view.ground.records.get(d.value) : undefined;
    const exact = record === undefined || !("level" in type.node) ? null : this.#recordFits(record, type.node.level);
    let one = exact ?? this.#met(value, this.#downTo(type.node, path), path);
    if (typed && one.word === "owed") one = this.#ofSides(d.value, view, this.#downTo(type.node, path), path) ?? one;
    this.#own = null;
    if (!typed && one.word !== "proved") {
      if (one.word === "wrong")
        one = this.#behindTest(one, value, runCompileTask(view.behindTests(d.value, value)), this.#downTo(type.node, path));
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
        return ending(open("its first value is not known"));
      // (of a variable that every call shares, one call may have decided what another then brings)
      if ((view === this.#shared || this.#views.isOwn(d.place)) && type.trail?.decides(this.#levels, one.path, d.site) === true)
        one = { ...one, word: one.word === "wrong" ? "owed" : one.word, why: `own ${one.why}` };
    }
    // (where no check has a name, a value that passes no test before it needs none: ADR 0021 rule 1.11)
    if (one.word === "owed" && this.#unsaid) {
      const nobody = Unreached.unmet(value, d.node);
      if (nobody !== null) return ending(Account.of("nobody comes", nobody));
    }
    const held = { value, type, path };
    return { said: one, held, ask: () => this.#asked(type, path), unsaid: this.#unsaid };
  }

  /**
   * What does not fit of a list or set that `+` makes, by the lists it is made of: the elements of each come into it, so
   * one with a half in it brings that, whatever stands in the others (V30 §16).
   */
  // NOT KNOWN (own): leaves out a side that names no collection: only a certain misfit is told
  #ofSides(value: PlaceId, view: Takes, node: Node, path: readonly string[]): Short | null {
    const pending = [value];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const c = this.program.opOf.get(next);
      const sides = c?.kind === "operation" ? joinOperands(c) : null;
      if (sides !== null) pending.push(...sides);
      if (sides !== null || next === value) continue;
      const own = view.seen(next);
      if (own === undefined || own.unknown || (namedKinds(own) & COLLECTIONS) === 0 || own.length === 0) continue;
      const met = this.#met(own, node, path);
      if (met.word === "wrong") return met;
    }
    return null;
  }

  /** The stores of which nothing was said since the variable they read refused what comes, in some call. */
  readonly #trusting: { readonly row: Placed; readonly all: Together; readonly refused: readonly Elsewhere[] }[] = [];

  /** Of a value that the variable it is read from refused, the store into that variable tells; where none did, this one does. */
  #untold(): void {
    for (const { row, all, refused } of this.#trusting) {
      if (refused.every((each) => this.#ledger.hasTold(each))) continue;
      const asks = this.#asksOf(all.answers);
      const [ask = NOTHING] = asks;
      const lacks = asks.length > 1 ? SAME : asksNothing(ask) ? NO_TYPE : null;
      this.#put({ ...row, ...(lacks === null ? ask : NOTHING), lacks, each: all.each }, said("owed", UNTOLD));
    }
  }

  /** The cells of a literal that is stored, each as a store of its own at its part of the place. */
  #cellsOf(
    d: Store,
    path: readonly string[],
    whole: Definition,
  ): readonly (Store & { readonly cellOf: Definition })[] {
    const type = this.program.hasOf.get(d.value)?.[0]?.type;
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
                  } as Store & { readonly cellOf: Definition },
                ],
          ),
    );
  }

  /** A way out of a function that gives no value gives `null`, which a written result may not take (V30 §17). */
  #withoutValue(d: Definition): End {
    const { flow, work } = this.program;
    if (this.#writtenType(d.place) === null) return [open("each call's result is its own")];
    const bare = transferOf(d.site)?.kind === "bare";
    const ways = flow.predecessors(d.node).filter((from) => {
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
    const none = Unreached.by(d.node.mayRun && !this.#found.passes(d.node) ? [] : ways, d.node);
    if (none !== null) return [Account.of("nobody comes", none)];
    const { how, site, node, place } = d;
    const one = this.#met(this.#values.of(NULL), this.#type(place, this.#shared).node);
    if (one.word === "proved") return [one];
    return this.#put({ how, site, node, place, value: null, check: null, lacks: null }, one);
  }

  /**
   * What a store brings to which the walk found no way, as in a block behind an `exit` or in the code after one: what the
   * script itself writes there is that on any way, so a place of a known type can judge it. Else `undefined`, also of what
   * a test before it may have shown to be less.
   */
  #standsApart(d: Store, view: Takes): Value | undefined {
    const value = this.#found.stood.get(d.value);
    if (value === undefined || value === this.#values.nothing) return undefined;
    if (d.how === "elements" || !this.#values.closed(value)) return undefined;
    const read = [...this.#calls.leaves(d.value), ...this.#calls.cellsOf(d.value)].map((each) => this.#readOf(each)?.root);
    if (read.some((root) => root !== undefined && this.#found.mayBeLess(root))) return undefined;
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
  #own: (Storing & { readonly literal: PlaceId; readonly from: number }) | null = null;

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
  #ownFrom(path: readonly string[]): Decided | null {
    const own = this.#own;
    return own !== null && this.#amongCells(own.literal, path.slice(own.from)) ? Decided.by(own, path) : null;
  }

  /** A store of which the walk does not say what it brings. */
  #unseen(d: Definition, view: Takes): Answer {
    const nobody = Unreached.at(d.node, this.#found);
    if (nobody !== null && !d.node.mayRun) return ending(Account.of("nobody comes", nobody));
    const type = this.#type(d.place, view);
    const path = pathIn(d);
    const room = this.#room(this.#downTo(type.node, path));
    if (room.word === "any") return ending(open("takes anything"));
    if (room.word === "undecided") return ending(open("nothing decides it"));
    const ask = this.#asked(type, path);
    // (what stands behind code that always ends the script is checked where that can be, and stops no compile)
    if (nobody !== null && asksNothing(ask)) return ending(Account.of("nobody comes", nobody));
    const held = { value: this.#values.unknown, type, path };
    return { said: said("owed", "no way", 0, path), held, ask: () => ask, unsaid: asksNothing(ask) };
  }

  /** The place whose written type says what a value is, through the literals around it: its row judges the value. */
  #lands(value: PlaceId): Elsewhere | null {
    const type = this.#landing(value, this.#shared);
    return type !== null && this.#room(type.node).word !== "any" ? Elsewhere.into(this.#into(value)) : null;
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
      this.#met(this.#values.present(value), place.node).word === "proved"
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

  /**
   * What does not fit only because of a value that a test around the store rules out is not proved wrong: the check stays,
   * for the compiler follows such a test no further (V30 §13, the backpack).
   */
  #behindTest(said: Short, value: Value, left: Value, node: Node): Short {
    return left === value || this.#met(left, node).word === "wrong" ? said : { ...said, word: "owed", why: "behind a test" };
  }

  /** The cells of a literal, or the two sides of a join: each after the first is held to it. Gives how each ends. */
  #hold(
    parts: readonly {
      /** What it brings in a view, or the account of why it brings nothing. */
      readonly value: (view: Takes) => Value | Account;
      /** The same without what a test around it rules out: that decides nothing (`Branches`). */
      readonly left?: (view: Takes) => Value;
      readonly id: PlaceId;
      readonly site: SourceSite;
      readonly brings: Judged["brings"];
    }[],
    how: JudgedForm,
    result: PlaceId,
    node: FlowNode,
    /** Whether a view has anything to hold to each other. */
    holds: (view: Takes) => boolean = () => true,
  ): readonly End[] {
    // (one that stands alone is as the literal holds it)
    if (parts.length < 2) return parts.map(() => [open("the result holds it")]);
    // (what the cells make in a view, for every cell the same)
    interface Beside {
      readonly values: readonly (Value | Account)[];
      /** `null` where no two of them bring anything. */
      readonly made: { readonly trail: Trail; readonly type: Type } | null;
    }
    const known = new Map<Takes, Beside | null>();
    const heldIn = (view: Takes): Beside | null => {
      let held = known.get(view);
      if (held === undefined) {
        if (!holds(view)) held = null;
        else {
          const values = parts.map(({ value }) => value(view));
          const stores = values.flatMap((value, at) =>
            value instanceof Account
              ? []
              : [{ path: [], value: lasting(this.#values, parts[at]!.left?.(view) ?? value), site: parts[at]!.site }],
          );
          let made: Beside["made"] = null;
          if (stores.length > 1) {
            const trail = view.ofStores(stores);
            // Substituting one call's argument can erase PASSED. It is still a stored kind, not a local test.
            const element = how === "literal cell" ? this.#found.seen.get(result)?.element : null;
            if (element != null)
              trail.level = runCompileTask(this.#levels.commonFields(trail.level, element, view.ofRef));
            // (the place that the whole comes to may take halves and `null` of another store: rule 1.2)
            const around = (this.#landing(result, view, ["element"], 0, true) ?? this.#besideIn(result, view))?.node;
            const level =
              around !== undefined && "level" in around ? this.#levels.pull(trail.level, around.level) : trail.level;
            made = { trail, type: this.#typeOf(level) };
          }
          held = { values, made };
        }
        known.set(view, held);
      }
      return held;
    };
    const rows = this.#views.about(node, parts.map(({ id }) => id), this.#into(result));
    return parts.map((part, at) => {
      if (how === "literal cell") this.#cellTypes.set(part.id, (view) => heldIn(view)?.made?.type);
      const all = this.#together(
        rows,
        node,
        (view) => {
          const held = heldIn(view);
          if (held === null) return open("the result holds it");
          const value = held.values[at]!;
          if (value instanceof Account) return value;
          if (held.made === null) return Account.of("fits", { value, takes: value });
          const { trail, type } = held.made;
          this.#unsaid = false;
          const brings = view.resolved(value);
          // (only the script's own value fits what it decided, and only where it decided all of it)
          const decided = this.#values.closed(value) ? Decided.by({ trail, site: part.site, view }, []) : null;
          let one = decided === null ? this.#met(brings, type.node) : Account.of("fits", decided);
          if (one.word === "wrong" && part.left !== undefined)
            one = this.#behindTest(one, value, part.left(view), type.node);
          return {
            said: one,
            held: { value: brings, type, path: [] },
            ask: () => this.#asked(type, []),
            unsaid: this.#unsaid,
          };
        },
      );
      const row = { how, site: part.site, node, place: null, value: part.id };
      const { said, check, parts: below, needs, lacks, bad, each } = all;
      if (said.word === "proved") return this.#proved(row, said, all);
      const brings = at === 0 ? null : part.brings;
      return this.#put({ ...row, each, check, parts: below, needs, lacks, calls: bad, brings }, said);
    });
  }

  #cells(): void {
    const { program, definitions } = this;
    for (const [cell, defs] of definitions.cellDefs) {
      const { kind } = program.place(cell);
      const [first] = defs;
      const stores = defs.filter(isStore).filter((d) => {
        if (this.#calls.fields.field(d) === undefined) return true;
        this.#enter(d);
        return false;
      });
      if (first === undefined) continue;
      // (a property of an object has one store, which the literal holds)
      const lands = kind.kind === "cell" ? this.#lands(kind.owner) : null;
      const ends =
        kind.kind !== "cell"
          ? stores.map((): End => [open("the result holds it")])
          : lands !== null
            ? stores.map((): End => [Account.of("another row says it", lands)])
            : this.#hold(
                stores.map((d) => ({
                  id: d.value,
                  site: d.site,
                  brings: d,
                  value: (view: Takes) => this.#cellIn(d, view),
                })),
                "literal cell",
                kind.owner,
                first.node,
              );
      for (const [at, d] of stores.entries()) this.#ledger.enter(d, pathIn(d), ends[at]!);
    }
  }

  /** What a cell of a literal brings in a view, without what the place it is read from refused. */
  #cellIn(d: Store, view: Takes): Value | Account {
    const seen = this.#seen(d, view);
    if (seen instanceof Nothing) return Account.of("brings nothing", seen);
    // (a cell that may be made and of which the walk says nothing is one of an unknown kind)
    if (seen === undefined) {
      const nobody = Unreached.at(d.node, this.#found);
      return nobody === null ? this.#values.unknown : Account.of("nobody comes", nobody);
    }
    if (view.brought(d.value, seen, d.how === "elements").late) return this.#values.none("no value passes the test");
    return d.how === "elements" ? seen : view.leaf(d.value, seen, false);
  }

  #joins(): void {
    const { program } = this;
    for (const c of program.constraints) {
      const sides = c.kind === "operation" ? joinOperands(c) : null;
      if (sides === null || c.kind !== "operation" || this.#lands(c.result) !== null) continue;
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
          left: (view: Takes) => this.#calls.elementOf(runCompileTask(view.behindTests(id, side(id, view)!))),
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
            const given = view.resolved(whole);
            if (given.unknown) return "maybe";
            return (namedKinds(given) & COLLECTIONS) !== 0 ? "one" : given.outside ? "maybe" : "none";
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
   * `null` for a value that the walk does not know. What a function only hands on is a copy: it has the type and not its
   * strictness, so a half may stand in for a whole number there (V30 §12; the accepted record's r4-484).
   */
  *#typeBehind(value: PlaceId, view: Takes, reader = false): CompileTask<Type | null> {
    const { program } = this;
    this.program.work.charge("momentSteps");
    if (reader || this.#found.relayedBy(value).length === 0) {
      const variable = program.occurrenceOf.get(value);
      if (variable !== undefined && !program.isHost(variable)) return this.#type(variable, view);
      const result = program.callSites.get(value)?.knownResult();
      if (result !== undefined && writtenOf(program.place(result).kind) !== null) return this.#type(result, view);
      const load = program.opOf.get(value);
      const declared = load?.kind === "load" ? this.#declaredType(load) : null;
      if (declared !== null) return declared;
      const step = this.#stepBehind(value, view);
      if (step !== null) {
        const owner = yield* compileChild(this.#typeBehind(step.owner, view, reader));
        // (of what only data from outside stands in, its own kinds say as much)
        if (owner !== null && this.#room(owner.node).word === "known") return this.#partType(owner, step.step);
      }
    }
    const seen = view.seen(value);
    if (seen === undefined) return null;
    const site = program.place(value).site!;
    const own = reader ? view.brought(value, seen).value : seen;
    return this.#typeOf(
      view.ofStores([{ path: [], value: lasting(this.#values, own), site }]).level,
    );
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
  // NOT KNOWN (receiver): only which step to follow; without one the value is judged whole
  #stepBehind(value: PlaceId, view: Takes): { readonly owner: PlaceId; readonly step: string } | null {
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
    if (gives?.kind !== "removed") return null;
    if (gives.fromList === "null") {
      const receiver = view.seen(c.receiver);
      if (receiver === undefined || receiver.unknown || (namedKinds(receiver) & ~NULL) !== DICT) return null;
    }
    return { owner: c.receiver, step: "element" };
  }

  /** The fallback check takes the source type or null. An unknown fallback decides no width (ADR 0021 rules 1.7, 7). */
  #standIn(type: Type): Type {
    const { node } = type;
    if ("level" in node) return this.#typeOf(this.#levels.optional(node.level));
    const { written } = node;
    if (written === null) return type;
    return this.#ofValue(
      written.unknown ? written : this.#values.with(written, { kinds: namedKinds(written) | NULL }),
      (path) => {
        const own = planAt(type, path);
        return own === null || path.length > 0 ? own : orNull(own);
      },
    );
  }

  /** What stands in for a value that is not there: it is held to what that value's place takes, else to its own kind. */
  #fallbacks(): void {
    const wrong = new Map<PlaceId | null, Judged & { readonly word: "wrong" }>();
    for (const row of this.#rows) if (row.word === "wrong") wrong.set(row.value, { ...row, word: "wrong" });
    for (const c of this.program.constraints) {
      const right = standsIn(c);
      if (right !== undefined && "result" in c) this.#fallback(c, right, wrong.get(c.result));
    }
  }

  #fallback(
    c: CoreConstraint & { readonly result: PlaceId },
    right: PlaceId,
    wrong: (Judged & { readonly word: "wrong" }) | undefined,
  ): End {
    const { program } = this;
    // (where the store of it is an error, that says it all)
    if (wrong !== undefined) return [Account.of("another row says it", Elsewhere.in(wrong))];
    const node = program.exprAt(c.site);
    const site = program.place(right).site ?? c.site;
    const about = (values: readonly PlaceId[], places: readonly PlaceId[]): Rows =>
      node === null
        ? { list: [{ view: this.#shared, given: null, facts: new Map(), first: null, sites: () => [] }], needed: new Set(), isFixed: true }
        : this.#views.about(node, values, places);
    const at = node ?? program.flow.nodes[0]!;
    const row = { how: "fallback", site, node, place: null, value: right };
    // (a computed key decides nothing, so its default is held to what the others made of the place: V30 §§12, 25, #8505)
    if (c.kind === "load" && c.key === null) {
      const received = this.#together(
        about([right, this.#outermost(c.result).top], this.#into(c.result)),
        at,
        (view) => this.#received(c.result, right, at, view),
      );
      const { said, check, parts, needs, bad, each } = received;
      if (said.word === "wrong") return this.#put({ ...row, each, check, parts, needs, lacks: null, calls: bad }, said);
    }
    const left = c.kind === "fallback" ? c.left : c.kind === "get" ? c.receiver : null;
    const rows = about(left === null ? [right] : [right, left], []);
    if (node !== null && this.#calls.readerDefault(c.result) === right)
      this.#reader(node, rows, c.result, right);
    const ask = (always: boolean): Together =>
      this.#together(rows, at, (view) => this.#standsInFor(c, right, left, at, view, always));
    let all = ask(false);
    // (where no call needs it, it is still an error where it fits in none: V30 §18)
    if (all.answers.length === 0 && all.said.word === "proved") {
      const { said, accounts } = all;
      all = ask(true);
      if (all.said.word !== "wrong" || all.answers.some(({ own }) => own.said.word !== "wrong")) return [said, ...accounts];
    }
    const { said, check, parts, needs, bad, each } = all;
    if (said.word === "proved") return this.#proved(row, said, all);
    const lacks = c.kind === "operation" && all.lacks === NO_TYPE ? null : all.lacks === NO_TYPE ? UNSAID : all.lacks;
    return this.#put({ ...row, each, check, parts, needs, lacks, calls: bad }, said);
  }

  /** What one view says of the default of a load with a computed key, by the type of the place that receives it. */
  #received(loaded: PlaceId, right: PlaceId, node: FlowNode, view: Takes): Answer | Account {
    const raw = view.seen(right);
    if (raw === undefined) return this.#unasked(right, node);
    const type = this.#landing(loaded, view) ?? this.#landing(loaded, view, [], 0, "beside");
    if (type === null) return ending(open("the result holds it"));
    const own = type.node;
    const value = this.#widened(right, view.brought(right, raw).value);
    // (what the others made of it holds as if it were written: a default widens nothing)
    const one = this.#met(value, "level" in own ? { written: this.#levels.valueOf(own.level) } : own);
    if (one.word !== "wrong") return ending(open("the result holds it"));
    return { said: one, held: { value, type, path: [] }, ask: () => this.#asked(type, []), unsaid: false };
  }

  /** The account of a value that is never worked out though what it stands in for is. */
  #unasked(value: PlaceId, node: FlowNode): Account {
    const { site } = this.program.place(value);
    const own = (site === null ? null : this.program.exprAt(site)) ?? node;
    const nobody = Unreached.at(own, this.#found);
    if (nobody === null) throw new Error(`No way led to what stands in at ${site?.file}:${site?.start}, and one came by.`);
    return Account.of("nobody comes", nobody);
  }

  /** The default of a load, where it is a parameter: a fractional argument makes that a number in every call (V30 §11). */
  // NOT KNOWN (value): takes MIXED away of a default whose own store was judged
  #widened(right: PlaceId, value: Value): Value {
    const { program } = this;
    const variable = program.occurrenceOf.get(right);
    return variable !== undefined &&
      program.place(variable).kind.kind === "parameter" &&
      (value.marks & (MIXED | EITHER)) === MIXED &&
      !value.unknown &&
      namedKinds(value) === (WHOLE | FRACTION)
      ? this.#values.with(value, { marks: value.marks & ~MIXED })
      : value;
  }

  /**
   * What one view says of the value that stands in for the result of `c`; its account alone where it never does, but for
   * `always`.
   */
  #standsInFor(
    c: CoreConstraint & { readonly result: PlaceId },
    right: PlaceId,
    left: PlaceId | null,
    node: FlowNode,
    view: Takes,
    always: boolean,
  ): Answer | Account {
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
      if (type === null && result === undefined) return open("the result holds it");
      // (the run holds a default of `toNumber` and the like to the result, and no default of `fromBase64`, a file or a lock)
      const runs = conversion?.kind === "converts" && conversion.checksDefault;
      type ??= this.#ofValue(this.#values.of(tagBits(result!), { element: this.#values.fromOutside("the player's or a save's") }), () =>
        runs ? null : kindPlan(result!),
      );
    }
    const raw = view.seen(right);
    if (type === null) return open("the result holds it");
    if (raw === undefined) return this.#unasked(right, node);
    const brought = view.brought(right, raw).value;
    const value = c.kind === "load" ? this.#widened(right, brought) : brought;
    const stood = c.kind === "fallback" ? view.seen(left!) : undefined;
    // (nothing stands in for a value that a call surely has there)
    if (stood !== undefined && view !== this.#shared && !always) {
      const surely = Unasked.by(view.resolved(stood));
      if (surely !== null) return Account.of("the call does not come", surely);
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
    const answer = (said: Said): Answer => ({ said, held, ask: () => this.#asked(taken, []), unsaid });
    if (one.word === "proved") return answer(one);
    // (a `null` stands in for a value of any type)
    if (value.known && value.kinds === NULL && (value.marks & SUMMED) === 0)
      return ending(Account.of("fits", { value, takes: this.#values.of(NULL) }));
    if (unsaid) {
      // (a written type that takes what stands in says so itself: what it stands in for is judged where that is stored)
      this.#unsaid = false;
      if (landing !== null && this.#met(value, this.#standIn(landing).node).word === "proved" && !this.#unsaid)
        return ending(this.#takenBy(c.result));
      // (what stands in for a value of an unknown type is of any: the result holds it, and who takes that judges it, V30 §18)
      return one.why === UNTAKEN ? ending(open("the result holds it")) : answer({ ...one, word: "owed" });
    }
    if (one.why === "not known" && (value.marks & SUMMED) === 0) one = { ...one, word: "owed" };
    // (code that no value passes the test before never runs: ADR 0021 rule 1.11)
    if (stood !== undefined && (stood.marks & UNMET) !== 0) one = { ...one, word: "owed" };
    // (where nothing written says what it stands in for, a half may: only the whole number's place it lands in is asked)
    if (lands && c.kind === "fallback" && one.why === NOT_WHOLE && "level" in type.node) one = { ...one, word: "owed" };
    // (the store into that place is judged itself, and checks the same; that of a load says nothing of its default)
    if (lands && !reads && one.word === "owed") return ending(this.#takenBy(c.result));
    return answer(one);
  }

  /** The account of what the row of the place that a value lands in says. */
  #takenBy(value: PlaceId): Account {
    const into = Elsewhere.into(this.#into(value));
    return into === null ? open("the result holds it") : Account.of("another row says it", into);
  }

  /**
   * The defaults of the loads of a key, call by call: two loads of a key that disagree are an error at the later one (V30
   * §25), and so are two calls that give one load defaults of different types. Loads whose default is the same in every
   * call are held to each other where the keys are judged (`check-result/storage.ts`), as is a key with a written type.
   */
  #keys(): void {
    const { program } = this;
    for (const [name, { loads, declaration }] of storageKeyIndex(program)) {
      if (declaration !== null) continue;
      const before = this.#shared.inRow();
      for (const { constraint, site } of loads) {
        const right = constraint.fallback;
        const node = program.exprAt(site);
        if (right === null || node === null) continue;
        for (const { view, given, facts, first, sites } of this.#views.about(node, [right], []).list) {
          const raw = view.comesTo(node) ? view.seen(right) : undefined;
          const value = raw === undefined ? undefined : view.brought(right, raw).value;
          // (a default of an unknown type gives the key none: ADR 0021 rule 1.7)
          if (value === undefined || !value.known || value.kinds === 0 || (value.marks & SUMMED) !== 0) continue;
          const store = { path: [], value: lasting(this.#values, value), site };
          const { level } = before.trail();
          const one = given === null ? null : this.#met(value, { level });
          const by = one?.word === "wrong" ? before.trail().decider(this.#levels, one.path) : null;
          const check = this.#levels.planOf(level);
          const loaded = this.#levels.planOf(view.ofStores([store]).level);
          if (one?.word === "wrong" && by !== null && check !== null && loaded !== null) {
            const calls = sites().map((call) => ({ ...call, takes: [], misfits: one.misfits }));
            const key = { name, loaded, earlier: by.call?.first ?? by.site };
            this.#put({ how: "key", site, node, place: null, value: right, check, lacks: null, calls, decider: by, key }, one);
          }
          before.add(first === null ? store : { ...store, call: { facts, first } });
        }
      }
    }
  }

  /** The setter checks the whole built-in field. Stores below it still owe their own checks. */
  #field(c: Store, name: string): End {
      const { program } = this;
      const checked = Account.of("the run checks it", "a built-in speaker field");
      const domain = SPEAKER_FIELD_DOMAINS.get(name)!;
      if (domain.kind === "falls back") return [open("takes anything")];
      const raw = this.#shared.seen(c.value);
      if (raw === undefined) return [checked];
      const { value } = this.#shared.brought(c.value, raw);
      const kindsOf = (one: Value | null): readonly string[] =>
        one === null
          ? []
          : one.unknown
            ? ["unknown"]
            : [
                ...kindsIn(namedKinds(one)),
                ...(one.known && (one.marks & SUMMED) === 0 ? [] : ["unknown"]),
              ];
      const judge = (v: Value) => speakerFieldVerdict(domain, kindsOf(v), kindsOf(v.element));
      let found = judge(value);
      const allowed = SPEAKER_FIELD_TAKES.get(name)!.reduce((bits, kind) => bits | kindBits(kind), 0);
      // Only a local store proves a bad branch here. A parameter or a call can describe a wider contract.
      const source = program.occurrenceOf.get(c.value);
      const binding = source === undefined ? undefined : program.place(source).kind;
      if (found === "unknown" && binding?.kind === "binding" &&
          (binding.declared === "let" || binding.declared === "global") &&
          (value.marks & OUTSIDE) === 0 &&
          this.#here(value, { word: "known", kinds: allowed, written: true })?.said.word === "wrong")
        found = "outside";
      // Script nulls require a guard even when another branch supplies a valid value (ADR 0021 rule 1.9).
      if (
        found === "unknown" &&
        value.known &&
        (value.bare & NULL) !== 0 &&
        (value.marks & (SUMMED | UNMET)) === 0 &&
        speakerFieldVerdict(domain, ["null"]) === "outside"
      )
        found = "outside";
      const load = program.opOf.get(c.value);
      if (load?.kind === "load" && load.key === null && load.fallback !== null) {
        const given = this.#shared.seen(load.fallback);
        if (given !== undefined && judge(this.#shared.brought(load.fallback, given).value) === "outside")
          found = "outside";
      }
      if (found === "fits") return [checked];
      const list = domain.kind === "fixed" && domain.list && isOnly(value, LIST);
      const judged = list ? value.element : value;
      // NOT KNOWN (judged): only the kinds that a sentence names
      const misfits = judged === null || judged.unknown
        ? 0
        : namedKinds(judged) & ~(list ? kindBits("string") : allowed);
      return this.#put(
        {
          how: "speaker field" satisfies JudgedForm,
          brings: c,
          site: c.site,
          node: program.effectNode(c.site),
          place: c.place,
          value: c.value,
          check: null,
          lacks: null,
        },
        said(found === "outside" ? "wrong" : "owed", "field", misfits),
      );
  }
}

/** What one view says of a value. */
interface Answer {
  readonly said: Said;
  /** The value, the type that it was held to, and the path at which it comes into that; `null` where it was not. */
  readonly held: { readonly value: Value; readonly type: Type; readonly path: readonly string[] } | null;
  /** What a check of it has to ask in this view. */
  readonly ask: () => Asked;
  /** Whether the type that it was held to is not known. */
  readonly unsaid: boolean;
}
const ending = (said: Account): Answer => ({ said, held: null, ask: () => NOTHING, unsaid: false });

/** What all views that have a say in it say of a value. */
interface Together extends Asked {
  readonly said: Said;
  /** Why no one check settles it for all of them. */
  readonly lacks: string | null;
  /** The calls that bring what does not fit, where others do not. */
  readonly bad: readonly WrongCall[];
  readonly decider: Judged["decider"];
  readonly deciders: Judged["deciders"];
  /** What each call says, where all are known. */
  readonly each:
    | {
        readonly rows: Rows;
        readonly node: FlowNode;
        readonly answers: Together["answers"];
        readonly apart: readonly { readonly row: Row; readonly account: Account }[];
      }
    | undefined;
  readonly answers: readonly { readonly row: Row; readonly own: Answer }[];
  /** Why nothing is said of it, for each call of which that is so. */
  readonly accounts: readonly Account[];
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

/** The part of a written type at a path, for a check. */
export const writtenAt = termAt;
