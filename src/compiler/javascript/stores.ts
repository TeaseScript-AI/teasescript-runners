import {
  type OwnerCode,
  referenceWrite,
  slotOwner,
  tracedReference,
  tracedWrite,
} from "./trace-hooks.js";
import { loweredLogicalOperator } from "../../operand-labels.js";
import { mayChangeHeld, mayChangeValue } from "../../plan/effect-facts.js";
import { expressionPlanChildren, preparedReference } from "../../plan/expression-children.js";
import { instructionExpressions, storeTarget } from "../../plan/instruction-expressions.js";
import { callsFunction, hasRole } from "../../plan/instruction-roles.js";
import type { ExpressionPlan, Instruction, InstructionPlan } from "../../plan/model.js";
import { booleanCheck, copyCode, entryCode, releaseCode } from "./entries.js";
import { owned } from "./expression-steps.js";
import { leaveCode, slotName, type TestExit } from "./expressions.js";
import { indexFacts, referencePath, type PathContext } from "./reference-paths.js";
import { GenerationRefused } from "./refusal.js";
import type { Generation } from "./generate.js";
import {
  expressionContext,
  fileExpression,
  handedSlot,
  instructionSite,
  resultWrite,
  temporarySlot,
  typeCheckCode,
  variableAccess,
} from "./instruction-parts.js";
import { writeCode } from "./visits.js";

/**
 * A prepared reference: the parts of its path in their order (`referencePath`), whose last call ends it. On a tested
 * path (`answer`) they stand in a block, left where nothing is there with no reference and the test's answer.
 */
export function referenceCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "prepareReference" }>,
  index: number,
  depth: number,
): string[] {
  const { destinationTemporary, answer } = instruction;
  const { keepsRoot, currentValue } = generation.handles.get(destinationTemporary)!;
  // A `+=` reads its current value before its right side runs (V30 §5): where that side may change it, a copy is kept.
  const keep = currentValue && changesBeforeJoin(generation, index, destinationTemporary);
  const handle = temporarySlot(generation, destinationTemporary, index);
  const test =
    answer === undefined
      ? null
      : {
          answer: temporarySlot(generation, answer.temporaryId, index),
          nothing: answer.nothing,
          label: expressionContext(generation, index, depth).label(),
        };
  let rooted = false;
  /** The way out of a tested path from here, where its handle holds a reference or not yet. */
  const exit = (): TestExit | undefined =>
    test === null
      ? undefined
      : {
          label: test.label,
          ending: rooted ? [`${releaseCode(handle)};`, `${handle} = undefined;`] : [],
        };
  const path = referencePath(
    pathContext(generation, index),
    instruction.expression,
    keepsRoot,
    (detail) => new GenerationRefused(`instruction:prepareReference${detail}`, index),
    (variant) => ({ of: "instruction", kind: "prepareReference", variant }),
    test === null
      ? undefined
      : {
          leave: (nothing) => leaveCode(nothing, exit()!),
          rooted: () => {
            rooted = true;
          },
        },
  );
  const lines: string[] = [];
  let operand = "";
  for (const part of path) {
    if (part.kind === "code") {
      lines.push(...part.statements(handle, operand));
      operand = "";
      continue;
    }
    const code = fileExpression(generation, part.expression, index, depth, 0, false, false, exit());
    for (const statement of code.statements) lines.push(statement);
    operand = code.value;
  }
  if (keep) {
    // Read here, at the reference's preparation and before the right side, failing there (V30 §5); the handle becomes
    // a detached one on its copy, which the join reads later and a stop saves as any detached handle. The swap passes
    // through expression slot 0, declaring no binding (README, "Native bindings"): each key above is consumed there.
    const place = generation.table.place(index, instruction.expression.span);
    const read = entryCode(generation.pool, "referenceValue", {}, place, handle);
    const copy = { keepsRoot: false, last: true };
    const kept = slotName(0);
    generation.expressionSlots = Math.max(generation.expressionSlots, 1);
    lines.push(`${kept} = ${entryCode(generation.pool, "prepareValue", copy, place, read)};`);
    lines.push(`${releaseCode(handle)};`);
    lines.push(`${handle} = ${kept};`);
  }
  // The temporary's record, of the value the path reached; a variable's or a temporary's alone
  // takes that read's record.
  if (generation.marks !== null) {
    const { kind } = instruction.expression;
    const copy = kind === "temporary" || kind === "identifier";
    lines.push(
      referenceWrite(
        instructionSite(generation, index, "record"),
        destinationTemporary,
        generation.table.place(index),
        handle,
        copy,
      ),
    );
  }
  if (test === null) return ["{", ...lines.map((line) => `  ${line}`), "}"];
  return [
    `${test.answer} = ${test.nothing};`,
    `${test.label}: {`,
    ...lines.map((line) => `  ${line}`),
    `  ${test.answer} = ${!test.nothing};`,
    "}",
    ...resultWrite(generation, answer?.temporaryId, index, "answer"),
  ];
}

