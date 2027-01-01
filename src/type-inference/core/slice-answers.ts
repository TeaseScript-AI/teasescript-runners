import type {
  CallExpression,
  Expression,
  InteractionExpression,
  ListLiteral,
  PropertyAccessExpression,
  Statement,
} from "../../ast.js";
import { CONVERSIONS, isConversion, type Conversion } from "../../conversions.js";
import { dictProperty } from "../../dict-operations.js";
import type { ConversionName } from "../../language-facts.js";
import { isHandleKind, propertyTypeOn } from "../../handle-members.js";
import {
  expressionChildren,
  expressionParts,
  testedPathSteps,
  unwrap,
} from "../../expression-children.js";
import { isChoiceAsk } from "../../ask-options.js";
import { listProperty } from "../../list-methods.js";
import { BUILT_IN_SPEAKER_PROPERTIES, SPEAKER_FIELD_DOMAINS } from "../../speaker-terms.js";
import { TEMPORAL_KINDS } from "../../temporal-builtins.js";
import { isTextMember } from "../../text-operations.js";
import { isKnown, members, type StaticType } from "../../static-types.js";
import { caseLiteral, impossibleCaseMessage } from "../../switch-cases.js";
import type { PlaceId } from "../graph.js";
import type { FlowNode } from "./flow-graph.js";
import type { AdmittedType, Answers } from "./answers.js";
import { joinSteps, keptSteps } from "./budget.js";
import { changedCopies } from "./check-result/changed-copies.js";
import { diagnosticSites } from "./check-result/diagnostic-sites.js";
import { formDecisions } from "./check-result/form-starts.js";
import {
  insertionRefusals,
  type LiftedAdds,
  temporaryAddRefusals,
} from "./check-result/insertions.js";
import {
  convertedText,
  elementReadProofs,
  expressionTypes,
  knownNumber,
  knownText,
  programValues,
  writtenValues,
} from "./check-result/check-result.js";
import { nullUseReads } from "./check-result/null-reads.js";
import { callsAuthor, operandNodes, statementOperandNodes } from "./check-result/operand-nodes.js";
import { mayRunAt, nodeOf, SliceIndex, SLICE_DEPTH } from "./check-result/slice-index.js";
import { closedType, pastValueDepth, VALUE_DEPTH } from "./contract-descriptors.js";
import type { CoreDiagnostic } from "./result.js";
import { oneType } from "./consumers/kinds.js";
import { makeItem, REASON, type Item, type ItemTag, unknownNull, withoutMissing } from "./items.js";
import { type RunCheck, runCheckedWarning } from "./messages/run-checked.js";
import { declaredProperty } from "./method-categories.js";
import { tagBits } from "./narrowing/kind-bits.js";
import { propertyStep, siteKey } from "./program.js";
import { givesDefault, operandErrors } from "./check-result/operand-errors.js";
import {
  conversionDefaulted,
  conversionOperand,
  defaultProved,
  failsOnText,
  writtenNullDefault,
} from "./check-result/conversion-operands.js";
import { choiceErrorsAt } from "./check-result/written-buttons.js";
import { writtenButtonsOf } from "./slice-syntax/button-operands.js";
import {
  operandRules,
  type OperandRule,
  lineSelectors,
  openFormOf,
  type OpenForm,
  positionsOf,
  type OperandCheck,
  runCheckedPosition,
  submitsByItself,
  unwrapped,
  writtenNull,
} from "./slice-syntax/operand-rules.js";
import {
  handlePositions,
  handlesAlone,
  messageStore,
  shownAs,
} from "./slice-syntax/handle-positions.js";
import {
  type SpeakerContext,
  speakerParts,
  speakerPositions,
} from "./slice-syntax/speaker-positions.js";
import { isSpeakerText } from "./contract/terms.js";
import { isRunChecked, type Outside, runChecked } from "./slice-syntax.js";

/**
 * A gate's refusals, each yielded. Its return is `void`: a `return` of a refusal, as these functions once gave their
 * first, is a compile error, where `for…of` would drop it and the refused source would be answered.
 */
type Refused = Generator<Outside, void, undefined>;

/**
 * The kinds a built-in field of a speaker declaration takes (V30 §37), and the runtime function that refuses another
 * (`check`): the setter, which checks each value where it is set (`SPEAKER_FIELD_TAKES`). An unknown is taken only of an
 * external origin with a check; any other value outside `takes` is outside the slice. A colour takes `any` value, since
 * one the runtime cannot read falls back.
 */
interface FieldKinds {
  readonly takes: readonly ItemTag[] | "any";
  readonly check: OperandCheck | null;
}
const SETTER_CHECK: OperandCheck = {
  file: "src/runtime/expression-rules/speakers.ts",
  function: "checkSpeakerProperty",
};
const SPEAKER_TEXT_FIELD: FieldKinds = {
  takes: ["string", "integer", "number", "boolean", "null"],
  check: SETTER_CHECK,
};
/**
 * A field whose declaration takes what a store through the speaker's name takes (`SPEAKER_FIELD_DOMAINS`). The other
 * rows, a name or title, differ from a store's by design.
 */
function stored(field: string): FieldKinds {
  const domain = SPEAKER_FIELD_DOMAINS.get(field);
  if (domain?.kind === "falls back") return { takes: "any", check: null };
  if (domain?.kind === "fixed" && !domain.list) return { takes: ["string"], check: SETTER_CHECK };
  if (domain?.kind !== "takes") throw new Error(`${field} takes no listed kinds as a store.`);
  return { takes: domain.kinds, check: SETTER_CHECK };
}
export const SPEAKER_FIELD_KINDS: ReadonlyMap<string, FieldKinds> = new Map([
  ...["displayName", "title", "shortTitle", "firstName", "lastName"].map(
    (field): [string, FieldKinds] => [field, SPEAKER_TEXT_FIELD],
  ),
  ...[
    "defaultSaySkippable",
    "presentation",
    "bubble",
    "prose",
    "font",
    "avatar",
    "color",
    "alias",
    "gender",
  ].map((field): [string, FieldKinds] => [field, stored(field)]),
]);

/**
 * The operand rules the route reports as the core gives them: C13's (a `for` loop's iterable, a method's argument,
 * what `toJson` writes), C3's (a condition, `and`, `or`, `not`), C4's (an arithmetic or comparison operand), C11's (a
 * `${…}` value), a built-in field's domain at a store (`speakerField`, #2819) and C12's at a dict
 * literal's key (`key`). An operand diagnostic of any other rule, or of the last two elsewhere, refuses its program.
 */
const ROUTE_OPERAND_RULES: ReadonlySet<string> = new Set([
  "iterable",
  "argument",
  "json",
  "boolean",
  "operator",
  "shown",
  "speakerField",
  "key",
  "choice", // (what a choice ask's buttons return, V30 §19, `choiceValues`)
]);

/** C11's refusal of a partly shown list at `${…}`, unshown kinds beside an open unknown included (#5107). */
const PARTLY_SHOWN_LIST = "a list at ${…} of which only some kinds can be shown";

/**
 * Whether the route reads the member `name` of a value of the kind `tag`: a list's and a set's properties (V30 §16),
 * text's `length` (V30 §9), a dict's `length`, `keys` and `values` (V30 §40), a date or time value's field and a
 * calendar duration's part (V30 §35, `declaredProperty`), and a handle's property of one type that is never `null`
 * (V30 §22, §27, §37, `HANDLE_MEMBERS`).
 */
function readsMember(tag: string, name: string): boolean {
  if (tag === "list" || tag === "set") return listProperty(name) !== undefined;
  if (isHandleKind(tag)) return propertyTypeOn([tag], name) !== undefined;
  if (tag === "dict") return dictProperty(name) !== undefined;
  if (declaredProperty(tag, name) !== undefined) return true;
  return tag === "string" && name === "length";
}

/** The speaker table's context over `index` (`SPEAKER_POSITIONS`): the stores whose fields the analysis names. */
function speakerContext(answers: Answers, index: SliceIndex): SpeakerContext {
  const { reachedFields } = answers.program();
  return { index, fieldStore: (store) => reachedFields.has(siteKey(index.site(store.target))) };
}

/**
 * Whether a value at an arm marked `part` (`speakerParts`), the only arms that take a speaker into a part of a value,
 * holds a `speaker` item, in a project that holds a speaker's value (`context`; without one, a `speaker` item stands for
 * no value). A declaration's property puts one into the declared speaker, which `toJson` meets by that speaker's own
 * item; every other way in is refused (#4553).
 */
function speakerEnteredPart(
  context: SpeakerContext | null,
  heldKinds: (expression: Expression) => readonly ItemTag[],
): boolean {
  if (context === null) return false;
  for (const expression of speakerParts(context))
    if (heldKinds(expression).includes("speaker")) return true;
  return false;
}

/** The kinds of V30 §35, whose members its tables decide. */
const TIME_KINDS: ReadonlySet<string> = new Set([
  ...TEMPORAL_KINDS,
  "duration",
  "calendarDuration",
]);

/**
 * A calendar duration's member whose error the analysis words with text's fix, where today's checker names its parts
 * (#4414): the route refuses its read.
 */
const partsFixLost = (tag: string, name: string): boolean =>
  tag === "calendarDuration" && isTextMember(name);

/** Whether `expression` reads through an index, a key or a list's selection (`first`, `last`, `random()`). */
function throughProjection(answers: Answers, expression: Expression): boolean {
  let read = unwrap(expression);
  while (read.kind === "propertyAccessExpression") {
    if (answers.accessStep(read).op === "selection") return true;
    read = unwrap(read.object);
  }
  return read.kind === "indexExpression";
}

/**
 * Where a selection the analysis gives no element is admitted (#3748), the closed list: a read the route's own fold
 * proves fails (its error stands), and a `say`'s whole value that the fold did not stop at undecided, where the run
 * fails; and one on a tested path, which needs no type. Any other use would lose today's check of its type (#4337); a
 * proved read's use loses it too, never planning (ruling 44754 on #3748).
 */
function selectionAdmitted(
  answers: Answers,
  index: SliceIndex,
): (read: PropertyAccessExpression) => boolean {
  const { failing, undecided } = elementReadProofs(answers, index);
  const admitted = new Set<Expression>(failing);
  for (const statement of index.statements) {
    if (statement.kind !== "sayStatement") continue;
    const value = unwrap(statement.value);
    if (!undecided.has(value)) admitted.add(value);
  }
  return (read) => admitted.has(read) || answers.program().onTestedPath(index.site(read));
}

/**
 * The answers that leave the slice, a construct's first refused part each, in the route's order: a compile stops at the
 * first; the screen census lists them all. A run-checked one (`RunChecked`) before it, a compile plans past with its
 * warning.
 */
