import type {
  CallExpression,
  Expression,
  ImportTextExpression,
  InteractionExpression,
  SayParts,
  TagQueryExpression,
} from "../../../ast.js";
import {
  ARGUMENT_KIND_RULES,
  argumentKindMessage,
  type ArgumentKindRule,
  isArgumentKindPosition,
} from "../../../argument-kind-rules.js";
import { builtinCallProblems } from "../../../builtin-call-checks.js";
import { CONVERSIONS, isConversion } from "../../../conversions.js";
import { noPacingMessage } from "../../../delay-rules.js";
import { handleMethod, isHandleKind, kindsWithMethod } from "../../../handle-members.js";
import { isChoiceAsk } from "../../../ask-options.js";
import { nullStartMessage, prefillProblem } from "../../../prefill-rules.js";
import { listInTextMessage, unshownInTextMessage } from "../../../shown-text-rules.js";
import {
  isKnown,
  members,
  nonNullType,
  NULL_TYPE,
  resolved,
  type StaticType,
  union,
  UNKNOWN_TYPE,
  valueKindOfType,
} from "../../../static-types.js";
import { describeKind, describeValue } from "../../../static-types/type-names.js";
import { scalarKey } from "../../../switch-cases.js";
import { textOperandMessage } from "../../../text-operand-rules.js";
import type { SourceSite } from "../../graph.js";
import type { ValueKind } from "../../../values/value-kinds.js";
import type { Answers } from "../answers.js";
import type { Item, ItemTag } from "../items.js";
import { tagBits } from "../narrowing/kind-bits.js";
import { typeOfKinds } from "../contract-descriptors.js";
import { argumentValueProblems, type WrittenValue } from "./argument-values.js";
import { conversionDefaulted, conversionOperand } from "./conversion-operands.js";
import type { CoreCode, CoreDiagnostic } from "../result.js";
import { methodCategory } from "../method-categories.js";
import { SHOWS } from "../slice-builtins.js";
import {
  OPERAND_POSITIONS,
  operandRules,
  positionsOf,
  startedFields,
  submitsByItself,
  type OperandRule,
} from "../slice-syntax/operand-rules.js";
import { diagnosticSites } from "./diagnostic-sites.js";
import { dictOptionErrors } from "./form-starts.js";
import { operandNodes } from "./operand-nodes.js";
import { nodeOf, type SliceIndex, unwrap } from "./slice-index.js";
import { type SettledButtons, writtenButtonErrors } from "./written-buttons.js";

/*
 * The operand table's compile errors (#3971): an argument of a built-in, `takePhoto`, `askImage`, an ask
 * (`ASK_POSITIONS`), an import or a tag query's list each of whose kinds fails at its position, for every value or by
 * its type (ADR 0021 rules 1.8, 1.10: `fails`), or a value its own rule refuses (`argument-values.ts`); a button's
 * (`written-buttons.ts`); a key or a message's option of no kind its row takes; a `say`'s pacing that gives nothing.
 */

/** An operand's error: its code, its sentence and its site. */
interface OperandError {
  readonly code: CoreCode;
  readonly message: string;
  readonly site: SourceSite;
}

/**
 * The asks' positions that give an error for a kind they do not take: `askForm`'s rules and these prefills. A start
 * known to be `null` gives one at each position it leaves empty (`knownNull`).
 */
const ASK_POSITIONS: ReadonlySet<string> = new Set([
  "askText.prefill",
  "askNumber.prefill",
  "askInteger.prefill",
  "askChoice.prefill",
  "askChoices.prefill",
  "askForm.outro",
  "askForm.submit",
  "askForm.cancel",
]);

/** The operands' errors, by the operand, and what a wrong button's one error settles besides. */
interface OperandErrors {
  readonly errors: ReadonlyMap<Expression, readonly OperandError[]>;
  readonly buttons: {
    readonly operands: ReadonlySet<Expression>;
    readonly replaced: ReadonlySet<CoreDiagnostic>;
  };
}

const ERRORS = new WeakMap<Answers, OperandErrors>();

/**
 * The errors of each operand of the program that this module gives; `types`, the facts' type of each expression, asked
 * only where an operand fails, `shown`, the values the source shows, and `known`, those the program knows, by which a
 * form's dict and a button's colour are judged (`writtenButtonErrors`).
 */
