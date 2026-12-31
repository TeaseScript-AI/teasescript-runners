import { scopeOpening, tracedLoopValue } from "./trace-hooks.js";
import type { TraceSite } from "./trace-declarations.js";
import { planLabel } from "../../operand-labels.js";
import { beforePlace } from "../../plan/instruction-places.js";
import type { ExpressionPlan } from "../../plan/model.js";
import type { Construct } from "../../plan/structure.js";
import { constructCode, exitCode } from "./control.js";
import {
  booleanCheck,
  entryCode,
  markEntryCode,
  unitEntryCode,
  dueCode,
  wayDueCode,
  scopeCode,
  unadmittedCode,
} from "./entries.js";
import type { ResumeDispatch } from "./resume-dispatch.js";
import { GenerationRefused } from "./refusal.js";
import { defaultVisitCode, roundCode, visitCode, wayCode, writeCode } from "./visits.js";
import { blockStartAfter, reenters, wayPlaces } from "../../plan/resume-rows.js";
import {
  fileExpression,
  instructionSite,
  variableAccess,
  type VariableAccess,
  variableSlot,
  ownerOf,
} from "./instructions/instruction-parts.js";
import type { Generation } from "./generation-state.js";
import { instructionCode } from "./instructions/dispatch.js";
import { released, heldAt, resumeCase } from "./instructions/resume-cases.js";
import { parameterAccess } from "./instructions/calls.js";

/**
 * The statements that unset the slots whose lifetime ends on the way from instruction `index` to `target`
 * (`endedOnWay`): a local's or loop variable's slot, the record slot of a scope or round whose shared variable it is,
 * once, and a loop's state.
 */
function endedCode(generation: Generation, index: number, target: number): string[] {
  const { variables, loops } = generation.lifetimes.endedOnWay(index, target);
  const ended = new Set<string>();
  for (const id of variables) {
    const field = generation.records.get(id);
    if (field === undefined) ended.add(variableSlot(generation, id, index));
    else if (field.ends !== null) ended.add(field.ends);
  }
  for (const id of loops) for (const slot of generation.loopSlots.get(id) ?? []) ended.add(slot);
  return [...ended].map((slot) => `${slot} = undefined;`);
}

/**
 * The due code of the `"way"` head at `index`, whose test left `value`: at the way `value` chose, at its true way's,
 * and at its false way's; `null` for another head.
 */
function wayDue(
  generation: Generation,
  index: number,
  value: string,
): {
  readonly selected: readonly string[];
  readonly whenTrue: readonly string[];
  readonly whenFalse: readonly string[];
} | null {
  const { instructions } = generation.plan;
  if (blockStartAfter(instructions, index, generation.waits) !== "way") return null;
  const [whenTrue, whenFalse] = wayPlaces(instructions[index]!, index);
  return {
    selected: wayDueCode(value, whenTrue, whenFalse),
    whenTrue: dueCode(whenTrue),
    whenFalse: dueCode(whenFalse),
  };
}

/** The opening of the record of the scope instruction `index` opens, where it holds a variable a block shares. */
function openedCode(generation: Generation, index: number): string[] {
  const slot = generation.openers.get(index);
  // In the debug form each opening has an identity of its own (`scopeOpening`): the record first, then the opening
  // with it (#3027).
  const opening =
    generation.marks === null
      ? []
      : [
          scopeOpening(
            instructionSite(generation, index, "opening"),
            generation.table.place(index),
            slot,
          ),
        ];
  return slot === undefined ? opening : [`${slot} = ${scopeCode()};`, ...opening];
}

/**
 * The mark at `position`, by its number among the stops: its position, and its enter path (`ControlHooks.mark` and
 * `ControlHooks.inside`).
 */
function markAt(
  marks: ReadonlyMap<number, number>,
  position: number,
): { readonly position: number; readonly enter: readonly string[] } | null {
  const mark = marks.get(position);
  return mark === undefined ? null : { position, enter: [markEntryCode(mark)] };
}

