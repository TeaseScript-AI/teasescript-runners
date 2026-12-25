// Loads a package as the counted form of its program (`src/compiler/javascript/meter.ts`), with the runtime library
// watched where the script compares values and reads the clock.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { PackageFolder } from "../playground/package-folder.js";
import { compileProject } from "../src/compiler.js";
import { generateJavaScript } from "../src/compiler/javascript/generate.js";
import { PlanControlFlow } from "../src/plan/control-flow.js";
import { loadInstructionPlan } from "../src/plan/load.js";
import type { InstructionPlan } from "../src/plan/model.js";
import {
  type BuildTable,
  type GeneratedBuild,
  loadBuild,
  type ProgramParts,
} from "../src/runtime/chain/build.js";
import type { GeneratedLibrary } from "../src/runtime/entries/library.js";
import { serializeValidatedRuntimeJson } from "../src/runtime/snapshot/checkpoint-json.js";
import { Meter } from "./meter.js";
import { Wording } from "./earlier.js";
import { Knowledge } from "./knowledge.js";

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
}

export interface Script {
  readonly name: string;
  readonly plan: InstructionPlan;
  readonly build: GeneratedBuild<GeneratedLibrary>;
  readonly meter: Meter;
  readonly flow: PlanControlFlow;
  readonly watch: { current: Watch | null };
  /** The instruction of each place of the generated table. */
  readonly placeInstruction: readonly number[];
  readonly knowledge: Knowledge;
  readonly warnings: readonly Warning[];
  readonly wording: Wording;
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
  readonly table: BuildTable;
  readonly warnings: readonly Warning[];
}

export class DoesNotCompile extends Error {}

const COMPARES = new Set(["==", "!=", "<", "<=", ">", ">="]);
const CLOCK_KINDS = new Set(["date", "time", "datetime"]);

function filesOf(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" }).sort();
}

/** Which build of the compiler and the runtime this is, so that no kept compilation outlives a change to either. */
function buildStamp(): string {
  const hash = createHash("sha256");
  for (const file of filesOf(BUILT))
    if (file.endsWith(".js")) {
      const { size, mtimeMs } = statSync(join(BUILT, file));
      hash.update(`${file} ${size} ${mtimeMs}\n`);
    }
  return hash.digest("hex");
}

/** Compiles `path`, a package folder or one `.tease` file, or takes the same compilation from `cache`. */
export async function loadScript(path: string, cache: string): Promise<Script> {
  const started = performance.now();
  const { sources, images } = statSync(path).isFile()
    ? { sources: [{ path: "main.tease", source: readFileSync(path, "utf8") }], images: [] }
    : await new PackageFolder(path).scan();
  const key = createHash("sha256")
    .update(JSON.stringify([sources, images]))
    .update(buildStamp())
    .digest("hex")
    .slice(0, 24);
  mkdirSync(cache, { recursive: true });
  const stored = join(cache, `${key}.json`);
  const code = join(cache, `${key}.mjs`);
  if (!existsSync(stored)) {
    const compiled = compileProject(sources, { images });
    if (compiled.plan === null) {
      const error = compiled.diagnostics.find(({ severity }) => severity === "error")!;
      throw new DoesNotCompile(
        `${error.code} ${error.path}:${error.span.start.line}: ${error.message}`,
      );
    }
    const program = generateJavaScript(compiled.plan, { form: "counted" });
    writeFileSync(code, program.module);
    const kept: Kept = {
      plan: serializeValidatedRuntimeJson(compiled.plan),
      table: program.table,
      warnings: compiled.diagnostics.map((found) => ({
        code: found.code,
        path: found.path,
        line: found.span.start.line,
        message: found.message,
      })),
    };
    writeFileSync(stored, JSON.stringify(kept));
  }
  // EVIDENCE: the file under this key was written above, from a `Kept`; `loadBuild` checks the table once more.
  const { plan: text, table, warnings } = JSON.parse(readFileSync(stored, "utf8")) as Kept;
  const loaded = loadInstructionPlan(text);
  if (loaded.kind !== "valid") throw new Error("The cached plan does not load.");
  const { plan } = loaded;
  // EVIDENCE: `COUNTED_PROGRAM_HEAD` writes `program(rt, m)` as the module's default export.
  const module = (await import(pathToFileURL(code).href)) as {
    default(rt: GeneratedLibrary, m: Meter): ProgramParts;
  };
  const watch: Script["watch"] = { current: null };
  const flow = new PlanControlFlow(plan);
  const meter = new Meter(plan.instructions.length, loopHeads(flow));
  const build = loadBuild<GeneratedLibrary>(plan, table, (rt) =>
    module.default(watched(rt, watch), meter),
  );
  return {
    name: basename(path).replace(/\.tease$/u, ""),
    plan,
    build,
    meter,
    flow,
    watch,
    placeInstruction: table.places.map(({ instruction }) => instruction),
    knowledge: new Knowledge(plan, flow),
    warnings,
    wording: new Wording(sources),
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

/** The session's library with its comparisons, text methods and clock fields told to the watch. It changes no result. */
function watched(rt: GeneratedLibrary, watch: Script["watch"]): GeneratedLibrary {
  return {
    ...rt,
    binary: (constant, place, left, right) => {
      const result = rt.binary(constant, place, left, right);
      if (watch.current !== null && typeof result === "boolean" && COMPARES.has(constant.operator))
        watch.current.compare(place, constant.operator, left, right, result);
      return result;
    },
    method: (constant, place, receiver, args, handle) => {
      const result = rt.method(constant, place, receiver, args, handle);
      if (watch.current !== null && typeof receiver === "string")
        watch.current.text(place, constant.name, receiver, args, result);
      return result;
    },
    property: (constant, place, value, handle) => {
      const result = rt.property(constant, place, value, handle);
      if (watch.current !== null && typeof result === "number" && CLOCK_KINDS.has(kindOf(value)))
        watch.current.clock(constant.name, result);
      if (watch.current !== null && typeof value === "string")
        watch.current.text(place, constant.name, value, [], result);
      return result;
    },
  };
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