export function* outsideAnswers(
  answers: Answers,
  index: SliceIndex,
  speakers: ReadonlySet<string>,
  lifted: LiftedAdds,
  nulls: NullOperands,
): Refused {
  const at = (site: { readonly file: number; readonly start: number; readonly end: number }) =>
    index.spanAt(site);
  for (const { site, what } of answers.fallbackRefusals)
    yield { file: site.file, span: at(site), what };
  for (const diagnostic of answers.diagnostics) {
    if (diagnostic.kind !== "operator") continue;
    const { rule } = diagnostic.rule;
    if (
      !ROUTE_OPERAND_RULES.has(rule) ||
      (diagnostic.rule.rule === "choice" && diagnostic.rule.missing === true) ||
      (rule === "key" && !index.isDictKey(diagnostic.site))
    ) {
      const refused = {
        file: diagnostic.site.file,
        span: at(diagnostic.site),
        what: "this operand",
      };
      const operand = index.findExpressionAt(diagnostic.site);
      yield operand !== undefined && diagnostic.rule.rule === "key"
        ? runChecked(refused, runCheckedWarning({ check: "type", value: operand }))
        : refused;
    } else if (diagnostic.rule.rule === "shown" && diagnostic.rule.list === "partly")
      yield {
        file: diagnostic.site.file,
        span: at(diagnostic.site),
        what: PARTLY_SHOWN_LIST,
        // (for the count: the kinds C11 found `${…}` cannot show, with their items' marks and writers: a written
        // element's own, where C11 stands at an element of a list literal, else the list's elements')
        because: () => {
          const operand = index.findExpressionAt(diagnostic.site);
          const node = operand === undefined ? undefined : nodeOf(answers, index, operand);
          const tags = diagnostic.kinds;
          const items =
            node === undefined
              ? []
              : index.parentOf(operand!)?.kind === "listLiteral"
                ? (answers.at(node)?.items ?? [])
                : answers.valueAt(node, ["element"]).items;
          return outsideBecause(
            "an element's kind outside what it shows",
            tags,
            items.filter((item) => tags.includes(item.tag)),
          );
        },
      };
  }
  const kindsAt = (expression: Expression): readonly ItemTag[] =>
    (answers.at(nodeOf(answers, index, expression))?.items ?? []).map((item) => item.tag);
  // a missing member of V30 §35's kinds: every kind of the receiver lacks it (`declaredProperty`), and the analysis
  // gives its compile error at the read (ADR 0021 rule 1.8)
  const memberErrors = new Set(
    answers.diagnostics.flatMap((diagnostic) =>
      diagnostic.class === "compile-error" &&
      diagnostic.kind === "member-read" &&
      diagnostic.rule.rule === "member" &&
      diagnostic.rule.use === "read"
        ? [`${diagnostic.site.file}:${diagnostic.site.start}:${diagnostic.site.end}`]
        : [],
    ),
  );
  const timeMemberError = (read: PropertyAccessExpression): boolean =>
    memberErrors.has(`${index.fileOf(read)}:${read.span.start.offset}:${read.span.end.offset}`) &&
    kindsAt(read.object).every(
      (tag) =>
        tag === "empty" ||
        (TIME_KINDS.has(tag) &&
          declaredProperty(tag, read.property.name) === undefined &&
          !partsFixLost(tag, read.property.name)),
    );
  // a type test of a value read through an index, a key or a selection (an `is`, or a switch's typed case): the
  // analysis's contract does not take its narrowing (#4429), so in such a project a property read of a V30 §35 kind a
  // type test proved is run-checked
  const projectionTested =
    index.expressions.some(
      (expression) =>
        expression.kind === "typeTestExpression" && throughProjection(answers, expression.value),
    ) ||
    index.statements.some(
      (statement) =>
        statement.kind === "switchStatement" &&
        statement.cases.some((test) => test.typeTest !== null) &&
        throughProjection(answers, statement.subject),
    );
  const provedTime = (expression: Expression): boolean =>
    (answers.at(nodeOf(answers, index, expression))?.items ?? []).some(
      (item) => item.proved === true && TIME_KINDS.has(item.tag),
    );
  // run-checked: any other property read whose receiver may hold a kind without that member (`readsMember`; an object's
  // and an unknown's are admitted, and a `null` beside one family where the analysis gives its error there,
  // `nullUseReads`); held: a selection with no element to select but where it is admitted (`selectionAdmitted`), whose
  // answer has no kind to check a written type's place by, as V30 §13 does (#5691)
  const admitted = selectionAdmitted(answers, index);
  const nullUse = nullUseReads(answers, index);
  const { reachedFields } = answers.program();
  for (const read of index.properties) {
    if (reachedFields.has(siteKey(index.site(read)))) continue;
    // (a member the receiver's kind lacks stops the run where it is read, TSR017)
    const memberRead = runChecked(
      { file: index.fileOf(read), span: read.span, what: "this member or element read" },
      runCheckedWarning({ check: "member", value: read.object, member: read.property.name }),
    );
    if (projectionTested && provedTime(read.object)) {
      yield memberRead;
      continue;
    }
    if (timeMemberError(read)) continue;
    const member = read.property.name;
    // a tested outside dict's `keys` and `values` are run-checked (#4398)
    const fits = ({ tag, fromExternal }: Item): boolean =>
      tag === "empty" ||
      tag === "object" ||
      tag === "unknown" ||
      (readsMember(tag, member) &&
        !(tag === "dict" && fromExternal === true && member !== "length"));
    if (nullUse(read, fits)) continue;
    if (!(answers.at(nodeOf(answers, index, read.object))?.items ?? []).every(fits))
      yield memberRead;
    // (a selection no run reaches never runs and has no element to check: #6048)
    else if (
      answers.accessStep(read).op === "selection" &&
      kindsAt(read).every((tag) => tag === "empty") &&
      !admitted(read) &&
      answers.program().live(nodeOf(answers, index, read))
    )
      yield {
        file: index.fileOf(read),
        span: read.span,
        what: "this member or element read",
        because: () => "a selection with no element to select",
      };
  }
  // a value that may be a speaker outside the positions the route takes one at (`SPEAKER_POSITIONS`), in a project that
  // reads a speaker's name or the contextual `speaker` as a value; one that reads it only as the receiver of stores
  // whose fields the analysis names holds no speaker's value
  const fieldReceiver = (read: Expression): boolean => {
    const store = index.storeOfReceiver(read);
    return (
      store?.target.kind === "propertyAccessExpression" &&
      store.target.object === read &&
      reachedFields.has(siteKey(index.site(store.target)))
    );
  };
  // (an expression the flow graph does not hold has no answer, so no value of its own)
  const heldKinds = (expression: Expression): readonly ItemTag[] => {
    const node = answers.graph.expressionAt(index.site(expression));
    return (node === undefined ? [] : (answers.at(node)?.items ?? [])).map((item) => item.tag);
  };
  // (a speaker's value exists only where its name or `speaker` is read: outside data holds none)
  const readsSpeaker = index.reads.some(
    (read) => (speakers.has(read.name) || read.name === "speaker") && !fieldReceiver(read),
  );
  const speakerAt = readsSpeaker ? speakerContext(answers, index) : null;
  if (speakerAt !== null) {
    const taken = speakerPositions(speakerAt);
    for (const expression of index.expressions)
      if (!taken.has(expression) && heldKinds(expression).includes("speaker"))
        yield {
          file: index.fileOf(expression),
          span: expression.span,
          what: "this use of a speaker",
        };
  }
  // a value that may be a message handle outside the positions the route takes one at (`handlePositions`), in a project
  // that holds a say value; without one, a handle is outside data a type test narrows or a written parameter's, whose
  // uses the route answers by their own rules
  if (index.says.length > 0) {
    const taken = handlePositions(index);
    for (const expression of index.expressions)
      if (!taken.has(expression) && heldKinds(expression).includes("messageHandle"))
        yield {
          file: index.fileOf(expression),
          span: expression.span,
          what: "this use of a message handle",
        };
  }
  // a store into a message's `text` (V30 §37: it takes only text) of a value the analysis does not show is text, through
  // a receiver that may be another kind than a message handle there (#2768); through a handle alone it is judged as a
  // written `string` place's (docs/specifications/type-inference-accepted-record/admission.md#r4-524); a literal's
  // colours are checked where only message handles receive it
  for (const statement of index.statements) {
    if (!messageStore(statement)) continue;
    const receiver = kindsAt(statement.target.object);
    if (!receiver.includes("messageHandle")) continue;
    if (!handlesAlone(receiver) && !shownAs(kindsAt(unwrap(statement.value)), "string"))
      yield {
        file: index.fileOf(statement),
        span: statement.span,
        what: "this store into a message's text",
      };
  }
  // `toJson` of a value that may hold a speaker, whose start values are not all checked (#4553, #4557). Where none
  // entered a part, only the argument itself can be one, which no arm of `SPEAKER_POSITIONS` takes; else what the walk
  // has not shown free of one holds it: a place without items, an unknown not of outside data alone (the host and
  // storage hand in no speaker), and a part below the walk's end
  const entered = speakerEnteredPart(speakerAt, heldKinds);
  const holdsSpeaker = (value: Expression): boolean => {
    const node = nodeOf(answers, index, value);
    const paths: (readonly string[])[] = [[]];
    for (let path = paths.pop(); path !== undefined; path = paths.pop()) {
      const { items, properties } = answers.valueAt(node, path);
      const tags = items.map((item) => item.tag);
      if (
        items.length === 0 ||
        tags.includes("speaker") ||
        items.some((item) => item.tag === "unknown" && item.reasons !== REASON.external)
      )
        return true;
      const parts = tags.some((tag) => tag === "list" || tag === "set" || tag === "dict");
      if (path.length >= SLICE_DEPTH) {
        if (parts || properties.size > 0) return true;
        continue;
      }
      if (parts) paths.push(keptSteps(answers.work, path, ["element"]));
      for (const name of properties)
        paths.push(keptSteps(answers.work, path, [propertyStep(name)]));
    }
    return false;
  };
  if (entered)
    for (const call of index.calls) {
      const value = call.arguments[0]?.value;
      if (
        call.callee.kind === "identifier" &&
        call.callee.name === "toJson" &&
        value !== undefined &&
        holdsSpeaker(value)
      )
        yield { file: index.fileOf(value), span: value.span, what: "this use of a speaker" };
    }
  // a built-in field's value of a speaker declaration that may not fit it (`SPEAKER_FIELD_KINDS`); a custom property's,
  // only where it holds the contextual `speaker`, which a declaration may use only to read its own earlier properties
  // (V30 §37, #4558): one the analysis reads as the speaker's field holds none
  const holdsContextual = (value: Expression): boolean => {
    const file = index.fileOf(value);
    const pending: Expression[] = [value];
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      if (at.kind === "identifier" && at.name === "speaker") return true;
      const { start, end } = at.span;
      if (reachedFields.has(siteKey({ file, start: start.offset, end: end.offset }))) continue;
      for (const child of expressionChildren(at)) pending.push(child);
    }
    return false;
  };
  for (const statement of index.statements)
    if (statement.kind === "speakerDeclaration")
      for (const property of statement.properties) {
        if (!BUILT_IN_SPEAKER_PROPERTIES.has(property.name.name)) {
          if (holdsContextual(property.value))
            yield {
              file: index.fileOf(property.value),
              span: property.value.span,
              what: "this speaker property",
            };
          continue;
        }
        const field = SPEAKER_FIELD_KINDS.get(property.name.name);
        const items = answers.at(nodeOf(answers, index, property.value))?.items ?? [];
        // (a colour's row takes every value; elsewhere an unknown is admitted only of an external origin, beside the
        // runtime check the row cites; any other, a stop's among them, D4 a′, is not shown to fit, and its check is the
        // runtime's, which no plan carries)
        const admitted = (item: Item): boolean =>
          item.tag === "empty" ||
          (field !== undefined &&
            (field.takes === "any" ||
              field.takes.includes(item.tag) ||
              (item.tag === "unknown" &&
                field.check !== null &&
                item.reasons === REASON.external)));
        if (field === undefined || !items.every(admitted))
          yield {
            file: index.fileOf(property.value),
            span: property.value.span,
            what: "this speaker property",
          };
      }
  // (a unit's one operand, its amount)
  for (const unit of index.units)
    for (const { position, operand, outside } of runCheckedOperands(answers, index, unit, nulls)) {
      const refused = {
        file: index.fileOf(unit),
        span: unit.span,
        what: unit.kind === "unitExpression" ? "this unit expression" : "this angle expression",
      };
      yield outside === null
        ? checkedAt(answers, index, nulls, unit, position, refused, {
            check: "type",
            value: operand,
          })
        : outsideWarning(refused, outside);
    }
  for (const call of index.calls) {
    if (callsAuthor(index, call)) continue;
    // (a line's kinds are those of the properties its `y:` and `x:` name, known only by their texts, #5767)
    if (lineSelectors(call).some((selector) => knownText(answers, index, selector) === undefined))
      yield { file: index.fileOf(call), span: call.span, what: "this call expression" };
    for (const argument of runCheckedOperands(answers, index, call, nulls)) {
      const conversion = runCheckedConversion(call, argument.position);
      const outside = {
        file: index.fileOf(call),
        span: argument.operand.span,
        what: "an argument that its built-in checks",
      };
      if (argument.outside !== null) {
        yield outsideWarning(outside, argument.outside);
        continue;
      }
      const taken =
        conversion !== null &&
        holdsTakenKinds(answers, index, conversion, argument.position, argument.operand);
      const run: RunCheck =
        conversion === null
          ? { check: "type", value: argument.operand }
          : { check: "conversion", value: argument.operand, call: conversion };
      // (beside a `default:` a value that does not convert gives it, so V30 §13 asks no warning there, also of a value
      // this cut lifts beside a proved default (ruling 85907); every conversion but `toString` keeps the base's gate
      // beside a default it has not proved, decision 55284 on #4943)
      if (conversion !== null && conversionDefaulted(call)) {
        const contract = CONVERSIONS[conversion];
        if (("kinds" in contract && contract.kinds === "shown") || taken) continue;
        const proved = defaultProved(answers, index, call, conversion);
        // (`null` never converts, so it gives the default, one written `null` too, #7849)
        if (
          (proved || writtenNullDefault(call) !== null) &&
          holdsTakenKinds(answers, index, conversion, argument.position, argument.operand, true)
        )
          continue;
        if (!proved) {
          yield { ...outside, because: () => "beside a default it has not proved" };
          break;
        }
        const held = checkedAt(answers, index, nulls, call, argument.position, outside, run);
        if (isRunChecked(held)) continue;
        yield held;
        break;
      }
      // (one that may not convert plans with V30's warning, whatever other kind it holds: the run checks it, r4-579)
      const unsure =
        conversion !== null &&
        conversionOperand(answers, index, call, argument.operand).class === "unsure";
      const refused =
        taken || unsure
          ? runChecked(
              { ...outside, span: unwrapped(argument.operand).span },
              runCheckedWarning(run),
              "creator can act",
            )
          : checkedAt(answers, index, nulls, call, argument.position, outside, run);
      yield refused;
      if (!isRunChecked(refused)) break;
    }
  }
  // (after the values' own refusals) a choice ask whose buttons may return values of more than one type (V30 §19: whole
  // numbers with numbers one type, `null` beside a type), unless its answer goes straight to a place or use of
  // `mixedAnswerTaken`'s closed list; a collection literal's cell, outside it, would take the answer unchecked (#6692)
  let subjects: ReadonlySet<Expression> | undefined;
  for (const ask of index.asks)
    if (
      isChoiceAsk(ask.interactionKind) &&
      !oneType(
        answers
          .valueAt(
            nodeOf(answers, index, ask),
            ask.interactionKind === "choices" ? ["element"] : [],
          )
          .items.map((item) => item.tag)
          .filter((tag) => tag !== "unknown" && tag !== "empty"),
      ) &&
      !mixedAnswerTaken(index, ask, (subjects ??= switchSubjects(index)))
    )
      yield { file: index.fileOf(ask), span: ask.span, what: "this ask" };
  // a variable without a written type whose lists nest deeper than the facts follow
  for (const statement of index.lets)
    if (statement.typeAnnotation === null) {
      const place = answers.at(nodeOf(answers, index, statement))?.place;
      if (place === null || place === undefined) continue;
      for (let path: string[] = [...place.path]; ; path = [...path, "element"]) {
        // (as the facts read it, `admittedType`: the admitted kinds where decided, else the contract's)
        const answer = answers.place(place.id, path);
        const tags =
          answer.admitted.by === "undecided"
            ? answer.contract.kinds.map((item) => item.tag)
            : answer.admitted.kinds;
        if (!tags.includes("list")) break;
        if (pastValueDepth(path.length)) {
          yield { file: index.fileOf(statement), span: statement.name.span, what: VALUE_DEPTH };
          break;
        }
      }
    }
  for (const node of statementOperandNodes(index)) {
    const rules = operandRules(node.kind);
    if (rules === undefined) continue;
    for (const operand of runCheckedOperands(answers, index, node, nulls)) {
      const instruction = {
        file: index.fileOf(operand.operand),
        span: operand.operand.span,
        what: "an operand its instruction does not take",
      };
      if (operand.outside !== null) {
        yield outsideWarning(instruction, operand.outside);
        continue;
      }
      const button = buttonRefusal(index, node, operand.operand);
      const refused = checkedAt(
        answers,
        index,
        nulls,
        node,
        operand.position,
        button ?? instruction,
        { check: "type", value: operand.operand },
      );
      yield refused;
      if (!isRunChecked(refused)) break;
    }
    // (a number start whose field kind the run cannot take without the plan's, V30 §20, #5775; the fields of a form
    // written neither in place nor as a dict, which the decisions do not list, #5775)
    if (node.kind === "interactionExpression" && node.interactionKind === "form") {
      const decided = formDecisions(answers, index, node);
      if (decided.unproved !== null)
        yield {
          file: index.fileOf(decided.unproved.at),
          span: decided.unproved.at.span,
          what:
            decided.shape === "unknown"
              ? "a form's fields the analysis does not list"
              : `${decided.unproved.name === null ? "a form field's" : `form field \`${decided.unproved.name}\`'s`} start that may be a number of a kind the analysis does not prove`,
        };
    }
    if (node.kind !== "interactionExpression" || !isChoiceAsk(node.interactionKind)) continue;
    // (a refusal that stands in for a compile error V30 asks for: #2720)
    const unshown = unshownChoiceText(answers, index, node, rules["askChoice.text"]!.takes);
    if (unshown !== null)
      yield {
        file: index.fileOf(unshown),
        span: unshown.span,
        what: "an operand its instruction does not take",
      };
  }
  // (the join refusal applies only when a run can reach the join: #6048)
  for (const join of joins(index))
    if (
      answers.program().live(nodeOf(answers, index, join.at)) &&
      joinedObjects(answers, index, join.left, join.right)
    )
      yield {
        file: index.fileOf(join.at),
        span: join.at.span,
        what: "this join of lists of objects",
      };
  // (#2590: a change lost if an unknown of the program's own on its way is a plain value, or one of a null)
  const copies = changedCopies(answers, index);
  const lostAt = new Set(copies.errors.map((error) => siteKey(error.site)));
  // (#4304: a clear whose definition gives its place other kinds, or another certainty of one, than the read at the
  // call has; each clear an index step of the answers' work after the analysis, `messageWork`)
  if (index.clears.length > 0) answers.messageWork(index.clears.length);
  for (const call of index.clears) {
    if (call.callee.kind !== "propertyAccessExpression") continue;
    const after = answers.cleared(index.site(call));
    if (after === null) continue;
    const before = answers.at(nodeOf(answers, index, call.callee.object))?.items ?? [];
    // (a receiver no variable holds, of kinds the read knows, keeps no place to lose one: where the analysis's own
    // error answers the call, a compile error anywhere inside the call or TSV067 at its receiver (V30 §16), no plan
    // goes out)
    if (
      !heldByName(call.callee.object) &&
      noneUnknown(before) &&
      (diagnosticSites(answers).erredWithin(index.site(call)) ||
        lostAt.has(siteKey(index.site(call.callee.object))))
    )
      continue;
    if (kindsKnown(after) !== kindsKnown(before))
      yield {
        file: index.fileOf(call),
        span: call.span,
        what: "a clear after which the analysis would know its list's kind less",
      };
  }
  for (const refused of copies.refused)
    yield { file: refused.site.file, span: at(refused.site), what: refused.what };
  yield* temporaryAddRefusals(answers, index, copies.errors);
  // (#3706: an add whose list or argument the route does not follow)
  yield* insertionRefusals(answers, index, lifted, copies.errors);
}

function switchSubjects(index: SliceIndex): ReadonlySet<Expression> {
  const subjects = new Set<Expression>();
  for (const statement of index.statements)
    if (statement.kind === "switchStatement") subjects.add(statement.subject);
  return subjects;
}

/**
 * Whether a choice ask's answer goes straight to one of a closed list (V30 §19, #6685): the value of a `let`, of a
 * store with `=`, of a `return` or of an argument of a function the script declares, whose place the core's store
 * checks and mixed-choice error judge; or the value a `switch` tests, a side of `==` or `!=`, or a `${…}` part, which
 * take any value. Any other parent, parentheses included, keeps the refusal.
 */
function mixedAnswerTaken(
  index: SliceIndex,
  ask: InteractionExpression,
  subjects: ReadonlySet<Expression>,
): boolean {
  const parent = index.parentOf(ask);
  if (parent !== undefined)
    return (
      parent.kind === "stringLiteral" ||
      (parent.kind === "binaryExpression" && (parent.operator === "==" || parent.operator === "!="))
    );
  if (subjects.has(ask)) return true;
  const store = index.storeOf(ask);
  switch (store?.kind) {
    case "letStatement":
      return store.initializer === ask;
    case "assignmentStatement":
      return store.operator === "=" && store.value === ask;
    case "returnStatement":
      return store.value === ask;
    case "positionalArgument":
    case "namedArgument":
      return store.value === ask;
    default:
      return false;
  }
}

/** The kinds of items with the certainty of each, as one text to compare. */
function kindsKnown(items: readonly Item[]): string {
  return [...new Set(items.map((item) => `${item.tag}/${item.cert}`))].sort().join("|");
}

/** Whether a read's items name each of its kinds: none is unknown. */
function noneUnknown(items: readonly Item[]): boolean {
  return items.length > 0 && items.every((item) => item.tag !== "unknown");
}

/** Whether a receiver is a path from a name, through properties and elements (a set's member on it is still a copy). */
function heldByName(receiver: Expression): boolean {
  let root = unwrap(receiver);
  while (root.kind === "propertyAccessExpression" || root.kind === "indexExpression")
    root = unwrap(root.object);
  return root.kind === "identifier";
}

/** The literals that are no list, so a `+` with one is no join of lists. */
const SCALAR_LITERALS: ReadonlySet<string> = new Set([
  "numberLiteral",
  "stringLiteral",
  "booleanLiteral",
  "nullLiteral",
  "durationLiteral",
]);

/**
 * A join's operand as the analysis answers it: an expression, or a `+=` target property or element as its receiver's
 * property or element (the flow graph has no read of a property or index target).
 */
interface JoinSide {
  readonly node: Expression;
  readonly steps: readonly string[];
}

/** Every `+` of two operands but a scalar literal, and every `+=` with its target and value, in the index's order. */
function joins(
  index: SliceIndex,
): { readonly at: Expression | Statement; readonly left: JoinSide; readonly right: JoinSide }[] {
  const side = (node: Expression): JoinSide => ({ node, steps: [] });
  return [
    ...index.expressions.flatMap((expression) =>
      expression.kind === "binaryExpression" &&
      expression.operator === "+" &&
      !SCALAR_LITERALS.has(unwrap(expression.left).kind) &&
      !SCALAR_LITERALS.has(unwrap(expression.right).kind)
        ? [{ at: expression, left: side(expression.left), right: side(expression.right) }]
        : [],
    ),
    ...index.statements.flatMap((statement) =>
      statement.kind === "assignmentStatement" && statement.operator === "+="
        ? [
            {
              at: statement,
              left:
                statement.target.kind === "propertyAccessExpression"
                  ? {
                      node: statement.target.object,
                      steps: [propertyStep(statement.target.property.name)],
                    }
                  : statement.target.kind === "indexExpression"
                    ? { node: statement.target.object, steps: ["element"] }
                    : side(statement.target),
              right: side(statement.value),
            },
          ]
        : [],
    ),
  ];
}

/** The steps to each depth of a value's elements the slice follows, a list's or a dict's. */
const ELEMENT_STEPS: readonly string[] = Array.from({ length: SLICE_DEPTH }, () => "element");

/**
 * Whether a join of lists may hold an object at any depth, where the core does not compare objects' shared properties,
 * so a property of another type would pass unchecked (#2924; ADR 0021 rules 1.1, 1.4). Admitted: a side that is only
 * unknown or empty at a depth (an unknown is checked where the joined list is stored). Anything else holding an object
 * is refused, and so is an operand without an answer or a depth past the slice's.
 */
function joinedObjects(
  answers: Answers,
  index: SliceIndex,
  left: JoinSide,
  right: JoinSide,
): boolean {
  const tags = (side: JoinSide, depth: number): readonly string[] =>
    answers
      .valueAt(nodeOf(answers, index, side.node), [...side.steps, ...ELEMENT_STEPS.slice(0, depth)])
      .items.map((item) => item.tag);
  const collection = (kinds: readonly string[]): boolean =>
    kinds.some((tag) => tag === "list" || tag === "set" || tag === "dict");
  const open = (kinds: readonly string[]): boolean =>
    kinds.every((tag) => tag === "unknown" || tag === "empty");
  // (one side alone, below a depth where the other holds no collection: whether its elements hold an object)
  const holds = (side: JoinSide, from: number): boolean => {
    for (let depth = from; depth < SLICE_DEPTH; depth += 1) {
      const kinds = tags(side, depth);
      if (kinds.length === 0 || kinds.includes("object")) return true;
      if (!collection(kinds)) return false;
    }
    return true;
  };
  for (let depth = 0; depth < SLICE_DEPTH; depth += 1) {
    const [a, b] = [tags(left, depth), tags(right, depth)];
    if (a.length === 0 || b.length === 0) return true;
    if (open(a) || open(b)) return false;
    if (depth > 0 && (a.includes("object") || b.includes("object"))) return true;
    if (collection(a) && collection(b)) continue;
    if (depth === 0 || (!collection(a) && !collection(b))) return false;
    return holds(collection(a) ? left : right, depth + 1);
  }
  return true;
}

/**
 * The first option or element of a choice that is a computed choice object, or a computed list or set of them, whose
 * `text` holds only known kinds the button cannot show (`shows`), none of them `null`; one written in place is a
 * position of the table (`askChoice.text`), and a dict's entries are `ButtonJudge`'s.
 */
function unshownChoiceText(
  answers: Answers,
  index: SliceIndex,
  ask: InteractionExpression,
  shows: readonly ItemTag[],
): Expression | null {
  const { buttons } = erredOperands(answers, index);
  const unshown = (node: Expression, path: readonly string[]): boolean => {
    const tags = answers
      .valueAt(nodeOf(answers, index, node), path)
      .items.map((item) => item.tag)
      .filter((tag) => tag !== "empty");
    return (
      tags.length > 0 &&
      tags.every((tag) => tag !== "unknown" && tag !== "null" && !shows.includes(tag))
    );
  };
  const computed = (node: Expression, inLiteral: boolean): boolean => {
    const tags = (answers.at(nodeOf(answers, index, node))?.items ?? []).map((item) => item.tag);
    return (
      (tags.includes("object") && unshown(node, ["text"])) ||
      (!inLiteral &&
        (tags.includes("list") || tags.includes("set")) &&
        answers
          .valueAt(nodeOf(answers, index, node), ["element"])
          .items.some((item) => item.tag === "object") &&
        unshown(node, ["element", "text"]))
    );
  };
  for (const option of ask.options) {
    const written = unwrap(option.expression);
    if (written.kind === "objectLiteral" || buttons.operands.has(option.expression)) continue;
    const collection = writtenButtonsOf(option);
    if (collection?.literal.kind === "dictLiteral") continue;
    if (collection === null) {
      if (computed(option.expression, false)) return option.expression;
      continue;
    }
    for (const element of collection.given)
      if (unwrap(element).kind !== "objectLiteral" && computed(element, true)) return element;
  }
  return null;
}

/** The operands' own errors (`operandErrors`), as the screens read them. */
const erredOperands = (answers: Answers, index: SliceIndex): ReturnType<typeof operandErrors> =>
  operandErrors(
    answers,
    index,
    () => expressionTypes(answers, index),
    writtenValues,
    () => programValues(answers, index),
  );

/**
 * Each operand of `node` (`positionsOf`), in source order, that its rule does not admit, or no rule (`outside` `null`), or
 * that is admitted but may hold outside data (`fromOutside`'s check). One the route plans past may stand before one it
 * refuses (#5691), the construct's first refused part. Left out: an operand with an error (`operandErrors`, a wrong
 * button's every one, `buttonErred`, `nullOperands`) and `base64LetDefault`'s default.
 */
function* runCheckedOperands(
  answers: Answers,
  index: SliceIndex,
  node: Statement | Expression,
  nulls: NullOperands,
): Generator<
  { readonly operand: Expression; readonly position: string; readonly outside: RunCheck | null },
  void
> {
  const rules = operandRules(node.kind);
  if (rules === undefined) return;
  const { errors, buttons } = erredOperands(answers, index);
  for (const [position, operand] of positionsOf(node)) {
    const rule = rules[position];
    if (buttons.operands.has(operand) || errors.has(operand)) continue;
    if (base64LetDefault(answers, index, node, position, operand)) continue;
    if (buttonErred(answers, index, position, operand)) continue;
    // (an only option that may give no buttons, which nothing shows: the ask checks it as it opens)
    if (rule !== undefined && soleOption(answers, index, operand, rule)?.answer === "unsure") {
      const outside = fromOutside(answers, index, node, position, operand, rule);
      yield { operand, position, outside: outside ?? { check: "type", value: operand } };
      continue;
    }
    const answered = nulls.answers.get(operand);
    if (answered === "error") continue;
    if (answered !== undefined) {
      yield { operand, position, outside: answered === "warning" ? null : answered };
      continue;
    }
    if (rule === undefined || !operandAdmitted(answers, index, node, position, operand, rule)) {
      // (an only option that is not shown to give no buttons: the ask checks it as it opens)
      const checked = rule?.sole === true && soleOption(answers, index, operand, rule) !== null;
      yield { operand, position, outside: checked ? { check: "type", value: operand } : null };
      continue;
    }
    const outside = fromOutside(answers, index, node, position, operand, rule);
    if (outside !== null) yield { operand, position, outside };
    else if (rule.opensEmpty === true && mayLackSubmitValue(answers, index, node, operand))
      yield { operand, position, outside: { check: "unfilled", value: operand } };
  }
}

/** The operands only a possible `null` keeps out (`onlyNull`): what answers each, and the diagnostics made for them. */
export interface NullOperands {
  /**
   * `error`: a compile error stands at it, its refusal's answer. The route plans past any other: `warning`, with the
   * `null`'s own, or with the check of outside data it may hold too (`fromOutside`), whose one warning it gets.
   */
  readonly answers: ReadonlyMap<Expression, "error" | "warning" | RunCheck>;
  readonly made: readonly CoreDiagnostic[];
}

/**
 * V30 §13's required check at the operands the run checks itself, for the screen and the publication of one compile
 * alike. An error, of `made` or the analysis's own at its place, answers the operand; a warning, of `made` or outside
 * data's (r4-551), plans it past with the run's check. So no operand loses its refusal in silence.
 */
export function nullOperands(answers: Answers, index: SliceIndex): NullOperands {
  const found = new Map<Expression, "error" | "warning" | RunCheck>();
  const made: CoreDiagnostic[] = [];
  const sites = diagnosticSites(answers);
  const { buttons } = erredOperands(answers, index);
  for (const node of operandNodes(index))
    for (const [position, operand] of positionsOf(node)) {
      if (buttons.operands.has(operand)) continue;
      const held = onlyNull(answers, index, node, position, operand);
      if (held === null) continue;
      const standing = sites.at(index.site(unwrap(operand)));
      if (standing.some((d) => d.class === "compile-error")) {
        found.set(operand, "error");
        continue;
      }
      // (`round`'s `decimals:`, whose whole-number use warns of its `null` itself, V30 §12)
      if (standing.some((d) => d.kind === "integer-use" && d.kinds.includes("null"))) {
        found.set(operand, "warning");
        continue;
      }
      const at = nodeOf(answers, index, operand);
      // (a load's key only warns: docs/specifications/type-inference-accepted-record/contract.md#r4-567)
      const diagnostic =
        node.kind === "loadExpression"
          ? answers.warnedNull(at, held.item, held.takes, "key")
          : answers.nullAtOperand(at, held.item, held.takes, held.fits);
      const error = diagnostic?.class === "compile-error";
      const outside = error
        ? null
        : fromOutside(answers, index, node, position, operand, held.rule);
      if (diagnostic !== null && outside === null) made.push(diagnostic);
      found.set(operand, error ? "error" : (outside ?? "warning"));
    }
  for (const operand of rangeEnds(answers, index)) {
    const at = nodeOf(answers, index, operand);
    const items = answers.writtenUnionAt(at) ?? answers.at(at)?.items ?? [];
    // (also an unknown value's own `default: null`, which V30 §13 warns of)
    const item = items.find(({ tag }) => tag === "null");
    if (item === undefined) continue;
    const diagnostic = answers.warnedNull(at, item, ["integer", "number"], "range");
    if (diagnostic !== null) made.push(diagnostic);
  }
  return { answers: found, made };
}

/**
 * The bounds of each range, which the table has no row for, but one whose bounds the graph judges as whole numbers (a
 * `for`'s and `randomInteger`'s, `rangeUses`): the run needs them as numbers as it makes the range (V30 §6).
 */
function* rangeEnds(answers: Answers, index: SliceIndex): Generator<Expression, void> {
  const judged = new Set(answers.program().flow.rangeUses.map((use) => use.operand));
  for (const range of index.expressions)
    if (range.kind === "rangeExpression")
      for (const operand of [range.start, range.end])
        if (!judged.has(unwrap(operand))) yield operand;
}

/**
 * The `null` an operand may hold at a position the run checks (`runCheckedPosition`), with its other items, where each of
 * those fits; `null` where another kind does not, or where the route admits the operand or plans past it without this
 * rule, whose answer stays.
 */
function onlyNull(
  answers: Answers,
  index: SliceIndex,
  node: Statement | Expression,
  position: string,
  operand: Expression,
): {
  readonly item: Item;
  readonly fits: readonly Item[];
  readonly takes: readonly ItemTag[];
  readonly rule: OperandRule;
} | null {
  const rule = operandRules(node.kind)?.[position];
  if (
    rule === undefined ||
    rule.checked === "conversion" ||
    rule.elements !== undefined ||
    !runCheckedPosition(node.kind, position) ||
    (rule.form !== undefined && !rule.form(operand))
  )
    return null;
  const takes = liftedDomain(answers, index, node, position, rule);
  const whole = takesWholeAlone(node, takes, rule.elements);
  const left = soleOption(answers, index, operand, rule)?.bounds ?? null;
  if (
    takes.includes("null") ||
    operandAdmitted(answers, index, node, position, operand, rule) ||
    (left === null && kindsFit(answers, index, operand, takes, whole))
  )
    return null;
  const items =
    left?.map((tag) => makeItem(tag, null, { cert: "pos" })) ??
    answers.writtenUnionAt(nodeOf(answers, index, operand)) ??
    judgedItems(answers, index, operand, []);
  const item = items.find(({ tag }) => tag === "null");
  const fits = items.filter(({ tag }) => tag !== "null" && tag !== "empty");
  return item === undefined ||
    fits.length === 0 ||
    misfits(fits, takes, whole).length > 0 ||
    (left === null && !placeFits(answers, index, operand, [], takes, whole))
    ? null
    : { item, fits, takes, rule };
}

/** The answer at the only option of an `askChoice`, whose rule says so (`OperandRule.sole`); else `null`. */
function soleOption(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
  rule: OperandRule | undefined,
): ReturnType<Answers["soleOption"]> {
  return rule?.sole === true ? answers.soleOption(nodeOf(answers, index, operand)) : null;
}

/** Whether every kind the written type of an only option leaves it after the tests at its read fits its row. */
function testsLeaveFits(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
  rule: OperandRule,
): boolean {
  const left = soleOption(answers, index, operand, rule)?.bounds ?? [];
  return left.length > 0 && left.every((kind) => rule.takes.includes(kind));
}

/**
 * Whether a form that submits by itself may open with no value from `operand`: `onTimeout: "submit"` "needs a value in
 * every field from the start", which "the form checks … when it opens" where the compiler cannot (V30 §20).
 */
function mayLackSubmitValue(
  answers: Answers,
  index: SliceIndex,
  node: Statement | Expression,
  operand: Expression,
): boolean {
  if (!submitsByItself(node)) return false;
  const at = nodeOf(answers, index, operand);
  const answer = answers.at(at);
  const read = answer?.place ?? null;
  const admitted = read === null ? null : answers.place(read.id, read.path).admitted;
  const proved = answers.provedAllowed(at);
  const mayHoldNull =
    admitted !== null &&
    admitted.by !== "undecided" &&
    admitted.kinds.includes("null") &&
    (proved === null || (proved & tagBits("null")) !== 0);
  return (answer?.items ?? []).some(
    ({ tag }) => tag === "null" || (tag === "unknown" && mayHoldNull),
  );
}

/** V30 §13's warning at an operand that may hold outside data, which the instruction checks as the script runs (#5754). */
function outsideWarning(refused: Outside, run: RunCheck): Outside {
  return runChecked(
    { ...refused, span: unwrapped(run.value).span },
    runCheckedWarning(run),
    "creator can act",
  );
}

/**
 * The run's check of an operand that may hold outside data of a type nothing shows (V30 §13), or of a list's elements
 * its row names; `null` for one that a store's check or a type test proves, a lost test that may hold too (`testedKinds`)
 * but at a part a written type leaves open (r4-569), in code that cannot run, and where the run gives a `default:` for
 * each value. An unknown of another origin keeps its admission's answer.
 */
function fromOutside(
  answers: Answers,
  index: SliceIndex,
  node: Statement | Expression,
  position: string,
  operand: Expression,
  rule: OperandRule,
): RunCheck | null {
  if (
    writtenNull(rule, operand) ||
    testsLeaveFits(answers, index, operand, rule) ||
    (node.kind === "callExpression" && givesDefault(node, position)) ||
    mayRunAt(answers, index, index.site(operand), operand) === false
  )
    return null;
  const open = (at: Expression, steps: readonly string[], takes: readonly ItemTag[]): boolean => {
    if (
      !judgedItems(answers, index, at, steps).some(
        (item) => item.tag === "unknown" && (item.reasons & REASON.external) !== 0,
      )
    )
      return false;
    const node = nodeOf(answers, index, at);
    const read = answers.at(node)?.place ?? null;
    const admitted =
      read === null ? null : answers.admittedType(read.id, joinSteps(read.path, steps));
    // (a value the default rule admits only as its place's written type leaves it open, r4-569: no more than a test that
    // still holds takes the warning V30 §13 asks away)
    const leftOpen =
      steps.length === 0 &&
      rule.unknowns !== "any" &&
      admitted !== null &&
      admitted.by !== "undecided" &&
      admitted.kinds.includes("unknown");
    const tested = leftOpen ? answers.provedAllowed(node) : answers.testedKinds(node, steps);
    const taken = takes.reduce((bits, tag) => bits | tagBits(tag), 0);
    if (tested !== null && (tested & ~taken) === 0) return false;
    // (a store too: the setter checks it)
    if (
      read !== null &&
      position === "interpolation" &&
      isSpeakerText(answers.program().place(read.id).kind)
    )
      return false;
    return (
      admitted === null ||
      admitted.by === "undecided" ||
      !admitted.kinds.every((kind) => kind === "null" || takes.includes(kind))
    );
  };
  const { elements } = rule;
  // (text that a store's check let in may still not convert, so at a conversion it proves nothing, r4-579)
  const callee = position.slice(0, position.indexOf("."));
  const takes =
    rule.checked === "conversion" && failsOnText(callee)
      ? rule.takes.filter((kind) => kind !== "string")
      : rule.takes;
  const list = unwrap(operand);
  const holds =
    open(operand, [], takes) ||
    (elements !== undefined &&
      (list.kind === "listLiteral"
        ? list.elements.some((element) => open(element, [], elements))
        : open(operand, ["element"], elements)));
  if (!holds) return null;
  if (rule.checked === "conversion" && node.kind === "callExpression")
    return { check: "conversion", value: operand, call: callee };
  return { check: "outside", value: operand };
}

/** Whether a variable's nearest type test proves the values `steps` below it of kinds `takes` holds (`v is string[]`, V30 §13). */
function testedBelow(
  answers: Answers,
  index: SliceIndex,
  at: Expression,
  steps: readonly string[],
  takes: readonly ItemTag[],
): boolean {
  const node = nodeOf(answers, index, at);
  const read = answers.at(node)?.place ?? null;
  if (read === null || read.path.length > 0 || answers.typeTestAt(read.id, node) === null)
    return false;
  const items = answers.valueContract(node, steps).filter((item) => item.tag !== "empty");
  return items.length > 0 && items.every((item) => takes.includes(item.tag));
}

/**
 * Whether an `askChoice`'s button has its own error, exactly at it (V30 §19, `choiceValues`): one inside it says nothing
 * of the button, and a required check's (`requiredCheck`) keeps the refusal (#8452).
 */
function buttonErred(
  answers: Answers,
  index: SliceIndex,
  position: string,
  operand: Expression,
): boolean {
  return position.startsWith("askChoice.") && choiceErrorsAt(answers, index, operand).length > 0;
}

/**
 * Whether an operand is `fromBase64`'s default in V30 §13's own example (#5740, decision 124941): an integer literal,
 * its call the whole initializer of a `let` written exactly `string | integer`, either order, parentheses aside, as the
 * author wrote them (`IdentityView.sourceOf`: the view reads an identity call as parentheses). Every other default
 * keeps the row's rule.
 */
function base64LetDefault(
  answers: Answers,
  index: SliceIndex,
  node: Statement | Expression,
  position: string,
  operand: Expression,
): boolean {
  if (position !== "fromBase64.default" || node.kind !== "callExpression") return false;
  const source = answers.identity;
  const literal = unwrap(source.sourceOf(operand));
  if (literal.kind !== "numberLiteral" || literal.numericType !== "integer") return false;
  const store = index.storeOf(node);
  if (
    store?.kind !== "letStatement" ||
    unwrap(source.sourceOf(store).initializer) !== source.sourceOf(node)
  )
    return false;
  const into = answers.storedDestination(nodeOf(answers, index, store));
  if (into === null || into.path.length !== 0) return false;
  const place = answers.program().place(into.id).kind;
  const type = place.kind === "binding" && place.declared === "let" ? place.written : null;
  return (
    type?.kind === "union" &&
    type.members.length === 2 &&
    ["string", "integer"].every((name) =>
      type.members.some((member) => member.kind === "atom" && member.name === name),
    )
  );
}

/**
 * An unadmitted operand's refusal, run-checked at a position whose admission and runtime check are one contract
 * (`runCheckedPosition`, #5691); held where the operand names a kind outside the domain that the rule cannot leave to
 * the run (`onlyOutside`; `otherKinds` leaves each), but a `null` that `nullOperands` warns of, or the row's `form`
 * refuses its known value: decision 81499 on #5869.
 */
function checkedAt(
  answers: Answers,
  index: SliceIndex,
  nulls: NullOperands,
  node: Statement | Expression,
  position: string,
  refused: Outside,
  run: RunCheck,
): Outside {
  const rule = operandRules(node.kind)?.[position];
  const takes = rule === undefined ? [] : liftedDomain(answers, index, node, position, rule);
  const lifted =
    nulls.answers.get(run.value) === "warning" ||
    (rule !== undefined &&
      runCheckedPosition(node.kind, position) &&
      (rule.form === undefined || rule.form(run.value)) &&
      (rule.otherKinds !== undefined ||
        kindsFit(
          answers,
          index,
          run.value,
          takes,
          takesWholeAlone(node, takes, rule.elements),
          rule.elements,
        )));
  if (!lifted)
    return { ...refused, because: () => heldBecause(answers, index, node, position, run.value) };
  return runChecked(
    { ...refused, span: unwrapped(run.value).span },
    runCheckedWarning(run),
    // (its sentence's `default:` is the author's fix)
    run.check === "conversion" ? "creator can act" : undefined,
  );
}

/**
 * For the count (`Outside`'s `because`): which of `checkedAt`'s conditions holds an operand, and for a kind outside its
 * row's domain, those kinds, their items' marks and their writers' sites (`file:start-end`, the file by its place in
 * the request); at a position no row lifts, whether a prefill's rule for its place refused a part, of outside data
 * alone, that the place's written type leaves open.
 */
function heldBecause(
  answers: Answers,
  index: SliceIndex,
  node: Statement | Expression,
  position: string,
  operand: Expression,
): string {
  const rule = operandRules(node.kind)?.[position];
  if (rule === undefined || !runCheckedPosition(node.kind, position)) {
    const read = answers.at(nodeOf(answers, index, operand))?.place ?? null;
    const admitted = read === null ? null : answers.place(read.id, read.path).admitted;
    return rule?.prefill !== undefined &&
      admitted !== null &&
      admitted.by !== "undecided" &&
      admitted.kinds.includes("unknown") &&
      judgedItems(answers, index, operand, []).every(
        ({ tag }) => tag === "unknown" || tag === "empty",
      )
      ? "a part its place's written type leaves open"
      : "a position no row lifts";
  }
  if (rule.form !== undefined && !rule.form(operand)) return "the row's form";
  const takes = liftedDomain(answers, index, node, position, rule);
  const at = nodeOf(answers, index, operand);
  const items = answers.writtenUnionAt(at) ?? judgedItems(answers, index, operand, []);
  if (!items.some((item) => item.tag !== "empty")) return "no kind";
  const whole = takesWholeAlone(node, takes, rule.elements);
  const outside = misfits(items, takes, whole);
  if (outside.length > 0)
    return outsideBecause(
      "a kind outside its domain",
      [...new Set(outside.map((item) => item.tag))],
      outside,
    );
  if (!placeFits(answers, index, operand, [], takes, whole)) return "its place's decided kinds";
  return "its elements' kinds";
}

/** The count's words for the kinds `tags` that hold a site, with the marks and writers of `outside`, their items. */
function outsideBecause(what: string, tags: readonly ItemTag[], outside: readonly Item[]): string {
  const words = (item: Item): string[] =>
    (["untypedParameter", "guarded", "proved", "extOnly", "called"] as const).filter(
      (mark) => item[mark] === true,
    );
  const marks = [...new Set(outside.flatMap(words))].sort().join("+") || "unmarked";
  const writers = outside
    .flatMap(({ writer }) =>
      writer === null ? [] : [`${writer.kind}@${writer.file}:${writer.start}-${writer.end}`],
    )
    .join(" ");
  return `${what}: ${[...tags].sort().join("+")} | ${marks}${writers === "" ? "" : ` | ${writers}`}`;
}

/**
 * The conversion with a `default:` whose value `position` of `call` is, where the route plans past it
 * (`runCheckedPosition`), or `null`: `toBase64` takes no `default:`, which a conversion's sentence advises.
 */
function runCheckedConversion(call: CallExpression, position: string): ConversionName | null {
  const name = call.callee.kind === "identifier" ? call.callee.name : "";
  return isConversion(name) &&
    CONVERSIONS[name].fallback !== null &&
    position === `${name}.${CONVERSIONS[name].parameter}` &&
    runCheckedPosition(call.kind, position)
    ? name
    : null;
}

/**
 * Whether each kind the value of `conversion` may hold is one it takes, an unknown one, or `null` where `orNull` says so;
 * never for `toString`, whose kinds are those that `${…}` shows.
 */
function holdsTakenKinds(
  answers: Answers,
  index: SliceIndex,
  conversion: ConversionName,
  position: string,
  operand: Expression,
  orNull = false,
): boolean {
  const contract = CONVERSIONS[conversion];
  if (!("kinds" in contract) || contract.kinds === "shown") return false;
  const takes = operandRules("callExpression")?.[position]?.takes ?? [];
  return (answers.at(nodeOf(answers, index, operand))?.items ?? []).every(
    (item) =>
      item.tag === "empty" ||
      item.tag === "unknown" ||
      (orNull && item.tag === "null") ||
      takes.includes(item.tag),
  );
}

/**
 * The kinds a position takes: its row's, but a whole number alone at `pow`'s exponent where the compiler sees its base is
 * negative (V30 §12: an `integer` is required there, a `number` a compile error, also one that holds a whole number),
 * and `null` too at a start it leaves empty (V30 §20, `opensEmpty`).
 */
function domainAt(
  answers: Answers,
  index: SliceIndex,
  node: Statement | Expression,
  position: string,
  { takes, opensEmpty }: OperandRule,
): readonly ItemTag[] {
  if (opensEmpty === true) return [...takes, "null"];
  if (node.kind !== "callExpression" || position !== "pow.exponent") return takes;
  const base = node.arguments[0];
  return base?.kind === "positionalArgument" && (knownNumber(answers, index, base.value) ?? 0) < 0
    ? ["integer"]
    : takes;
}

/**
 * The kinds a row's lift leaves to the run: `domainAt`'s, but a whole number alone at `round`'s `decimals:` (V30 §12),
 * whose run cannot tell another call's `number` from an `integer`; its row admits a `number` its own use judges; and
 * an object too at a command's button (`buttonObject`), whose parts the run checks.
 */
function liftedDomain(
  answers: Answers,
  index: SliceIndex,
  node: Statement | Expression,
  position: string,
  rule: OperandRule,
): readonly ItemTag[] {
  if (position === "round.decimals") return ["integer"];
  const takes = domainAt(answers, index, node, position, rule);
  return rule.buttonObject === true ? [...takes, "object"] : takes;
}

/**
 * Whether an operand's answer names some value and no kind outside `takes` that the rule cannot leave to the run
 * (`misfits`, `onlyOutside`): a written union's kinds at its read (ruling 81796); its place's decided kinds
 * (`placeFits`: a written `number` where a whole number is required, V30 §12); a list's `elements` where the row names
 * them (decision 81499).
 */
function kindsFit(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
  takes: readonly ItemTag[],
  whole: boolean,
  elements?: readonly ItemTag[],
): boolean {
  const node = nodeOf(answers, index, operand);
  const items = answers.writtenUnionAt(node) ?? judgedItems(answers, index, operand, []);
  if (!items.some((item) => item.tag !== "empty") || misfits(items, takes, whole).length > 0)
    return false;
  if (!placeFits(answers, index, operand, [], takes, whole)) return false;
  if (elements === undefined) return true;
  const unwrapped = unwrap(operand);
  if (unwrapped.kind !== "listLiteral")
    return (
      misfits(judgedItems(answers, index, operand, ["element"]), elements, whole).length === 0 &&
      placeFits(answers, index, operand, ["element"], elements, whole)
    );
  const settled = knownElement(answers, index, unwrapped);
  return unwrapped.elements.every((element) => {
    const own = judgedItems(answers, index, element, [], settled);
    return (
      own.some((item) => item.tag !== "empty") &&
      misfits(own, elements, whole).length === 0 &&
      placeFits(answers, index, element, [], elements, whole)
    );
  });
}

/**
 * An operand's items at `steps` below it, a `null` that only an unknown value's own `default: null` brings, or such a
 * `null` passed on as another unknown value's default (`unknownNull`), left out as part of that unknown: where every
 * other item is unknown, no kind decides the place read, and no element beside it in a list written in place holds a
 * known kind (`settled`), which makes the elements optional (V30 §12, §13, §18).
 */
function judgedItems(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
  steps: readonly string[],
  settled = false,
): readonly Item[] {
  const node = nodeOf(answers, index, operand);
  const items =
    steps.length === 0 ? (answers.at(node)?.items ?? []) : answers.valueAt(node, steps).items;
  if (
    settled ||
    !items.some(unknownNull) ||
    !items.every((item) => unknownNull(item) || item.tag === "unknown" || item.tag === "empty")
  )
    return items;
  const read = answers.at(node)?.place ?? null;
  if (read !== null) {
    const admitted = answers.place(read.id, joinSteps(read.path, steps)).admitted;
    if (
      admitted.by !== "undecided" &&
      !admitted.kinds.every((kind) => kind === "null" || kind === "unknown")
    )
      return items;
  }
  return items.filter((item) => !unknownNull(item));
}

/** Whether an element of a list written in place holds a known kind, which settles the elements' type (V30 §12). */
function knownElement(answers: Answers, index: SliceIndex, list: ListLiteral): boolean {
  return list.elements.some((element) =>
    (answers.at(nodeOf(answers, index, element))?.items ?? []).some(
      (item) => item.tag !== "null" && item.tag !== "unknown" && item.tag !== "empty",
    ),
  );
}

/**
 * The items that name a kind outside `takes` that the rule cannot leave to the run: it leaves one only outside data
 * brings (`onlyOutside`) and one not proved at this occurrence (`unprovedHere`). Neither where `takes` is a whole number
 * alone: the run cannot tell a whole `number` from an `integer`, nor the facts here an untyped parameter's value passed
 * on from an operator's `number` result (ruling 85907).
 */
function misfits(
  items: readonly Item[],
  takes: readonly ItemTag[],
  whole: boolean,
): readonly Item[] {
  return items.filter(
    (item) =>
      item.tag !== "empty" &&
      item.tag !== "unknown" &&
      !takes.includes(item.tag) &&
      (wholeAlone(takes) || !unprovedHere(item)) &&
      (whole || !onlyOutside(items, item.tag, takes)),
  );
}

/** Whether a domain names a whole number and no other `number`. */
function wholeAlone(takes: readonly ItemTag[]): boolean {
  return takes.includes("integer") && !takes.includes("number");
}

/**
 * The places that take a whole number alone (V30 §12), where `onlyOutside` lifts nothing: the run's check there lets a
 * whole quotient pass, which is a `number` (ruling 85907), and the kind that fits may be another value's, as of a second
 * call. Those whose domain says so (`askInteger`'s prefill, an integer form field, `pow`'s exponent beside a negative
 * base), and the amount of calendar days or months, whose row takes any number.
 */
function takesWholeAlone(
  node: Statement | Expression,
  takes: readonly ItemTag[],
  elements: readonly ItemTag[] = [],
): boolean {
  return (
    wholeAlone(takes) ||
    wholeAlone(elements) ||
    (node.kind === "unitExpression" && node.calendar && (node.unit === "d" || node.unit === "mo"))
  );
}

/**
 * Whether only outside data could bring `kind` among `items` (`Item.extOnly`), beside a kind that fits: an operation on
 * a value of unknown type is of unknown type too (V30 §12), so such a kind is the run's check to stop, but where a whole
 * number alone is taken (`takesWholeAlone`).
 */
function onlyOutside(items: readonly Item[], kind: ItemTag, takes: readonly ItemTag[]): boolean {
  const brought = items.filter((item) => item.tag === kind);
  return (
    brought.length > 0 &&
    brought.every((item) => item.extOnly === true) &&
    items.some((item) => takes.includes(item.tag))
  );
}

/**
 * Whether the checker does not prove a known item's kind reaches here (#5691, V30): one only an untyped parameter's
 * answer over all calls brings (`untypedParameter`; a computed item inherits it, so it does not tell a value passed on),
 * or one read under a test not followed here (`guarded`; a proved kind carries no guard mark, `provedItem`, `marked`).
 */
function unprovedHere(item: Item): boolean {
  return item.untypedParameter === true || item.guarded === true;
}

/**
 * Whether the place an operand reads, at `steps` below it, admits no kind outside `takes` that the rule cannot leave to
 * the run (`onlyOutside`), where its kinds are decided; its `null` left to the items, as a narrowed read holds none. Two
 * reads are judged by their items and the run's check instead: one its own type test narrows (`testedRead`), and an
 * argument-only parameter's (`argumentsOnly`), decision 88964 on #5691.
 */
function placeFits(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
  steps: readonly string[],
  takes: readonly ItemTag[],
  whole: boolean,
): boolean {
  const node = nodeOf(answers, index, operand);
  const read = answers.at(node)?.place ?? null;
  if (read === null) return true;
  const items =
    steps.length === 0 ? (answers.at(node)?.items ?? []) : answers.valueAt(node, steps).items;
  if (
    steps.length === 0 &&
    read.path.length === 0 &&
    testedRead(answers, read.id, node, items, takes)
  )
    return true;
  // (an untyped parameter only calls' arguments write: each kind of its place is an item of the read too, marked
  // `untypedParameter`, which `misfits` judges, though another call's kind may reach it on this call; a default is the
  // function's own value; not where a whole number alone is taken, as `misfits` says)
  if (
    steps.length === 0 &&
    read.path.length === 0 &&
    !wholeAlone(takes) &&
    untypedParameter(answers, read.id) &&
    answers.wholeDefinitionFacts(read.id).argumentsOnly &&
    items.every((item) => item.tag === "empty" || item.tag === "unknown" || unprovedHere(item))
  )
    return true;
  const { admitted, contract } = answers.place(read.id, joinSteps(read.path, steps));
  // (a place one of the program's own kinds decides takes a result of unknown type only where that result may fit, V30
  // §12: beside a parameter's own `0`, no result of `5 s * hostValue` fits a number's place)
  const outsideFits = contract.kinds.some(
    (item) => item.extOnly === true && takes.includes(item.tag),
  );
  return (
    admitted.by === "undecided" ||
    admitted.kinds.every(
      (kind) =>
        kind === "unknown" ||
        kind === "null" ||
        takes.includes(kind) ||
        (!whole &&
          admitted.by === "decided" &&
          outsideFits &&
          onlyOutside(contract.kinds, kind, takes)),
    )
  );
}

/**
 * Whether the read's own type test narrows it to kinds `takes` holds (V30 §12; decision 88964 on #5691): its nearest
 * narrowing is such a test, no store of the variable is after it in the dominator walk (`position`; an argument binds
 * at its function's entry), and every known item is proved. A mark carried from another place proves nothing here.
 */
export function testedRead(
  answers: Answers,
  binding: PlaceId,
  node: FlowNode,
  items: readonly Item[],
  takes: readonly ItemTag[],
): boolean {
  const known = items.filter((item) => item.tag !== "empty");
  if (known.length === 0 || !known.every((item) => item.proved === true)) return false;
  const test = answers.typeTestAt(binding, node);
  return (
    test !== null &&
    test.kinds.every((kind) => takes.includes(kind)) &&
    answers.wholeDefinitionFacts(binding).last < answers.program().position(test.node)
  );
}

export function untypedParameter(answers: Answers, id: PlaceId): boolean {
  const kind = answers.program().place(id).kind;
  return kind.kind === "parameter" && kind.written === null;
}

/**
 * Whether the route admits an operand: a `null` written where the row admits one (`writtenNull`), a form button's label
 * as `labelProved` proves it, a conversion's value as `conversionOperand` classes it; else the default rule
 * (`defaultAdmitted`) or a form of the position's own check (`transferRead`, `openForm`).
 */
function operandAdmitted(
  answers: Answers,
  index: SliceIndex,
  node: Statement | Expression,
  position: string,
  operand: Expression,
  rule: OperandRule,
): boolean {
  if (rule.form !== undefined && !rule.form(operand)) return false;
  if (writtenNull(rule, operand)) return true;
  if (testsLeaveFits(answers, index, operand, rule)) return true;
  // (a form button's label: only one `labelProved` proves text, whatever the default rule would admit, #5749)
  if (rule.label !== undefined) return labelProved(answers, index, operand, rule.takes, rule.label);
  // (a conversion's value by the kinds that reach it, V30 §13: beside a `default:` proved of its row's kinds, one whose
  // kinds are closed; else one a run is proved to bring that may convert, which the run checks, while one that never
  // converts is the operand's error (`operandErrors`); every other value keeps the base's rules, #4960)
  if (rule.checked === "conversion" && node.kind === "callExpression") {
    const found = conversionOperand(answers, index, node, operand).class;
    if (found === "converts" || found === "defaulted") return true;
    // (in code that never runs no warning: TSV065 speaks there, `reportedDiagnostics`)
    if (found === "unsure")
      return (
        knownToConvert(answers, index, node, operand) ||
        mayRunAt(answers, index, index.site(operand), operand) === false
      );
    if (found === "fails") return false;
  }
  return (
    defaultAdmitted(
      answers,
      index,
      operand,
      rule,
      domainAt(answers, index, node, position, rule),
    ) ||
    transferRead(answers, index, operand, rule) ||
    openForm(answers, index, operand, rule) !== null
  );
}

/** Whether `call`, a conversion, has text the compiler sees and which converts, so that V30 §13 asks no warning. */
function knownToConvert(
  answers: Answers,
  index: SliceIndex,
  call: CallExpression,
  operand: Expression,
): boolean {
  if (call.callee.kind !== "identifier" || !isConversion(call.callee.name)) return false;
  const conversion: Conversion = CONVERSIONS[call.callee.name];
  if (conversion.takes !== "value") return false;
  const text = convertedText(answers, index, operand);
  return text !== undefined && conversion.textProblem(text) === undefined;
}

/**
 * Whether a form button's label is proved text (V30 §20): each value the operand may hold of a kind it `takes`, and an
 * object's `text:` present and of `text`'s kinds in each, by the kinds its place's contract allows (`valueContract`);
 * the run refuses any other (#5749).
 */
function labelProved(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
  takes: readonly ItemTag[],
  text: readonly ItemTag[],
): boolean {
  const node = nodeOf(answers, index, operand);
  answers.messageWork(1);
  const whole = answers.valueContract(node, []);
  if (whole.length === 0 || whole.some((item) => !takes.includes(item.tag))) return false;
  if (whole.every((item) => item.tag !== "object")) return true;
  answers.messageWork(1);
  const inside = answers.valueContract(node, ["text"]);
  return inside.length > 0 && inside.every((item) => text.includes(item.tag));
}

/**
 * The refusal of an `askForm` button's label `labelProved` does not prove (#5749): at its `text:` written in place, else
 * at the operand; `null` for any other operand.
 */
function buttonRefusal(
  index: SliceIndex,
  node: Statement | Expression,
  operand: Expression,
): Outside | null {
  if (node.kind !== "interactionExpression" || node.interactionKind !== "form") return null;
  const button = node.formArguments.find(
    (argument) =>
      argument.value === operand &&
      (argument.name.name === "cancel" || argument.name.name === "submit"),
  );
  if (button === undefined) return null;
  const written = unwrap(operand);
  const text =
    written.kind === "objectLiteral"
      ? written.properties.find((property) => property.name.name === "text")?.value
      : undefined;
  const at = text ?? operand;
  return {
    file: index.fileOf(at),
    span: at.span,
    what: `a form's \`${button.name.name}:\` label the analysis does not prove to be text`,
  };
}