/**
 * The unit row at `position`, by its index in `debug.units`: its position, and its enter path (`unitEntryCode`), whose
 * continue case the walk writes as a mark's.
 */
function unitAt(
  units: ReadonlyMap<number, number>,
  position: number,
): { readonly position: number; readonly enter: readonly string[] } | null {
  const unit = units.get(position);
  return unit === undefined ? null : { position, enter: [unitEntryCode(unit)] };
}

/** The code of a region, and the places of the cases its instructions wrote (`constructCode`). */
export function rootCode(
  generation: Generation,
  constructs: readonly Construct[],
  dispatch: ResumeDispatch,
): { readonly lines: string[]; readonly written: readonly number[] } {
  const { instructions } = generation.plan;
  const { region } = generation;
  const labelled = new Set(
    region.kind === "root"
      ? generation.plan.files[region.file]!.labels.map(({ instruction }) => instruction)
      : [],
  );
  // A variable written while a reference prepared from it is still to be read (the slot root's ruling).
  const unheld = (index: number) => {
    if (generation.held.has(index))
      throw new GenerationRefused(`instruction:${instructions[index]!.kind}:held-root`, index);
  };
  const { lines, written } = constructCode(
    constructs,
    {
      instructions,
      instruction: (index, depth, switched) => {
        unheld(index);
        const boundary = generation.boundaries.get(index);
        // A block may start at the boundary after the instruction (`dueCode`), whose case is the walk's after a default's
        // bind (`Generation.destinations`), and in a sequence that is no switch's, which the boundary then ends. After a
        // call, a return or a file transfer it starts where the driver installs.
        const place = beforePlace(index + 1);
        let due: string[] | null = null;
        if (
          boundary === undefined &&
          blockStartAfter(instructions, index, generation.waits) === "boundary"
        ) {
          if (!switched) generation.ending.add(place);
          due =
            switched && !generation.destinations.has(place) ? resumeCase(generation, place) : [];
        }
        // The visit of a step that runs again at its re-entry stands there, after `case R:` (`reentryCode`).
        const code = [
          ...(reenters(instructions[index]!) ? [] : visitCode(generation, RUN_VISIT, index)),
          ...instructionCode(generation, instructions[index]!, index, depth),
        ];
        if (boundary !== undefined) return [...code, ...released(generation, index - 1, boundary)];
        // In the debug form an event hold stands before the boundary's due question (`eventEdges`).
        if (due === null) return code;
        const held = heldAt(generation, generation.events?.boundaries.get(index));
        return [...code, ...held, ...dueCode(place), ...due];
      },
      omitted: (index) => {
        const instruction = instructions[index]!;
        if (instruction.kind !== "prepareParameterDefault")
          throw new Error(`Instruction ${index} prepares no parameter's default.`);
        return parameterAccess(
          generation,
          instruction.functionId,
          instruction.parameterIndex,
          index,
        ).unset;
      },
      defaultVisit: (index) => defaultVisitCode(generation, index),
      visit: (index, site) => visitCode(generation, site, index),
      opens: (index) => openedCode(generation, index),
      condition: (index, depth) => conditionCode(generation, index, depth),
      ways: (index, value) => wayDue(generation, index, value),
      destinations: generation.destinationPositions,
      destination: (index) =>
        generation.destinations.has(beforePlace(index)) || generation.ending.has(beforePlace(index))
          ? {
              place: generation.positions.of(beforePlace(index)),
              lines: resumeCase(generation, beforePlace(index)),
            }
          : null,
      loop: (index, depth, label) => {
        unheld(index);
        return loopCode(generation, index, depth, label);
      },
      ended: (index, target) => endedCode(generation, index, target),
      label: (index) => {
        if (!labelled.has(index) || region.kind !== "root") return null;
        // A range's start has its region's case (`regionCode`).
        const file = generation.plan.files[region.file]!;
        if (index === file.startInstruction || index === file.entryInstruction) return null;
        return {
          place: generation.positions.of(beforePlace(index)),
          lines: resumeCase(generation, beforePlace(index)),
        };
      },
      mark: (index) =>
        generation.marks === null
          ? null
          : (markAt(generation.marks, generation.positions.mark(index)) ??
            unitAt(generation.units!, generation.positions.mark(index))),
      inside: (index) =>
        generation.marks === null
          ? null
          : markAt(generation.marks, generation.positions.inside(index)),
      flatLabels: generation.marks !== null,
      unadmitted: (refusal) => [unadmittedCall(generation, refusal)],
      dispatch,
    },
    "    ",
  );
  // Align top-sequence cases with frame entry cases.
  return {
    lines: lines.map((line) => (/^ {4}case \d+:$/u.test(line) ? line.slice(2) : line)),
    written,
  };
}