/** What a path read at instruction `index` reads from the generation (`referencePath`). */
function pathContext(generation: Generation, index: number): PathContext {
  return {
    plan: generation.plan,
    reads: generation.names.readsAt(index),
    frameSlots: generation.frameSlots,
    variableSlots: generation.variableSlots,
    labels: generation.labels,
    pool: generation.pool,
    traced: generation.marks !== null,
    place: (span) => generation.table.place(index, span),
    earlier: (id) => ({ slot: temporarySlot(generation, id, index) }),
  };
}

/**
 * A store's target, checked (`validateAssignmentTarget`) or stored into (`assign`) through its handle: the value, its
 * checks at the value's place (`valueChecks`), then the store, which copies it.
 */
export function targetCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "validateAssignmentTarget" | "assign" }>,
  index: number,
  depth: number,
): string[] {
  const { property, element } = storeTarget(instruction.target);
  const target = property ?? element;
  const id = target === null ? null : (preparedReference(target.object)?.temporaryId ?? null);
  const handleOf = id === null ? undefined : generation.handles.get(id);
  if (
    target === null ||
    id === null ||
    handleOf === undefined ||
    (handleOf.speaker && element !== null)
  )
    throw new GenerationRefused(
      instruction.kind === "assign"
        ? "instruction:assign:target"
        : "instruction:validateAssignmentTarget",
      index,
    );
  const slot = temporarySlot(generation, id, index);
  const place = generation.table.place(index, target.span);
  const object = generation.table.place(index, target.object.span);
  // The handle's and the key's reads: the target's object, then its index.
  const traced = generation.marks !== null;
  const handle = traced
    ? tracedReference(instructionSite(generation, index, "target"), id, object, slot)
    : slot;
  const lines: string[] = [];
  // The lowering stores a target's index in a temporary, read as it stands, so no expression slot holds it.
  let key: string | null = null;
  let facts: ReturnType<typeof indexFacts> | null = null;
  if (element !== null) {
    if (element.index.kind !== "temporary")
      throw new GenerationRefused(`instruction:${instruction.kind}:index`, index);
    key = handedSlot(generation, "targetIndex", element.index.temporaryId, index);
    facts = indexFacts(pathContext(generation, index), element.index);
  }
  if (instruction.kind === "validateAssignmentTarget") {
    lines.push(
      property !== null
        ? `${entryCode(generation.pool, "validateTarget", { property: property.name, object, requireExisting: false }, place, handle)};`
        : `${entryCode(generation.pool, "validateTarget", { index: facts!, object }, place, handle, key!)};`,
    );
    return ["{", ...lines.map((line) => `  ${line}`), "}"];
  }
  const appends =
    instruction.kind === "assign" &&
    joinsInPlace(instruction) &&
    !mayChangeValue(instruction.value);
  const value = fileExpression(generation, instruction.value, index, depth, 0, appends);
  for (const statement of value.statements) lines.push(statement);
  const valuePlace = () => generation.table.place(index, instruction.value.span);
  const guard =
    instruction.constantWrite === undefined ? {} : { constantWrite: instruction.constantWrite };
  const store = [
    ...valueChecks(generation, instruction, index, value.value),
    property !== null
      ? `${entryCode(generation.pool, "storeProperty", { property: property.name, object, requireExisting: instruction.requireExisting === true, ...guard }, place, handle, value.value)};`
      : `${entryCode(generation.pool, "storeIndex", { index: facts!, object, ...guard }, place, handle, key!, value.value)};`,
  ];
  const { join } = value;
  if (join === undefined || !appends) lines.push(...store);
  else {
    const typeCheck = instruction.typeCheck ?? null;
    const append =
      property !== null
        ? entryCode(
            generation.pool,
            "appendProperty",
            { typeCheck, property: property.name, object },
            valuePlace(),
            handle,
            join.left,
            join.right,
          )
        : entryCode(
            generation.pool,
            "appendIndex",
            { typeCheck, index: facts!, object },
            valuePlace(),
            handle,
            key!,
            join.left,
            join.right,
          );
    lines.push(
      `if (!${append}) {`,
      ...[`${value.value} = ${join.call};`, ...join.close, ...store].map((line) => `  ${line}`),
      "}",
    );
  }
  return ["{", ...lines.map((line) => `  ${line}`), "}"];
}

