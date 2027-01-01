import type { ContractFamily, PlaceId } from "../../graph.js";
import type { CorePass } from "../answers.js";
import { joinSteps } from "../budget.js";
import type { Contract } from "../contract.js";
import { belowSelected, withoutEmpty } from "../exact-path.js";
import {
  DECLARED_EMPTY,
  EMPTY,
  KEPT_EMPTY,
  inItsOrder,
  joinedItems,
  makeItem,
  mergeItems,
  REASON,
  type Item,
  type ItemTag,
} from "../items.js";
import {
  declaredResult,
  declaredMethod,
  declaredElement,
  fixedDeclaredResult,
  kindElement,
  methodCategory,
} from "../method-categories.js";
import { callItems, operationItems } from "../operator-table.js";
import { givesOf, type MethodConstraint } from "../operation-rows/gives.js";
import { indexedPlus } from "../indexes/plus-index.js";
import { joinOperands, type ValueConstraint } from "../program.js";
import type { AnalysisInput } from "../region/input.js";
import { kindedCall } from "../slice-syntax/operand-rules.js";
import type { Work } from "../solver.js";
import { weightedOrLineItems, weightedOrLineOf } from "./weighted-line-results.js";
import { heldAsIs, otherwiseKeeps, type FlowSink } from "./contributions.js";
import { checkedList, choiceItems } from "./choices.js";
import {
  carried,
  carriesUnknownNull,
  COLLECTIONS,
  convertedDefault,
  defaultBeside,
  ineligible,
  knownText,
  emptyAt,
  heldReference,
  hostAt,
  isPlain,
  ingressNull,
  OPAQUE_MEMBER,
  plainItems,
  selectedFallback,
  undecided,
  unknownItem,
} from "./kinds.js";
import { formAnswerItems } from "./form-answers.js";
import { conversionKind, defaultOf, literalNull } from "./terms.js";

// The kinds an operation's result can have, mirroring the value side's dispatch, and the operators' table.

/** The kinds whose `union` makes a new collection of their own kind (V30 §16). */
const UNITED: ReadonlySet<ItemTag> = new Set(["list", "set"]);

/**
 * A new collection of its receiver's own kind (V30 §16), by the receiver's items: its unknowns as they are; the runtime's
 * opaque answer on a kind without the method, `null` among them.
 */
export function ownCollection(receiver: readonly Item[], side: "contract" | "value"): Item[] {
  return withoutEmpty(receiver).map((item) =>
    heldAsIs(item)
      ? item
      : UNITED.has(item.tag)
        ? carried(
            {
              ...makeItem(item.tag, item.writer),
              ...(side === "value" ? { cert: item.cert } : {}),
            },
            [item],
          )
        : side === "value"
          ? OPAQUE_MEMBER
          : unknownItem(REASON.opaque),
  );
}

/**
 * The families below whose result this side calls everything unknown, but for a list's `+` and the weighted and line
 * calls: a value has nothing there, and a handle its own property. To say so waits for #7492 and #7927 (#8080, comment
 * 164014): decisions made over all calls read the unknown.
 */
const BELOW_UNKNOWN: ReadonlySet<ContractFamily> = new Set<ContractFamily>([
  "operator",
  "unary",
  "comparison",
  "logic",
  "typeTest",
  "numeric",
  "random",
  "listFunction",
  "timer",
  "media",
  "camera",
  "showButton",
  "popup",
  "range",
]);

/**
 * The shape (`kindedCall`) of the collector's operation of a call whose result's kind its arguments decide; `null` for
 * any other operation, which the rest of the dispatch answers. The screen admits such a call only in a shape.
 */
export function kindedCallOf(
  constraint: ValueConstraint,
  program: AnalysisInput,
): NonNullable<ReturnType<typeof kindedCall>> | null {
  if (constraint.kind !== "operation") return null;
  const { family, name } = constraint.contract;
  if (family !== "numeric" && family !== "listFunction") return null;
  const syntax = program.syntaxAt(constraint.site);
  return syntax?.kind === "callExpression" ? (kindedCall(name, syntax) ?? null) : null;
}