export function operandErrors(
  answers: Answers,
  index: SliceIndex,
  types: () => (expression: Expression) => StaticType,
  shown: () => WrittenValue,
  known: () => WrittenValue,
): OperandErrors {
  let found = ERRORS.get(answers);
  if (found !== undefined) return found;
  const errors = new Map<Expression, readonly OperandError[]>();
  const buttons: SettledButtons = { operands: new Set(), replaced: new Set() };
  let typeOf: ((expression: Expression) => StaticType) | null = null;
  const typed = (): ((expression: Expression) => StaticType) => (typeOf ??= types());
  const written = shown();
  const values = known();
  const sites = diagnosticSites(answers);
  const { identity } = answers;
  const { "askChoice.value": returned } = OPERAND_POSITIONS.interactionExpression;
  const returnsNone = (value: Expression): boolean =>
    fails(answers, index, "askChoice.value", value, returned) !== null;
  for (const node of operandNodes(index)) {
    const rules = operandRules(node.kind);
    if (rules === undefined) continue;
    const form = node.kind === "interactionExpression" && node.interactionKind === "form";
    for (const { message, operand, site } of [
      ...writtenButtonErrors(answers, index, node, values, returnsNone, buttons),
      ...(form ? dictOptionErrors(answers, index, node, values) : []),
    ])
      errors.set(operand, [...(errors.get(operand) ?? []), { code: "TSV029", message, site }]);
    let fields: ReadonlyMap<Expression, string> | null = null;
    for (const [position, operand] of positionsOf(node)) {
      const rule = rules[position];
      if (rule === undefined || buttons.operands.has(operand)) continue;
      if (rule.otherKinds !== undefined) {
        // (at the operand as written, where the known values' check reports it: an identity call, not its argument)
        const site = index.site(identity.viewOf(unwrap(identity.sourceOf(operand))));
        if (
          !sites.erredStartingWithin(site) &&
          (fails(answers, index, position, operand, rule) !== null ||
            writtenOtherwise(answers, index, operand, rule.takes))
        )
          errors.set(operand, [{ ...rule.otherKinds, site }]);
        continue;
      }
      if (
        node.kind !== "callExpression" &&
        node.kind !== "interactionExpression" &&
        node.kind !== "tagQueryExpression" &&
        node.kind !== "importTextExpression"
      )
        continue;
      const empty = rule.opensEmpty === true && knownNull(answers, index, operand);
      if (node.kind === "interactionExpression" && !empty && !ASK_POSITIONS.has(position)) continue;
      if (node.kind === "importTextExpression" && position !== "prefill") continue;
      if (
        node.kind === "callExpression" &&
        (givesDefault(node, position) || isDefault(node, position))
      )
        continue;
      // (a tag query's bound keeps its own answer: only its lists are arguments of `ARGUMENT_KIND_RULES`)
      if (node.kind === "tagQueryExpression" && position !== "list") continue;
      // (one problem, one diagnostic: an operand the analysis has an error starting in keeps its refusal)
      if (sites.erredStartingWithin(index.site(operand))) continue;
      if (
        empty &&
        (node.kind === "interactionExpression" || node.kind === "importTextExpression")
      ) {
        if (node.kind === "interactionExpression") fields ??= startedFields(node);
        const problem = nullStart(node, operand, fields?.get(operand) ?? null);
        if (problem !== null) errors.set(operand, [{ ...problem, site: index.site(operand) }]);
        continue;
      }
      const label = labelTextError(answers, index, position, operand);
      if (label !== null) {
        errors.set(operand, [label]);
        continue;
      }
      // (a conversion's value by its class, with the items of the kinds that reach it; any other by the base's rule)
      const classed =
        rule.checked === "conversion" && node.kind === "callExpression"
          ? conversionOperand(answers, index, node, operand)
          : null;
      const items =
        classed === null || classed.class === "base"
          ? fails(answers, index, position, operand, rule)
          : classed.class === "fails"
            ? classed.items
            : null;
      if (items === null) {
        const problems = argumentValueProblems(node, position, operand, written);
        if (problems.length > 0)
          errors.set(
            operand,
            problems.map(({ code, message, at }) => ({ code, message, site: index.site(at) })),
          );
        continue;
      }
      const error = described(answers, index, node, position, operand, items, typed());
      if (error !== null) errors.set(operand, [{ ...error, site: index.site(operand) }]);
    }
  }
  for (const say of [...index.statements, ...index.says]) {
    if (say.kind !== "sayStatement" && say.kind !== "sayExpression") continue;
    const { pacing } = say;
    if (pacing === null || pacing === "instant" || !givesNothing(answers, index, pacing)) continue;
    const site = index.site(pacing);
    if (sites.erredStartingWithin(site)) continue;
    errors.set(pacing, [
      { code: "TSV043", message: noPacingMessage(commaLine(say, pacing)), site },
    ]);
  }
  ERRORS.set(answers, (found = { errors, buttons }));
  return found;
}

