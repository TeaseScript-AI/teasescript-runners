import type { PlanControlFlow } from "./control-flow.js";
import { lastingIdOf } from "../lasting-id.js";
import { decrypts } from "../lock-rules.js";
import {
  expressionPlanChildren,
  methodReceiver,
  storedLoad,
  temporaryRead,
} from "./expression-children.js";
import { isOperandDraw, rangedDuration, timerDraws } from "./instruction-draws.js";
import {
  instructionExpressions,
  storeTarget,
  transferDestination,
  type ValueStore,
  valueStore,
} from "./instruction-expressions.js";
import {
  type AssignmentTargetPlan,
  type ExpressionPlan,
  type Instruction,
  type InstructionPlan,
  type PlanSourceLocation,
} from "./model.js";
import type { Variable } from "./names.js";
import type { PlanAnalyses } from "./plan-analyses.js";
import type { DebugTable } from "./generated-table.js";
import type { ProgramSite, SiteOf, SiteRow, SlotRow, TableFacts } from "./program-facts.js";
import { sayStagesSelectively } from "./say-staging.js";
import type { RegionSlot } from "./slot-order.js";
import { tableSpan } from "./table-spans.js";

/** The facts of a plan for its table, from its `analyses`; `place` gives the table's place of an operand. */
export function tableFacts(analyses: PlanAnalyses, place: OperandPlace): TableFacts {
  const { flow, names, layout, slotsOf } = analyses;
  const { plan } = flow;
  const handles = new Map(layout.handles.map(({ play, temporary }) => [play, temporary]));
  const sites = (from: number, to: number): readonly SiteRow[] =>
    plan.instructions.slice(from, to).map((instruction, offset) => {
      const at = from + offset;
      return { span: tableSpan(instruction.span), ...siteFacts(analyses, at, handles, place) };
    });
  // (the functions follow the order of their files)
  const functions: TableFacts["files"][number]["functions"][number][][] = plan.files.map(() => []);
  for (const definition of plan.functions)
    functions[flow.fileOf(definition.entryInstruction)]!.push({
      name: definition.name,
      ...lastingIdOf(definition),
      ...(definition.higherLevel === true ? { higherLevel: true } : {}),
      slots: slotRows(slotsOf({ kind: "function", functionId: definition.id })),
      sites: sites(definition.entryInstruction, definition.endInstruction),
    });
  return {
    files: plan.files.map((file, at) => ({
      path: file.path,
      ...lastingIdOf(file),
      tags: file.tags,
      labels: [...new Set(file.labels.map(({ instruction }) => instruction))].sort((a, b) => a - b),
      slots: slotRows(slotsOf({ kind: "root", file: at })),
      sites: sites(file.startInstruction, file.rootEndInstruction),
      functions: functions[at]!,
    })),
    variables: names.variables.map((variable) => variableRow(flow, variable)),
    images: plan.images,
    release: plan.release,
    storageTypes: plan.storageTypes,
    boundaries: layout.boundaries,
    untaken: layout.untaken,
    draws: analyses.draws.flatMap(({ instruction, kind, span }) =>
      isOperandDraw(kind) ? [{ kind, at: place(instruction, span) }] : [],
    ),
  };
}

function variableRow(flow: PlanControlFlow, variable: Variable): TableFacts["variables"][number] {
  const { name, kind } = variable;
  const { kind: opener, at } = variable.scope;
  switch (kind) {
    case "root":
      return { kind, name, ...lastingIdOf(variable), at };
    case "local":
      return { kind, name, scope: { kind: opener, at } };
    case "parameter":
    case "self":
      return { kind, name, functionId: flow.functionOf(at)!.id };
    case "loop":
      return { kind, name, loop: at };
  }
}

function slotRows(slots: readonly RegionSlot[]): readonly SlotRow[] {
  const rows: SlotRow[] = [];
  let marked: number | null = null;
  for (const slot of slots)
    switch (slot.kind) {
      case "variable":
        rows.push({ kind: slot.kind, variable: slot.variable.id });
        break;
      case "temporary":
        rows.push({ kind: slot.kind, id: slot.id, holds: slot.holds });
        break;
      case "loop":
        // (its parts stand together)
        if (marked !== slot.loopId) rows.push({ kind: slot.kind });
        marked = slot.loopId;
        break;
      case "record":
        rows.push({ kind: "variable", variable: slot.fields[0]!.id });
    }
  return rows;
}