/**
 * Whether a `checked` position admits, where the default rule declines, a read an untyped transfer reaches (#3728). The
 * operation checks each value as the script runs; a fit no run reaching the operand supplies is that check's to stop,
 * as for the default rule (an operand yielding no value included).
 */
function transferRead(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
  rule: OperandRule,
): boolean {
  if (rule.checked === undefined || unwrap(operand).kind !== "identifier") return false;
  const answer = answers.at(nodeOf(answers, index, operand));
  const items = (answer?.items ?? []).filter((item) => item.tag !== "empty");
  const taken = (item: Item): boolean => rule.takes.includes(item.tag);
  const read = answer?.place ?? null;
  if (read === null) return false;
  const admitted = answers.place(read.id, read.path).admitted;
  if (
    admitted.by === "written" ||
    (admitted.by === "decided" && !admitted.kinds.every((kind) => rule.takes.includes(kind)))
  )
    return false;
  // (an unknown a transfer brought: of a parameter without a written type, or through a call; never a stop's)
  const transferred = (item: Item): boolean =>
    item.tag === "unknown" &&
    (item.untypedParameter === true || item.called === true) &&
    (item.reasons & REASON.budget) === 0;
  const external = (item: Item): boolean =>
    item.tag === "unknown" && (item.reasons & ~REASON.missing) === REASON.external;
  return (
    items.some(transferred) &&
    items.every((item) => taken(item) || transferred(item) || external(item))
  );
}

