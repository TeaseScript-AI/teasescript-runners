import { argumentOpen, argumentPark, tracedWrite } from "../trace-hooks.js";
import { beforePlace } from "../../../plan/instruction-places.js";
import type { Instruction } from "../../../plan/model.js";
import { copyCode, entryCode, frameCode } from "../entries.js";
import { owned } from "../expression-steps.js";
import type { Variable } from "../../../plan/names.js";
import { writeCode } from "../visits.js";
import {
  fieldAccess,
  fileExpression,
  instructionSite,
  slotAccess,
  typeCheckCode,
  type VariableAccess,
  frameSlot,
  ownerOf,
} from "./instruction-parts.js";
import type { Generation, CallArguments } from "../generation-state.js";
import { resumeCase } from "./resume-cases.js";

/** Parameter `parameterIndex` of function `functionId`, in its own region: its frame slot, or its region record's field. */
export function parameterAccess(
  generation: Generation,
  functionId: number,
  parameterIndex: number,
  index: number,
): VariableAccess {
  const callee = generation.callees.get(functionId);
  const at = callee?.parameterSlots[parameterIndex];
  if (callee === undefined || at === undefined)
    throw new Error(`Instruction ${index} binds no parameter of an author function.`);
  if (at !== null) return slotAccess(frameSlot(at));
  const { name } = callee.definition.parameters[parameterIndex]!;
  for (const field of generation.records.values())
    if (field.name === name && field.ends === null && !field.inherited) return fieldAccess(field);
  throw new Error(`Instruction ${index} binds parameter '${name}', which no record holds.`);
}

/**
 * A file `call`: for a computed destination `rt.beginCallFile`, the depth check, then its value; then `SAVE(2i)` and
 * `rt.callFile`, for which the driver pushes the destination's fresh root frame, and the case `2(i + 1)` the frame
 * resumes at when an `end` returns to it (`resumeCase`). Nothing is unset before it. No compilation makes one last in
 * its construct: a scope or loop ends in its closing instruction, a root, a function or a handler in its epilogue.
 */
export function fileCallCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "transfer" }>,
  index: number,
  depth: number,
): string[] {
  const place = generation.table.place(index);
  const save = `${frameCode("save", "fr", String(beforePlace(index)), "V()")};`;
  const resume = resumeCase(generation, beforePlace(index + 1));
  const { destination } = instruction;
  if (!("value" in destination))
    return [save, `return ${entryCode(generation.pool, "callFile", null, place)};`, ...resume];
  const begin = `${entryCode(generation.pool, "beginCallFile", null, place)};`;
  const value = fileExpression(generation, destination.value, index, depth);
  const call = `return ${entryCode(generation.pool, "callFile", null, place, value.value)};`;
  return [
    "{",
    ...[begin, ...value.statements, save, call].map((line) => `  ${line}`),
    "}",
    ...resume,
  ];
}

export function callArguments(
  { arguments: given }: Extract<Instruction, { kind: "callFunction" }>,
  parameterAt: ReadonlyMap<string, number> | undefined,
): CallArguments {
  const written = given.map(({ parameterName }) => {
    const at = parameterAt?.get(parameterName);
    if (at === undefined)
      throw new Error(`A call gives '${parameterName}', no parameter of its callee.`);
    return at;
  });
  if (written.every((at, nth) => nth === 0 || written[nth - 1]! < at))
    return { written, order: null, supplied: written };
  const order = [...written.keys()].sort((left, right) => written[left]! - written[right]!);
  return { written, order, supplied: order.map((nth) => written[nth]!) };
}

/**
 * An author call: its arguments in written order, each but a literal held in its slot, copied but for a value of its
 * own, then each argument's check; then `SAVE(2i)`, `rt.call` with the supplied arguments in parameter order, and the
 * case `2(i + 1)` the caller resumes at (`resumeCase`). Lowering writes no call last in its construct: its statement's
 * instruction, which reads its value, follows it (#3429).
 */
