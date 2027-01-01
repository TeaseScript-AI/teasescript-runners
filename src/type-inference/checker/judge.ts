/**
 * Whether what comes is what a line asks for: the one judgment of each step in each kind of call, from which both the messages and
 * the checks of the plan are made (ADR 0033, decision 11). Never: an error. Perhaps, or nobody can tell: a warning, and the run
 * checks it. Always: nothing (owner decisions 32 to 35, 196190 on #7927). What a play brings is asked first: where that never goes
 * right it is an error, whatever comes there behind a stop.
 */
import type { SourceSpan } from "../../source.js";
import type { CheckedPlace } from "../backend.js";
import type { Fact } from "./facts.js";
import type { Findings, View } from "./findings.js";
import { doubtIn, openedFor, widened } from "./fitting.js";
import { formOf, type Pair, type Use } from "./forms.js";
import type { Body, Parameter, Step, Variable } from "./graph.js";
import { held, type Held, type Wrong } from "./held.js";
import { pairFits, takesTexts } from "./operators.js";
import type { Notes } from "./record.js";
import { type Taker, takerOfDefault, takersOf, type Taking } from "./takers.js";
import type { Tools } from "./tools.js";
import type { Value } from "./values.js";

/** What a line asks and may not get. */
export interface Fault {
  /** Where the message stands: a step, or a function as a whole. */
  readonly at: { readonly span: SourceSpan };
  /** Which of the things that are asked there. */
  readonly part: string;
  readonly is: Wrong;
  readonly needs: string;
  /** What comes instead, and which value of the line that is. */
  readonly found: readonly { readonly who: string; readonly what: Value }[];
}
/** A check that the plan has for this line. It is proved where the compiler knows that the value fits. */
export interface Check {
  readonly place: CheckedPlace;
  readonly type: Value;
  readonly name: string;
  readonly isProved: boolean;
}
export interface Judged {
  readonly faults: readonly Fault[];
  readonly checks: readonly Check[];
  /** A form that the checker does not take yet and that only the values show. */
  readonly notTaken: { readonly form: string; readonly span: SourceSpan } | null;
}
const NOTHING: Judged = { faults: [], checks: [], notTaken: null };
type Line = Step | Parameter;
/** The part of a fault that is about the variable itself, whatever is put into it or taken from it. */
export const UNMADE = "unmade";

export class Judge {
  readonly #findings: Findings;
  readonly #tools: Tools;
  readonly #judged = new Map<View, Map<Line, Judged>>();
  readonly #unmade = new Map<Step, Fault | null>();
  /** What the `let` line of a variable says that it holds. */
  readonly #says = new Map<Variable, Value>();

  constructor(findings: Findings) {
    this.#findings = findings;
    this.#tools = findings.answer.tools;
  }

