// Loads a package as the counted form of its program (`src/compiler/javascript/meter.ts`), with the runtime library
// watched where the script compares values, reads the clock, or does what a value can break.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { PackageFolder } from "../playground/package-folder.js";
import { generateJavaScript } from "../src/compiler/javascript/generate.js";
import type { Look } from "../src/compiler/javascript/model.js";
import { PlanControlFlow } from "../src/plan/control-flow.js";
import { loadInstructionPlan } from "../src/plan/load.js";
import type { InstructionPlan } from "../src/plan/model.js";
import { readPackagePath } from "../src/project-paths.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
  type ProgramParts,
} from "../src/runtime/chain/build.js";
import type { GeneratedLibrary } from "../src/runtime/entries/library.js";
import { createFreshGeneratedSession } from "../src/runtime/chain/session.js";
import { NativeSet } from "../src/runtime/native/values/native-set.js";
import { NativeDict, type NativeValue } from "../src/runtime/native/values/native-value.js";
import { serializeValidatedRuntimeJson } from "../src/runtime/snapshot/checkpoint-json.js";
import { type Call, printOf, type Site } from "./acts.js";
import { compileConcluding, type Concluded, expected, type Expected } from "./concluded.js";
import { entriesOf, type EntryFault, entryFaults } from "./enum-data.js";
import { readByKinds, tellingCalls, tellingKinds } from "./kind-stores.js";
import { KindsWatch } from "./kinds-watch.js";
import { Meter } from "./meter.js";
import { NamesWatch, tellingNames } from "./names-watch.js";
import { Wording } from "./earlier.js";
import { tellingReadings } from "./readings.js";
import { Knowledge } from "./knowledge.js";
import { type Risk, Risks } from "./risks.js";
import type { GeneratedTable } from "../src/plan/generated-table.js";

const BUILT = new URL("../src/", import.meta.url).pathname;

/** What the watched library tells the search, called while a script runs. */
export interface Watch {
  compare(place: number, operator: string, left: unknown, right: unknown, result: boolean): void;
  /** A method of a text, or its `length`. */
  text(
    place: number,
    name: string,
    receiver: string,
    args: readonly unknown[],
    result: unknown,
  ): void;
  clock(field: string, value: number): void;
  /** Play came to `risk`, with these values where they are known there. */
  near(risk: Risk, operands: readonly unknown[]): void;
  /** The script looks `value` up among `items`. */
  lookUp(value: unknown, items: Iterable<unknown>): void;
}

export interface Script {
  readonly name: string;
  readonly plan: InstructionPlan;
  readonly build: GeneratedBuild<GeneratedLibrary>;
  readonly meter: Meter;
  readonly flow: PlanControlFlow;
  /** The files whose code a `call` of a file can have led to. */
  readonly calledFiles: ReadonlySet<string>;
  readonly watch: { current: Watch | null };
  /** The instruction of each place of the generated table. */
  readonly placeInstruction: readonly number[];
  readonly knowledge: Knowledge;
  readonly risks: Risks;
  /** The watch on what each place holds. */
  readonly kinds: KindsWatch;
  /** The watch on names that no play held. */
  readonly names: NamesWatch;
  /** What the compiler concluded of each expression that the program tells of. */
  readonly expected: Expected;
  readonly warnings: readonly Warning[];
  /** The mistakes in the data of the enums' entries that the script uses, also where no play comes. */
  readonly entryFaults: readonly EntryFault[];
  readonly wording: Wording;
  /** The call that an instruction makes, as a site names it. */
  readonly callAt: (instruction: number) => Call;
  readonly loadMs: number;
}

interface Warning {
  readonly code: string;
  readonly path: string;
  readonly line: number;
  readonly message: string;
}

/** What the cache keeps of a compilation, beside the module's text. */
interface Kept {
  readonly plan: string;
  readonly table: GeneratedTable;
  readonly warnings: readonly Warning[];
  readonly looks: readonly Look[];
  readonly concluded: Concluded;
  readonly entries: readonly (string | null)[];
}

export class DoesNotCompile extends Error {}

const COMPARES = new Set(["==", "!=", "<", "<=", ">", ">="]);
const CLOCK_KINDS = new Set(["date", "time", "datetime"]);
/** The methods of a list, a set or a dict that look their argument up. */
const LOOKS_UP = new Set(["contains", "count", "get", "indexOf", "lastIndexOf", "remove"]);

function filesOf(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" }).sort();
}

