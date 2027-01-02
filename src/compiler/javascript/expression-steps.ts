import { isConversion } from "../../conversions.js";
import { isListFunction } from "../../list-function-rules.js";
import { receiverChangingMethodNames } from "../../list-methods.js";
import { isNumericFunction } from "../../numeric-functions.js";
import { isRandomFunction } from "../../random-functions.js";
import { isClockFunction } from "../../temporal-builtins.js";
import { CORE_RUNTIME_BUILTINS } from "../../language-facts.js";
import { mayChangeValue } from "../../plan/effect-facts.js";
import { instructionOfPlace } from "../../plan/instruction-places.js";
import {
  callTarget,
  heldRoot,
  lazyDefaultArgumentIndex,
  lazyDefaultCallOperation,
  pathStep,
  preparedReference,
} from "../../plan/expression-children.js";
import type {
  BinaryExpressionPlan,
  CallExpressionPlan,
  ExpressionPlan,
  StorageLoadExpressionPlan,
  TagQueryExpressionPlan,
  TemplatePartPlan,
  TypePlan,
} from "../../plan/model.js";
import type { TestedRead } from "../../runtime/values/access-rules.js";
import {
  booleanCheck,
  copyCode,
  debugModeCode,
  entryCode,
  fixedValueCode,
  releaseCode,
  takeCode,
} from "./entries.js";
import type { ExpressionWalk, Frame } from "./expressions.js";
import {
  type OwnerCode,
  referenceReceipt,
  slotOwner,
  handedOperand,
  tracedRead,
  tracedReceiverRead,
  tracedReference,
  valueReceipt,
} from "./trace-hooks.js";
import { keyChangeAfterStep, referencePath, settled, TESTED } from "./reference-paths.js";
import { isBlockOperation, loadDefaultBlock, sharesBlock } from "./structure-depth.js";
import { pathExit, selectReceiver } from "./selected-paths.js";
import { GenerationRefused } from "./refusal.js";

type Kind = ExpressionPlan["kind"];

/**
 * One kind's part of the walk: called at each `stage` of `frame`, from 0, until it finishes the expression. A stage
 * writes statements, then either writes a child, whose value the next stage reads as `walk.written`, or finishes.
 */
export type Step<K extends Kind> = (
  walk: ExpressionWalk,
  expression: Extract<ExpressionPlan, { readonly kind: K }>,
  frame: Frame,
  stage: number,
) => void;

/**
 * The step of each expression kind. Every kind of the plan has one, so a kind added to the plan does not type check
 * until it has a step.
 */