/**
 * Whether something that may change the current value prepared at `at` into `id` stands between it and its join: an
 * author call, a wait, where time moves a handle's property and a block may run, an instruction that may start a block,
 * or an expression `mayChangeValue` finds. For a reference no call and no block changes (`callFixedReferences`), only
 * an expression that may change its variable's own list counts (`mayChangeHeld`).
 */
function changesBeforeJoin(generation: Generation, at: number, id: number): boolean {
  const { plan, waits } = generation;
  const own = generation.fixed.has(id) ? generation.handles.get(id)!.name : null;
  const changes = (expression: ExpressionPlan): boolean =>
    own === null ? mayChangeValue(expression) : mayChangeHeld(own, expression);
  for (let index = at + 1; index < plan.instructions.length; index += 1) {
    const instruction = plan.instructions[index]!;
    if (hasRole(instruction, "assignment") && readsTemporary(instruction.value, id)) return false;
    if (callsFunction(instruction) && own === null) return true;
    if (own === null && (waits.waitsAt(index) || waits.mayStartBlockWithoutWaitingAt(index)))
      return true;
    if (instructionExpressions(instruction).some(changes)) return true;
  }
  return false;
}

/** Whether `expression` reads the prepared reference in temporary `id`, in work linear in its size. */
function readsTemporary(expression: ExpressionPlan, id: number): boolean {
  const pending = [expression];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (preparedReference(next)?.temporaryId === id) return true;
    for (const child of expressionPlanChildren(next)) pending.push(child);
  }
  return false;
}

/**
 * A `let` of a top-level variable of the region's file, which writes its activation record's field, or of a local one,
 * which writes its frame slot or the shared record its scope names. The plan refuses a second `let` of a name
 * (`planNameProblems`, `whole-plan-rules.ts`: `TSC002`); `rt.declare` checks only a session global of it (`TSR001`).
 */
export function declarationCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "declareBinding" }>,
  index: number,
  depth: number,
): string[] {
  const declared = generation.names.declaredAt(index);
  if (declared.length !== 1)
    throw new Error(`planNames gives ${declared.length} variables to the let at ${index}.`);
  const variable = declared[0]!;
  // The debug form tells the value trace of the declaration.
  const traced = (owner: OwnerCode, readBack: string) =>
    generation.marks === null
      ? undefined
      : tracedWrite(
          instructionSite(generation, index, "store"),
          generation.pool,
          generation.table.place(index),
          "declaration",
          instruction.name,
          owner,
          readBack,
        );
  if (variable.kind === "local") {
    const field = generation.records.get(variable.id);
    return storeCode(
      generation,
      instruction,
      index,
      depth,
      localSlot(generation, variable.id, index),
      { read: "undefined" },
      false,
      undefined,
      field === undefined
        ? traced(slotOwner(variable), variableAccess(generation, variable.id, index).read)
        : traced(
            { owner: "record", record: field.record },
            variableAccess(generation, variable.id, index).read,
          ),
    );
  }
  if (variable.kind !== "root")
    throw new GenerationRefused(`instruction:declareBinding:${variable.kind}`, index);
  return storeCode(
    generation,
    instruction,
    index,
    depth,
    rootField(instruction.name),
    { read: "undefined" },
    false,
    undefined,
    traced({ owner: "root" }, `a.bindings.get(${JSON.stringify(instruction.name)})`),
  );
}

