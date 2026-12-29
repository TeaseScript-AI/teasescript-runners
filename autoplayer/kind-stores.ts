// Tells the watch on kinds what a program puts into globals and into parts of values, what it reads from outside, and
// which functions it calls, by the entries of the library it is given. What goes into a variable the program tells the
// meter itself (`Meter.write`), as the generated code does that without the library.
import type { InstructionPlan } from "../src/plan/model.js";
import type { BuildTable } from "../src/runtime/chain/build.js";
import type { DefaultPair } from "../src/runtime/entries/calls.js";
import type { GeneratedLibrary } from "../src/runtime/entries/library.js";
import { NativeDict, type NativeValue } from "../src/runtime/native/values/native-value.js";
import { elementsOf, type KindsWatch } from "./kinds-watch.js";
import { type Filling, NOWHERE, type Path, sourceAt } from "./origins.js";

type Target = Parameters<GeneratedLibrary["storeProperty"]>[2];

/** `filling` as a line of the place that the path of `target` led to, and `last` after it: from the last speaker on it. */
function reached(
  { origins }: KindsWatch,
  filling: Filling | undefined,
  target: Target | undefined,
  last: Path,
): Filling | undefined {
  if (filling === undefined || target === undefined) return filling;
  const { speaker, path } = target;
  if (speaker === null && filling.slot === NOWHERE) return filling;
  const steps = speaker === null ? path : path.slice(speaker.depth);
  return origins.at(filling, speaker === null ? filling.slot : `global ${speaker.name}`, [
    ...steps.map((step) => (step.kind === "property" ? step.name : null)),
    ...last,
  ]);
}