/**
 * Whether a value is `null` in every run that reaches it: by its kinds, a parameter's left to the run, as its callers
 * decide them; or as a call of a method whose contract gives `null`, on a handle or on an unknown value where only
 * handles have that method.
 */
function givesNothing(answers: Answers, index: SliceIndex, value: Expression): boolean {
  const present = (of: Expression): readonly Item[] =>
    (answers.at(nodeOf(answers, index, of))?.items ?? []).filter((item) => item.tag !== "empty");
  const own = present(value);
  if (own.length > 0 && own.every((item) => item.tag === "null" && item.untypedParameter !== true))
    return true;
  const call = unwrap(value);
  if (call.kind !== "callExpression" || call.callee.kind !== "propertyAccessExpression")
    return false;
  const { name } = call.callee.property;
  const receiver = present(call.callee.object)
    .map((item) => item.tag)
    .filter((kind) => kind !== "null");
  // (a parameter of a function that nothing calls has no kinds)
  const open = receiver.length === 0 || receiver.includes("unknown");
  if (open && methodCategory(name) !== undefined) return false;
  const having = open ? kindsWithMethod(name) : receiver;
  return (
    having.length > 0 &&
    having.every((kind) => isHandleKind(kind) && handleMethod(kind, name)?.result === "null")
  );
}

/** The line that the comma before a pacing ends, or `null` where the pacing stands on it or the `say` is bounded. */
function commaLine(say: SayParts, pacing: Expression): number | null {
  const { end } = say.value.span;
  const bounded = say.span.end.offset > pacing.span.end.offset;
  return bounded || pacing.span.start.line === end.line ? null : end.line + 1;
}

/**
 * Whether the run gives a call's `default:` for each value at `position` that does not convert, so that no run fails
 * there (V30 §13): a conversion's value beside a `default:`, and the text of `fromJson` and `fileFromBase64`.
 */
export function givesDefault(call: CallExpression, position: string): boolean {
  if (position === "fromJson.text" || position === "fileFromBase64.text") return true;
  const callee = call.callee.kind === "identifier" ? call.callee.name : null;
  if (callee === null || !isConversion(callee)) return false;
  return position === `${callee}.${CONVERSIONS[callee].parameter}` && conversionDefaulted(call);
}

/** Whether `position` is a conversion's `default:`, which the analysis's fallback rule judges (ADR 0021 rule 7). */
function isDefault(call: CallExpression, position: string): boolean {
  const callee = call.callee.kind === "identifier" ? call.callee.name : null;
  return callee !== null && isConversion(callee) && position === `${callee}.default`;
}

/** The present items of an operand or its elements where each is definite, known and not brought by a call, else `null`. */
function definite(items: readonly Item[]): readonly Item[] | null {
  const present = items.filter((item) => item.tag !== "empty");
  return present.length === 0 ||
    present.some(
      (item) =>
        item.tag === "unknown" ||
        item.cert !== "def" ||
        item.called === true ||
        item.untypedParameter === true,
    )
    ? null
    : present;
}

/**
 * Whether an operand is `null` in every run that reaches it (V30 §20's "known at compile time to be `null`"): by its
 * kinds, not one a call brings, as `definite` leaves it out; by the literal each way there stores; or by a type test
 * that leaves only the `null` of a written type, which its stores check.
 */