export const STEPS: { readonly [K in Kind]: Step<K> } = {
  literal: (walk, expression) => walk.finish(literalCode(expression.value)),
  regex: (walk, expression) => {
    walk.statements.push(
      `${walk.target} = ${entryCode(walk.pool, "regex", { source: expression.source, flags: expression.flags }, walk.P())};`,
    );
    walk.finish(null);
  },
  duration: (walk, expression) => {
    walk.statements.push(
      `${walk.target} = ${entryCode(walk.pool, "duration", { milliseconds: expression.milliseconds }, walk.P())};`,
    );
    walk.finish(null);
  },
  calendarDuration: (walk, expression) => {
    walk.statements.push(
      `${walk.target} = ${entryCode(
        walk.pool,
        "calendarDuration",
        { months: expression.months, days: expression.days, milliseconds: expression.milliseconds },
        walk.P(),
      )};`,
    );
    walk.finish(null);
  },
  fixed: (walk, expression) => {
    const value = fixedValueCode(expression.index);
    const call = entryCode(walk.pool, "fixed", null, walk.P(), value, String(walk.isPartRead));
    walk.statements.push(`${walk.target} = ${call};`);
    walk.finish(null);
  },
  identifier: (walk, expression) => {
    walk.statements.push(`${walk.target} = ${nameRead(walk, expression.name)};`);
    walk.finish(null);
  },
  // Read where it is evaluated, into its target, as a name is: the host may change it at any wait after (V30 §38).
  debugMode: (walk) => {
    walk.statements.push(`${walk.target} = ${debugModeCode()};`);
    walk.finish(null);
  },
  playerProfileField: (walk, expression, frame) => {
    const constant = { ...testedMark(frame), name: expression.name };
    walk.statements.push(
      `${walk.target} = ${entryCode(walk.pool, "playerProfileField", constant, walk.P())};`,
    );
    walk.leavesWhereNothing(walk.target);
    walk.finish(null);
  },
  list: collection,
  object: collection,
  set: collection,
  dict,
  // The generator relies on lowering, which unwraps parentheses (`unwrap`), for this kind (#3429).
  group: () => {
    throw new Error("No compilation writes a group expression.");
  },
  template,
  property: (walk, expression, frame, stage) => {
    if (stage === 0) walk.child(expression.object);
    else {
      // A receiver is named by `planLabel` (`receiverLabel`), or by its handle where it was read through one.
      const handle = readHandle(walk, expression.object);
      const constant = {
        ...testedMark(frame),
        name: expression.name,
        object:
          handle === undefined
            ? walk.operand(expression.object, walk.labels.name(expression.object))
            : ("reference" as const),
      };
      const call =
        handle === undefined
          ? entryCode(walk.pool, "property", constant, walk.P(), walk.written)
          : entryCode(walk.pool, "property", constant, walk.P(), walk.written, handle);
      walk.statements.push(`${walk.target} = ${call};`);
      walk.leavesWhereNothing(walk.target);
      walk.finish(null);
    }
  },
  index,
  call: callStep,
  unary: (walk, expression, _frame, stage) => {
    if (stage === 0) walk.child(expression.operand);
    else {
      // `not` names its operand as a condition does (`notBoolean`, the runtime's condition label): a literal operand
      // has no label.
      const call = entryCode(
        walk.pool,
        "unary",
        {
          operator: expression.operator,
          operand:
            expression.operator === "not"
              ? walk.operand(expression.operand, walk.labels.condition(expression.operand))
              : walk.operand(expression.operand),
        },
        walk.P(),
        walk.written,
      );
      walk.statements.push(`${walk.target} = ${call};`);
      walk.finish(null);
    }
  },
  unit: unit,
  angleUnit: unit,
  binary: (walk, expression, frame, stage) => {
    if (isBlockOperation(expression)) {
      logical(walk, expression, frame, stage);
      return;
    }
    if (stage === 0) walk.child(expression.left);
    else if (stage === 1) {
      // The left operand is read when it is evaluated (the README's holder rule); `rt.copy` leaves a value that is no
      // list, set, object or dict as it is. A join left to the caller holds its left itself (`ExpressionContext.join`).
      if (
        walk.inSlot &&
        !walk.joinsAtRoot &&
        !owned(expression.left, false) &&
        mayChangeValue(expression.right)
      )
        walk.statements.push(`${walk.written} = ${copyCode(walk.written)};`);
      frame.operand = walk.hold();
      walk.child(expression.right);
    } else {
      const call = entryCode(
        walk.pool,
        "binary",
        {
          operator: expression.operator,
          left: walk.operand(expression.left),
          right: walk.operand(expression.right),
        },
        walk.P(),
        frame.operand!,
        walk.written,
      );
      if (walk.joinsAtRoot && expression.operator === "+")
        walk.join = { left: frame.operand!, right: walk.written, call, close: [] };
      else walk.statements.push(`${walk.target} = ${call};`);
      walk.finish(null);
    }
  },
  range,
  temporary: (walk, expression) => {
    const slot = walk.frameSlots.get(`temporary:${expression.temporaryId}`);
    // Every temporary has a slot named but a handed-off result's (an ask's has none, a capture's stays unset), which
    // the session holds for its consumer, the instruction after the await `R = 2i + 1`, alone to read, as `rt.take(R)`.
    if (slot === undefined) {
      const resume = walk.handoffs.get(expression.temporaryId);
      if (resume === undefined || walk.instruction !== instructionOfPlace(resume) + 1)
        throw new GenerationRefused("expression:temporary:handoff", walk.instruction);
      walk.statements.push(`${walk.target} = ${takeCode(resume)};`);
      walk.finish(null);
      return;
    }
    // A prepared message's speaker is read as the contextual speaker it holds.
    const read = handedOperand(
      { of: "expression", kind: "temporary", variant: "read" },
      "expression",
      walk.traced,
      expression.temporaryId,
      () => walk.P(),
      slot,
    );
    walk.statements.push(
      walk.contextualTemporaries.has(expression.temporaryId)
        ? `${walk.target} = ${entryCode(walk.pool, "contextualSpeaker", null, walk.P(), slot)};`
        : `${walk.target} = ${read};`,
    );
    walk.finish(null);
  },
  // A read through its handle: a compound assignment's current value, or the steps before a key that ran a call.
  preparedReference: (walk, expression, frame) => {
    const slot = walk.frameSlots.get(`temporary:${expression.temporaryId}`);
    if (slot === undefined)
      throw new Error(
        `regionSlots lists no temporary ${expression.temporaryId} for instruction ${walk.instruction}.`,
      );
    const read = walk.traced
      ? tracedReference(
          { of: "expression", kind: "preparedReference", variant: "read" },
          expression.temporaryId,
          walk.P(),
          slot,
        )
      : slot;
    walk.statements.push(
      `${walk.target} = ${entryCode(walk.pool, "referenceValue", testedMark(frame), walk.P(), read)};`,
    );
    walk.leavesWhereNothing(walk.target);
    walk.finish(null);
  },
  storageLoad,
  tagQuery,
  typeTest: (walk, expression, _frame, stage) => {
    const { type, negated } = expression;
    if (stage === 0) walk.child(expression.value);
    else {
      const call = entryCode(walk.pool, "typeTest", { type, negated }, walk.P(), walk.written);
      walk.statements.push(`${walk.target} = ${call};`);
      walk.finish(null);
    }
  },
  // A step that finds nothing leaves the path's block with the `null` written before it.
  testedPath: (walk, expression, frame, stage) => {
    if (stage === 0) {
      const label = walk.openTest();
      walk.statements.push(`${walk.target} = null;`, `${label}: {`);
      frame.held = 1;
      walk.child(expression.value);
    } else {
      walk.statements.push(`${walk.target} = ${walk.written};`, "}");
      walk.finish(null);
    }
  },
};

/** The mark of a read whose expression stands on a tested path. */
function testedMark(frame: Frame): TestedRead {
  return frame.tested === undefined ? {} : TESTED;
}