/** `read` of what stands somewhere, or `undefined` where nothing does: looking never stops a script. */
function standing(read: () => NativeValue | undefined): NativeValue | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** `library`, of a session that is being made, with its stores told to `kinds`; `rt` reads without telling anyone. */
export function tellingKinds(
  kinds: KindsWatch,
  { instructions }: InstructionPlan,
  { places }: BuildTable,
  library: GeneratedLibrary,
  rt: GeneratedLibrary,
): GeneratedLibrary {
  const { calls, origins } = kinds;
  const at = (place: number): number => places[place]!.instruction;
  const line = (place: number): Filling | undefined => origins.storeAt(at(place));
  const property = (place: number, target: Target, name: string): NativeValue | undefined =>
    standing(() => {
      const holder = rt.referenceValue({}, place, target);
      return typeof holder === "object" && holder !== null && "properties" in holder
        ? holder.properties.get(name)
        : undefined;
    });
  const element = (place: number, target: Target, key: NativeValue): NativeValue | undefined =>
    standing(() => {
      const holder = rt.referenceValue({}, place, target);
      if (Array.isArray(holder)) return holder[Number(key)];
      return holder instanceof NativeDict ? holder.entries.get(String(key)) : undefined;
    });
  /** After a `+=` of the line `filling` that added to the list itself: `added` came behind what `list` held. */
  const joined = (
    filling: Filling | undefined,
    done: boolean,
    list: NativeValue,
    added: NativeValue,
  ): boolean => {
    if (done && Array.isArray(list) && Array.isArray(added))
      kinds.store(filling, list.length > added.length ? list.slice(0, 1) : undefined, added);
    return done;
  };
  /** What an entry that reads `source` gives, for the run to go on with; `paired`: with whether its default is owed. */
  const outside = (
    source: string,
    key: string,
    given: NativeValue | DefaultPair,
    paired: boolean,
  ): NativeValue | DefaultPair => {
    // EVIDENCE: `paired` is what makes these entries give a `DefaultPair`.
    const [value, owed] = paired ? (given as DefaultPair) : [given as NativeValue, false];
    if (owed) return given;
    kinds.reads(source, key, value);
    const now = kinds.swap === null ? value : kinds.swap(source, value);
    return paired ? [now, false] : now;
  };
  return {
    ...library,
    load: (frame) => {
      kinds.calls = calls;
      calls.load(frame);
      return library.load(frame);
    },
    save: (frame, place, values) => {
      kinds.calls = calls;
      calls.save(frame, place);
      library.save(frame, place, values);
    },
    call: (place, args) => {
      calls.call(place);
      return library.call(place, args);
    },
    startTimer: (...given) => {
      const handle = library.startTimer(...given);
      calls.starts(handle);
      return handle;
    },
    showPermanentButton: (...given) => {
      const handle = library.showPermanentButton(...given);
      calls.starts(handle);
      return handle;
    },
    playMedia: (...given) => {
      const handle = library.playMedia(...given);
      calls.starts(handle);
      return handle;
    },
    declareGlobal: (constant, place, value) => {
      library.declareGlobal(constant, place, value);
      kinds.store(line(place), undefined, value);
    },
    declareSpeaker: (constant, place, starts) => {
      const told = starts.map((start, index) => () => {
        const value = start();
        const { name } = constant.properties[index]!;
        kinds.store(origins.starts.get(`${at(place)} ${name}`), undefined, value);
        return value;
      });
      library.declareSpeaker(constant, place, told);
    },
    assignGlobal: (constant, place, value) => {
      const old = standing(() => rt.global(constant, place));
      library.assignGlobal(constant, place, value);
      kinds.store(line(place), old, value);
    },
    storeProperty: (constant, place, target, value) => {
      const old = property(constant.object, target, constant.property);
      library.storeProperty(constant, place, target, value);
      kinds.store(reached(kinds, line(place), target, [constant.property]), old, value);
    },
    storeIndex: (constant, place, target, key, value) => {
      const old = element(constant.object, target, key);
      library.storeIndex(constant, place, target, key, value);
      kinds.store(reached(kinds, line(place), target, [null]), old, value);
    },
    appendGlobal: (constant, place, left, right) =>
      joined(line(place), library.appendGlobal(constant, place, left, right), left, right),
    appendField: (constant, place, record, left, right) =>
      joined(line(place), library.appendField(constant, place, record, left, right), left, right),
    appendSlot: (constant, place, left, right) =>
      joined(line(place), library.appendSlot(constant, place, left, right), left, right),
    appendProperty: (constant, place, target, left, right) =>
      joined(
        reached(kinds, line(place), target, [constant.property]),
        library.appendProperty(constant, place, target, left, right),
        left,
        right,
      ),
    appendIndex: (constant, place, target, key, left, right) =>
      joined(
        reached(kinds, line(place), target, [null]),
        library.appendIndex(constant, place, target, key, left, right),
        left,
        right,
      ),
    method: (constant, place, receiver, args, handle) => {
      const filling = origins.added.get(place);
      // The first alone: the call itself puts more behind it.
      const [first] = filling === undefined ? [] : elementsOf(receiver);
      const result = library.method(constant, place, receiver, args, handle);
      const [value] = args;
      if (filling === undefined || value === undefined) return result;
      const before = filling.within.length === 0 || first === undefined ? first : [first];
      kinds.store(reached(kinds, filling, handle, [null]), before, value);
      return result;
    },
    storageLoad: (constant, place, key) => {
      const given = library.storageLoad(constant, place, key);
      if (typeof key !== "string") return given;
      const source = sourceAt("load", at(place), places[place]!.span.so);
      return outside(source, key, given, constant.defaulted === true);
    },
    storageDefault: (constant, place, key, record, fallback) => {
      const value = library.storageDefault(constant, place, key, record, fallback);
      const { span } = places[constant.load]!;
      if (typeof key === "string" && value !== undefined)
        kinds.reads(sourceAt("load", at(constant.load), span.so), key, value);
      return value;
    },
    builtin: (constant, place, args) => {
      const given = library.builtin(constant, place, args);
      if (constant.name !== "fromJson") return given;
      const source = sourceAt("fromJson", at(place), places[place]!.span.so);
      return outside(source, "", given, constant.defaulted === true);
    },
    fileStore: (constant, place, given, files) => {
      const result = library.fileStore(constant, place, given, files);
      const instruction = instructions[at(place)];
      if (instruction?.kind !== "fileStore" || instruction.call !== "fromJson") return result;
      if (typeof result === "object" && result !== null && "yield" in result) return result;
      const source = sourceAt("fromJson", at(place), instruction.span.so);
      return outside(source, "", result, instruction.defaultTemporary !== null);
    },
  };
}