function knownNull(answers: Answers, index: SliceIndex, operand: Expression): boolean {
  const node = nodeOf(answers, index, operand);
  const answer = answers.at(node);
  const items = answer?.items ?? [];
  if (
    items.length > 0 &&
    items.every(
      (item) => item.tag === "null" && item.called !== true && item.untypedParameter !== true,
    )
  )
    return true;
  const read = answer?.place ?? null;
  if (read === null || items.length === 0) return false;
  if (answers.heldLiteral(node) === scalarKey(null).key) return true;
  const { admitted } = answers.place(read.id, read.path);
  const allowed = answers.provedAllowed(node);
  return (
    admitted.by === "written" &&
    allowed !== null &&
    admitted.kinds.every((kind) => (kind === "null") === ((tagBits(kind) & allowed) !== 0))
  );
}

/** The error of a start known to be `null`: `field`'s, or a prefill's in its ask's or the import's words. */
function nullStart(
  node: InteractionExpression | ImportTextExpression,
  operand: Expression,
  field: string | null,
): { readonly code: CoreCode; readonly message: string } | null {
  if (field !== null)
    return { code: "TSV039", message: nullStartMessage(field, operand, submitsByItself(node)) };
  const kind = node.kind === "interactionExpression" ? node.interactionKind : "import";
  return isChoiceAsk(kind) ? null : prefillProblem(kind, operand, NULL_TYPE, () => "");
}

/**
 * The error at a form button whose every value the analysis gives is an object whose `text:` holds only kinds its
 * rule's `text` lacks (V30 §20, as `formButton` refuses it when the form opens), wherever the object is written; else
 * `null`, the run's check deciding what the analysis does not prove.
 */
function labelTextError(
  answers: Answers,
  index: SliceIndex,
  position: string,
  operand: Expression,
): OperandError | null {
  if (!isArgumentKindPosition(position)) return null;
  const rule: ArgumentKindRule = ARGUMENT_KIND_RULES[position];
  const takes = rule.text;
  if (takes === undefined) return null;
  const node = nodeOf(answers, index, operand);
  const whole = definite(answers.at(node)?.items ?? []);
  if (whole === null || whole.some((item) => item.tag !== "object")) return null;
  const text = definite(answers.valueAt(node, ["text"]).items);
  if (text === null || text.some((item) => takes.some((kind) => kind === item.tag))) return null;
  return {
    code: "TSV043",
    message: argumentKindMessage(rule, valueKinds(text), "text"),
    site: index.site(operand),
  };
}

/**
 * The kinds of the first element of a list or set written in place each of whose definite kinds `elements` lacks
 * (`fails`), else none.
 */
function failingElement(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
  elements: readonly string[],
): readonly ValueKind[] | undefined {
  const written = unwrap(operand);
  if (written.kind !== "listLiteral" && written.kind !== "setLiteral") return undefined;
  for (const element of written.elements) {
    const found = definite(answers.at(nodeOf(answers, index, element))?.items ?? []);
    if (found !== null && found.every((item) => !elements.includes(item.tag)))
      return valueKinds(found);
  }
  return undefined;
}

/** The value kinds of definite items (`definite`: no unknown, no `empty`). */
function valueKinds(items: readonly Item[]): readonly ValueKind[] {
  return items.flatMap((item) =>
    item.tag === "unknown" || item.tag === "empty" ? [] : [item.tag],
  );
}

/** The prefills where some text runs: a blank one opens the field empty (V30 §20 "Prefilled answers"). */
const TEXT_RUNS: ReadonlySet<string> = new Set([
  "askNumber.prefill",
  "askInteger.prefill",
  "askChoice.prefill",
]);

/**
 * The value's items where each kind fails at the operand's rule (every value of it, or by its type: a `number` where a
 * whole number goes, V30 §20), else `null`. Invariant: `consume`'s error condition (all items definite, known, untaken)
 * via `cert`; and the form passes, no item came by a call or is text at `TEXT_RUNS`, and where a rule judges elements
 * a taken list or set fails only by an element written in place (one read may be empty).
 */