/**
 * A global's declaration (`src/runtime/entries/globals.ts`): `beginGlobal` at the declaration, which fails as
 * `TSR001` when the session's globals hold the name and marks the start value as running; the start value, one
 * expression the compiler gives no statement or draw; then `declareGlobal` at the start value, which checks it
 * (`TSR058` there) and stores a copy of it.
 */
export function globalDeclarationCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "declareGlobal" }>,
  index: number,
  depth: number,
): string[] {
  const { name } = instruction;
  const value = fileExpression(generation, instruction.value, index, depth);
  const declared = entryCode(
    generation.pool,
    "declareGlobal",
    { name, check: instruction.typeCheck ?? null },
    generation.table.place(index, instruction.value.span),
    value.value,
  );
  return [
    "{",
    ...[
      `${entryCode(generation.pool, "beginGlobal", { name }, generation.table.place(index))};`,
      ...value.statements,
      `${declared};`,
    ].map((line) => `  ${line}`),
    "}",
  ];
}

/** The store into a top-level variable: its field of the activation record `a`. */
function rootField(name: string): (value: string) => string {
  return (value) => `a.bindings.set(${JSON.stringify(name)}, ${value});`;
}

/** The store into local variable `id`: its frame slot, or its field where a block shares it. */
function localSlot(generation: Generation, id: number, index: number): (value: string) => string {
  return variableAccess(generation, id, index).store;
}

/**
 * An assignment to a variable, a parameter or a global. A `+=` or `-=` is the binary operation the lowering wrote,
 * which reads the current value where the lowering put the read (before an author call in its operand). A `+=` that
 * `joinsInPlace` admits first offers the join to an append entry where its right side cannot change the target's own list
 * (`changesHeld`).
 */