const RUN_VISIT: TraceSite = { of: "construct", kind: "run", variant: "instruction" };

/**
 * The condition of instruction `index`, a `jumpIfFalse` or a `while`'s `loopStart`: its statements, then the check
 * that it is true or false (`TSR026` at the condition, which it names as a condition does), and the value it leaves.
 */
function conditionCode(
  generation: Generation,
  index: number,
  depth: number,
): { readonly statements: readonly string[]; readonly value: string } {
  const instruction = generation.plan.instructions[index]!;
  let condition: ExpressionPlan;
  if (instruction.kind === "jumpIfFalse") condition = instruction.condition;
  else if (instruction.kind === "loopStart") condition = instruction.expression;
  else throw new Error(`Instruction ${index} has no condition.`);
  const code = fileExpression(generation, condition, index, depth);
  const check = booleanCheck(
    generation.pool,
    "condition",
    generation.labels.condition(condition),
    generation.table.place(index, condition.span),
    code.value,
  );
  const site = instructionSite(
    generation,
    index,
    instruction.kind === "loopStart" ? "while test" : "test",
  );
  return {
    statements: [
      ...visitCode(generation, site, index),
      ...code.statements,
      check,
      ...wayCode(generation, site, index, code.value),
    ],
    value: code.value,
  };
}

/**
 * A `repeat` or `for` loop's `loopStart` at `index`, labelled `label`: its expression evaluated once, then checked by
 * its entry at the expression's place, where its faults stand, before the loop's state is installed; and each
 * round's update, both before the body, then, where the expression may make a block due, its due code at the place
 * the round leads to (`wayPlaces`): past the loop, its state ended, or in the round taken.
 */
