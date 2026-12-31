import { suppliedParameter } from "../trace-hooks.js";
import { beforePlace } from "../../../plan/instruction-places.js";
import type { Instruction } from "../../../plan/model.js";
import { entryCode, frameCode, releaseCode, RETURN_VOID } from "../entries.js";
import { GenerationRefused } from "../refusal.js";
import { writeCode } from "../visits.js";
import {
  fileExpression,
  handedSlot,
  instructionSite,
  resultWrite,
  temporarySlot,
  ownerOf,
} from "./instruction-parts.js";
import {
  assignmentCode,
  declarationCode,
  globalDeclarationCode,
  referenceCode,
  targetCode,
  temporaryCode,
} from "./stores.js";
import type { Generation } from "../generation-state.js";
import { sayCode, speakerDeclarationCode } from "./messages.js";
import { askCode, captureCode, reentryCode, storageWriteCode } from "./host-requests.js";
import {
  parameterAccess,
  fileCallCode,
  callCode,
  parameterDeclare,
  defaultCode,
  parameterVariable,
  returnCode,
} from "./calls.js";
import { mediaCode, waitCode, startTimerCode, buttonCode } from "./timers-and-media.js";

/**
 * The closed set of instructions the stage admits besides the constructs (`constructCode`). Every other instruction,
 * and every other form of these, is refused by its kind's name and the form's detail. An instruction's expression slots
 * are its region's, or its say callback's, shared by every instruction there and written by each expression before it
 * reads them (`checkSlotWrites`): a value that outlives an instruction is in a frame slot.
 */