export function assignmentCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "assign" }>,
  index: number,
  depth: number,
): string[] {
  const { target } = instruction;
  if (target.kind !== "identifier") throw new Error("assignmentCode stores into a name only.");
  // The assignment's write, read back from where it stored.
  const written = (owner: OwnerCode, readBack: string, variant = "store") =>
    generation.marks === null
      ? undefined
      : tracedWrite(
          instructionSite(generation, index, variant),
          generation.pool,
          generation.table.place(index),
          "assignment",
          target.name,
          owner,
          readBack,
        );
  const read = generation.names.readsAt(index).get(target.name);
  if (read === undefined)
    throw new Error(`planNames lists no read of '${target.name}' at instruction ${index}.`);
  const joins =
    joinsInPlace(instruction, readsOwnLive(generation, instruction)) &&
    !changesHeld(instruction, target.name);
  // A name that resolves as a global is one the plan declares, which `assignGlobal` stores a copy into at the target's
  // place.
  if (read.kind === "global") {
    const place = generation.table.place(index, target.span);
    return storeCode(
      generation,
      instruction,
      index,
      depth,
      (value) =>
        `${entryCode(generation.pool, "assignGlobal", { name: target.name }, place, value)};`,
      null,
      true,
      joins
        ? (valuePlace, left, right) =>
            entryCode(
              generation.pool,
              "appendGlobal",
              { typeCheck: instruction.typeCheck ?? null, name: target.name },
              valuePlace,
              left,
              right,
            )
        : undefined,
    );
  }
  if (
    read.variable.kind === "local" ||
    read.variable.kind === "loop" ||
    read.variable.kind === "parameter" ||
    read.variable.kind === "self"
  ) {
    const access = variableAccess(generation, read.variable.id, index);
    const slot = generation.variableSlots.get(read.variable.id)!;
    const { field } = access;
    if (field !== null)
      return storeCode(
        generation,
        instruction,
        index,
        depth,
        access.store,
        { read: access.read },
        false,
        joins
          ? (place, left, right) =>
              entryCode(
                generation.pool,
                "appendField",
                { typeCheck: instruction.typeCheck ?? null, name: field.name },
                place,
                field.record,
                left,
                right,
              )
          : undefined,
        written({ owner: "record", record: field.record }, access.read),
      );
    return storeCode(
      generation,
      instruction,
      index,
      depth,
      access.store,
      { read: access.read },
      false,
      joins
        ? (place, left, right) =>
            entryCode(
              generation.pool,
              "appendSlot",
              { typeCheck: instruction.typeCheck ?? null, slot },
              place,
              left,
              right,
            )
        : undefined,
      written(slotOwner(read.variable), access.read),
    );
  }
  const field = joins
    ? (place: number, left: string, right: string) =>
        entryCode(
          generation.pool,
          "appendField",
          { typeCheck: instruction.typeCheck ?? null, name: target.name },
          place,
          "a",
          left,
          right,
        )
    : undefined;
  const rootRead = `a.bindings.get(${JSON.stringify(target.name)})`;
  if (generation.region.kind === "root")
    return storeCode(
      generation,
      instruction,
      index,
      depth,
      rootField(target.name),
      { read: rootRead },
      false,
      field,
      written({ owner: "root" }, rootRead),
    );
  // A function can run before the `let`: then the store, after the value and its checks, fails as `TSR070`
  // (`unsetStore`), never a global of the name (V30 §29).
  const key = JSON.stringify(target.name);
  const place = generation.table.place(index, target.span);
  const isSet = `a.bindings.has(${key})`;
  // The root arm's write is its own; the `unsetStore` arm writes nothing (#3027).
  const rootWritten = written({ owner: "root" }, rootRead, "function root");
  return storeCode(
    generation,
    instruction,
    index,
    depth,
    (value) => {
      const unset = entryCode(generation.pool, "unsetStore", { name: target.name }, place, value);
      return rootWritten === undefined
        ? `if (${isSet}) ${rootField(target.name)(value)} else ${unset};`
        : `if (${isSet}) { ${rootField(target.name)(value)} ${rootWritten} } else ${unset};`;
    },
    { read: rootRead, when: isSet },
    false,
    field,
  );
}

/** Whether the right side of a join into the variable `name` may change that variable's list in place (#3595). */
function changesHeld(instruction: Extract<Instruction, { kind: "assign" }>, name: string): boolean {
  const { value } = instruction;
  return value.kind !== "binary" || mayChangeHeld(name, value.right);
}

/**
 * Whether a join into a name reads its left live through a reference prepared from that name alone (`fixed`), which
 * no copy replaced (`changesBeforeJoin`): the list the variable holds, unchanged since the reference read it.
 */
function readsOwnLive(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "assign" }>,
): boolean {
  const { value, target } = instruction;
  if (value.kind !== "binary" || value.left.kind !== "preparedReference") return false;
  const id = value.left.temporaryId;
  const handle = generation.handles.get(id);
  return (
    handle !== undefined &&
    target.kind === "identifier" &&
    handle.name === target.name &&
    generation.fixed.has(id) &&
    !changesBeforeJoin(generation, handle.at, id)
  );
}

/**
 * Whether `instruction`'s value may join in place (its target needs more: `assignmentCode`, `targetCode`): a `+`
 * whose left reads the target itself, with no part checks and no type check or a list one; `append` makes the join's
 * runtime checks. The left is the variable's own name, its reference read live (`live`), or the same property, or
 * the element at the same index temporary, of the same prepared reference.
 */