function template(
  walk: ExpressionWalk,
  expression: Extract<ExpressionPlan, { readonly kind: "template" }>,
  frame: Frame,
  stage: number,
): void {
  const { parts } = expression;
  const { target } = walk;
  if (stage > 0) {
    // The part just written is converted and appended, then the text up to the next part.
    const part = parts[frame.next]!;
    let following = "";
    frame.next += 1;
    while (frame.next < parts.length && parts[frame.next]!.kind === "text")
      following += textOf(parts[frame.next++]!);
    // EVIDENCE: `frame.next` stood on an expression part when it was written (the code below).
    const value = (part as Extract<typeof part, { kind: "expression" }>).expression;
    // A part is named by `planLabel`.
    const call = entryCode(
      walk.pool,
      "textPart",
      { part: walk.operand(value, walk.labels.name(value)), next: following, template: walk.P() },
      walk.P(value.span),
      target,
      walk.written,
    );
    walk.statements.push(`${target} = ${call};`);
  } else {
    let lead = "";
    while (frame.next < parts.length && parts[frame.next]!.kind === "text")
      lead += textOf(parts[frame.next++]!);
    if (frame.next === parts.length) {
      walk.finish(literalCode(lead));
      return;
    }
    walk.statements.push(`${target} = ${literalCode(lead)};`);
    frame.held = 1;
  }
  const part = parts[frame.next];
  if (part === undefined) walk.finish(null);
  else if (part.kind === "expression") {
    if (walk.traced) walk.placeholder(part.expression);
    else walk.child(part.expression);
  }
}

function collection(
  walk: ExpressionWalk,
  expression: Extract<ExpressionPlan, { readonly kind: "list" | "set" | "object" }>,
  frame: Frame,
  stage: number,
): void {
  const { target } = walk;
  // Read once per expression, not once per element: a list may be as wide as the source.
  frame.elements ??=
    expression.kind === "object"
      ? expression.properties.map((property) => property.value)
      : expression.elements;
  const elements = frame.elements;
  const call = (items: string): string =>
    expression.kind === "object"
      ? entryCode(
          walk.pool,
          "object",
          { names: expression.properties.map((property) => property.name) },
          walk.P(),
          items,
        )
      : expression.kind === "list"
        ? entryCode(walk.pool, "list", null, walk.P(), items)
        : entryCode(walk.pool, "set", null, walk.P(), items);
  if (stage === 0) {
    const literals = elements.flatMap((element) =>
      element.kind === "literal" && isTaken(element) ? [literalCode(element.value)] : [],
    );
    if (literals.length === elements.length) {
      walk.statements.push(`${target} = ${call(`[${literals.join(", ")}]`)};`);
      walk.finish(null);
      return;
    }
    walk.statements.push(`${target} = [];`);
    frame.held = 1;
  } else
    walk.statements.push(...adopted(target, elements[frame.next - 1]!, walk.written, walk.inSlot));
  if (frame.next < elements.length) walk.child(elements[frame.next++]!);
  else {
    walk.statements.push(`${target} = ${call(target)};`);
    walk.finish(null);
  }
}

function dict(
  walk: ExpressionWalk,
  expression: Extract<ExpressionPlan, { readonly kind: "dict" }>,
  frame: Frame,
  stage: number,
): void {
  const { entries } = expression;
  const { target } = walk;
  // Stages: 0 starts the entries; then, for each entry, an odd stage takes its key and an even one its value.
  if (stage === 0) {
    walk.statements.push(`${target} = [];`);
    frame.held = 1;
  } else if (stage % 2 === 1) {
    const key = entries[frame.next]!.key;
    const checked = walk.slot(frame.at + 1);
    walk.statements.push(
      `${checked} = ${entryCode(walk.pool, "dictKey", { key: walk.operand(key, walk.labels.name(key)) }, walk.P(key.span), walk.written)};`,
      `${target}.push(${checked});`,
    );
    walk.child(entries[frame.next]!.value);
    return;
  } else
    walk.statements.push(
      ...adopted(target, entries[frame.next++]!.value, walk.written, walk.inSlot),
    );
  if (frame.next < entries.length) walk.child(entries[frame.next]!.key);
  else {
    walk.statements.push(`${target} = ${entryCode(walk.pool, "dict", null, walk.P(), target)};`);
    walk.finish(null);
  }
}

function index(
  walk: ExpressionWalk,
  expression: Extract<ExpressionPlan, { readonly kind: "index" }>,
  frame: Frame,
  stage: number,
): void {
  if (frame.path !== undefined || (stage === 0 && readAsPath(expression))) {
    // A read follows a path's order (V30 §5): its keys, each step resolved after its own, then the value it leads to.
    if (frame.path === undefined) {
      frame.path = referencePath(
        walk.pathContext(),
        expression,
        false,
        (detail) => new GenerationRefused(`expression:index${detail}`, walk.instruction),
        (variant) => ({ of: "expression", kind: "index", variant }),
        pathExit(walk, frame),
      );
      frame.handle = walk.slot(frame.at);
      frame.held = 1;
    }
    if (!selectReceiver(walk, frame, expression)) return;
    walk.statements.push(`${releaseCode(frame.handle!)};`, `${walk.target} = ${walk.written};`);
    walk.finish(null);
    return;
  }
  // The receiver is named by `planLabel`, or by its handle where it was read through one; a list's index as a list
  // index is written, a dict's key by `planLabel`, its `name`.
  const handle = readHandle(walk, expression.object);
  const constant = () => ({
    ...testedMark(frame),
    object:
      handle === undefined
        ? walk.operand(expression.object, walk.labels.name(expression.object))
        : ("reference" as const),
    index: walk.operand(expression.index, walk.labels.writtenIndex(expression.index)),
  });
  if (stage === 0) {
    // Before a key that may change a value, a root the expression calculates is copied where it is written, as a method
    // receiver's is; the steps after it are read as on any receiver (the README's holder rule).
    if (mayChangeValue(expression.index)) {
      const root = calculatedRoot(expression.object);
      if (root !== null) walk.capture(root);
    }
    walk.child(expression.object);
  } else if (stage === 1) {
    // A place kept before the key, which checks nothing: `rt.index` checks the receiver after it.
    frame.operand = walk.hold();
    walk.statements.push(
      handle === undefined
        ? `${entryCode(walk.pool, "receiver", constant(), walk.P(), frame.operand)};`
        : `${entryCode(walk.pool, "receiver", constant(), walk.P(), frame.operand, handle)};`,
    );
    walk.child(expression.index);
  } else {
    walk.statements.push(
      handle === undefined
        ? `${walk.target} = ${entryCode(walk.pool, "index", constant(), walk.P(), frame.operand!, walk.written)};`
        : `${walk.target} = ${entryCode(walk.pool, "index", constant(), walk.P(), frame.operand!, walk.written, handle)};`,
    );
    walk.leavesWhereNothing(walk.target);
    walk.finish(null);
  }
}