/**
 * The form of `rule.open` an operand the default rule declines is admitted in (#4320), or `null`: written without an
 * operator, each value of a kind the position takes or a function's joined answer an untyped parameter leaves open, at
 * least one such, read from no place, or one whose written or decided kinds the position takes. The instruction checks
 * each value as the script runs (`rule.check`).
 */
function openForm(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
  rule: OperandRule,
): OpenForm | null {
  if (rule.open === undefined || holdsOperator(operand)) return null;
  const form = openFormOf(unwrap(operand));
  if (form === null || !rule.open.includes(form)) return null;
  const answer = answers.at(nodeOf(answers, index, operand));
  const read = answer?.place ?? null;
  if (read !== null) {
    const admitted = answers.place(read.id, read.path).admitted;
    if (admitted.by !== "undecided" && !admitted.kinds.every((kind) => rule.takes.includes(kind)))
      return null;
  }
  const items = (answer?.items ?? []).filter((item) => item.tag !== "empty");
  // (`deferred`, beside outside data or not: outside data alone, read through a computed form, may hide the written
  // type of the place it came from, which today's checker reports, TSV036)
  const joined = (item: Item): boolean =>
    item.tag === "unknown" &&
    item.untypedParameter === true &&
    (item.reasons & REASON.deferred) !== 0 &&
    (item.reasons & ~(REASON.deferred | REASON.external | REASON.missing)) === 0;
  return items.some(joined) && items.every((item) => rule.takes.includes(item.tag) || joined(item))
    ? form
    : null;
}