/** Which build this is of all that a kept compilation comes from, so that none outlives a change to that. */
function buildStamp(): string {
  const hash = createHash("sha256");
  const src = filesOf(BUILT).filter((file) => file.endsWith(".js"));
  const own = ["concluded", "engine", "enum-data"].map((name) => `../autoplayer/${name}.js`);
  for (const file of [...src, ...own]) {
    const { size, mtimeMs } = statSync(join(BUILT, file));
    hash.update(`${file} ${size} ${mtimeMs}\n`);
  }
  return hash.digest("hex");
}

/** Compiles `path`, a package folder or one `.tease` file, or takes the same compilation from `cache`. */
export async function loadScript(path: string, cache: string): Promise<Script> {
  const started = performance.now();
  const { sources, images, media, unreadable } = statSync(path).isFile()
    ? {
        sources: [{ path: "main.tease", source: readFileSync(path, "utf8") }],
        images: [],
        media: [],
        unreadable: [],
      }
    : await new PackageFolder(path).scan();
  const key = createHash("sha256")
    .update(JSON.stringify([sources, images, media, unreadable]))
    .update(buildStamp())
    .digest("hex")
    .slice(0, 24);
  mkdirSync(cache, { recursive: true });
  const stored = join(cache, `${key}.json`);
  const code = join(cache, `${key}.mjs`);
  if (!existsSync(stored)) {
    const { compiled, concluded } = compileConcluding(sources, {
      images,
      media,
      unreadableFiles: unreadable,
    });
    if (compiled.plan === null) {
      const error = compiled.diagnostics.find(({ severity }) => severity === "error")!;
      throw new DoesNotCompile(
        `${error.code} ${error.name}:${error.span.start.line + 1}: ${error.message}`,
      );
    }
    const program = generateJavaScript(compiled.plan, { form: "counted" });
    writeFileSync(code, program.module);
    const looks = program.looks!;
    const kept: Kept = {
      plan: serializeValidatedRuntimeJson(compiled.plan),
      table: program.table,
      warnings: compiled.diagnostics.map((found) => ({
        code: found.code,
        path: found.name,
        line: found.span.start.line + 1,
        message: found.message,
      })),
      looks,
      concluded: concluded(compiled.plan, looks),
      entries: entriesOf(compiled.files, compiled.plan),
    };
    writeFileSync(stored, JSON.stringify(kept));
  }
  // EVIDENCE: the file under this key was written above, from a `Kept`; `loadBuild` checks the table.
  const kept = JSON.parse(readFileSync(stored, "utf8")) as Kept;
  const { plan: text, table, warnings } = kept;
  const loaded = loadInstructionPlan(text);
  if (loaded.kind !== "valid") throw new Error("The cached plan does not load.");
  const { plan } = loaded;
  let program: ProgramFunction<GeneratedLibrary> | null = null;
  const build = loadBuild<GeneratedLibrary>(table, (rt) => {
    if (program === null) throw new Error("The generated module was not imported.");
    return program(rt);
  });
  const { places } = build;
  // EVIDENCE: `COUNTED_PROGRAM_HEAD` writes `program(rt, m)` as the module's default export.
  const module = (await import(pathToFileURL(code).href)) as {
    default(rt: GeneratedLibrary, m: Meter): ProgramParts;
  };
  const watch: Script["watch"] = { current: null };
  const flow = new PlanControlFlow(plan);
  const knowledge = new Knowledge(plan, flow, build.calls);
  const risks = new Risks(plan, places, knowledge, flow);
  const kinds = new KindsWatch(plan, flow, places);
  const wording = new Wording(
    sources.map(({ path, source }) => ({ path: readPackagePath(path).name, source })),
  );
  const names = new NamesWatch(
    () => kinds.change !== null,
    (place) => {
      const { instruction, span } = places[place]!;
      return wording.part(plan.files[flow.fileOf(instruction)]!.path, span.so, span.eo);
    },
  );
  const meter = new Meter(plan.instructions.length, loopHeads(flow), kinds);
  program = (rt) => {
    const library = tellingCalls(kinds, watched(rt, watch, risks));
    if (kinds.on || names.on)
      tellingReadings(plan, places, library, (reading) => {
        names.reads(reading);
        return kinds.on ? readByKinds(kinds, plan, places, reading) : reading.value;
      });
    if (names.on) tellingNames(names, library);
    return module.default(kinds.on ? tellingKinds(kinds, places, library) : library, meter);
  };
  /** The functions of the plan's fixed values, out of a session of their own that nobody plays, or `null` without. */
  const fixedValues = (): readonly (() => void)[] | null => {
    let values: readonly (() => void)[] | null = null;
    const taking: typeof build.program = (rt) => {
      const { fixedValues: give } = rt;
      rt.fixedValues = (make) => {
        const made = give(make);
        if (Array.isArray(made)) values = made;
        return made;
      };
      return module.default(rt, meter);
    };
    createFreshGeneratedSession({ ...build, program: taking }, { seed: 1, wallClockMs: 0 });
    return values;
  };
  return {
    name: basename(path).replace(/\.tease$/u, ""),
    plan,
    build,
    meter,
    flow,
    calledFiles: calledFilesOf(flow),
    watch,
    placeInstruction: risks.placeInstruction,
    knowledge,
    risks,
    kinds,
    names,
    expected: expected(kept.looks, kept.concluded, (at) => flow.fileOf(at)),
    warnings,
    entryFaults: plan.fixed.length === 0 ? [] : entryFaults(plan, kept.entries, fixedValues()),
    wording,
    callAt: callsIn(plan, flow, wording),
    loadMs: performance.now() - started,
  };
}