function loopCode(
  generation: Generation,
  index: number,
  depth: number,
  label: string,
): { readonly entry: readonly string[]; readonly round: readonly string[] } {
  const instruction = generation.plan.instructions[index]!;
  if (instruction.kind !== "loopStart") throw new Error(`Instruction ${index} starts no loop.`);
  if (instruction.loopKind === "while")
    throw new Error(`Instruction ${index} is a while's loopStart.`);
  const { expression, loopId } = instruction;
  // The way out when no round is left, which ends the loop's state.
  const ended = endedCode(generation, index, instruction.target);
  // A due check follows each `loopStart`; only the first round's evaluates the expression, which may make one due.
  const ways =
    blockStartAfter(generation.plan.instructions, index, generation.waits) === "way"
      ? wayPlaces(instruction, index)
      : null;
  const whenTrue = ways === null ? [] : dueCode(ways[0]);
  const whenFalse = ways === null ? [] : dueCode(ways[1]);
  const state = (part: string): string => {
    const slot = generation.frameSlots.get(`loop:${loopId}:${part}`);
    if (slot === undefined) throw new Error(`regionSlots lists no ${part} for loop ${loopId}.`);
    return slot;
  };
  const code = fileExpression(generation, expression, index, depth);
  const place = generation.table.place(index, expression.span);
  const subject = planLabel(expression, generation.plan);
  // The loop's entry visits its `loopStart`; each round asks to visit it again (`t.round`).
  const traced = generation.marks !== null;
  const visitPlace = traced ? generation.table.place(index) : -1;
  const evaluation = [
    ...visitCode(generation, instructionSite(generation, index, "entry"), index),
    ...code.statements,
  ];
  if (instruction.loopKind === "repeat") {
    const remaining = state("remaining");
    const over = `${remaining} === 0`;
    return {
      entry: [
        ...evaluation,
        `${remaining} = ${entryCode(generation.pool, "repeatCount", { label: subject }, place, code.value)};`,
      ],
      round: [
        ...roundCode(generation, index, over),
        ...exitCode(over, label, [...ended, ...whenFalse]),
        `${remaining} -= 1;`,
        ...openedCode(generation, index),
        ...whenTrue,
      ],
    };
  }
  const { variable, valueVariable } = instruction;
  const access = (name: string): VariableAccess => {
    const declared = generation.names.declaredAt(index).find((each) => each.name === name);
    if (declared === undefined) throw new Error(`Loop ${loopId} declares no ${name}.`);
    return variableAccess(generation, declared.id, index);
  };
  const bound = (name: string): string => access(name).read;
  const bind = (name: string, value: string): string => access(name).store(value);
  const source = state("source");
  const position = state("position");
  const over = `${position} >= ${source}.length`;
  const facts = { label: subject, variable, valueVariable: valueVariable ?? null };
  const names = [variable, ...(valueVariable === undefined ? [] : [valueVariable])];
  const loopValues: string[] = traced
    ? names.map((name) => {
        const declared = generation.names.declaredAt(index).find((each) => each.name === name)!;
        return tracedLoopValue(
          instructionSite(generation, index, "bind"),
          generation.pool,
          visitPlace,
          name,
          ownerOf(generation, declared),
          bound(name),
          source,
          position,
        );
      })
    : names.flatMap((name, nth) => writeCode(generation, index, "undefined", bound(name), nth));
  return {
    entry: [
      ...evaluation,
      `${source} = ${entryCode(generation.pool, "forSource", facts, place, code.value)};`,
      `${position} = 0;`,
    ],
    // Each bind's loop value, key then value, read back from its variable, before the round clears its cells.
    round: [
      ...roundCode(generation, index, over),
      ...exitCode(over, label, [...ended, ...whenFalse]),
      ...openedCode(generation, index),
      // Once bound, the round's cells are set to `null`, so the source references no value a round took. A single
      // variable's number keeps its cell: it references nothing, and one `null` in a list of non-integer numbers makes
      // V8 box the whole array. A key and value pair's cells are always set.
      ...(valueVariable === undefined
        ? [
            bind(
              variable,
              `${source}.items === null ? ${source}.start + ${position} : ${source}.items[${position} - ${source}.base]`,
            ),
            ...loopValues,
            `if (typeof ${bound(variable)} !== "number") ${source}.items[${position} - ${source}.base] = null;`,
          ]
        : [
            bind(variable, `${source}.items[2 * (${position} - ${source}.base)]`),
            bind(valueVariable, `${source}.items[2 * (${position} - ${source}.base) + 1]`),
            ...loopValues,
            `${source}.items[2 * (${position} - ${source}.base)] = null;`,
            `${source}.items[2 * (${position} - ${source}.base) + 1] = null;`,
          ]),
      `${position} += 1;`,
      ...whenTrue,
    ],
  };
}

/**
 * The call that stands for the instruction whose form `refusal` names (`control.ts`'s hooks), under `unadmitted:
 * "stop"` (`unadmittedStatement`). Any other exception, or any refusal without the option, is thrown again.
 */
function unadmittedCall(generation: Generation, refusal: unknown): string {
  if (!generation.stop || !(refusal instanceof GenerationRefused)) throw refusal;
  return unadmittedStatement(generation, refusal);
}

/** `rt.unadmitted(K, P);`: `K` the form and instruction `refusal` names, `P` that instruction's place. */
function unadmittedStatement(generation: Generation, refusal: GenerationRefused): string {
  const constant = { form: refusal.form, instruction: refusal.instruction };
  return `${unadmittedCode(generation.pool, constant, generation.table.place(refusal.instruction))};`;
}
