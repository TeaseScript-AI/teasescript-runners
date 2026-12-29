import type { Instruction } from "./model.js";

/** A part of a message or a question, prepared in `temporary` before the message or question itself. */
type PreparedPart = { readonly temporary: number } & (
  | { readonly part: "sayText" }
  /** The speaker a message is shown by: the one its command names, `null` for the default one. */
  | { readonly part: "saySpeaker"; readonly name: string | null }
  /** Whom a message's text reads as `speaker`: the one prepared in `shownBy`. */
  | { readonly part: "textSpeaker"; readonly shownBy: number }
  /** Whom a question's texts read as `speaker`: the one its command names, `null` for the default one. */
  | { readonly part: "questionSpeaker"; readonly name: string | null }
);

/** The part that an instruction prepares, `null` for any other one: every kind is named, so a new one is decided here. */
export function preparedPart(instruction: Instruction): PreparedPart | null {
  switch (instruction.kind) {
    case "prepareSaySpeaker":
      return {
        part: "saySpeaker",
        temporary: instruction.destinationTemporary,
        name: instruction.speaker,
      };
    case "prepareSayText":
      return { part: "sayText", temporary: instruction.destinationTemporary };
    case "prepareSayContextualSpeaker":
      return {
        part: "textSpeaker",
        temporary: instruction.destinationTemporary,
        shownBy: instruction.speakerTemporary,
      };
    case "prepareInteractionSpeaker":
      return {
        part: "questionSpeaker",
        temporary: instruction.destinationTemporary,
        name: instruction.speaker,
      };
    case "declareGlobal":
    case "declareSpeaker":
    case "setDefaultSpeaker":
    case "copyPlayerProfile":
    case "enterScope":
    case "leaveScope":
    case "declareBinding":
    case "prepareReference":
    case "validateAssignmentTarget":
    case "assign":
    case "validateCallReceiver":
    case "evaluate":
    case "jumpIfFalse":
    case "jump":
    case "loopStart":
    case "loopControl":
    case "storeTemporary":
    case "clearTemporary":
    case "clearTemporaries":
    case "callFunction":
    case "bindSuppliedParameter":
    case "beginFunctionDefaults":
    case "prepareParameterDefault":
    case "bindDefaultParameter":
    case "enterFunctionBody":
    case "returnValue":
    case "returnVoid":
    case "say":
    case "wait":
    case "startTimer":
    case "showImage":
    case "showCamera":
    case "hideCamera":
    case "showPermanentButton":
    case "storageWrite":
    case "playMedia":
    case "stopAudio":
    case "interaction":
    case "capture":
    case "fileStore":
    case "lock":
    case "goto":
    case "transfer":
    case "end":
    case "exit":
      return null;
  }
  instruction satisfies never;
  return null;
}