/**
 * Whether an index read is read as a path: on a step (a property, an index, or a prepared reference) where a key may
 * change a value after a step (`keyChangeAfterStep`), or where its key on a prepared reference is more than a value
 * already evaluated, so the reference is walked again once the key is complete (`referencePath`).
 */
function readAsPath(expression: Extract<ExpressionPlan, { readonly kind: "index" }>): boolean {
  const object = expression.object;
  if (preparedReference(object) !== null) return !settled(expression.index);
  return pathStep(object) !== null && keyChangeAfterStep(expression);
}

function unit(
  walk: ExpressionWalk,
  expression: Extract<ExpressionPlan, { readonly kind: "unit" | "angleUnit" }>,
  _frame: Frame,
  stage: number,
): void {
  if (stage === 0) walk.child(expression.operand);
  else {
    const amount = walk.operand(expression.operand);
    const call =
      expression.kind === "unit"
        ? entryCode(
            walk.pool,
            "unit",
            expression.calendar
              ? { calendar: true, unit: expression.unit, amount }
              : { calendar: false, unit: expression.unit, amount },
            walk.P(),
            walk.written,
          )
        : entryCode(walk.pool, "angle", { unit: expression.unit, amount }, walk.P(), walk.written);
    walk.statements.push(`${walk.target} = ${call};`);
    walk.finish(null);
  }
}

function range(
  walk: ExpressionWalk,
  expression: Extract<ExpressionPlan, { readonly kind: "range" }>,
  frame: Frame,
  stage: number,
): void {
  const constant = () => ({
    inclusive: expression.inclusive,
    start: walk.operand(expression.start),
    end: walk.operand(expression.end),
  });
  if (stage === 0) walk.child(expression.start);
  else if (stage === 1) {
    // The start is checked before the end is evaluated.
    walk.statements.push(
      `${walk.target} = ${entryCode(walk.pool, "rangeStart", constant(), walk.P(expression.start.span), walk.written)};`,
    );
    frame.held = 1;
    walk.child(expression.end);
  } else {
    walk.statements.push(
      `${walk.target} = ${entryCode(walk.pool, "range", constant(), walk.P(), walk.target, walk.written)};`,
    );
    walk.finish(null);
  }
}

/**
 * The read of `name`: a top-level variable of the region's file is a field of its activation record `a`, by name, and a
 * global is the session's. `speaker`, a name no declaration takes, is read as a name only in a say's text or a
 * speaker's start value, where the say or the declaration sets the contextual speaker it reads.
 */
function nameRead(walk: ExpressionWalk, name: string): string {
  const method = walk.receiverOf;
  walk.receiverOf = null;
  const read = untracedNameRead(walk, name);
  if (!walk.traced || name === "speaker") return read;
  const target = walk.reads.get(name)!;
  const mayReadBeforeLet =
    target.kind !== "global" && target.variable.kind === "root" && walk.inFunction;
  const variant =
    method === null
      ? mayReadBeforeLet
        ? "before-let"
        : "read"
      : mayReadBeforeLet
        ? "before-let receiver"
        : "receiver";
  const site = { of: "expression", kind: "identifier", variant } as const;
  const traced = (owner: OwnerCode, value: string) =>
    method === null
      ? tracedRead(site, walk.pool, walk.P(), name, owner, value)
      : tracedReceiverRead(site, walk.pool, method, walk.P(), name, owner, value);
  if (mayReadBeforeLet) {
    const key = JSON.stringify(name);
    const unset = entryCode(walk.pool, "unset", { name }, walk.P());
    return `(a.bindings.has(${key}) ? ${traced({ owner: "root" }, `a.bindings.get(${key})`)} : ${unset})`;
  }
  return traced(readOwner(walk, name)!, read);
}

/** Whose variable a read of `name` names, as the trace's hooks take it; `null` for `speaker`. */
function readOwner(walk: ExpressionWalk, name: string): OwnerCode | null {
  if (name === "speaker") return null;
  const target = walk.reads.get(name)!;
  if (target.kind === "global") return { owner: "global" };
  if (target.variable.kind === "root") return { owner: "root" };
  const record = walk.frameSlots.get(`record:${target.variable.id}`);
  if (record !== undefined) return { owner: "record", record };
  return slotOwner(target.variable);
}