/** The instructions that a later one of the same function can jump back to. */
function loopHeads(flow: PlanControlFlow): readonly number[] {
  const heads = new Set<number>();
  for (let at = 0; at < flow.plan.instructions.length; at += 1)
    for (const { edge, target } of flow.successors(at))
      if (target !== null && target <= at && edge.kind !== "call") heads.add(target);
  return [...heads].sort((a, b) => a - b);
}

/**
 * The session's library with its comparisons, text methods, clock fields and risky places told to the watch. It changes
 * no result. The entries are put into `rt` itself, which its session made for this program alone: every session has its
 * own, and a copy of all its entries took GOD up to 7 % of a play of short sessions.
 */
function watched(rt: GeneratedLibrary, watch: Script["watch"], risks: Risks): GeneratedLibrary {
  const {
    binary,
    method,
    property,
    index: element,
    prepareIndex,
    validateTarget,
    storeIndex,
    builtin,
    list,
    repeatCount,
    wait,
    timer,
    startTimer,
  } = rt;
  /** Tells what comes to `place`, before it runs, where a value can break it. */
  const near = (place: number, first?: unknown, second?: unknown): void => {
    const risk = risks.at[place];
    if (risk !== undefined && risk.applies?.(first) !== false)
      watch.current?.near(risk, [first, second]);
  };
  return Object.assign(rt, {
    binary: (constant, place, left, right) => {
      near(place, left, right);
      const result = binary(constant, place, left, right);
      if (watch.current !== null && typeof result === "boolean" && COMPARES.has(constant.operator))
        watch.current.compare(place, constant.operator, left, right, result);
      return result;
    },
    method: (constant, place, receiver, args, handle) => {
      if (watch.current !== null && typeof receiver === "object" && LOOKS_UP.has(constant.name))
        watch.current.lookUp(args[0], itemsOf(receiver));
      const risk = risks.at[place];
      if (risk !== undefined && risk.applies?.(receiver) !== false)
        watch.current?.near(risk, [receiver, ...args]);
      const result = method(constant, place, receiver, args, handle);
      if (watch.current !== null && typeof receiver === "string")
        watch.current.text(place, constant.name, receiver, args, result);
      return result;
    },
    property: (constant, place, value, handle) => {
      near(place, value);
      const result = property(constant, place, value, handle);
      if (watch.current !== null && typeof result === "number" && CLOCK_KINDS.has(kindOf(value)))
        watch.current.clock(constant.name, result);
      if (watch.current !== null && typeof value === "string")
        watch.current.text(place, constant.name, value, [], result);
      return result;
    },
    index: (constant, place, value, index, handle) => {
      if (watch.current !== null && value instanceof NativeDict)
        watch.current.lookUp(index, itemsOf(value));
      near(place, value, index);
      return element(constant, place, value, index, handle);
    },
    prepareIndex: (constant, place, target, key) => {
      near(place);
      return prepareIndex(constant, place, target, key);
    },
    validateTarget: (constant, place, target, key) => {
      if (typeof key !== "string") near(place, []);
      validateTarget(constant, place, target, key);
    },
    storeIndex: (constant, place, target, key, value) => {
      if (typeof key !== "string") near(place, []);
      storeIndex(constant, place, target, key, value);
    },
    builtin: (constant, place, args) => {
      const risk = risks.at[place];
      if (risk !== undefined) watch.current?.near(risk, args);
      return builtin(constant, place, args);
    },
    list: (constant, place, items) => {
      const risk = risks.choices[place];
      if (risk !== undefined) watch.current?.near(risk, items);
      return list(constant, place, items);
    },
    repeatCount: (constant, place, count) => {
      near(place, count);
      return repeatCount(constant, place, count);
    },
    wait: (constant, place, duration) => {
      near(place, duration);
      wait(constant, place, duration);
    },
    timer: (constant, place, duration, display, label) => {
      near(place, duration);
      timer(constant, place, duration, display, label);
    },
    startTimer: (constant, place, duration, display, label, captures) => {
      near(place, duration);
      return startTimer(constant, place, duration, display, label, captures);
    },
  } satisfies Partial<GeneratedLibrary>);
}