export function instructionCode(
  generation: Generation,
  instruction: Instruction,
  index: number,
  depth: number,
): string[] {
  switch (instruction.kind) {
    // Only a root region's `exit` has an exit row (`resumePlaces`) and an explicit save before it.
    case "exit":
      return [
        ...(generation.region.kind === "root"
          ? [`${frameCode("save", "fr", String(beforePlace(index)), "V()")};`]
          : []),
        `return ${entryCode(generation.pool, "exit", null, generation.table.place(index))};`,
      ];
    case "callFunction":
      return callCode(generation, instruction, index, depth);
    // A callee's entry: a supplied parameter holds its argument in its slot, or its region record's field where a block
    // shares it; an omitted one is unset.
    case "bindSuppliedParameter": {
      const { bound } = parameterAccess(
        generation,
        instruction.functionId,
        instruction.parameterIndex,
        index,
      );
      const declare = `if (${bound}) ${parameterDeclare(generation, instruction, index)}`;
      if (generation.marks === null && !generation.counted) return [declare];
      const access = parameterAccess(
        generation,
        instruction.functionId,
        instruction.parameterIndex,
        index,
      );
      if (generation.counted)
        return [
          declare,
          ...writeCode(generation, index, "undefined", access.read).map(
            (told) => `if (${bound}) ${told}`,
          ),
        ];
      // The supplied parameter's record, from its argument.
      const variable = parameterVariable(
        generation,
        instruction.functionId,
        instruction.parameterIndex,
        index,
      );
      return [
        declare,
        suppliedParameter(
          instructionSite(generation, index, "supplied"),
          generation.pool,
          generation.table.place(index),
          variable.name,
          ownerOf(generation, variable),
          bound,
          access.read,
        ),
      ];
    }
    case "beginFunctionDefaults":
    case "enterFunctionBody":
      return [];
    case "bindDefaultParameter":
      return defaultCode(generation, instruction, index, depth);
    case "returnValue":
      return returnCode(generation, instruction, index, depth);
    case "returnVoid":
      return [RETURN_VOID];
    case "say":
      return sayCode(generation, instruction, index, depth);
    case "wait":
      return waitCode(generation, instruction, index, depth);
    case "startTimer":
      return startTimerCode(generation, instruction, index, depth);
    case "showPermanentButton":
      return buttonCode(generation, instruction, index, depth);
    case "storageWrite":
      return storageWriteCode(generation, instruction, index, depth);
    case "playMedia":
      return mediaCode(generation, instruction, index, depth);
    case "stopAudio":
      return [`${entryCode(generation.pool, "stopAudio", null, generation.table.place(index))};`];
    case "interaction":
      return askCode(generation, instruction, index);
    case "capture":
      return captureCode(generation, instruction, index, depth);
    case "fileStore":
    case "lock":
      return reentryCode(generation, instruction, index, depth);
    case "showCamera": {
      const call = entryCode(
        generation.pool,
        "showCamera",
        { placement: instruction.placement },
        generation.table.place(index),
      );
      const { destinationTemporary } = instruction;
      return destinationTemporary === null
        ? [`${call};`]
        : [
            `${temporarySlot(generation, destinationTemporary, index)} = ${call};`,
            ...resultWrite(generation, destinationTemporary, index),
          ];
    }
    case "hideCamera":
      return [`${entryCode(generation.pool, "hideCamera", null, generation.table.place(index))};`];
    case "prepareInteractionSpeaker": {
      const call = entryCode(
        generation.pool,
        "prepareInteractionSpeaker",
        { speaker: instruction.speaker },
        generation.table.place(index),
      );
      return [`${temporarySlot(generation, instruction.destinationTemporary, index)} = ${call};`];
    }
    case "prepareSayText": {
      const value = fileExpression(generation, instruction.value, index, depth);
      const place = generation.table.place(index, instruction.value.span);
      const call = entryCode(
        generation.pool,
        "prepareSayText",
        { field: instruction.field === true },
        place,
        value.value,
      );
      const stored = [
        `${temporarySlot(generation, instruction.destinationTemporary, index)} = ${call};`,
        ...resultWrite(generation, instruction.destinationTemporary, index),
      ];
      return value.statements.length === 0
        ? stored
        : ["{", ...[...value.statements, ...stored].map((each) => `  ${each}`), "}"];
    }
    case "declareSpeaker":
      return speakerDeclarationCode(generation, instruction, index, depth);
    case "setDefaultSpeaker":
      return [
        `${entryCode(generation.pool, "setDefaultSpeaker", { name: instruction.name }, generation.table.place(index))};`,
      ];
    case "copyPlayerProfile":
      return [
        `${entryCode(generation.pool, "copyPlayerProfile", null, generation.table.place(index))};`,
      ];
    case "prepareSaySpeaker":
      return [
        `${temporarySlot(generation, instruction.destinationTemporary, index)} = ${entryCode(
          generation.pool,
          "prepareSaySpeaker",
          { speaker: instruction.speaker },
          generation.table.place(index),
        )};`,
      ];
    case "prepareSayContextualSpeaker":
      return [
        `${temporarySlot(generation, instruction.destinationTemporary, index)} = ${entryCode(
          generation.pool,
          "prepareSayContextualSpeaker",
          null,
          generation.table.place(index),
          handedSlot(generation, "contextualSpeaker", instruction.speakerTemporary, index),
        )};`,
      ];
    case "declareBinding":
      return declarationCode(generation, instruction, index, depth);
    case "declareGlobal":
      return globalDeclarationCode(generation, instruction, index, depth);
    case "prepareReference":
      return referenceCode(generation, instruction, index, depth);
    // The check of a prepared receiver before its call's arguments run, of the value it leads to then.
    case "validateCallReceiver": {
      const { receiver } = instruction;
      if (receiver.kind !== "preparedReference")
        throw new GenerationRefused("instruction:validateCallReceiver:receiver", index);
      const handle = temporarySlot(generation, receiver.temporaryId, index);
      const place = generation.table.place(index);
      return [
        `${entryCode(generation.pool, "validateReceiver", { method: instruction.method }, place, handle)};`,
      ];
    }
    case "validateAssignmentTarget":
      return targetCode(generation, instruction, index, depth);
    case "assign":
      return instruction.target.kind === "identifier"
        ? assignmentCode(generation, instruction, index, depth)
        : targetCode(generation, instruction, index, depth);
    case "storeTemporary":
      return temporaryCode(generation, instruction, index, depth);
    case "evaluate": {
      const value = fileExpression(generation, instruction.expression, index, depth);
      return value.statements.length === 0
        ? []
        : ["{", ...value.statements.map((line) => `  ${line}`), "}"];
    }
    case "showImage": {
      if (instruction.image === null)
        return [`${entryCode(generation.pool, "hideImage", null, generation.table.place(index))};`];
      const value = fileExpression(generation, instruction.image, index, depth);
      const call = `${entryCode(generation.pool, "showImage", null, generation.table.place(index), value.value)};`;
      return value.statements.length === 0
        ? [call]
        : ["{", ...[...value.statements, call].map((line) => `  ${line}`), "}"];
    }
    // A cleared temporary's slot is unset, as a save requires of a slot whose lifetime ended, a handle's after its
    // release. A handed-off result's destination has no slot named (`frameSlotNames`).
    case "clearTemporary":
    case "clearTemporaries":
      return (
        instruction.kind === "clearTemporary" ? [instruction.temporaryId] : instruction.temporaryIds
      ).flatMap((id) =>
        generation.handles.has(id)
          ? releaseLines(generation, id, index)
          : generation.frameSlots.has(`temporary:${id}`)
            ? [`${temporarySlot(generation, id, index)} = undefined;`]
            : [],
      );
    // Generated code returns what `end` returns; the entry tells a file's closing `end` from a written one by its place.
    case "end":
      return [`return ${entryCode(generation.pool, "end", null, generation.table.place(index))};`];
    // A `goto` of a file hands the driver its destination with no save or clear before it: the driver drops this frame.
    // A file `call` keeps it (`fileCallCode`).
    case "transfer": {
      const { destination } = instruction;
      if (instruction.mode === "call") return fileCallCode(generation, instruction, index, depth);
      const place = generation.table.place(index);
      // A plain or picked destination is the plan's at the place; a computed one is its value, evaluated first.
      if (!("value" in destination))
        return [`return ${entryCode(generation.pool, "gotoFile", null, place)};`];
      const value = fileExpression(generation, destination.value, index, depth);
      const call = `return ${entryCode(generation.pool, "gotoFile", null, place, value.value)};`;
      return value.statements.length === 0
        ? [call]
        : ["{", ...[...value.statements, call].map((line) => `  ${line}`), "}"];
    }
    // A `goto` of a label unsets nothing and ends no loop, though `endedOnWay` gives slots on its way: the driver clears
    // them on `rt.GOTO` (`TransferEntries`' contract), and a jump that fails has not happened.
    case "goto":
      return [
        `return ${entryCode(generation.pool, "gotoLabel", null, generation.table.place(index))};`,
      ];
    // The constructs, which `constructCode` writes around their instructions.
    case "enterScope":
    case "leaveScope":
    case "jump":
    case "jumpIfFalse":
    case "loopStart":
    case "loopControl":
    case "prepareParameterDefault":
      break;
    default:
      instruction satisfies never;
  }
  throw new GenerationRefused(`instruction:${instruction.kind}`, index);
}

/** The release of the handle in temporary `id`, where the plan clears it, and the unset of its slot. */
function releaseLines(generation: Generation, id: number, index: number): string[] {
  const slot = temporarySlot(generation, id, index);
  // Its slot is empty where the plan clears it again (a loop's head, each round and after the loop) or where an `and`,
  // `or` or `otherwise` skipped its preparation; there is nothing to release then.
  return [`if (${slot} !== undefined) ${releaseCode(slot)};`, `${slot} = undefined;`];
}