function untracedNameRead(walk: ExpressionWalk, name: string): string {
  if (name === "speaker") return entryCode(walk.pool, "contextualSpeaker", null, walk.P());
  const target = walk.reads.get(name);
  if (target === undefined)
    throw new Error(`planNames lists no read of '${name}' at instruction ${walk.instruction}.`);
  if (target.kind === "global") return entryCode(walk.pool, "global", { name }, walk.P());
  if (target.variable.kind === "root") {
    const key = JSON.stringify(name);
    // A function can run before the `let`: until it ran, the read is `TSR070`, never a global of the name (V30 §29).
    if (!walk.inFunction) return `a.bindings.get(${key})`;
    const unset = entryCode(walk.pool, "unset", { name }, walk.P());
    return `(a.bindings.has(${key}) ? a.bindings.get(${key}) : ${unset})`;
  }
  // A variable a block shares is its record's field.
  const record = walk.frameSlots.get(`record:${target.variable.id}`);
  if (record !== undefined) return `${record}.bindings.get(${JSON.stringify(name)})`;
  const slot = walk.frameSlots.get(`variable:${target.variable.id}`);
  const { kind } = target.variable;
  if (
    (kind !== "local" && kind !== "loop" && kind !== "parameter" && kind !== "self") ||
    slot === undefined
  )
    throw new GenerationRefused(`expression:identifier:${target.variable.kind}`, walk.instruction);
  return slot;
}

/**
 * `and`, `or` and `otherwise`: the left operand, then the right unless the
 * left decides; for `and` and `or` each is checked true or false (`TSR026`) unless itself an `and` or
 * `or`. The value is the deciding operand. A chain's block (`sharesBlock`) is left when decided. An
 * `otherwise`'s fallback check (`TSR058`) runs after the fallback, on its way only.
 */
function logical(
  walk: ExpressionWalk,
  expression: BinaryExpressionPlan,
  frame: Frame,
  stage: number,
): void {
  const { operator } = expression;
  const { target } = walk;
  if (stage === 0) {
    if (frame.block === undefined) {
      frame.block = walk.openBlock();
      frame.opens = true;
      walk.statements.push(`${frame.block}: {`);
    }
    walk.child(expression.left, sharesBlock(expression, "left") ? frame.block : undefined);
    return;
  }
  if (walk.written !== target) walk.statements.push(`${target} = ${walk.written};`);
  const operand = stage === 1 ? expression.left : expression.right;
  if ((operator === "and" || operator === "or") && !isLogical(operand))
    walk.statements.push(
      booleanCheck(
        walk.pool,
        operator,
        walk.labels.condition(operand),
        walk.P(operand.span),
        target,
      ),
    );
  if (stage === 1) {
    // As the binary step: a left operand read through a prepared reference is copied before a right one that may
    // change it, whether or not the right one runs.
    if (
      preparedReference(expression.left) !== null &&
      walk.inSlot &&
      !owned(expression.left, false) &&
      mayChangeValue(expression.right)
    )
      walk.statements.push(`${target} = ${copyCode(target)};`);
    const decided =
      operator === "and" ? `!${target}` : operator === "or" ? target : `${target} !== null`;
    walk.leave(decided);
    walk.child(expression.right, sharesBlock(expression, "right") ? frame.block : undefined);
    return;
  }
  if (expression.fallbackCheck !== undefined)
    walk.statements.push(
      `${entryCode(walk.pool, "fallbackCheck", expression.fallbackCheck, walk.P(expression.right.span), target)};`,
    );
  if (frame.opens === true) {
    walk.statements.push("}");
    walk.closeBlock();
  }
  walk.finish(null);
}

/** The slot of the handle a read's `object` is read through, where it is a prepared reference, else `undefined`. */
function readHandle(walk: ExpressionWalk, object: ExpressionPlan): string | undefined {
  const prepared = preparedReference(object);
  return prepared === null ? undefined : walk.frameSlots.get(`temporary:${prepared.temporaryId}`);
}

/** Whether `expression` is an `and` or an `or`, whose value is true or false. */
function isLogical(expression: ExpressionPlan): boolean {
  return (
    expression.kind === "binary" && (expression.operator === "and" || expression.operator === "or")
  );
}

/**
 * Whether the value of `expression`, written as `code`, is one nothing else holds, which a store or a collection takes
 * without a copy: a literal written inline, a list, object, set or dict built here (ADR 0014), a fixed value as a whole
 * (a part of one is a property or index read), a tag query's value, a type test's answer, or a load's value, which its
 * entries give as a copy of their own.
 */
export function owned(expression: ExpressionPlan, literal: boolean): boolean {
  return (
    literal ||
    expression.kind === "list" ||
    expression.kind === "object" ||
    expression.kind === "set" ||
    expression.kind === "dict" ||
    expression.kind === "fixed" ||
    expression.kind === "storageLoad" ||
    expression.kind === "tagQuery" ||
    expression.kind === "typeTest"
  );
}

/** Each walked step's calculated root, or `null`: the index step asks once per key of a chain. */
const calculatedRoots = new WeakMap<ExpressionPlan, ExpressionPlan | null>();

/**
 * The root of a method's receiver path, under its property and index steps, that is copied when it is evaluated,
 * before the path's keys and the call's arguments: one that is no variable and no prepared reference. `null` for
 * those, and for an `owned` root, which nothing else holds.
 */