/** The kinds an operation's result can have, mirroring the value side's dispatch. */
export function* contractOfOp(
  contract: Contract,
  c: ValueConstraint,
  rest: readonly string[],
  given?: FlowSink | null,
): Work<readonly Item[]> {
  const { program } = contract.pass;
  const scope = program.scope;
  // (#1668: read inline, its caller's flow; as its own demand (`cop|`), its run's, taken as the run starts. Its
  // operands whose items its answer unions are included; those it reads to make a new result, not)
  const flow = given === undefined ? contract.pass.solver.sink() : given;
  if (c.kind === "fallback") {
    const kept = flow?.child() ?? null;
    const read = yield* contract.contractOfValueAt(c.left, rest, kept);
    const left = read.filter((item) => rest.length > 0 || otherwiseKeeps(item));
    // (#1668: kept under its filter: the snapshot drops it where the filter removes its items whole)
    if (kept !== null)
      flow!.attach(kept, ...(rest.length === 0 ? (["operandFilter"] as const) : []));
    const right = yield* contract.contractOfValueAt(c.right, rest, flow);
    return mergeItems(
      [
        ...left,
        ...selectedFallback(
          right,
          rest,
          carriesUnknownNull(right, rest) && undecided(read) && undecided(right),
        ),
      ],
      scope,
    );
  }
  // before the `get` rule: a receiver that may be a reference has the runtime's `get`, no default merged beside it
  // #1668: a receiver decision
  if (c.kind === "get" && heldReference(yield* contract.valueReceiver(c.receiver)))
    return [unknownItem(REASON.opaque)];
  if (c.kind === "get") {
    const element = flow?.child() ?? null;
    const fallback = flow?.child() ?? null;
    const selected = belowSelected(
      yield* contract.contractOfValueAt(c.receiver, joinSteps(["element"], rest), element),
      rest,
    );
    // #1668: a receiver predicate: its kinds decide a literal `null` default's word, never the answer's items
    const receiver =
      rest.length === 0 && literalNull(contract.pass.program, c.fallback)
        ? yield* contract.contractOfValueAt(c.receiver, [])
        : null;
    const defaulted = yield* contract.contractOfValueAt(c.fallback, rest, fallback);
    const items = mergeItems(
      [
        ...selected,
        ...defaultBeside(
          receiver,
          defaulted,
          rest,
          carriesUnknownNull(defaulted, rest) && undecided(selected) && undecided(defaulted),
        ),
      ],
      scope,
    );
    // (#1668: kept under its filter: the snapshot drops it where the filter removes its items whole)
    if (element !== null)
      flow!.attach(element, "selected", ...(rest.length === 0 ? (["withoutEmpty"] as const) : []));
    if (fallback !== null) flow!.attach(fallback, "default");
    return items;
  }
  if (c.kind === "load") {
    if (c.key === null) {
      const nullDefault =
        rest.length === 0 &&
        c.fallback !== null &&
        // #1668: a predicate on the default
        (yield* contract.onlyNull(c.fallback)).length > 0;
      return [
        ...hostAt(rest),
        ...(nullDefault
          ? [ingressNull(null, literalNull(contract.pass.program, c.fallback!))]
          : []),
      ];
    }
    const expected = yield* contract.expectedOf(c, rest, flow);
    if (expected !== null) return expected;
    if (c.fallback !== null)
      return [...(yield* contract.defaultKinds(c.fallback, rest, flow)), ...emptyAt(rest)];
  }
  if (c.kind !== "operation") return [unknownItem(REASON.external)];
  const row = givesOf(c);
  // (a list's `+` and the weighted and line calls answer below their root themselves)
  const elements =
    (row.kind === "operator" && row.operator === "+") || row.kind === "weighted or line";
  if (rest.length > 0 && !elements && BELOW_UNKNOWN.has(c.contract.family))
    return [unknownItem(REASON.opaque)];
  if (isPlain(row)) return plainItems(row, rest, "contract");
  if (row.kind === "method") return yield* methodItems(contract, row.call, rest, flow);
  if (row.kind === "builtin") {
    if (rest.length > 0) return [];
    const fallback = defaultOf(c);
    return mergeItems(
      [
        makeItem(row.result),
        ...(fallback === undefined ? [] : yield* contract.contractOfValue(fallback, flow)),
      ],
      scope,
    );
  }
  if (row.kind === "operator") {
    if (rest.length === 0) {
      const operands: (readonly Item[])[] = [];
      for (const argument of c.arguments)
        // #1668: the operator table makes a new result
        operands.push(withoutEmpty(yield* contract.contractOfValue(argument)));
      const items = operationItems(row.operator, operands, scope, c.site);
      return row.operator === "+"
        ? declaredPlus(c.arguments, operands, items, contract.pass)
        : items;
    }
    // #1384: an indexed run's terms holding the property, and those between them
    // #1668: each term's read takes the flow
    const indexed = yield* indexedPlus(contract.pass, c.result, rest, false, (term) =>
      contract.contractOfValueAt(term, rest, flow),
    );
    if (indexed !== null) return indexed;
    // (docs/specifications/type-inference-accepted-record/sharing.md#r4-87): a `+` fourth or later in a run of terms
    // answers below its root as the run's third
    const repeated = contract.plusRepeatOf(c.result, false);
    if (repeated !== c.result) return yield* contract.contractOfValueAt(repeated, rest, flow);
    return yield* joinedElements(contract, c.arguments, rest, flow);
  }
  if (row.kind === "rows") {
    // a call whose result's kind its arguments decide, as an operator's: of one list, by its compared values
    const kinded = kindedCallOf(c, program);
    if (kinded === null) return plainItems({ kind: "open" }, rest, "contract");
    const operands: (readonly Item[])[] = [];
    if (kinded.compared !== null)
      // #1668: one list's compared values: the call's rows make a new result, as the operator table does
      operands.push(
        withoutEmpty([
          ...(yield* contract.contractOfValue(c.arguments[0]!)).filter(
            (item) => item.tag === "unknown",
          ),
          ...(yield* contract.contractOfValueAt(c.arguments[0]!, kinded.compared, null)),
        ]),
      );
    else
      for (const argument of c.arguments)
        // #1668: the call's rows make a new result, as the operator table does
        operands.push(withoutEmpty(yield* contract.contractOfValue(argument)));
    return callItems(kinded.name, operands, scope, c.site);
  }
  if (row.kind === "weighted or line") {
    const chosen = weightedOrLineOf(c, program);
    if (chosen === null) return plainItems({ kind: "open" }, rest, "contract");
    return yield* weightedOrLineItems(
      chosen,
      c.arguments,
      rest,
      (value, path, sink) =>
        path.length === 0
          ? contract.contractOfValue(value, sink)
          : contract.contractOfValueAt(value, path, sink),
      scope,
      c.site,
      flow,
    );
  }
  if (row.kind === "conversion") {
    if (rest.length > 0) return [];
    const conversion = row.to;
    const fallback = defaultOf(c);
    return mergeItems(
      [
        makeItem(conversionKind(conversion.result)),
        ...(fallback !== undefined
          ? convertedDefault(conversion, yield* contract.contractOfValue(fallback, flow))
          : conversion.optional
            ? [makeItem("null")]
            : []),
      ],
      scope,
    );
  }
  if (row.kind === "parse") {
    const fallback = defaultOf(c);
    const expected = yield* contract.expectedOf(c, rest, flow);
    if (expected !== null) return expected;
    if (fallback === undefined) return [unknownItem(REASON.external), ...emptyAt(rest)];
    const items = yield* contract.defaultKinds(fallback, rest, flow);
    // #1668: a predicate on the text's settled type: it decides eligibility, never the answer's items
    const known =
      items.some((item) => item.eligible === true) &&
      (yield* knownText(c.arguments[0], (text) => contract.contractOfValueAt(text, [])));
    return [...(known ? items.map(ineligible) : items), ...emptyAt(rest)];
  }
  // (#1668: a form's reads decide its answer from its fields' types: no flow of their own yet)
  if (row.kind === "form") {
    flow?.opaque("form");
    // #1668: a form's reads: its includer records `opaque`
    return yield* formAnswerItems(contract, c, rest);
  }
  if (row.kind === "options" || row.kind === "choices") {
    // V30 §19, §20: a choice ask's answer, per option its label, or each of its buttons' values
    // (#1668: a choice's reads decide presence as well as supply items: no flow of its own yet)
    flow?.opaque("choice");
    const { own, below } =
      row.kind === "options" ? { own: [], below: rest } : checkedList(rest, KEPT_EMPTY);
    if (below === null) return own;
    return mergeItems(
      [
        // #1668: a choice's options: its includer records `opaque`
        ...(yield* choiceItems(
          c,
          below,
          // #1668: a choice's reads: its includer records `opaque`
          (value, path) => contract.contractOfValueAt(value, path),
          contract.choiceKeysStored(),
          contract.choiceOptions(c, false),
        )),
        ...own,
      ],
      scope,
    );
  }
  return row satisfies never;
}