/** The elements of a list or a set, or the keys of a dict. */
function itemsOf(value: NativeValue): Iterable<unknown> {
  if (Array.isArray(value) || value instanceof NativeSet) return value;
  return value instanceof NativeDict ? value.entries.keys() : [];
}

/** The `kind` of a runtime value that has one, else its JavaScript type. */
export function kindOf(value: unknown): string {
  return typeof value === "object" && value !== null && "kind" in value
    ? String(value.kind)
    : typeof value;
}

/** `path:line` of an instruction, its line counted from 1. */
export function lineOf(script: Script, instruction: number): string {
  const { files, instructions } = script.plan;
  return `${files[script.flow.fileOf(instruction)]!.path}:${instructions[instruction]!.span.sl + 1}`;
}

/** `path:line` of a place of the generated table: where its own expression begins, in an instruction of several lines. */
export function lineAt({ build, flow, plan }: Script, place: number): string {
  const { instruction, span } = build.places[place]!;
  return `${plan.files[flow.fileOf(instruction)]!.path}:${span.sl + 1}`;
}

/** `path:line:column` of an instruction, as a draw names its own place. */
export const placeIn = (script: Script, instruction: number): string =>
  `${lineOf(script, instruction)}:${script.plan.instructions[instruction]!.span.sc + 1}`;

/**
 * The site at `place`, `path:line:column`, in code that `chain` led to, whose calls are places of the generated table. In a
 * file that can be called they are not known: which line called it, no chain says. `isWhole`: with a print of each call.
 */
export function siteOf(script: Script, place: string, chain: number | null, isWhole = false): Site {
  const { calledFiles, kinds, wording } = script;
  const site = wording.site(place);
  if (chain === null) return { ...site, by: null };
  const calls = kinds.chains.callsOf(chain).map((call) => script.placeInstruction[call]!);
  const outermost = calls.length === 0 ? place : placeIn(script, calls[0]!);
  if (calledFiles.has(outermost.replace(/:\d+:\d+$/u, ""))) return { ...site, by: null };
  if (calls.length === 0) return site;
  const by = calls.map((call) => {
    const { print, ...where } = script.callAt(call);
    return isWhole ? { ...where, print: print! } : where;
  });
  return { ...site, by };
}

/** What tells of the call at an instruction, each worked out once: a play asks for the same ones over and over. */
function callsIn(plan: InstructionPlan, flow: PlanControlFlow, wording: Wording): Script["callAt"] {
  const known = new Map<number, Call>();
  return (at) => {
    const { so, eo, sl, sc } = plan.instructions[at]!.span;
    const { path } = plan.files[flow.fileOf(at)]!;
    const call = known.get(at) ?? {
      ...wording.site(`${path}:${sl + 1}:${sc + 1}`),
      print: printOf(wording.part(path, so, eo)),
    };
    known.set(at, call);
    return call;
  };
}

/** The paths of the files that a `call` of a file leads to, or a `goto` in one of those. */
function calledFilesOf(flow: PlanControlFlow): ReadonlySet<string> {
  const { files, instructions } = flow.plan;
  const called = new Set<number>();
  for (let before = -1; before < called.size;) {
    before = called.size;
    for (const [id, each] of instructions.entries()) {
      if (each.kind !== "transfer" || (each.mode === "goto" && !called.has(flow.fileOf(id))))
        continue;
      for (const { edge, target } of flow.successors(id))
        if (edge.kind === "transfer") called.add(flow.fileOf(target!));
        // A computed place can be any file.
        else if (edge.kind === "computed") for (const at of files.keys()) called.add(at);
    }
  }
  return new Set([...called].map((at) => files[at]!.path));
}