function calculatedRoot(receiver: ExpressionPlan): ExpressionPlan | null {
  const passed: ExpressionPlan[] = [];
  let root = receiver;
  let found = calculatedRoots.get(root);
  for (let step = pathStep(root); found === undefined && step !== null; step = pathStep(root)) {
    passed.push(step);
    root = step.object;
    found = calculatedRoots.get(root);
  }
  if (found === undefined) found = heldRoot(root) !== null || owned(root, false) ? null : root;
  for (const node of passed) calculatedRoots.set(node, found);
  return found;
}

/** The statements that add `value`, the value of `element`, to the parts array in `target`: a copy unless `owned`. */
function adopted(
  target: string,
  element: ExpressionPlan,
  value: string,
  inSlot: boolean,
): string[] {
  return owned(element, !inSlot)
    ? [`${target}.push(${value});`]
    : [`${value} = ${copyCode(value)};`, `${target}.push(${value});`];
}

function textOf(part: TemplatePartPlan): string {
  return part.kind === "text" ? part.value : "";
}

/**
 * A literal as JavaScript source: its JSON text, as the plan's JSON text has it, so the module depends on that text
 * alone. No compilation writes a literal `-0` (source writes it as `-` applied to `0`); one would be `0` there.
 */
function literalCode(value: string | number | boolean | null): string {
  return JSON.stringify(value);
}

/** Whether the check of a literal takes it. Both are known here, so then the run has nothing left to look at. */
function isTaken({ value, cellCheck }: Extract<ExpressionPlan, { kind: "literal" }>): boolean {
  // DEPTH: one: a union holds no union.
  const takes = (type: TypePlan): boolean => {
    switch (type.kind) {
      case "union":
        return type.members.some(takes);
      case "null":
        return value === null;
      case "integer":
        return Number.isInteger(value);
      case "number":
      case "string":
      case "boolean":
        return typeof value === type.kind;
      default:
        return false;
    }
  };
  return cellCheck === undefined || takes(cellCheck.type);
}

/**
 * Whether the built-in `name` is one `rt.builtin` calls (`builtinValue`, `src/runtime/entries/calls.ts`): the
 * conversions, `hashText`, the random, numeric and list functions, `script`, the clock functions and `escapeMarkup`.
 */
function isLibraryBuiltin(name: string): boolean {
  return (
    isConversion(name) ||
    name === "hashText" ||
    isRandomFunction(name) ||
    isNumericFunction(name) ||
    isListFunction(name) ||
    name === "script" ||
    isClockFunction(name) ||
    name === "escapeMarkup"
  );
}

/**
 * A call of a built-in, a host function or a method: a method's receiver, read before the arguments unless the method
 * branch reads it after them; the arguments, the `default:` left out; then the call. An argument goes through `rt.copy`
 * exactly when a later one may change a value in place and it is not a literal; the others are passed as the entries
 * read copies. A `default:` is evaluated only when owed, in a block counted toward `STRUCTURE_DEPTH`.
 */