export function callCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "callFunction" }>,
  index: number,
  depth: number,
): string[] {
  const resume = resumeCase(generation, beforePlace(index + 1));
  const { written, order } = generation.calls.get(index)!;
  // Each argument's lines are one part, flattened once: a wide operand overflows `push`'s spread arguments. Each
  // argument stays in its slot while the next is walked in the slots after it.
  const parts: (readonly string[])[] = [];
  const values: string[] = [];
  let from = 0;
  // Each source argument under a collector of its own, parked for the driver once copied.
  const traced = generation.marks !== null;
  // No place in the release form, whose table registers places on demand (`ProgramTable.place`).
  const callPlace = traced ? generation.table.place(index) : -1;
  for (const [ordinal, argument] of instruction.arguments.entries()) {
    const code = fileExpression(generation, argument.value, index, depth, from);
    const copied = !owned(argument.value, code.literal);
    parts.push(
      traced ? [argumentOpen(instructionSite(generation, index, "argument"), callPlace)] : [],
      code.statements,
      copied ? [`${code.value} = ${copyCode(code.value)};`] : [],
      traced
        ? [
            argumentPark(
              instructionSite(generation, index, "argument"),
              callPlace,
              ordinal,
              written[ordinal]!,
            ),
          ]
        : [],
    );
    from = Math.max(from, code.slots);
    values.push(code.value);
  }
  for (const [n, argument] of instruction.arguments.entries())
    if (argument.typeCheck !== undefined)
      parts.push([
        typeCheckCode(
          generation,
          argument.typeCheck,
          generation.table.place(index, argument.value.span),
          values[n]!,
        ),
      ]);
  const lines = parts.flat();
  const args = order === null ? values : order.map((nth) => values[nth]!);
  const call = [
    `${frameCode("save", "fr", String(beforePlace(index)), "V()")};`,
    `return ${frameCode("call", String(generation.table.place(index)), `[${args.join(", ")}]`)};`,
  ];
  return [
    ...(lines.length === 0 ? call : ["{", ...[...lines, ...call].map((line) => `  ${line}`), "}"]),
    ...resume,
  ];
}

/**
 * A parameter's binding: `TSR001` when the session's globals hold its name (a host value under it),
 * `declareParameter`.
 */
export function parameterDeclare(
  generation: Generation,
  instruction: { readonly functionId: number; readonly parameterIndex: number },
  index: number,
): string {
  const parameter = generation.callees.get(instruction.functionId)?.definition.parameters[
    instruction.parameterIndex
  ];
  if (parameter === undefined)
    throw new Error(`Instruction ${index} binds no parameter of an author function.`);
  const { name } = parameter;
  return `${entryCode(generation.pool, "declareParameter", { name }, generation.table.place(index))};`;
}

/**
 * A parameter's default, run only when it was left out: its value, its check, its binding's check, and its slot set as
 * any store is.
 */
export function defaultCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "bindDefaultParameter" }>,
  index: number,
  depth: number,
): string[] {
  const parameter = parameterAccess(
    generation,
    instruction.functionId,
    instruction.parameterIndex,
    index,
  );
  const value = fileExpression(generation, instruction.value, index, depth);
  const check =
    instruction.typeCheck === undefined
      ? []
      : [
          typeCheckCode(
            generation,
            instruction.typeCheck,
            generation.table.place(index, instruction.value.span),
            value.value,
          ),
        ];
  const stored = owned(instruction.value, value.literal) ? value.value : copyCode(value.value);
  return [
    "{",
    ...[
      ...value.statements,
      ...check,
      parameterDeclare(generation, instruction, index),
      ...writeCode(generation, index, "undefined", value.value),
      parameter.store(stored),
      // The defaulted parameter's record.
      ...(generation.marks === null
        ? []
        : [
            tracedWrite(
              instructionSite(generation, index, "bind"),
              generation.pool,
              generation.table.place(index),
              "parameter",
              parameterVariable(
                generation,
                instruction.functionId,
                instruction.parameterIndex,
                index,
              ).name,
              ownerOf(
                generation,
                parameterVariable(
                  generation,
                  instruction.functionId,
                  instruction.parameterIndex,
                  index,
                ),
              ),
              parameter.read,
            ),
          ]),
    ].map((line) => `  ${line}`),
    "}",
  ];
}

/** The variable of a function's parameter, as `planNames` declares it at instruction `index`. */
export function parameterVariable(
  generation: Generation,
  functionId: number,
  parameterIndex: number,
  index: number,
): Variable {
  const { name } = generation.callees.get(functionId)!.definition.parameters[parameterIndex]!;
  const declared = generation.names.declaredAt(index).find((each) => each.name === name);
  if (declared === undefined)
    throw new Error(`Instruction ${index} declares no parameter '${name}'.`);
  return declared;
}

/** A function's `return` of a value: its value and check; the driver copies it into the caller's destination. */
export function returnCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "returnValue" }>,
  index: number,
  depth: number,
): string[] {
  const value = fileExpression(generation, instruction.value, index, depth);
  const check =
    instruction.typeCheck === undefined
      ? []
      : [
          typeCheckCode(
            generation,
            instruction.typeCheck,
            generation.table.place(index, instruction.value.span),
            value.value,
          ),
        ];
  return [
    "{",
    ...[...value.statements, ...check, `return ${value.value};`].map((line) => `  ${line}`),
    "}",
  ];
}