function joinsInPlace(
  instruction: Extract<Instruction, { kind: "assign" }>,
  live = false,
): boolean {
  const { value, target, typeCheck, partChecks, constantWrite } = instruction;
  if (value.kind !== "binary" || value.operator !== "+") return false;
  // (a store the run may stop goes through the store's own entry, which stops it)
  if (constantWrite !== undefined) return false;
  if ((typeCheck !== undefined && typeCheck.type.kind !== "list") || partChecks !== undefined)
    return false;
  const left = value.left;
  if (target.kind === "identifier")
    return (left.kind === "identifier" && left.name === target.name) || live;
  const sameHandle =
    target.object.kind === "preparedReference" &&
    left.kind === target.kind &&
    left.object.kind === "preparedReference" &&
    left.object.temporaryId === target.object.temporaryId;
  if (!sameHandle) return false;
  if (target.kind === "property") return left.kind === "property" && left.name === target.name;
  return (
    left.kind === "index" &&
    target.index.kind === "temporary" &&
    left.index.kind === "temporary" &&
    left.index.temporaryId === target.index.temporaryId
  );
}

/**
 * The store of a `let` or an assignment, in V30 §5's order: the value, its checks (`valueChecks`), the store; where
 * `append` takes a join in place, it makes its own checks and `valueChecks` is skipped. The write detaches no prepared
 * reference: no reference prepared from the variable in its region is read after it (`heldRootWrites`).
 */
function storeCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "declareBinding" | "assign" }>,
  index: number,
  depth: number,
  store: (value: string) => string,
  // The read of what the variable holds, `undefined` where the store begins it, and the condition of a store that may
  // not be made; `null` for a global, whose entry tells the counted form's host by itself.
  held: { readonly read: string; readonly when?: string } | null,
  copies = false,
  // The call of the entry a `+`'s operands are offered to (`joinsInPlace`); where it returns `false`, the join is stored.
  append?: (place: number, left: string, right: string) => string,
  // The debug form's trace of the store, after it.
  traced?: string,
): string[] {
  // Every `let` first checks, before it evaluates the value, that the session's globals do not hold its name
  // (`TSR001` at the declaration): a host value supplied under the name is the one binding the plan cannot rule out.
  const declare =
    "name" in instruction
      ? [
          `${entryCode(generation.pool, "declare", { name: instruction.name }, generation.table.place(index))};`,
        ]
      : [];
  const value = fileExpression(
    generation,
    instruction.value,
    index,
    depth,
    0,
    append !== undefined,
  );
  const check = valueChecks(generation, instruction, index, value.value);
  const stored =
    copies || owned(instruction.value, value.literal) ? value.value : copyCode(value.value);
  const { join } = value;
  const told =
    held === null
      ? []
      : writeCode(generation, index, held.read, value.value).map((line) =>
          held.when === undefined ? line : `if (${held.when}) ${line}`,
        );
  const written =
    join === undefined || append === undefined
      ? [...check, ...told, store(stored), ...(traced === undefined ? [] : [traced])]
      : [
          `if (!${append(generation.table.place(index, instruction.value.span), join.left, join.right)}) {`,
          ...[
            `${value.value} = ${join.call};`,
            ...join.close,
            ...check,
            ...told,
            store(stored),
            ...(traced === undefined ? [] : [traced]),
          ].map((line) => `  ${line}`),
          "}",
        ];
  return ["{", ...[...declare, ...value.statements, ...written].map((line) => `  ${line}`), "}"];
}

/** Whether a store's value, or a lifted default's fallback, is a read of a variable or a temporary. */
function fallbackCopies(instruction: Extract<Instruction, { kind: "storeTemporary" }>): boolean {
  return instruction.value.kind === "identifier" || instruction.value.kind === "temporary";
}

/**
 * A `storeTemporary`, in this order: a default's probe, else its value, then for a call's default `rt.acceptDefault`
 * (with `fromJson`'s repair) and for a repairing `load`'s `rt.storageLoadedDefault`, each with its checks; else a
 * logical check (`TSR026`), a type check, an `otherwise`'s fallback check, and a copy unless nothing else holds the
 * value. A repair on another store, and a fallback check beside another check or a probe, are refused by name.
 */
