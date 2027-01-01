import type { DictLiteral, Expression, Statement } from "../../../ast.js";
import {
  buttonBackgroundMessage,
  buttonProblem,
  CHOICE_ENTRY_RULE,
  CHOICE_VALUE_RULE,
} from "../../../choice-rules.js";
import { staticText, unwrap } from "../../../expression-children.js";
import type { SourceSpan } from "../../../source.js";
import type { SourceSite } from "../../graph.js";
import type { Answers } from "../answers.js";
import type { ItemTag } from "../items.js";
import { described } from "../messages/words.js";
import type { CoreDiagnostic, DiagnosticRule } from "../result.js";
import {
  buttonsOf,
  type JudgedEntry,
  type WrittenButton,
} from "../slice-syntax/button-operands.js";
import type { WrittenValue } from "./argument-values.js";
import { diagnosticSites } from "./diagnostic-sites.js";
import type { SliceIndex } from "./slice-index.js";

/** What is settled of the buttons judged here, so that nothing else is told of them. */
export interface SettledButtons {
  /**
   * All that is written of each wrong button and of each dict entry that never gives one: what gives it, its text, its
   * other parts and its colours; not an expression inside one.
   */
  readonly operands: Set<Expression>;
  /** What the analysis says at these of the value it returns, an error or a warning, which the button's own replaces. */
  readonly replaced: Set<CoreDiagnostic>;
  /** What is wrong with each dict entry that a later one may replace: a warning, as the run checks what stays. */
  readonly warnings: WrittenButtonError[];
}

/** What is wrong with a button, by the run's sentence (`TSR052`): the operand it is about, and the place to show. */
export interface WrittenButtonError {
  readonly message: string;
  readonly operand: Expression;
  readonly site: SourceSite;
}

/** The kinds of an operand that all fail at its position in the table (`operandErrors`), else `null`. */
type Misfit = (position: string, operand: Expression) => readonly ItemTag[] | null;

/**
 * V30 §19 to §21, §28: the one error of each button that `node` shows, of the objects written in place and the values
 * the source knows: the analysis's own of an only option, else `buttonProblem`'s, else that a part of a form's option or
 * of a dict's entry is of no kind it may be (`misfit`). An object that reaches the button in another way is the run's to
 * check.
 */
export function writtenButtonErrors(
  answers: Answers,
  index: SliceIndex,
  node: Statement | Expression,
  known: WrittenValue,
  misfit: Misfit,
  settled: SettledButtons,
): readonly WrittenButtonError[] {
  // (the analysis judges what an `askChoice`'s button returns)
  const form = node.kind === "interactionExpression" && node.interactionKind === "form";
  const errors: WrittenButtonError[] = [];
  for (const button of buttonsOf(node, (dict) => judgedEntries(answers, index, dict, known))) {
    const { given, only, named, entry } = button;
    if (entry?.stays === "never") {
      for (const operand of operandsOf(button)) settled.operands.add(operand);
      continue;
    }
    const own =
      only &&
      given !== null &&
      choiceErrorsAt(answers, index, given).some(({ rule }) => rule.part === "only");
    const problem = own
      ? null
      : (problemOf(answers, button, known, form ? misfit : null) ??
        (entry === null ? null : entryMisfit(answers, button, misfit)));
    if (!own && problem === null) continue;
    for (const operand of operandsOf(button)) {
      settled.operands.add(operand);
      for (const said of choiceDiagnosticsAt(answers, index, operand))
        if (said.rule.part === "value") settled.replaced.add(said);
    }
    // (the analysis warns of the whole dict where the kind of an entry does not fit)
    if (entry !== null)
      for (const said of choiceDiagnosticsAt(answers, index, entry.of))
        if (said.rule.part === "entry") settled.replaced.add(said);
    if (problem === null) continue;
    const { operand, span, message } = problem;
    const site = { file: index.fileOf(operand), start: span.start.offset, end: span.end.offset };
    (entry?.stays === "maybe" ? settled.warnings : errors).push({
      message: `${named}${message}`,
      operand,
      site,
    });
  }
  return errors;
}

/** What is wrong with a button, the operand to blame and what of it to show. */
interface ButtonProblem {
  readonly message: string;
  readonly operand: Expression;
  readonly span: SourceSpan;
}