/**
 * Whether an operand holds a binary or unary operator anywhere in it, an ask's, a button's and a `say`'s parts
 * included (`expressionParts`): beside a joined answer the core proves an operator's error only for some forms of
 * operand (#4455, #4531), so these positions take no operand that holds one (#4320).
 */
function holdsOperator(operand: Expression): boolean {
  const pending: Expression[] = [operand];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.kind === "binaryExpression" || next.kind === "unaryExpression") return true;
    // (one by one: a spread passes each part as a native argument, too many for a wide list)
    for (const part of expressionParts(next)) pending.push(part);
  }
  return false;
}

/**
 * The default rule, `rule.form` aside: each value the operand may hold is of a kind `rule` takes, or an unknown it
 * admits where it says so: any, one a declared type proves, else outside data, which the run checks (but #6308); a list's
 * elements likewise. It declines one whose fit its items do not show (`labels + []`, #3994), and outside data with no
 * place beside a known kind that `domain`, what this use takes (`domainAt`), leaves out of the rule's.
 */
function defaultAdmitted(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
  rule: OperandRule,
  domain: readonly ItemTag[],
): boolean {
  const answer = answers.at(nodeOf(answers, index, operand));
  const items = judgedItems(answers, index, operand, []);
  // (any unknown admitted: the place read is not asked about, as the rule this replaced did not, but whether it decides
  // an unknown's own `null`, `judgedItems`)
  if (rule.unknowns === "any")
    return items.every(
      (item) => item.tag === "empty" || item.tag === "unknown" || rule.takes.includes(item.tag),
    );
  const read = answer?.place ?? null;
  const admitted = read === null ? null : answers.place(read.id, read.path).admitted;
  const unwrappedOperand = unwrap(operand);
  // (a prefill's place kinds leave out `null`: where the read may hold `null`, its items decide it below, #3102)
  const placeKinds =
    admitted === null || admitted.by === "undecided"
      ? null
      : rule.prefill === undefined
        ? admitted.kinds
        : admitted.kinds.filter((kind) => kind !== "null");
  if (rule.prefill !== undefined) {
    // (an operand no run gives a value, such as a call of a function that always exits: the core shows no kind of it,
    // where today's checker types it `null`, a compile error at a prefill, V30 §20)
    if (!items.some((item) => item.tag !== "empty")) return false;
    if (placeKinds !== null && !placeKinds.every((kind) => rule.takes.includes(kind))) return false;
    if (rule.prefill === "whole" && !wholeForm(answers, index, operand)) return false;
  }
  // (where the rule names kinds, the closed set: an occurrence (the operand, each element of a list written in place, a
  // read list's elements) whose items prove the kind and whose place read admits no other kind (a whole value's `null`
  // its known items show absent, #3102) or is open (`list`'s element); an unknown only as `unknown` admits; all else is
  // refused, a proof only the reaching value gives among it (#3994))
  const placeAt = (node: Expression, steps: readonly string[]) => {
    const from = answers.at(nodeOf(answers, index, node))?.place ?? null;
    return from === null ? null : answers.place(from.id, joinSteps(from.path, steps)).admitted;
  };
  // (the forms an unknown may be read from: a host global by name, whole or below, its parts as the program stored
  // them, which the form checks; a binding declared with a type (`let x: T`, `x: T`, `global x: T`, still refused by
  // the screen) where that type covers the path read, every store checked against it. Not an untyped binding, #4012)
  const sourceOf = (node: Expression, place: AdmittedType) => {
    const from = answers.at(nodeOf(answers, index, node))?.place ?? null;
    return { host: from !== null && answers.isHost(from.id), declared: place.by === "written" };
  };
  type Unknown = (item: Item, place: AdmittedType, source: ReturnType<typeof sourceOf>) => boolean;
  const admittedAt = (
    node: Expression,
    steps: readonly string[],
    takes: readonly ItemTag[],
    unknown: Unknown,
  ) => {
    const place = placeAt(node, steps);
    const items = judgedItems(answers, index, node, steps);
    // (a computed carrier, read from no place: an operation's result, `otherwise`, a read of a temporary, a call's
    // result; only its known items prove, at least one, none the mark of a read that may find no element: one no run
    // reaches, as a call of a function that always exits, has none, where today's checker types it `null`, TSV043)
    if (place === null) return items.length > 0 && items.every((item) => takes.includes(item.tag));
    const known =
      steps.length === 0 &&
      items.some((item) => item.tag !== "empty") &&
      items.every((item) => item.tag !== "unknown");
    return (
      (place.by === "undecided" ||
        place.kinds.every(
          (kind) => takes.includes(kind) || kind === "unknown" || (known && kind === "null"),
        )) &&
      items.every(
        (item) =>
          item.tag === "empty" ||
          (item.tag === "unknown"
            ? unknown(item, place, sourceOf(node, place))
            : takes.includes(item.tag)),
      )
    );
  };
  const elementsAdmitted = (takes: readonly ItemTag[], unknown: Unknown) =>
    unwrappedOperand.kind === "listLiteral"
      ? unwrappedOperand.elements.every((element) => admittedAt(element, [], takes, unknown))
      : testedBelow(answers, index, operand, ["element"], takes) ||
        admittedAt(operand, ["element"], takes, unknown);
  if (rule.unknowns === "none") {
    // (an unknown only from a binding declared with a type whose kinds there the rule takes; at a prefill `null` too,
    // which prefills nothing, V30 §20)
    const takes = rule.prefill === undefined ? rule.takes : [...rule.takes, "null" as const];
    const proven =
      (takes: readonly ItemTag[]): Unknown =>
      (_item, place, source) =>
        source.declared &&
        place.by !== "undecided" &&
        place.kinds.every((kind) => takes.includes(kind));
    if (!admittedAt(operand, [], takes, proven(takes))) return false;
    return rule.elements === undefined || elementsAdmitted(rule.elements, proven(rule.elements));
  }
  // (a list's elements, where its rule names them: an unknown only of outside data, which the form checks, read from a
  // host global or a binding declared with a type)
  const outside: Unknown = (item, _place, source) =>
    (item.reasons & ~REASON.missing & ~REASON.external) === 0 && (source.host || source.declared);
  if (rule.elements !== undefined && !elementsAdmitted(rule.elements, outside)) return false;
  const inDomain = items.every(({ tag }) => !rule.takes.includes(tag) || domain.includes(tag));
  return items.every((item) => {
    if (item.tag === "empty") return true;
    if (item.tag !== "unknown")
      return rule.takes.includes(item.tag) || (item.tag === "null" && rule.opensEmpty === true);
    const reasons = item.reasons & ~REASON.missing;
    if (reasons === 0) return true;
    if (reasons !== REASON.external) return false;
    // (outside data with no place of its own, as a host value read by name, from an undecided place or from a part a
    // written type leaves open, r4-569; at a prefill but an `opensEmpty` one, from a written or decided place only where
    // its type holds no `null`. The core's unknown is not narrowed by a type test)
    if (admitted === null) return inDomain;
    return (
      admitted.by === "undecided" ||
      ((placeKinds ?? []).every((kind) => kind === "unknown" || rule.takes.includes(kind)) &&
        (rule.prefill === undefined ||
          rule.opensEmpty === true ||
          !admitted.kinds.includes("null")))
    );
  });
}