function fails(
  answers: Answers,
  index: SliceIndex,
  position: string,
  operand: Expression,
  rule: OperandRule,
): readonly Item[] | null {
  if (rule.form !== undefined && !rule.form(operand)) return null;
  const items = definite(answers.at(nodeOf(answers, index, operand))?.items ?? []);
  if (items === null) return null;
  const kinds = items.map((item) => item.tag);
  if (TEXT_RUNS.has(position) && kinds.includes("string")) return null;
  // (where the run shows the value as text, `unknowns: "none"`, only a kind no text shows fails: the list's elements, or
  // the operand of a rule without them)
  const shown = rule.unknowns === "none";
  const taken = shown && rule.elements === undefined ? [...rule.takes, ...SHOWS] : rule.takes;
  if (kinds.every((kind) => !taken.includes(kind))) return items;
  const elements =
    rule.elements === undefined ? undefined : shown ? [...rule.elements, ...SHOWS] : rule.elements;
  const written = unwrap(operand);
  if (
    elements === undefined ||
    (written.kind !== "listLiteral" && written.kind !== "setLiteral") ||
    !kinds.every((kind) => taken.includes(kind))
  )
    return null;
  return written.elements.some((element) => {
    const found = definite(answers.at(nodeOf(answers, index, element))?.items ?? []);
    return found !== null && found.every((item) => !elements.includes(item.tag));
  })
    ? items
    : null;
}

/**
 * Whether a written type alone shows that no value of `operand` is of `takes`, whatever a call brings (V30 §13): the
 * type of the place it reads, also one copied from a written place, or the result type of the function it calls.
 */
function writtenOtherwise(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
  takes: OperandRule["takes"],
): boolean {
  const none = (kinds: readonly ItemTag[]): boolean =>
    kinds.length > 0 &&
    kinds.every((kind) => kind !== "unknown" && kind !== "empty" && !takes.includes(kind));
  const { place = null, items = [] } = answers.at(nodeOf(answers, index, operand)) ?? {};
  if (place !== null) {
    const admitted = answers.admittedType(place.id, place.path);
    return (
      (admitted.by === "written" || (admitted.by === "decided" && admitted.inherited)) &&
      none(admitted.kinds)
    );
  }
  const call = unwrap(operand);
  return (
    call.kind === "callExpression" &&
    (index.authorOf(call)?.returnTypeAnnotation ?? null) !== null &&
    none(items.map((item) => item.tag))
  );
}

/**
 * The failing value's type: the facts' type of `operand` cut to the kinds of its `items` (a read of a written `T?`
 * holding `null` is `null`), a collection of no known element given its elements' definite kinds.
 */
function valueType(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
  items: readonly Item[],
  facts: StaticType,
): StaticType {
  const elementItems = definite(
    answers.valueAt(nodeOf(answers, index, operand), ["element"]).items,
  );
  const element =
    elementItems === null
      ? UNKNOWN_TYPE
      : typeOfKinds(
          elementItems.map((item) => item.tag),
          UNKNOWN_TYPE,
        );
  const kept = members(facts).flatMap((member): StaticType[] => {
    const kind = valueKindOfType(resolved(member));
    if (!items.some((item) => item.tag === kind)) return [];
    const value = resolved(member);
    return (value.kind === "list" || value.kind === "set" || value.kind === "dict") &&
      !isKnown(value.element)
      ? [{ ...value, element }]
      : [member];
  });
  return kept.length > 0
    ? union(kept)
    : typeOfKinds([...new Set(items.map((item) => item.tag))], element);
}

/**
 * Today's note on a variable without a written type whose whole-number start a later store widens to a `number` (ADR
 * 0021 rule 1.2): `'n' is a number because line 2 can store a non-whole number in it.`, the line of the stored value,
 * where the store its contract's `number` came by is proved that store (`n = …` itself, not a copy's initializer or
 * another place's store); else "", where today's note may still name a line (#4654).
 */