/** A method's items at `rest`, by its receiver's kinds and its category. */
function* methodItems(
  contract: Contract,
  c: MethodConstraint,
  rest: readonly string[],
  flow: FlowSink | null,
): Work<readonly Item[]> {
  const { name } = c.contract;
  const { scope } = contract.pass.program;
  // a method whose contract fixes its result: a value of that kind made anew, as the value side gives it
  const fixed = fixedDeclaredResult(name);
  if (fixed !== undefined) return rest.length === 0 ? [makeItem(fixed)] : [];
  // a reference's method is opaque, a decision of its component
  // #1668: a receiver decision
  if (heldReference(yield* contract.valueReceiver(c.receiver))) return [unknownItem(REASON.opaque)];
  const gives = methodCategory(name)?.gives;
  if (gives?.kind === "declared" || gives?.kind === "removed") {
    const out: Item[] = [];
    // (#1668: a declared result per receiver kind is made anew; the receiver's unknowns the answer holds as they are)
    const kinds = flow?.child() ?? null;
    let unknowns = false;
    for (const item of withoutEmpty(yield* contract.contractOfValue(c.receiver, kinds))) {
      if (gives.kind === "declared") {
        if (rest.length === 0)
          out.push(
            ...declaredResult(name, gives.kinds, item.tag).map((tag) =>
              carried(makeItem(tag), [item]),
            ),
          );
      } else if (heldAsIs(item)) {
        // a dict's removed value, or a list's or a set's `null` where it gives that
        unknowns = true;
        out.push(item);
        if (gives.fromList === "null" && rest.length === 0)
          out.push(carried(makeItem("null"), [item]));
      } else if (gives.fromList === "null" && item.tag !== "dict") {
        if (rest.length === 0) out.push(carried(makeItem("null"), [item]));
      } else if (COLLECTIONS.has(item.tag)) {
        // (#1668: kept under its filter: the snapshot drops it where the filter removes its items whole)
        const element = flow?.child() ?? null;
        const selected = belowSelected(
          yield* contract.contractOfValueAt(c.receiver, joinSteps(["element"], rest), element),
          rest,
        );
        if (element !== null)
          flow!.attach(element, ...(rest.length === 0 ? (["withoutEmpty"] as const) : []));
        out.push(...selected);
      }
    }
    if (kinds !== null && unknowns) flow!.attach(kinds, "unknown");
    return mergeItems(out, scope);
  }
  // a copy of the elements, which may hold none where it takes a count: a receiver's own elements, or those its
  // kind declares (a range's whole numbers)
  if (gives?.kind === "copy") {
    const copy = gives;
    // #1668: the receiver's kinds decide the copy's
    const receiver = yield* contract.contractOfValue(c.receiver);
    if (rest.length === 0) return [carried(makeItem(copy.into), receiver)];
    const kinds = withoutEmpty(receiver);
    const declared = kinds.some((item) => kindElement(item.tag) !== undefined);
    // (the elements of each kind together, in their one order, #1398)
    return inItsOrder([
      // a kind's declared elements may be none (a range's bounds decide): the copy's element step keeps that mark
      ...(declared && rest.length === 1 ? [EMPTY] : []),
      ...(rest.length === 1
        ? kinds.flatMap((item) => {
            const element = kindElement(item.tag);
            return element === undefined ? [] : [carried(makeItem(element, item.writer), [item])];
          })
        : []),
      ...(kinds.some((item) => kindElement(item.tag) === undefined)
        ? yield* contract.contractOfValueAt(c.receiver, joinSteps(["element"], rest.slice(1)), flow)
        : []),
      ...(copy.mayHoldNone && rest.length === 1 ? [KEPT_EMPTY] : []),
    ]);
  }
  // a collection's `union`: a new collection of the receiver's kind, its elements joined as `+` joins them
  // (docs/specifications/type-inference-accepted-record/contract.md#r4-479)
  const united = gives?.kind === "joined" ? joinOperands(c) : null;
  if (united !== null) {
    if (rest.length === 0) {
      // (#1668: a new result made from the receiver's kinds; its unknowns the answer holds as they are)
      const kinds = flow?.child() ?? null;
      const receiver = yield* contract.contractOfValue(united[0], kinds);
      if (kinds !== null && receiver.some(heldAsIs)) flow!.attach(kinds, "unknown");
      return mergeItems(ownCollection(receiver, "contract"), scope);
    }
    if (rest[0] !== "element") return [unknownItem(REASON.opaque)];
    return yield* joinedElements(contract, united, rest, flow);
  }
  // a list of text's element (`declaredElement`), with none where it may hold none; nothing below it
  if (rest.length > 0 && declaredElement("string", name) !== undefined) {
    // (#1668: as a declared result below, the receiver's unknowns the answer holds as they are)
    const kinds = flow?.child() ?? null;
    const receiver = withoutEmpty(yield* contract.contractOfValue(c.receiver, kinds));
    if (kinds !== null && receiver.some(heldAsIs)) flow!.attach(kinds, "unknown");
    return mergeItems(
      receiver.flatMap((item) => {
        if (heldAsIs(item)) return [item];
        const element = declaredElement(item.tag, name);
        if (element === undefined) return [unknownItem(REASON.opaque)];
        if (rest.length > 1 || rest[0] !== "element") return [];
        return [
          ...element.kinds.map((tag) => carried(makeItem(tag, item.writer), [item])),
          ...(element.mayHoldNone ? [DECLARED_EMPTY] : []),
        ];
      }),
      scope,
    );
  }
  if (rest.length > 0) return [unknownItem(REASON.opaque)];
  // any other method, per receiver alternative: its declared result, made anew, else the runtime's opaque answer; the
  // receiver's unknowns stay as they are (#1668). A receiver without items yet is a provisional bottom, and so
  // is the result (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-44)
  const kinds = flow?.child() ?? null;
  const receiver = withoutEmpty(yield* contract.contractOfValue(c.receiver, kinds));
  if (kinds !== null && receiver.some(heldAsIs)) flow!.attach(kinds, "unknown");
  return mergeItems(
    receiver.flatMap((item) => {
      if (heldAsIs(item)) return [item];
      const declared = declaredMethod(item.tag, name);
      if (declared === undefined) return [unknownItem(REASON.opaque)];
      const field = declaredListField(item.tag, name);
      return declared.map((tag) =>
        carried(makeItem(tag, item.writer, tag === "list" ? field : {}), [item]),
      );
    }),
    scope,
  );
}