/** The part of a dict's entry of no kind it may be, by the run's sentence. */
function entryMisfit(
  answers: Answers,
  { operands }: WrittenButton,
  misfit: Misfit,
): ButtonProblem | null {
  for (const [position, operand] of operands) {
    const kinds = misfit(position, operand);
    if (kinds === null) continue;
    const message =
      position === "askChoice.background"
        ? buttonBackgroundMessage(described(kinds))
        : `${CHOICE_ENTRY_RULE}, but this is ${described(kinds)}.`;
    return { message, operand, span: unwrap(answers.identity.sourceOf(operand)).span };
  }
  return null;
}

/** All that is written of a button, its parts without a position among them. */
function operandsOf({ given, object, operands, beside }: WrittenButton): ReadonlySet<Expression> {
  const parts = (object?.properties ?? []).map(({ value }) => value);
  return new Set(
    [given, ...operands.map(([, operand]) => operand), ...parts, beside].filter(
      (operand) => operand !== null,
    ),
  );
}

/** What is wrong with a button by its properties and known values; `misfit` `null` where its value is not asked. */
function problemOf(
  answers: Answers,
  { command, given, object, beside, label }: WrittenButton,
  known: WrittenValue,
  misfit: Misfit | null,
): ButtonProblem | null {
  const parts = object?.properties ?? [];
  const problem = buttonProblem(
    command,
    object === null ? null : parts.map(({ name, value }) => ({ name: name.name, part: value })),
    beside ?? undefined,
    known,
    label,
  );
  const sourceOf = (part: Expression): SourceSpan => unwrap(answers.identity.sourceOf(part)).span;
  if (problem === null) {
    const value = parts.find(({ name }) => name.name === "value")?.value;
    return command === "askChoice" &&
      value !== undefined &&
      misfit !== null &&
      misfit("askChoice.value", value) !== null
      ? { message: `${CHOICE_VALUE_RULE}.`, operand: value, span: sourceOf(value) }
      : null;
  }
  const { message, part, name } = problem;
  // (without a part to blame it is the object, which `given` is then)
  if (part === null) return { message, operand: given!, span: object!.span };
  const named = name === true ? parts.find(({ value }) => value === part) : undefined;
  return { message, operand: part, span: named?.name.span ?? sourceOf(part) };
}

/** The analysis's errors of a choice's value exactly at `operand`, but one that only a missing check gives (#8452). */
export function choiceErrorsAt(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
): readonly ChoiceDiagnostic[] {
  return choiceDiagnosticsAt(answers, index, operand).filter(
    (found) => found.class === "compile-error",
  );
}

function choiceDiagnosticsAt(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
): readonly ChoiceDiagnostic[] {
  return diagnosticSites(answers)
    .at(index.site(unwrap(operand)))
    .filter(isChoiceDiagnostic);
}

type ChoiceDiagnostic = CoreDiagnostic & {
  readonly rule: Extract<DiagnosticRule, { readonly rule: "choice" }>;
};

function isChoiceDiagnostic(found: CoreDiagnostic): found is ChoiceDiagnostic {
  return (
    found.kind === "operator" &&
    found.rule.rule === "choice" &&
    (found.class !== "compile-error" || found.requiredCheck === undefined)
  );
}

/**
 * The entries of a dict written in place, in source order, by whether each stays in it: one goes where a later one has
 * its key (V30 §40), and may go where its key or a later one has no known text. The last entry stays under any key.
 */
function judgedEntries(
  answers: Answers,
  index: SliceIndex,
  { entries }: DictLiteral,
  known: WrittenValue,
): readonly JudgedEntry[] {
  const judged: JudgedEntry[] = [];
  const later = new Set<string>();
  let open = false;
  for (const { key, value } of entries.toReversed()) {
    answers.messageWork(1);
    const text = staticText(key) ?? known(key);
    if (typeof text === "string") {
      judged.push({
        value,
        key: { text },
        stays: later.has(text) ? "never" : open ? "maybe" : "surely",
      });
      later.add(text);
      continue;
    }
    const last = judged.length === 0;
    judged.push({
      value,
      key: { source: answers.program().textAt(index.site(answers.identity.sourceOf(key))) },
      stays: last && text === undefined && !keyErred(answers, index, key) ? "surely" : "maybe",
    });
    open = true;
  }
  return judged.reverse();
}

/** Whether the analysis shows that a dict's key is no text. */
function keyErred(answers: Answers, index: SliceIndex, key: Expression): boolean {
  return diagnosticSites(answers)
    .at(index.site(unwrap(key)))
    .some(
      (found) =>
        found.class === "compile-error" && found.kind === "operator" && found.rule.rule === "key",
    );
}