/**
 * Whether today's checker types an `askInteger` prefill by its places as the core does by its values (#3102, #3742): a
 * number literal; a sign, or `+`, `-`, `*` or `%`, of such forms; a read of a place whose type holds no other number.
 * Today types any other form (a call, `otherwise`, a division, an element read of a list written in place) by more
 * than its values.
 */
function wholeForm(answers: Answers, index: SliceIndex, operand: Expression): boolean {
  // (a work list: an expression's depth is its source's, unbounded)
  const pending: Expression[] = [operand];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const written = unwrap(next);
    switch (written.kind) {
      case "numberLiteral":
        break;
      case "unaryExpression":
        if (written.operator !== "-" && written.operator !== "+") return false;
        pending.push(written.operand);
        break;
      case "binaryExpression":
        if (!["+", "-", "*", "%"].includes(written.operator)) return false;
        pending.push(written.right, written.left);
        break;
      case "identifier":
      case "propertyAccessExpression":
      case "indexExpression": {
        const read = answers.at(nodeOf(answers, index, written))?.place ?? null;
        // (no place: an element or property read of a value written in place, `[1][4]`, which today types by the
        // value's elements; a name always has one, a binding's, as an unknown name is TSV002 before)
        if (read === null) return false;
        const admitted = answers.place(read.id, read.path).admitted;
        if (
          admitted.by !== "undecided" &&
          !admitted.kinds.every((kind) => kind === "integer" || kind === "null")
        )
          return false;
        break;
      }
      default:
        return false;
    }
  }
  return true;
}

