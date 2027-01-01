/**
 * What the creator reads: the faults of all kinds of call together, as errors and warnings.
 *
 * It alone decides between the two. A fault in a kind of call that may run is an error, also when another call is right
 * (V30 §11). A fault that only code that cannot run has is a warning (ADR 0021 rule 1.11), but for a default that does not
 * fit the type written beside it: those two are wrong also where no call leaves the argument out.
 */
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../../diagnostics.js";
import type { SourceSpan } from "../../source.js";
import { Blame } from "./blame.js";
import type { GivenUp } from "./choosing.js";
import type { Findings, View } from "./findings.js";
import type { Body, Return } from "./graph.js";
import { type Fault, type Judge, type Judged, UNMADE } from "./judge.js";
import type { Offer } from "./offers.js";
import { resultOf } from "./takers.js";
import { isNull, isOpen, ITEM, type Value } from "./values.js";

/** What a warning or an error is about, for a setting that is strict on one of them only (owner decision 40). */
type Doubt = "null" | "outside" | "unknown" | "decimals" | "kind" | "early";
export interface Message extends Diagnostic {
  /** Null where it is about no value: a form that the checker does not take yet. */
  readonly doubt: Doubt | null;
  /** The call that brings the fault into the function where it stands, or null where the line itself does. */
  readonly cause: SourceSpan | null;
}

type At = Fault["at"];
/** A fault with the kind of call that has it. */
interface Found {
  readonly fault: Fault;
  readonly view: View;
}
/** All that is wrong with one value at one place. */
interface Place {
  readonly at: At;
  readonly errors: Found[];
  readonly warnings: Found[];
  /** What only code that cannot run has. */
  readonly aside: Found[];
}

export function messagesOf(findings: Findings, judge: Judge): readonly Message[] {
  const { script, answer, brought, endings } = findings;
  const places = new Map<At, Map<string, Place>>();
  const notTaken = new Map<SourceSpan, string>();
  const placeAt = (at: At, part: string): Place => {
    const parts = places.get(at) ?? new Map<string, Place>();
    places.set(at, parts);
    const own = parts.get(part) ?? { at, errors: [], warnings: [], aside: [] };
    parts.set(part, own);
    return own;
  };
  const tell = (fault: Fault, view: View, isAside: boolean): void => {
    // (of a parameter to which no call gives a value nothing is known, and that is no fault of code that cannot run)
    if (isAside && fault.found.every(({ what }) => doubtOf(what) === "unknown")) return;
    const { errors, warnings, aside } = placeAt(fault.at, fault.part);
    (isAside ? aside : fault.is === "never" ? errors : warnings).push({ fault, view });
  };
  const note = ({ faults, notTaken: form }: Judged, view: View, isAside: boolean): void => {
    if (form !== null) notTaken.set(form.span, form.form);
    for (const fault of faults) tell(fault, view, isAside);
  };
  for (const body of script.bodies) {
    const isAside = !findings.isLive(body);
    const views = findings.viewsOf(body);
    const dead = new Set(body.steps.filter((step) => findings.isDead(step, body)));
    for (const view of views) {
      const look = isAside ? view : findings.deadIn(view);
      // A default belongs to the calls that leave its argument out, and is held against nothing of another call. Where none
      // does, only its written type is left (206405 on #9472).
      for (const own of body.parameters) {
        if (own.fallback === null) continue;
        const { value } = own.fallback;
        const isWritten = own.variable.written !== null;
        for (const each of new Set([view, look ?? view]))
          if (each.all.came.has(value) || (isWritten && dead.has(value)))
            note(judge.of(own, each), each, isAside || (each !== view && !isWritten));
      }
      for (const step of body.steps)
        if (view.all.came.has(step)) note(judge.of(step, view), view, isAside);
      if (look !== null) for (const step of dead) note(judge.of(step, look), look, true);
    }
    for (const step of body.steps) {
      const fault = judge.unmade(step, body);
      if (fault !== null) tell(fault, views[0]!, false);
    }
  }
  // What goes wrong only since dead code calls a function in this way is the fault of that call: the line is right.
  for (const [view, call] of brought) {
    const { came, dead } = view.all;
    const { body } = view.kind;
    for (const step of body.steps)
      if (came.has(step) || (dead.has(step) && findings.isDead(step, body)))
        for (const fault of judge.of(step, view).faults)
          if (places.get(fault.at)?.has(fault.part) !== true)
            placeAt(call, "call").aside.push({ fault, view });
  }

  const words = new Words(findings);
  const ends = script.bodies.flatMap((body): Message[] => {
    if (!endings.promisesValue(body)) return [];
    const isLive = findings.isLive(body);
    const bare = body.steps.flatMap((step): Message[] => {
      if (step.kind !== "return" || step.value !== null) return [];
      return [words.ofBare(step, isLive && endings.canRun(step))];
    });
    return endings.missesValue(body) ? [...bare, words.ofEnd(body, isLive)] : bare;
  });
  const lost = new Map<string, Message>();
  for (const own of answer.lost) {
    // (several kinds of call may give up one place for the same two lines)
    const at = [own.second, own.first].map(({ where }) => where.span.start.offset);
    const place = [...at, own.level].join("/");
    if (!lost.has(place)) lost.set(place, words.ofLost(own));
  }
  const all = [
    ...[...notTaken].map(([span, form]) => notTakenYet(form, span)),
    ...[...places.values()].flatMap((parts) => [...parts.values()].flatMap((own) => words.of(own))),
    ...ends,
    ...lost.values(),
  ];
  return all.sort((a, b) => a.span.start.offset - b.span.start.offset);
}
export const notTakenYet = (form: string, span: SourceSpan): Message => ({
  ...createDiagnostic(
    DiagnosticSeverity.Error,
    "TSC014",
    `The type checker does not take ${form} yet, so this script cannot play.`,
    span,
  ),
  doubt: null,
  cause: null,
});