function callStep(
  walk: ExpressionWalk,
  expression: CallExpressionPlan,
  frame: Frame,
  stage: number,
): void {
  const { target } = walk;
  const { fn, method } = callTarget(expression.callee);
  const callee = method ?? fn;
  if (callee === null) throw new GenerationRefused("expression:call:callee", walk.instruction);
  const { name } = callee;
  const lazy = lazyDefaultArgumentIndex(expression);
  // The stage that starts the arguments: a method's receiver is written before them.
  const start = method === null ? 0 : 1;
  if (stage === 0) {
    if (method === null) {
      if (!isLibraryBuiltin(name) && CORE_RUNTIME_BUILTINS.some((core) => core === name))
        throw new GenerationRefused(`expression:call:${name}`, walk.instruction);
    }
    const values = expression.arguments.flatMap((argument, index) =>
      index === lazy ? [] : [argument.value],
    );
    frame.elements = values;
    // The copy rule, from the last argument back: one pass over the arguments, each asked once.
    const copies = Array.from({ length: values.length }, () => false);
    let later = false;
    for (let index = values.length - 1; index >= 0; index -= 1) {
      copies[index] = later && values[index]!.kind !== "literal";
      if (!later && mayChangeValue(values[index]!)) later = true;
    }
    frame.copies = copies;
    if (method !== null) {
      const receiver = method.object;
      const root = calculatedRoot(receiver);
      // V30 §5. Selection: a changing method's receiver that is no variable alone, or a path an argument may change or
      // whose key after a step may (`keyChangeAfterStep`; the steps before that key walked again), as a store's target.
      // Value: read after the arguments where one may change a value, or, for a receiver the plan prepared, after the
      // arguments that are more than values already evaluated; else before them.
      const path = pathStep(receiver) !== null;
      const changes = values.some((value) => mayChangeValue(value));
      frame.late =
        (path && changes) || (preparedReference(receiver) !== null && !values.every(settled));
      const selected =
        (CHANGING_METHODS.has(name) && heldRoot(receiver) === null) ||
        (path && (changes || keyChangeAfterStep(receiver)));
      if (!selected && !frame.late) {
        if (root !== null) walk.capture(root);
        // A variable receiver hands its receipt where it is read.
        if (walk.traced && receiver.kind === "identifier" && receiver.name !== "speaker")
          walk.receiverOf = walk.P();
        walk.child(method.object);
        return;
      }
      if (selected) {
        // Selected in the expression slot the call's value then takes.
        frame.path = referencePath(
          walk.pathContext(),
          receiver,
          false,
          (detail) => new GenerationRefused(`expression:call:receiver${detail}`, walk.instruction),
          (variant) => ({ of: "expression", kind: "call", variant }),
        );
        frame.handle = walk.slot(frame.at);
        frame.held = 1;
        if (!selectReceiver(walk, frame, method.object, !frame.late)) return;
      }
    }
  }
  const values = frame.elements!;
  if (frame.operand === "default") {
    // The default's value, written last: checked, and the call's value.
    const fallback = expression.arguments[lazy]!.value;
    walk.statements.push(
      `${target}[0] = ${entryCode(walk.pool, "acceptDefault", defaultConstant(expression, walk.P()), walk.P(fallback.span), `${target}[0]`, walk.written)};`,
      "}",
      `${target} = ${target}[0];`,
    );
    walk.closeBlock();
    walk.finish(null);
    return;
  }
  let opening = stage === start;
  if (frame.path !== undefined || frame.late === true) {
    opening = stage === 0;
    if (frame.path !== undefined && frame.operand === "child") {
      if (!selectReceiver(walk, frame, method!.object, frame.late !== true)) return;
      opening = true;
    }
  }
  if (opening) {
    // The receiver, held while the arguments are written unless it is read after them; the arguments' array, held too.
    if (method !== null && frame.late !== true) frame.operand = walk.hold();
    frame.held += 1;
    const args = walk.slot(frame.at + frame.held - 1);
    if (values.every((value) => value.kind === "literal")) {
      const literals = values.map((value) =>
        value.kind === "literal" ? literalCode(value.value) : "",
      );
      walk.statements.push(`${args} = [${literals.join(", ")}];`);
      frame.next = values.length;
    } else walk.statements.push(`${args} = [];`);
  } else {
    const written = walk.written;
    const args = walk.slot(frame.at + frame.held - 1);
    walk.statements.push(
      frame.copies![frame.next - 1] === true && walk.inSlot
        ? `${args}.push(${copyCode(written)});`
        : `${args}.push(${written});`,
    );
  }
  if (frame.next < values.length) {
    walk.child(values[frame.next++]!);
    return;
  }
  const args = walk.slot(frame.at + frame.held - 1);
  const names = expression.arguments.flatMap((argument, index) =>
    index === lazy ? [] : [argument.kind === "named" ? argument.name : null],
  );
  if (method === null && !isLibraryBuiltin(name)) {
    const constant = { name, names, callee: walk.P(callee.span) };
    walk.statements.push(`${target} = ${entryCode(walk.pool, "host", constant, walk.P(), args)};`);
    walk.finish(null);
    return;
  }
  const labels = values.map((value) => walk.labels.name(value));
  const defaulted = lazy === -1 && !walk.probesAtRoot ? {} : { defaulted: true as const };
  if (method === null) {
    const constant = {
      name,
      names,
      labels,
      ...defaulted,
      ...(expression.expected === undefined ? {} : { expected: expression.expected }),
    };
    walk.statements.push(
      `${target} = ${entryCode(walk.pool, "builtin", constant, walk.P(), args)};`,
    );
  } else {
    // The first positional argument is an index of `get` and `removeAt`, or the value `add` and `addAll` add; a `get`'s
    // check is its default's.
    const first = expression.arguments.find(
      (argument, index) => argument.kind === "positional" && index !== lazy,
    )?.value;
    const prepared = preparedReference(method.object);
    const handle = readHandle(walk, method.object);
    if (frame.late === true) {
      const read = walk.slot(frame.at + frame.held);
      const from =
        frame.handle ??
        (walk.traced && prepared !== null
          ? tracedReference(
              { of: "expression", kind: "call", variant: "late receiver" },
              prepared.temporaryId,
              walk.P(prepared.span),
              handle!,
            )
          : handle!);
      const place = walk.P(method.object.span);
      walk.statements.push(`${read} = ${entryCode(walk.pool, "referenceValue", {}, place, from)};`);
      frame.operand = read;
    }
    const constant = {
      name,
      names,
      labels,
      ...defaulted,
      index: first === undefined ? null : walk.operand(first, walk.labels.writtenIndex(first)),
      indexCheck: expression.indexCheck === true,
      receiver:
        handle === undefined ? { label: walk.labels.name(method.object) } : ("reference" as const),
      ...(expression.typeCheck === undefined || name === "get"
        ? {}
        : { typeCheck: expression.typeCheck }),
      ...(expression.constantWrite === undefined
        ? {}
        : { constantWrite: expression.constantWrite }),
    };
    // (a guarded change is given its path too, which says whether it reached a speaker)
    const passed = expression.constantWrite === undefined ? handle : (handle ?? frame.handle);
    const call =
      passed === undefined
        ? entryCode(walk.pool, "method", constant, walk.P(), frame.operand!, args)
        : entryCode(walk.pool, "method", constant, walk.P(), frame.operand!, args, passed);
    // The receipt of a receiver no variable read handed: a prepared handle's, or a value's (#3027).
    if (walk.traced) {
      const from = frame.handle ?? handle;
      if (from !== undefined)
        walk.statements.push(
          referenceReceipt(
            { of: "expression", kind: "call", variant: "method on a reference" },
            walk.P(),
            from,
          ),
        );
      else if (method.object.kind !== "identifier" || method.object.name === "speaker")
        walk.statements.push(
          valueReceipt(
            { of: "expression", kind: "call", variant: "method on a value" },
            walk.P(),
            frame.operand!,
          ),
        );
    }
    if (frame.handle === undefined) walk.statements.push(`${target} = ${call};`);
    else {
      const result = walk.slot(frame.at + frame.held);
      walk.statements.push(
        `${result} = ${call};`,
        `${releaseCode(frame.handle)};`,
        `${target} = ${result};`,
      );
    }
  }
  if (lazy === -1) {
    walk.finish(null);
    return;
  }
  // `[value, owed]`: unless owed, the block is left by the exit `checkSlotWrites` reads; else the default, evaluated in
  // the block into the next slot, checked into the pair's value. The value is the call's after the block.
  const block = walk.openBlock();
  walk.statements.push(`${block}: {`, `if (!${target}[1]) break ${block};`);
  frame.operand = "default";
  frame.held = 1;
  walk.child(expression.arguments[lazy]!.value);
}