/**
 * The reasons an unknown subject item may carry for `neverMatching` to judge the case values by `impossibleCaseMessage`:
 * outside data, a value the core does not model (an object's own `first`, #2009; a set operation's element, #4309), or
 * both (#4318).
 */
const OPEN_REASONS: ReadonlySet<number> = new Set([
  REASON.external,
  REASON.opaque,
  REASON.external | REASON.opaque,
]);

/**
 * Each `case` value the core's types show may never match its `switch`'s subject (V30 §32), run-checked: the run compares,
 * with no value to check (#5691). Where, after removing the missing alternative, an unknown item's reasons are not all
 * `OPEN_REASONS` (#2768, #4318), every value is warned; but `case null` takes what is missing on the subject's path (V30
 * §13), which the types do not say. A case the types prove never matches is owed TSV049 (#2720, #2728).
 */
export function* neverMatching(answers: Answers, index: SliceIndex): Refused {
  const switches = index.statements.filter((statement) => statement.kind === "switchStatement");
  if (!switches.some((statement) => statement.cases.some((each) => each.values.length > 0))) return;
  const facts = expressionTypes(answers, index);
  const typeOf = (expression: Expression): StaticType => {
    const literal = caseLiteral(expression);
    return (literal === undefined ? null : closedType(literal.of)) ?? facts(expression);
  };
  for (const statement of switches) {
    const subject = statement.subject;
    const subjectType = typeOf(subject);
    const mayMiss = !testedPathSteps(subject).next().done;
    const unknownsOpen = (): boolean => {
      const items = answers.at(nodeOf(answers, index, subject))?.items ?? [];
      return (
        items.length > 0 &&
        withoutMissing(items).every(
          (item) => item.tag !== "unknown" || OPEN_REASONS.has(item.reasons),
        )
      );
    };
    const admitted = members(subjectType).every(isKnown) || unknownsOpen();
    for (const switchCase of statement.cases)
      for (const value of switchCase.values) {
        const impossible =
          admitted && !(mayMiss && unwrap(value).kind === "nullLiteral")
            ? impossibleCaseMessage(subject, subjectType, value, typeOf(value))
            : undefined;
        if (!admitted || impossible !== undefined)
          yield runChecked(
            { file: index.fileOf(value), span: value.span, what: "this case" },
            impossible ?? runCheckedWarning({ check: "case", value: subject }),
          );
      }
  }
}