/** The place of an operand of instruction `at`, by its span, which registers it where the code has not. */
type OperandPlace = (at: number, span: PlanSourceLocation) => number;

/** The reads of a prepared reference in the plan's expressions that a method is called on. */
export function methodReceivers(
  { instructions }: InstructionPlan,
  place: OperandPlace,
): DebugTable["receivers"] {
  return instructions.flatMap((instruction, at) =>
    receiversIn(instruction).map(({ temporaryId, span }) => ({
      at: place(at, span),
      temporary: temporaryId,
    })),
  );
}

/** The reads of a prepared reference in `instruction`'s expressions that are a method call's receiver. */
function receiversIn(instruction: Instruction) {
  const reads: NonNullable<ReturnType<typeof methodReceiver>>[] = [];
  const pending = [...instructionExpressions(instruction)];
  for (let expression = pending.pop(); expression !== undefined; expression = pending.pop()) {
    const receiver = methodReceiver(expression);
    if (receiver !== null) reads.push(receiver);
    // One by one: a wide list's children exceed the native argument limit as spread arguments.
    for (const child of expressionPlanChildren(expression)) pending.push(child);
  }
  return reads;
}

type WithoutSpan<Site> = Site extends unknown ? Omit<Site, "span"> : never;

/** The facts of instruction `at`, but its span; `handles`: the temporary of each play whose blocks wait for its handle. */
function siteFacts(
  { flow, layout, shares, parameterAt }: PlanAnalyses,
  at: number,
  handles: ReadonlyMap<number, number>,
  placed: OperandPlace,
): WithoutSpan<ProgramSite> {
  const { instructions } = flow.plan;
  const instruction = instructions[at]!;
  const place = ({ span }: ExpressionPlan) => placed(at, span);
  const optional = (operand: ExpressionPlan | null) => (operand === null ? null : place(operand));
  const captures = () => {
    const [block] = flow.handlersOf(at);
    // (`planNames` gives a variable its place in its list as its ID)
    return block === undefined ? [] : shares.get(block)!.variables.map(({ id }) => id);
  };
  const { kind } = instruction;
  switch (instruction.kind) {
    case "declareGlobal":
      return {
        kind: instruction.kind,
        name: instruction.name,
        ...lastingIdOf(instruction),
        declaredIn: instruction.file,
        loaded: loaded(instruction, place),
      };
    case "declareSpeaker":
      return {
        kind: instruction.kind,
        name: instruction.name,
        ...lastingIdOf(instruction),
        declaredIn: instruction.file,
      };
    case "declareBinding":
      return { kind: instruction.kind, loaded: loaded(instruction, place) };
    case "assign":
      return {
        kind: instruction.kind,
        loaded: loaded(instruction, place),
        index: indexTemporary(instruction.target),
      };
    case "validateAssignmentTarget":
      return { kind: instruction.kind, index: indexTemporary(instruction.target) };
    case "jumpIfFalse":
    case "jump":
    case "goto":
      return { kind: instruction.kind, target: instruction.target };
    case "loopStart":
      return { kind: instruction.kind, loopKind: instruction.loopKind, target: instruction.target };
    case "storeTemporary": {
      const load = storedLoad(instruction.value);
      const next = valueStore(instructions[at + 1]);
      return {
        kind: instruction.kind,
        probe: instruction.defaultTemporary === undefined || load === null ? null : place(load),
        checks:
          next !== null && temporaryRead(next.value) === instruction.temporaryId
            ? checksOf(next)
            : null,
      };
    }
    case "callFunction": {
      const parameters = parameterAt.get(instruction.functionId)!;
      return {
        kind: instruction.kind,
        functionId: instruction.functionId,
        arguments: instruction.arguments.map(({ parameterName }) => parameters.get(parameterName)!),
        destination: instruction.destinationTemporary,
      };
    }
    case "say":
      return {
        kind: instruction.kind,
        waits: layout.waitsAt(at),
        selective: sayStagesSelectively(instruction),
        text: instruction.textTemporary ?? null,
        presentation:
          instruction.presentation === null ? null : temporaryRead(instruction.presentation),
      };
    case "wait":
      return {
        kind: instruction.kind,
        command: instruction.command,
        ranged: rangedDuration(instruction) === null ? null : place(instruction.duration),
      };
    case "startTimer":
      return {
        kind: instruction.kind,
        block: instruction.handlerFunctionId,
        duration: place(instruction.duration),
        draws: timerDraws(instruction),
        captures: captures(),
      };
    case "showPermanentButton":
      return {
        kind: instruction.kind,
        block: instruction.handlerFunctionId,
        persist: instruction.persist,
        captures: captures(),
      };
    case "playMedia": {
      const { repeat } = instruction;
      return {
        kind: instruction.kind,
        media: instruction.media,
        async: instruction.async,
        file: place(instruction.file),
        repeat:
          repeat.kind === "value"
            ? { kind: repeat.kind, value: place(repeat.value) }
            : repeat.kind === "times"
              ? { kind: repeat.kind, count: place(repeat.count) }
              : { kind: repeat.kind },
        startAt: optional(instruction.startAt),
        endAt: optional(instruction.endAt),
        volume: optional(instruction.volume),
        cues: instruction.cues.map((cue) => ({
          kind: cue.kind,
          offset: place(cue.offset),
          block: cue.functionId,
        })),
        finish: instruction.finishFunctionId,
        captures: captures(),
        handle: handles.get(at) ?? null,
      };
    }
    case "interaction":
      return { kind: instruction.kind, destination: instruction.destinationTemporary };
    case "capture":
      return { kind: instruction.kind, destination: instruction.destinationTemporary };
    case "fileStore":
      return { kind: instruction.kind, call: fileStoreCall(instruction) };
    case "lock": {
      const { call, passwordField: field } = instruction;
      return {
        kind: instruction.kind,
        call: decrypts(call) ? { kind: call, key: instruction.key !== null } : { kind: call },
        password:
          field !== null
            ? field.hint === null
              ? "field"
              : "hintedField"
            : instruction.password === null
              ? null
              : "written",
      };
    }
    case "transfer":
      return {
        kind: instruction.kind,
        mode: instruction.mode,
        destination: transferDestination(instruction),
      };
    case "setDefaultSpeaker":
    case "copyPlayerProfile":
    case "enterScope":
    case "leaveScope":
    case "prepareReference":
    case "validateCallReceiver":
    case "evaluate":
    case "loopControl":
    case "prepareSaySpeaker":
    case "prepareSayContextualSpeaker":
    case "prepareSayText":
    case "prepareInteractionSpeaker":
    case "clearTemporary":
    case "clearTemporaries":
    case "bindSuppliedParameter":
    case "beginFunctionDefaults":
    case "prepareParameterDefault":
    case "bindDefaultParameter":
    case "enterFunctionBody":
    case "returnValue":
    case "returnVoid":
    case "showImage":
    case "showCamera":
    case "hideCamera":
    case "storageWrite":
    case "stopAudio":
    case "end":
    case "exit":
      return { kind: instruction.kind };
  }
  instruction satisfies never;
  throw new Error(`An instruction of kind '${String(kind)}' has no facts.`);
}

function fileStoreCall({
  call,
  files,
  expected,
}: Extract<Instruction, { readonly kind: "fileStore" }>): SiteOf<"fileStore">["call"] {
  switch (call) {
    case "fileFromBase64":
    case "fileToBase64":
    case "hashFile":
      return { kind: call };
    case "toJson":
      return { kind: call, files: files !== null };
    case "fromJson":
      return { kind: call, files: files !== null, expected: expected ?? null };
  }
}

function checksOf(store: ValueStore) {
  return { typeCheck: store.typeCheck ?? null, partChecks: store.partChecks ?? null };
}

function loaded(store: ValueStore, place: (operand: ExpressionPlan) => number) {
  const load = storedLoad(store.value);
  return load === null ? null : { load: place(load), checks: checksOf(store) };
}

function indexTemporary(target: AssignmentTargetPlan): number | null {
  const { element } = storeTarget(target);
  return element === null ? null : temporaryRead(element.index);
}
