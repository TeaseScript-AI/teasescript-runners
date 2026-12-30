/**
 * What the creator reads: the faults of all kinds of call together, as errors and warnings.
 *
 * It alone decides between the two. A fault in a kind of call that may run is an error, also when another call is right
 * (V30 §11). A fault that only code that cannot run has is a warning (ADR 0021 rule 1.11), but for a default that does not
 * fit the type written beside it: those two are wrong whoever calls the function.
 */
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../../diagnostics.js";
import type { SourceSpan } from "../../source.js";
import { Blame } from "./blame.js";
import type { Fault, Judge, Judged } from "./judge.js";
import { compareCalls, type Kind } from "./kinds.js";
import type { Looks } from "./looks.js";
import { isNull, isOpen, type Value } from "./values.js";

/** What a warning or an error is about, for a setting that is strict on one of them only (owner decision 40). */
type Doubt = "null" | "outside" | "unknown" | "decimals" | "kind";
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
  readonly kind: Kind;
}
/** All that is wrong with one value at one place. */
interface Place {
  readonly at: At;
  readonly errors: Found[];
  readonly warnings: Found[];
  /** What only code that cannot run has. */
  readonly aside: Found[];
}

export function messagesOf(looks: Looks, judge: Judge): readonly Message[] {
  const { calls, kindsOf, isLive, isDead, deadLookOf, brought } = looks;
  const { script } = calls;
  const places = new Map<At, Map<string, Place>>();
  const notTaken = new Map<SourceSpan, string>();
  const placeAt = (at: At, part: string): Place => {
    const parts = places.get(at) ?? new Map<string, Place>();
    places.set(at, parts);
    const own = parts.get(part) ?? { at, errors: [], warnings: [], aside: [] };
    parts.set(part, own);
    return own;
  };
  const note = ({ faults, notTaken: form }: Judged, kind: Kind, isAside: boolean): void => {
    if (form !== null) notTaken.set(form.span, form.form);
    for (const fault of faults) {
      // (of a parameter to which no call gives a value nothing is known, and that is no fault of code that cannot run)
      if (isAside && fault.found.every(({ what }) => doubtOf(what) === "unknown")) continue;
      const { errors, warnings, aside } = placeAt(fault.at, fault.part);
      (isAside ? aside : fault.is === "never" ? errors : warnings).push({ fault, kind });
    }
  };
  for (const body of script.bodies) {
    const isAside = !isLive(body);
    for (const kind of [...kindsOf.get(body)!].sort(compareCalls)) {
      const look = isAside ? kind : deadLookOf(kind);
      for (const own of body.parameters)
        for (const each of new Set([kind, look ?? kind])) note(judge.of(own, each), each, false);
      const { node } = body;
      if (node?.kind === "functionDeclaration") {
        if (kind.came.has(node)) note(judge.atEnd(kind), kind, isAside);
        else if (isDead(node, body) && (deadLookOf(kind) ?? kind).dead.has(node))
          note(judge.atEnd(kind), kind, true);
      }
      for (const step of body.steps)
        if (kind.came.has(step)) note(judge.of(step, kind), kind, isAside);
      if (look !== null)
        for (const step of body.steps)
          if (isDead(step, body)) note(judge.of(step, look), look, true);
    }
  }
  // What goes wrong only since dead code calls a function in this way is the fault of that call: the line is right.
  for (const [kind, call] of brought)
    for (const step of kind.body.steps)
      if (kind.came.has(step))
        for (const fault of judge.of(step, kind).faults)
          if (places.get(fault.at)?.has(fault.part) !== true)
            placeAt(call, "call").aside.push({ fault, kind });

  const words = new Words(looks);
  const all = [
    ...[...notTaken].map(([span, form]) => notTakenYet(form, span)),
    ...[...places.values()].flatMap((parts) => [...parts.values()].flatMap((own) => words.of(own))),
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

class Words {
  readonly #looks: Looks;
  readonly #blame: Blame;

  constructor(looks: Looks) {
    this.#looks = looks;
    this.#blame = new Blame(looks);
  }
  of({ at, errors, warnings, aside }: Place): readonly Message[] {
    const told = errors.length > 0 ? errors : warnings.length > 0 ? warnings : aside;
    if (told.length === 0) return [];
    const bySaying = new Map<string, Found[]>();
    for (const found of told) {
      const saying = JSON.stringify([found.fault.needs, this.#comes(found.fault, null)]);
      bySaying.set(saying, [...(bySaying.get(saying) ?? []), found]);
    }
    let needs = "";
    let cause: SourceSpan | null = null;
    const sentences: string[] = [];
    for (const own of bySaying.values()) {
      const { fault } = own[0]!;
      const call = told === aside ? null : this.#blame.callOf(own.map(({ kind }) => kind));
      cause ??= call?.span ?? null;
      if (fault.needs !== needs) sentences.push(sentence(fault.needs));
      ({ needs } = fault);
      sentences.push(this.#comes(fault, call?.span ?? null));
    }
    const { fault } = told[0]!;
    const severity = told === errors ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning;
    const text = sentences.join(" ");
    return [
      {
        ...createDiagnostic(severity, "TSV041", text, at.span),
        doubt: doubtOf(fault.found[0]!.what),
        cause,
      },
    ];
  }
  /** What comes there instead of what is needed, in the call on this line where one brings it. */
  #comes({ is, found }: Fault, call: SourceSpan | null): string {
    const { values, showing } = this.#looks.calls;
    const verb = is === "never" ? "is" : "may be";
    const whats = found.map(({ who, what }) => {
      const from = values.has(what, "outside") ? " comes from outside the script and" : "";
      return `${who}${from} ${verb} ${showing.words(what)}`;
    });
    const all = `${call === null ? "" : `in the call on line ${call.start.line + 1} `}${whats.join(" and ")}`;
    return sentence(is === "never" ? all : `${all}: then the Tease stops here with an error`);
  }
}
const sentence = (words: string): string => `${words[0]!.toUpperCase()}${words.slice(1)}.`;