  /** A step in one kind of call, or the default of a parameter where that kind leaves it out. */
  of(line: Line, view: View): Judged {
    let own = this.#judged.get(view);
    if (own === undefined) this.#judged.set(view, (own = new Map()));
    let judged = own.get(line);
    if (judged === undefined) own.set(line, (judged = this.#judge(line, view)));
    return judged;
  }
  #judge(line: Line, view: View): Judged {
    const { played } = view;
    const all = this.#by(line, view, view.all);
    if (played === null || this.#comes(line, played) === null) return all;
    const own = this.#by(line, view, played);
    const never = own.faults.filter(({ is }) => is === "never");
    const isTold = (fault: Fault): boolean =>
      never.some(
        ({ at, part, needs }) => at === fault.at && part === fault.part && needs === fault.needs,
      );
    return {
      ...all,
      faults: [
        ...never,
        // (what a play brings there may go right)
        ...all.faults.flatMap((fault): Fault[] =>
          isTold(fault) ? [] : [fault.is === "never" ? { ...fault, is: "perhaps" } : fault],
        ),
      ],
    };
  }
  /** Whether a play surely comes to a line, as what was found has it, or null where nothing does. */
  #comes(line: Line, { came }: Notes): boolean | null {
    const step = line.kind === "parameter" ? line.fallback?.value : line;
    return step === undefined ? null : (came.get(step) ?? null);
  }
  #by(line: Line, view: View, notes: Notes): Judged {
    const judged = [this.#taken(line, view, notes)];
    if (line.kind !== "parameter") {
      const form = formOf(line);
      const pair = form.pair(line);
      if (pair !== null) judged.push(this.#pair(line, pair, notes));
      for (const use of form.uses(line))
        judged.push({ ...NOTHING, faults: this.#used(use, notes) });
    }
    const faults = judged.flatMap((each) => each.faults);
    const isUnsure = !view.isAside && this.#comes(line, notes) === false;
    return {
      // (perhaps only a limit made up the way that leads here)
      faults: isUnsure
        ? faults.map((fault) => ({ ...fault, is: fault.is === "empty" ? fault.is : "perhaps" }))
        : faults,
      checks: judged.flatMap(({ checks }) => checks),
      notTaken: judged.find(({ notTaken }) => notTaken !== null)?.notTaken ?? null,
    };
  }
  #given(step: Step, notes: Notes): Fact {
    return notes.given.get(step)?.fact ?? this.#tools.facts.none;
  }
  /**
   * Whether a line uses a variable of which the `let` has not run (V30 §29). That is asked of all calls that come to the line
   * together: where one of them finds it made the line may go right. Of code that cannot run it is not asked.
   */
  unmade(step: Step, body: Body): Fault | null {
    if (step.kind !== "read" && step.kind !== "store") return null;
    let own = this.#unmade.get(step);
    if (own === undefined) this.#unmade.set(step, (own = this.#unmadeAt(step, body)));
    return own;
  }
  #unmadeAt(step: Step & { readonly variable: Variable }, body: Body): Fault | null {
    if (!this.#findings.isLive(body)) return null;
    const views = this.#findings.viewsOf(body);
    const comes = ({ came }: Notes): boolean => came.has(step);
    const played = views.flatMap((view) => view.played ?? []).filter(comes);
    // (past a mistake it is told only where nothing else can be: what stands there is made up)
    const all = played.length > 0 ? played : views.map((view) => view.all).filter(comes);
    const isNever =
      all.length > 0 &&
      all.every(({ came, unmade }) => unmade.get(step) === false && came.get(step) !== false);
    if (!isNever && !played.some(({ unmade }) => unmade.has(step))) return null;
    const found = [{ who: "this", what: this.#tools.values.unmade }];
    const { name } = step.variable;
    return { at: step, part: UNMADE, is: isNever ? "never" : "perhaps", needs: name, found };
  }

  // What goes into the places of a line.
  /** What a line put into its places. Of one that no way comes to the plan holds the types all the same. */
  takings(line: Line, view: View): readonly Taking[] {
    return this.#takings(line, view, view.all);
  }
  #takings(line: Line, view: View, notes: Notes): readonly Taking[] {
    const ofDefault = line.kind === "parameter" ? takerOfDefault(line) : null;
    const takers =
      line.kind !== "parameter" ? takersOf(line) : ofDefault === null ? [] : [ofDefault];
    const isPlain =
      line.kind === "list" &&
      this.#tools.values.isPlain(
        this.#tools.facts.sum(line.cells.map((cell) => this.#given(cell, notes))).may,
      );
    return takers.map((taker): Taking => {
      const { facts, values } = this.#tools;
      const none: Held = { is: "always", value: values.none, off: [] };
      if (isPlain) return { taker, type: values.none, now: values.none, held: none };
      const given = this.#cameTo(taker, line, notes);
      const type = this.#typeOf(taker, line, view, notes, given.now);
      if (!facts.arrives(given)) return { taker, type, now: values.none, held: none };
      const now = values.real(given.now);
      const own = held(
        facts,
        taker.from,
        facts.of(now, values.real(given.may)),
        type,
        taker.isWritten,
        (step) => {
          const fact = this.#given(step, notes);
          return facts.of(values.real(fact.now), values.real(fact.may));
        },
      );
      return { taker, type, now, held: now === values.none ? none : own };
    });
  }
  /** What came for a place, as deep as its lists are known. */
  #cameTo({ from, into, isWritten }: Taker, line: Line, notes: Notes): Fact {
    const { facts, levels } = this.#tools;
    const isLeft = line.kind === "return" && notes.results.has(line);
    const given = from !== null ? this.#given(from, notes) : isLeft ? facts.null : facts.none;
    if (isWritten || into.kind === "list") return given;
    if (line.kind === "call") return facts.cut(given, levels.ofArgument(line, from!));
    return facts.cut(
      given,
      into.kind === "variable" ? levels.ofVariable(into) : levels.ofResult(into),
    );
  }
  /** The type that a value is held against: that of the place, open where nobody knows what a list in it holds. */
  #typeOf(taker: Taker, line: Line, view: View, notes: Notes, now: Value): Value {
    const { values, showing } = this.#tools;
    const { types } = this.#findings.answer;
    const { into, isWritten } = taker;
    const { kind } = view;
    let type: Value;
    if (into.kind === "variable") {
      const target = line.kind === "call" ? this.#findings.runBy(line, view)?.kind : kind;
      if (target === undefined && !isWritten) return values.none;
      type = types.ofVariable(into, target ?? kind);
    } else if (into.kind === "list") type = types.typeOf(types.of(into, kind));
    else if (into.writtenResult !== null) type = showing.ofPlan(into.writtenResult);
    else {
      const ways = (line.kind === "return" ? notes.results.get(line) : undefined) ?? [];
      type = values.sum(ways.map(({ apart }) => types.typeOf(types.of(into, kind, apart))));
      type = types.takenBy(now, type);
    }
    if (isWritten) return type;
    // (code that cannot run widens nothing, and a `null` or a fraction that it stores is no fault for that)
    const wide = view.isAside ? widened(values, type, now) : type;
    return openedFor(values, now, wide);
  }
  /** Tells what went into each place of a line, and what of it did not fit. */
  #taken(line: Line, view: View, notes: Notes): Judged {
    const { showing } = this.#tools;
    const faults: Fault[] = [];
    const checks: Check[] = [];
    let notTaken: Judged["notTaken"] = null;
    for (const { taker, type, now, held: own } of this.#takings(line, view, notes)) {
      const { at, from, place, name } = taker;
      if (this.#isFromOutside(taker, now, type))
        notTaken ??= {
          form: "a value from outside in a variable that the script gives a kind",
          span: at.span,
        };
      for (const each of own.off) {
        const isWhole = each.at === from;
        faults.push({
          at: isWhole ? at : each.at!,
          part: "taken",
          is: each.is,
          needs: `${isWhole ? name : `an element of the list for ${name}`} holds ${showing.words(each.type)}`,
          found: [{ who: "this", what: each.wrong }],
        });
      }
      if (place !== null) checks.push({ place, type, name, isProved: own.is === "always" });
    }
    return { faults, checks, notTaken };
  }
  /**
   * Whether a value from outside goes where the script says a kind and nobody wrote one: the variable has one, or its `let` line
   * says of which kind the items of its lists are. Only that line counts for those (ADR 0021 rule 1.7).
   */
  #isFromOutside({ into, isWritten }: Taker, now: Value, type: Value): boolean {
    const { values } = this.#tools;
    if (isWritten || into.kind === "function") return false;
    if (doubtIn(values, now, type) === "outside") return true;
    return into.kind === "variable" && doubtIn(values, now, this.#saidOf(into)) === "outside";
  }
  #saidOf(variable: Variable): Value {
    const { values, facts } = this.#tools;
    let own = this.#says.get(variable);
    if (own !== undefined) return own;
    const [first] = variable.stores;
    own = values.unknown;
    if (first?.kind === "store" && first.isDeclaration) {
      const said = facts.typeOf(
        values.sum(
          this.#findings
            .viewsOf(variable.owner)
            .flatMap((view) => [view.all, this.#findings.deadIn(view)?.all ?? []].flat())
            .map((notes) => this.#given(first.value, notes).now),
        ),
      );
      if (values.openIn(said) === null) own = openedFor(values, said, said);
    }
    this.#says.set(variable, own);
    return own;
  }

  // What a line uses itself.
  #used({ of, needs }: Use, notes: Notes): readonly Fault[] {
    const { values } = this.#tools;
    const { asking } = this.#findings.answer;
    const fact = this.#given(of, notes);
    const { is, what } = asking.held(fact, needs);
    if (is === "always" || what === values.none) return [];
    const { part, needs: words } = asking.of(needs);
    return [{ at: of, part, is, needs: words, found: [{ who: "this", what }] }];
  }
  /** Two values that an operator takes together: two numbers, or two texts. */
  #pair(step: Step, { operator, left, right }: Pair, notes: Notes): Judged {
    const { values } = this.#tools;
    const [a, b] = [left, right].map((side) => values.real(this.#given(side, notes).now));
    const areTexts = takesTexts(operator);
    const mayBeList = (value: Value): boolean =>
      values.has(value, "list") || values.openIn(value) !== null;
    const isAList = values.has(a!, "list") || values.has(b!, "list");
    if (areTexts && isAList && mayBeList(a!) && mayBeList(b!))
      return {
        ...NOTHING,
        notTaken: { form: `\`${operator}\` with a list on a side`, span: step.span },
      };
    const fit = pairFits(values, operator, a!, b!);
    if (fit.is === "always" || a === values.none || b === values.none) return NOTHING;
    const nameOf = (side: Step, else_: string): string =>
      side.kind === "read" ? `'${side.variable.name}'` : else_;
    const found = [
      { who: nameOf(left, "the left side"), what: fit.left },
      { who: nameOf(right, "the right side"), what: fit.right },
    ].filter(({ what }) => what !== values.none);
    const needs = `'${operator}' takes two numbers${areTexts ? " or two texts" : ""}`;
    return { ...NOTHING, faults: [{ at: step, part: "operator", is: fit.is, needs, found }] };
  }
}