const CHANGING_METHODS: ReadonlySet<string> = new Set(receiverChangingMethodNames());

/**
 * How `rt.acceptDefault` checks the `default:` of `call`, at `place`: its operation, its checks, and `fromJson`'s
 * repair, which warns at the call's place.
 */
function defaultConstant(call: CallExpressionPlan, place: number) {
  return {
    operation: lazyDefaultCallOperation(call)!,
    // (a call with a lazy `default:`, a `get` or a built-in, is never an add: no `AddCheckPlan` is its check)
    ...(call.typeCheck === undefined || "first" in call.typeCheck
      ? {}
      : { typeCheck: call.typeCheck }),
    ...(call.fallbackCheck === undefined ? {} : { fallbackCheck: call.fallbackCheck }),
    ...(call.expected === undefined ? {} : { repair: call.expected, call: place }),
  };
}

/**
 * A `load`, in this order: its key, then `rt.storageLoad` at the load's place, whose value is the load's. With an
 * expression default it gives `[value, owed]` into the slot after the held key; only when owed is the default
 * evaluated, in a block of its own counted toward `STRUCTURE_DEPTH`, then checked and repaired by `rt.storageDefault`
 * at its place into the pair's value.
 */
function storageLoad(
  walk: ExpressionWalk,
  expression: StorageLoadExpressionPlan,
  frame: Frame,
  stage: number,
): void {
  if (stage === 0) {
    walk.child(expression.key);
    return;
  }
  const { target } = walk;
  const fallback = loadDefaultBlock(expression);
  const constant = {
    key: walk.P(expression.key.span),
    type: expression.type,
    ...(expression.repair === true ? { repair: true as const } : {}),
    ...(fallback === null && !walk.probesAtRoot ? {} : { defaulted: true as const }),
  };
  if (fallback === null) {
    walk.statements.push(
      `${target} = ${entryCode(walk.pool, "storageLoad", constant, walk.P(), walk.written)};`,
    );
    walk.finish(null);
    return;
  }
  if (stage === 1) {
    frame.operand = walk.hold();
    const pair = walk.slot(frame.at + frame.held);
    frame.held += 1;
    const block = walk.openBlock();
    walk.statements.push(
      `${pair} = ${entryCode(walk.pool, "storageLoad", constant, walk.P(), frame.operand)};`,
      `${block}: {`,
      `if (!${pair}[1]) break ${block};`,
    );
    walk.child(fallback);
    return;
  }
  const value = `${walk.slot(frame.at + frame.held - 1)}[0]`;
  walk.statements.push(
    `${value} = ${entryCode(walk.pool, "storageDefault", { ...constant, load: walk.P() }, walk.P(fallback.span), frame.operand, value, walk.written)};`,
    "}",
    `${target} = ${value};`,
  );
  walk.closeBlock();
  walk.finish(null);
}

/**
 * A tag query, in this order: its operands, evaluated in written order into one array in the query's slot and
 * each copied under the holder rule; then `rt.tagQuery` at the query's place, its constant the plan's
 * query with each operand's place.
 */
function tagQuery(
  walk: ExpressionWalk,
  expression: TagQueryExpressionPlan,
  frame: Frame,
  stage: number,
): void {
  const { target } = walk;
  const { operands } = expression;
  if (stage === 0) {
    if (operands.every((operand) => operand.kind === "literal")) {
      const literals = operands.map((operand) =>
        operand.kind === "literal" ? literalCode(operand.value) : "",
      );
      walk.statements.push(`${target} = [${literals.join(", ")}];`);
      frame.next = operands.length;
    } else {
      walk.statements.push(`${target} = [];`);
      frame.held = 1;
      // The holder rule, from the last operand back: the first one's effect informs no copy, and none is asked after
      // the first that may change a value.
      const copies = Array.from({ length: operands.length }, () => false);
      let later = false;
      for (let index = operands.length - 1; index >= 0; index -= 1) {
        copies[index] = later && !owned(operands[index]!, false);
        if (index > 0 && !later && mayChangeValue(operands[index]!)) later = true;
      }
      frame.copies = copies;
    }
  } else {
    if (frame.copies![frame.next - 1] === true && walk.inSlot)
      walk.statements.push(`${walk.written} = ${copyCode(walk.written)};`);
    walk.statements.push(`${target}.push(${walk.written});`);
  }
  if (frame.next < operands.length) {
    walk.child(operands[frame.next++]!);
    return;
  }
  const constant = {
    catalog: expression.catalog,
    from: expression.from,
    select: expression.select,
    steps: expression.steps,
    operands: operands.map((operand) => walk.P(operand.span)),
  };
  walk.statements.push(
    `${target} = ${entryCode(walk.pool, "tagQuery", constant, walk.P(), target)};`,
  );
  walk.finish(null);
}
