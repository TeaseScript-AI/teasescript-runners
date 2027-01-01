import type { DictLiteral, Expression, Statement } from "../../../ast.js";
import { buttonProblem, CHOICE_VALUE_RULE } from "../../../choice-rules.js";
import { staticText, unwrap } from "../../../expression-children.js";
import { formFieldSubject, openFieldSubject } from "../../../form-fields.js";
import type { SourceSpan } from "../../../source.js";
import type { SourceSite } from "../../graph.js";
import { type LastingEntry, lastingEntries } from "../../syntax-evidence.js";
import type { Answers } from "../answers.js";
import type { CoreDiagnostic, DiagnosticRule } from "../result.js";
import {
  buttonsOf,
  type WrittenButton,
  type WrittenField,
} from "../slice-syntax/button-operands.js";
import type { WrittenValue } from "./argument-values.js";
import { diagnosticSites } from "./diagnostic-sites.js";
import type { SliceIndex } from "./slice-index.js";

/** What the one error of each wrong button stands for, so that nothing else is told of the button. */
export interface SettledButtons {
  /** All that is written of it: what gives it, its text, its other parts and its colours; not an expression inside one. */
  readonly operands: Set<Expression>;
  /** What the analysis says at these of the value it returns, an error or a warning, which the button's own replaces. */
  readonly replaced: Set<CoreDiagnostic>;
}

/** What is wrong with a button, by the run's sentence (`TSR052`): the operand it is about, and the place to show. */
interface WrittenButtonError {
  readonly message: string;
  readonly operand: Expression;
  readonly site: SourceSite;
}

/**
 * V30 §19 to §21, §28: the one error of each button that `node` shows, of the objects written in place and the values
 * the source knows: the analysis's own of an only option, else `buttonProblem`'s, else that no button returns a form
 * option's value (`returnsNone`). An object that reaches the button in another way is the run's to check.
 */
export function writtenButtonErrors(
  answers: Answers,
  index: SliceIndex,
  node: Statement | Expression,
  known: WrittenValue,
  returnsNone: (value: Expression) => boolean,
  settled: SettledButtons,
): readonly WrittenButtonError[] {
  // (the analysis judges what an `askChoice`'s button returns)
  const form = node.kind === "interactionExpression" && node.interactionKind === "form";
  const errors: WrittenButtonError[] = [];
  for (const button of buttonsOf(node, (dict) => lastingFields(answers, index, dict, known))) {
    const { given, only, named } = button;
    const own =
      only &&
      given !== null &&
      choiceErrorsAt(answers, index, given).some(({ rule }) => rule.part === "only");
    const problem = own ? null : problemOf(answers, button, known, form ? returnsNone : null);
    if (!own && problem === null) continue;
    for (const operand of operandsOf(button)) {
      settled.operands.add(operand);
      for (const said of choiceDiagnosticsAt(answers, index, operand))
        if (said.rule.part === "value") settled.replaced.add(said);
    }
    if (problem === null) continue;
    const { operand, span, message } = problem;
    const site = { file: index.fileOf(operand), start: span.start.offset, end: span.end.offset };
    errors.push({ message: `${named}${message}`, operand, site });
  }
  return errors;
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

/** What is wrong with a button, the operand to blame and what of it to show; `returnsNone` `null` where not asked. */
function problemOf(
  answers: Answers,
  { command, given, object, beside, labelled }: WrittenButton,
  known: WrittenValue,
  returnsNone: ((value: Expression) => boolean) | null,
): { readonly message: string; readonly operand: Expression; readonly span: SourceSpan } | null {
  const parts = object?.properties ?? [];
  const problem = buttonProblem(
    command,
    object === null ? null : parts.map(({ name, value }) => ({ name: name.name, part: value })),
    beside ?? undefined,
    known,
    labelled,
  );
  const sourceOf = (part: Expression): SourceSpan => unwrap(answers.identity.sourceOf(part)).span;
  if (problem === null) {
    const value = parts.find(({ name }) => name.name === "value")?.value;
    return command === "askChoice" && value !== undefined && returnsNone?.(value) === true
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
 * The fields that a dict written in place is sure to give its form, in source order: an entry goes where a later one has
 * its key (V30 §40), and where a later key has no known text, as it may be the same. The last entry stays under any key.
 */
function lastingFields(
  answers: Answers,
  index: SliceIndex,
  dict: DictLiteral,
  known: WrittenValue,
): readonly WrittenField[] {
  const texts = dict.entries.map(({ key }) => {
    answers.messageWork(1);
    const text = staticText(key) ?? known(key);
    return typeof text === "string" ? text : null;
  });
  return lastingEntries(dict, texts).flatMap((lasting) => {
    const { key, value } = lasting.entry;
    // (a key known to be no text has an error of its own)
    if (lasting.text === null && known(key) !== undefined) return [];
    const subject = entrySubject(answers, index, lasting);
    return subject === null ? [] : [{ subject, value }];
  });
}

/** The subject of a field that a dict's entry surely gives; `null` for an entry that may go, or whose key is no text. */
export function entrySubject(
  answers: Answers,
  index: SliceIndex,
  { entry: { key }, text, sure }: LastingEntry,
): string | null {
  if (!sure) return null;
  if (text !== null) return formFieldSubject(text);
  if (keyErred(answers, index, key)) return null;
  return openFieldSubject(answers.program().textAt(index.site(answers.identity.sourceOf(key))));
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