export function temporaryCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "storeTemporary" }>,
  index: number,
  depth: number,
): string[] {
  // A repair is generated on the last store of a `fromJson`'s or a `load`'s default, whose entries repair
  // (as JSON or not); any other is refused.
  if (
    instruction.repair !== undefined &&
    !(
      instruction.defaultTemporary === undefined &&
      !instruction.expectBoolean &&
      (instruction.defaultOf === "fromJson" ||
        (instruction.defaultOf === undefined &&
          instruction.typeCheck !== undefined &&
          instruction.fallbackCheck === undefined))
    )
  )
    throw new GenerationRefused("instruction:storeTemporary:repair", index);
  if (
    instruction.fallbackCheck !== undefined &&
    (instruction.defaultTemporary !== undefined ||
      instruction.typeCheck !== undefined ||
      instruction.expectBoolean)
  )
    throw new GenerationRefused("instruction:storeTemporary:fallback-check", index);
  if (instruction.defaultTemporary !== undefined)
    return probeCode(generation, instruction, instruction.defaultTemporary, index, depth);
  const slot = generation.frameSlots.get(`temporary:${instruction.temporaryId}`);
  if (slot === undefined)
    throw new Error(`regionSlots lists no slot for the temporary instruction ${index} sets.`);
  const value = fileExpression(generation, instruction.value, index, depth);
  const place = (): number => generation.table.place(index, instruction.value.span);
  if (instruction.defaultOf !== undefined) {
    // The slot holds the probe's record; the entry gives a new value, checked as the call checks its default.
    const constant = {
      operation: instruction.defaultOf,
      ...(instruction.typeCheck === undefined ? {} : { typeCheck: instruction.typeCheck }),
      ...(instruction.fallbackCheck === undefined
        ? {}
        : { fallbackCheck: instruction.fallbackCheck }),
      ...(instruction.repair === undefined
        ? {}
        : {
            repair: instruction.repair,
            call: openerPlace(
              generation,
              defaultOpener(generation, instruction.temporaryId, index),
            ),
          }),
    };
    const accepted = entryCode(
      generation.pool,
      "acceptDefault",
      constant,
      place(),
      slot,
      value.value,
    );
    return [
      "{",
      ...[
        ...value.statements,
        `${slot} = ${accepted};`,
        ...resultWrite(
          generation,
          instruction.temporaryId,
          index,
          "accepted",
          place,
          fallbackCopies(instruction),
        ),
      ].map((line) => `  ${line}`),
      "}",
    ];
  }
  if (instruction.repair !== undefined) {
    // The slot holds the load's value or `null`; the entry repairs the value from the default it checks, and warns
    // at the load, naming its key.
    const opener = defaultOpener(generation, instruction.temporaryId, index);
    const load = generation.plan.instructions[opener]!;
    const key =
      hasRole(load, "temporary") &&
      load.value.kind === "storageLoad" &&
      load.value.key.kind === "literal" &&
      typeof load.value.key.value === "string"
        ? load.value.key.value
        : undefined;
    // (a load whose key is not one text has no type, so no repair)
    if (key === undefined) throw new GenerationRefused("instruction:storeTemporary:repair", index);
    const constant = {
      ...(instruction.typeCheck === undefined ? {} : { typeCheck: instruction.typeCheck }),
      repair: instruction.repair,
      key,
      load: openerPlace(generation, opener),
    };
    const repaired = entryCode(
      generation.pool,
      "storageLoadedDefault",
      constant,
      place(),
      slot,
      value.value,
    );
    return [
      "{",
      ...[
        ...value.statements,
        `${slot} = ${repaired};`,
        ...resultWrite(
          generation,
          instruction.temporaryId,
          index,
          "repaired",
          place,
          fallbackCopies(instruction),
        ),
      ].map((line) => `  ${line}`),
      "}",
    ];
  }
  const checks: string[] = [];
  if (instruction.expectBoolean)
    checks.push(
      booleanCheck(
        generation.pool,
        loweredLogicalOperator(generation.plan, instruction.temporaryId) ?? "logical",
        generation.labels.condition(instruction.value),
        place(),
        value.value,
      ),
    );
  if (instruction.typeCheck !== undefined)
    checks.push(typeCheckCode(generation, instruction.typeCheck, place(), value.value));
  if (instruction.fallbackCheck !== undefined)
    checks.push(
      `${entryCode(generation.pool, "fallbackCheck", instruction.fallbackCheck, place(), value.value)};`,
    );
  const stored = owned(instruction.value, value.literal) ? value.value : copyCode(value.value);
  const written = resultWrite(
    generation,
    instruction.temporaryId,
    index,
    "store",
    place,
    fallbackCopies(instruction),
  );
  return [
    "{",
    ...[...value.statements, ...checks, `${slot} = ${stored};`, ...written].map(
      (line) => `  ${line}`,
    ),
    "}",
  ];
}