/** What of a value is in doubt, of several the one that a creator can do least about. */
function doubtOf(what: Value): Doubt {
  const kinds = new Set(what.arms.map((arm) => arm.kind));
  if (kinds.has("outside")) return "outside";
  if (what.arms.some(isOpen)) return "unknown";
  if (what.arms.every(isNull)) return "null";
  return kinds.size === 1 && kinds.has("fraction") ? "decimals" : "kind";
}

/** One thing that is wrong there, with the call that brings it. */
interface Said {
  readonly fault: Fault;
  readonly call: SourceSpan | null;
  readonly comes: string;
}
/** What is sure comes first, then what an earlier call brings. The rest has one order, whatever was worked out first. */
function compareSaid(a: Said, b: Said): number {
  const isSure = ({ fault }: Said): number => Number(fault.is === "never");
  const callAt = ({ call }: Said): number => call?.start.offset ?? -1;
  const textOf = ({ fault, comes }: Said): string => `${fault.needs} ${comes}`;
  return isSure(b) - isSure(a) || callAt(a) - callAt(b) || (textOf(a) < textOf(b) ? -1 : 1);
}
class Words {
  readonly #findings: Findings;
  readonly #blame: Blame;

  constructor(findings: Findings) {
    this.#findings = findings;
    this.#blame = new Blame(findings);
  }
  of({ at, errors, warnings, aside }: Place): readonly Message[] {
    const told = errors.length > 0 ? errors : warnings.length > 0 ? warnings : aside;
    const [first] = told;
    if (first === undefined) return [];
    if (first.fault.part === UNMADE) return [this.#ofUnmade(first.fault, told === errors)];
    const bySaying = new Map<string, Found[]>();
    for (const found of told) {
      const saying = JSON.stringify([found.fault.needs, this.#comes(found.fault, null)]);
      bySaying.set(saying, [...(bySaying.get(saying) ?? []), found]);
    }
    const says = [...bySaying.values()]
      .map((own) => {
        const { fault } = own[0]!;
        const call = told === aside ? null : this.#blame.callOf(own.map(({ view }) => view.kind));
        const at = call?.span ?? null;
        return { fault, call: at, comes: this.#comes(fault, at) };
      })
      .sort(compareSaid);
    const sentences = says.flatMap(({ fault: { needs }, comes }, i) =>
      says[i - 1]?.fault.needs === needs ? [comes] : [sentence(needs), comes],
    );
    const severity = told === errors ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning;
    return [
      {
        ...createDiagnostic(severity, "TSV041", sentences.join(" "), at.span),
        doubt: doubtOf(says[0]!.fault.found[0]!.what),
        cause: says.find(({ call }) => call !== null)?.call ?? null,
      },
    ];
  }
  /** A variable that is used before the line that gives it a value (V30 §29). */
  #ofUnmade({ at, needs: name }: Fault, isError: boolean): Message {
    const words = isError
      ? `'${name}' has no value here yet: its 'let' line runs later.`
      : `'${name}' may have no value here yet, where its 'let' line runs later: then the Tease stops here with an error.`;
    const severity = isError ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning;
    return { ...createDiagnostic(severity, "TSV041", words, at.span), doubt: "early", cause: null };
  }
  /** A function that can end without the value that it promises (V30 §17). */
  ofEnd({ name, node, nameOfResult: type }: Body, isError: boolean): Message {
    const { span } = node?.kind === "functionDeclaration" ? node.name : node!;
    const words = `'${name}' returns ${type}, but it can end without returning a value. Add an 'else' that returns a value, or a 'return' at the end. To allow null, declare the result as '${type}?'.`;
    return this.#ofNull(words, span, isError);
  }
  /** A `return` with nothing behind it in such a function. */
  ofBare({ span, body }: Return, isError: boolean): Message {
    const { values, showing } = this.#findings.answer.tools;
    const needs = `${resultOf(body)} holds ${showing.words(showing.ofPlan(body.writtenResult!))}`;
    const words = `${sentence(needs)} ${sentence(`this is ${showing.words(values.null)}`)}`;
    return this.#ofNull(words, span, isError);
  }
  #ofNull(words: string, span: SourceSpan, isError: boolean): Message {
    const severity = isError ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning;
    return { ...createDiagnostic(severity, "TSV041", words, span), doubt: "null", cause: null };
  }
  /**
   * Two lines that do not agree, of which nobody can tell which one says what the place holds. It stands at the one at
   * which the script would stop if the other one did.
   */
  ofLost({ place: { node }, level, first, second }: GivenUp): Message {
    const own =
      node.kind === "variable"
        ? `'${node.name}'`
        : node.kind === "list"
          ? "this list"
          : `the result of '${node.name}'`;
    const isItem = level > 0 || node.kind === "list";
    const name = isItem ? `an element of ${own}` : own;
    const line = first.where.span.start.line + 1;
    const words = `${name} is ${this.#kindOf(second, level)} here and ${this.#kindOf(first, level)} on line ${line}, and which of them comes first cannot be told: the Tease checks the value where it is used`;
    const help = `Give both the same kind of value, write the type of ${own}, or take one of the two out`;
    return {
      ...createDiagnostic(
        DiagnosticSeverity.Warning,
        "TSV041",
        `${sentence(words)} ${sentence(help)}`,
        second.where.span,
      ),
      doubt: "unknown",
      cause: null,
    };
  }
  #kindOf({ value }: Offer, level: number): string {
    const { values, showing } = this.#findings.answer.tools;
    let own = value;
    for (let at = 0; at < level; at += 1) own = values.part(own, ITEM);
    return showing.words(values.known(own));
  }
  /** What comes there instead of what is needed, in the call on this line where one brings it. */
  #comes({ is, found }: Fault, call: SourceSpan | null): string {
    const { values, showing } = this.#findings.answer.tools;
    const verb = is === "perhaps" ? "may be" : "is";
    const whats = found.map(({ who, what }) => {
      const from = values.has(what, "outside") ? " comes from outside the script and" : "";
      return `${who}${from} ${verb} ${showing.words(what)}`;
    });
    const all = `${call === null ? "" : `in the call on line ${call.start.line + 1} `}${whats.join(" and ")}`;
    if (is === "empty") return `${sentence(all)} The Tease goes on here as long as it is empty.`;
    return sentence(is === "never" ? all : `${all}: then the Tease stops here with an error`);
  }
}
const sentence = (words: string): string => `${words[0]!.toUpperCase()}${words.slice(1)}.`;