function widenedNote(answers: Answers, index: SliceIndex, operand: Expression): string {
  const read = unwrap(operand);
  if (read.kind !== "identifier") return "";
  const place = answers.at(nodeOf(answers, index, operand))?.place ?? null;
  if (place === null || place.path.length > 0) return "";
  const { kinds } = answers.place(place.id).contract;
  const writer = kinds.find((item) => item.tag === "number")?.writer ?? null;
  if (
    writer === null ||
    writer.kind === "initializer" ||
    !kinds.some((item) => item.tag === "integer" && item.writer?.kind === "initializer")
  )
    return "";
  const store = index.storeAt(writer);
  return store?.kind === "assignmentStatement" &&
    store.operator === "=" &&
    store.target.kind === "identifier" &&
    store.target.name === read.name
    ? ` '${read.name}' is a number because line ${store.value.span.start.line + 1} can store a non-whole number in it.`
    : "";
}

/**
 * Today's code and sentence for a failing operand at `position` of `node`, or `null` where today's rule gives none; the
 * widening note only where its store is proved, so the sentence may lack a note today's gives (#4654).
 */
function described(
  answers: Answers,
  index: SliceIndex,
  node: CallExpression | InteractionExpression | TagQueryExpression | ImportTextExpression,
  position: string,
  operand: Expression,
  items: readonly Item[],
  facts: (expression: Expression) => StaticType,
): { readonly code: CoreCode; readonly message: string } | null {
  const type = valueType(answers, index, operand, items, facts(operand));
  const typeOf = (expression: Expression): StaticType =>
    unwrap(expression) === unwrap(operand) ? type : facts(expression);
  const nonNull = nonNullType(type);
  const argument = node.kind === "tagQueryExpression" ? "tagQuery.list" : position;
  if (isArgumentKindPosition(argument)) {
    const rule = ARGUMENT_KIND_RULES[argument];
    const option =
      node.kind === "tagQueryExpression"
        ? (node.steps.flatMap((step) =>
            step.kind === "tagList" && step.value === operand ? [step.option] : [],
          )[0] ?? rule.option)
        : rule.option;
    // (a list of the kinds it takes fails by an element written in place, `fails`: that element's sentence)
    const element =
      "elements" in rule &&
      items.every((item) => rule.kinds.some((kind: string) => kind === item.tag))
        ? failingElement(answers, index, operand, rule.elements)
        : undefined;
    return {
      code: "TSV043",
      message:
        element === undefined
          ? argumentKindMessage(rule, valueKinds(items), "this", option)
          : argumentKindMessage(rule, element, "element", option),
    };
  }
  if (node.kind === "tagQueryExpression") return null;
  if (node.kind === "interactionExpression" || node.kind === "importTextExpression") {
    // (the four prefills of `ASK_POSITIONS` and the import's, `askChoices`' being an argument kind position)
    const kind = node.kind === "importTextExpression" ? "import" : node.interactionKind;
    if (isChoiceAsk(kind)) return null;
    const problem = prefillProblem(kind, operand, type, () => widenedNote(answers, index, operand));
    return problem === null ? null : { code: problem.code, message: problem.message };
  }
  if (position === "askImage.message" || position === "askImage.hint") {
    const member = members(nonNull).filter(isKnown)[0];
    if (member === undefined) return null;
    const field = position === "askImage.message" ? "an ask question" : "an input hint";
    return resolved(member).kind === "list"
      ? { code: "TSV040", message: listInTextMessage(field) }
      : { code: "TSV042", message: unshownInTextMessage(field, describeValue(resolved(member))) };
  }
  if (node.kind !== "callExpression" || node.callee.kind !== "identifier") return null;
  const callee = node.callee.name;
  // (a decrypt call's value: the sentence today's checker and the lock's runtime check share)
  if (
    (callee === "decryptText" && position === "decryptText.text") ||
    (callee === "decryptFile" && position === "decryptFile.file")
  )
    return {
      code: "TSV043",
      message: textOperandMessage(
        callee,
        describeKind(nonNull.kind === "never" ? resolved(type) : nonNull),
      ),
    };
  // (a built-in's own problems at the operand, by its value's type, the others' by the facts; its known values are the
  // core's own checks)
  const problem = builtinCallProblems(callee, node, typeOf, () => undefined).find(
    (found) =>
      found.kind === "invalidOperand" &&
      found.span.start.offset >= operand.span.start.offset &&
      found.span.end.offset <= operand.span.end.offset,
  );
  return problem === undefined
    ? null
    : { code: "TSV043", message: `${problem.message}${problem.fix ?? ""}` };
}