/**
 * A default's probe. A `get`'s found entry is the receiver's own, so it is copied; both slots are frame slots, so they
 * stand through a stop in the default.
 */
function probeCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "storeTemporary" }>,
  owed: number,
  index: number,
  depth: number,
): string[] {
  const pair = fileExpression(generation, instruction.value, index, depth, 0, false, true);
  const { value } = instruction;
  const found =
    value.kind === "storageLoad" || (value.kind === "call" && value.callee.kind === "identifier")
      ? `${pair.value}[0]`
      : copyCode(`${pair.value}[0]`);
  return [
    "{",
    ...[
      ...pair.statements,
      `${temporarySlot(generation, instruction.temporaryId, index)} = ${found};`,
      `${temporarySlot(generation, owed, index)} = ${pair.value}[1];`,
      ...resultWrite(generation, instruction.temporaryId, index, "probe"),
      ...resultWrite(generation, owed, index, "probe"),
    ].map((line) => `  ${line}`),
    "}",
  ];
}

/**
 * The checks of the value a `let` or an assignment stores, at the value's place (`TSR058`): its type check, then its
 * part checks in the plan's order (`rt.partChecks`), each where the plan has it. A store without either adds no place.
 */
function valueChecks(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "declareBinding" | "assign" }>,
  index: number,
  value: string,
): string[] {
  if (instruction.typeCheck === undefined && instruction.partChecks === undefined) return [];
  const place = generation.table.place(index, instruction.value.span);
  return [
    ...(instruction.typeCheck === undefined
      ? []
      : [typeCheckCode(generation, instruction.typeCheck, place, value)]),
    ...(instruction.partChecks === undefined
      ? []
      : [`${entryCode(generation.pool, "partChecks", instruction.partChecks, place, value)};`]),
  ];
}

/**
 * For each lowered default's result temporary, the index of its one `fileStore` or `storeTemporary` probe
 * (`lowerLazyDefaultTask`), which comes before the default's fallback store; that store can replace or repair the
 * record the probe left in the slot.
 */
const DEFAULT_OPENERS = new WeakMap<InstructionPlan, Map<number, number>>();

/**
 * The probe before `index`, an instruction with a `defaultTemporary`, that leaves in `temporaryId` the record the
 * default's fallback store, at `index`, replaces or repairs (`StoreTemporaryInstruction.defaultTemporary`).
 */
function defaultOpener(generation: Generation, temporaryId: number, index: number): number {
  const { plan } = generation;
  let openers = DEFAULT_OPENERS.get(plan);
  if (openers === undefined) {
    const found = new Map<number, number>();
    plan.instructions.forEach((instruction, at) => {
      if (!("defaultTemporary" in instruction) || instruction.defaultTemporary === null) return;
      found.set(
        "temporaryId" in instruction ? instruction.temporaryId : instruction.destinationTemporary,
        at,
      );
    });
    openers = found;
    DEFAULT_OPENERS.set(plan, openers);
  }
  const opener = openers.get(temporaryId);
  if (opener === undefined || opener >= index)
    throw new Error(`No instruction before ${index} leaves the record its default takes.`);
  return opener;
}

/** The place of the call or the load a default opener (`defaultOpener`) runs, where its repair warns. */
function openerPlace(generation: Generation, opener: number): number {
  const instruction = generation.plan.instructions[opener]!;
  return hasRole(instruction, "temporary")
    ? generation.table.place(opener, instruction.value.span)
    : generation.table.place(opener);
}
