// What a program reads from outside: a value of the save or JSON. This is the one place that knows by which entries of
// the library that goes and what they give, a default that is owed and one that completes what was read included. The
// watches on kinds and on names both go by it.
import type { InstructionPlan } from "../src/plan/model.js";
import type { ProgramPlace } from "../src/plan/program-facts.js";
import type { DefaultPair } from "../src/runtime/entries/calls.js";
import type { GeneratedLibrary } from "../src/runtime/entries/library.js";
import type { NativeValue } from "../src/runtime/native/values/native-value.js";

export interface Reading {
  readonly word: "load" | "fromJson";
  /** Where it stands in the source, whichever entry gives what it reads. */
  readonly place: number;
  /** The key of a `load`, and "" of JSON. */
  readonly key: string;
  /** What it gives the program; `undefined` where the engine says that its default is owed. */
  readonly value: NativeValue | undefined;
  /**
   * Whether the default had its part in `value`: this is then told after the same read without a value. Of a `load` it is
   * told only where the default runs no instructions of its own (`storageDefault`, not `storageLoadedDefault`).
   */
  readonly isCompleted: boolean;
}

/** `library`, of a session that is being made, with each reading told to `read`, which gives the value to go on with. */
export function tellingReadings(
  { instructions }: InstructionPlan,
  places: readonly ProgramPlace[],
  library: GeneratedLibrary,
  read: (reading: Reading) => NativeValue | undefined,
): GeneratedLibrary {
  const { storageLoad, storageDefault, builtin, fileStore, acceptDefault } = library;
  /** Tells what an entry `given` first; `isPaired`: it also says whether its default is owed. */
  const first = (
    word: Reading["word"],
    place: number,
    key: string,
    given: NativeValue | DefaultPair,
    isPaired: boolean,
  ): NativeValue | DefaultPair => {
    // EVIDENCE: `isPaired` is what makes these entries give a `DefaultPair`.
    const [was, isOwed] = isPaired ? (given as DefaultPair) : [given as NativeValue, false];
    const value = read({ word, place, key, value: isOwed ? undefined : was, isCompleted: false });
    if (isOwed || value === undefined) return given;
    return isPaired ? [value, false] : value;
  };
  return Object.assign(library, {
    storageLoad: (constant, place, key) => {
      const given = storageLoad(constant, place, key);
      return typeof key === "string"
        ? first("load", place, key, given, constant.defaulted === true)
        : given;
    },
    storageDefault: (constant, place, key, record, fallback) => {
      const value = storageDefault(constant, place, key, record, fallback);
      if (typeof key === "string")
        read({ word: "load", place: constant.load, key, value, isCompleted: true });
      return value;
    },
    builtin: (constant, place, args) => {
      const given = builtin(constant, place, args);
      return constant.name === "fromJson"
        ? first("fromJson", place, "", given, constant.defaulted === true)
        : given;
    },
    fileStore: (constant, place, given, files) => {
      const result = fileStore(constant, place, given, files);
      const instruction = instructions[places[place]!.instruction];
      if (instruction?.kind !== "fileStore" || instruction.call !== "fromJson") return result;
      if (typeof result === "object" && result !== null && "yield" in result) return result;
      return first("fromJson", place, "", result, instruction.defaultTemporary !== null);
    },
    acceptDefault: (constant, place, record, fallback) => {
      const value = acceptDefault(constant, place, record, fallback);
      // Only a `fromJson` that can complete what it read names its call.
      if (constant.call !== undefined)
        read({ word: "fromJson", place: constant.call, key: "", value, isCompleted: true });
      return value;
    },
  } satisfies Partial<GeneratedLibrary>);
}