/** The elements of a join of `operands` at `rest` (`plusElements`). */
function* joinedElements(
  contract: Contract,
  joined: readonly PlaceId[],
  rest: readonly string[],
  flow: FlowSink | null,
): Work<readonly Item[]> {
  const operands: (readonly Item[])[] = [];
  // (#1668: each operand staged, kept under the join's filter where it drops `empty`, `plusDropsEmpty`)
  const sides: FlowSink[] = [];
  // (an operand admission rejected from the join gives it nothing: `joinElements`)
  for (const operand of joined)
    if (contract.pass.lists.joined(operand)) {
      const side = flow?.child() ?? null;
      operands.push(yield* contract.contractOfValueAt(operand, rest, side));
      if (side !== null) sides.push(side);
    }
  const drops = plusDropsEmpty(operands, rest);
  for (const side of sides) flow!.attach(side, ...(drops ? (["withoutEmpty"] as const) : []));
  return plusElements(operands, rest, contract.pass);
}

/** The whole list kind promised by the same descriptor that answers its element step. */
export function declaredListField(kind: string, name: string): Pick<Item, "declaredList"> {
  const result = declaredElement(kind, name);
  return result?.kinds.length === 1 ? { declaredList: result.kinds[0]! } : {};
}

/** List concatenation preserves the common declared element kind. A literal [] is neutral. */
export function declaredPlus(
  arguments_: readonly PlaceId[],
  operands: readonly (readonly Item[])[],
  items: Item[],
  { program }: CorePass,
): Item[] {
  if (items.length !== 1 || items[0]!.tag !== "list") return items;
  let kind: Item["declaredList"];
  for (const [index, operand] of operands.entries()) {
    const site = program.place(arguments_[index]!).site;
    const syntax = site === null ? undefined : program.exprAt(site)?.expression;
    program.work.charge("operatorSteps", operand.length + 1);
    if (syntax?.kind === "listLiteral" && syntax.elements.length === 0) continue;
    const next = operand[0]?.declaredList;
    if (
      operand.length === 0 ||
      next === undefined ||
      (kind !== undefined && kind !== next) ||
      operand.some((item) => item.tag !== "list" || item.declaredList !== next)
    )
      return items;
    kind = next;
  }
  return kind === undefined ? items : [{ ...items[0]!, declaredList: kind }];
}

/** Whether `l + r`'s element drops its operands' `empty`: where one of them holds an element for certain. */
function plusDropsEmpty(operands: readonly (readonly Item[])[], rest: readonly string[]): boolean {
  return (
    rest.length === 1 &&
    operands.some((items) => items.length > 0 && !items.some((item) => item.tag === "empty"))
  );
}

/**
 * The elements of `l + r`, held when either side holds one, as a join holds them (`joinedItems`).
 */
export function plusElements(
  operands: readonly (readonly Item[])[],
  rest: readonly string[],
  pass: CorePass,
): readonly Item[] {
  // #4652: an operand with no element type, such as a plain `[]`, brings none to the join (V30 §16) and leaves the
  // other operand's declared emptiness intact
  const typed =
    rest.length === 1 ? operands.filter((items) => withoutEmpty(items).length > 0) : operands;
  const joined = typed.length > 0 ? typed : operands;
  const items = mergeItems(
    plusDropsEmpty(operands, rest) ? withoutEmpty(operands.flat()) : joined.flat(),
    pass.program.scope,
  );
  return joinedItems(
    items,
    operands.filter((each) => withoutEmpty(each).length > 0).length,
    rest,
    pass.program.scope,
  );
}
