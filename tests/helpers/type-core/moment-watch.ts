import assert from "node:assert/strict";

import type { AssignmentStatement, CallExpression, Expression } from "../../../src/ast.js";
import { compileProjectWithBackend, type CompileOptions } from "../../../src/compiler.js";
import type { TypeCheckPlan } from "../../../src/plan/model.js";
import type { ProgramFunction } from "../../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { toCanonical } from "../../../src/runtime/native/values/codec.js";
import { runtimeTimedWork } from "../../../src/runtime/operations/timed-work.js";
import type { RuntimeCheckSite, TypeAnalysisBackend } from "../../../src/type-inference/backend.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { DefinitionIndex } from "../../../src/type-inference/core/definitions.js";
import {
  type HoldsNow,
  type MayHold,
  type Moments,
  momentsOf,
} from "../../../src/type-inference/core/moments/moments.js";
import { CoreProgram, placeAt } from "../../../src/type-inference/core/program.js";
import { propertyStep } from "../../../src/type-inference/core/projection-steps.js";
import type { PlaceId } from "../../../src/type-inference/graph.js";
import { valueKindOf } from "../../../src/values/value-kinds.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { emittedBuild } from "./emitted-build.js";
import type { SourceFile } from "../type-core-analysis.js";

/*
 * The moment table against real runs. The script compiles as always, with one more check at each value it stores, passes
 * or returns, which the generated module makes through its library: there each real value is set against the table's
 * answer for the expression that gave it, and for the place that takes it.
 */

/** A value given to a place: the expression's place in the program, and the place's. */
interface Given {
  readonly at: string;
  readonly value: PlaceId;
  readonly into: PlaceId | null;
  /** The check the plan has there without the watch. */
  readonly own: TypeCheckPlan | undefined;
}

export interface Watched {
  /** How many values a run set against a known answer. */
  readonly values: number;
  /** The values the table does not allow, each with its place and the answer. */
  readonly wrong: readonly string[];
  /** How the run ended; `null` where the script has no plan. */
  readonly ended: string | null;
  readonly refused: readonly string[];
  readonly moments: Moments | null;
  readonly program: CoreProgram | null;
}

const LABEL = "moment ";
/** How long each sound and video plays. */
const MEDIA_MS = 10_000;

/** Compiles and runs `files` to their end, or to a stop only a player ends, and sets each value against the table. */
export function watchMoments(
  files: readonly SourceFile[],
  options: CompileOptions & { readonly hostValues?: Record<string, SerializableRuntimeValue> } = {},
): Watched {
  const given: Given[] = [];
  let program: CoreProgram | null = null;
  let moments: Moments | null = null;
  const backend: TypeAnalysisBackend = {
    name: "core",
    analyze(request) {
      const files = request.files.map(({ source, picks, ...file }) => {
        assert.ok(source !== undefined && picks !== undefined);
        return { ...file, source, picks };
      });
      program = new CoreProgram({ ...request, files });
      program.index();
      moments = momentsOf(program, new DefinitionIndex(program));
      const outcome = CORE_BACKEND.analyze(request);
      const { checked } = outcome;
      const runtimeChecks = new Map(checked.runtimeChecks);
      for (const [site, value, into] of storesOf(program)) {
        given.push({ ...value, into, own: runtimeChecks.get(site) });
        runtimeChecks.set(site, { type: { kind: "string" }, place: `${LABEL}${given.length - 1}` });
      }
      return { checked: { ...checked, runtimeChecks }, facts: () => outcome.facts() };
    },
  };
  const { hostValues = {}, ...compile } = options;
  const unwatched = (refused: readonly string[]): Watched => ({
    values: 0,
    wrong: [],
    ended: null,
    refused,
    moments,
    program,
  });
  let compiled: ReturnType<typeof compileProjectWithBackend>;
  try {
    const globals = [...(compile.globals ?? []), ...Object.keys(hostValues)];
    compiled = compileProjectWithBackend(files, { ...compile, globals }, backend);
  } catch (error) {
    if (error instanceof CandidateOutsideSlice) return unwatched([error.message]);
    throw error;
  }
  const { plan, diagnostics } = compiled;
  const refused = diagnostics.flatMap(({ severity, code, span }) =>
    severity === "error" ? [`${code} at line ${span.start.line}`] : [],
  );
  if (plan === null) return unwatched(refused);
  let values = 0;
  const wrong = new Set<string>();
  const set = (at: string, value: SerializableRuntimeValue, ask: Ask): void => {
    const [asked, refused] = unlike(value, ask, []);
    values += asked;
    for (const [path, kind, answer] of refused)
      wrong.add(`${at}${path.length === 0 ? "" : ` .${path.join(".")}`}: ${kind}, not ${answer}`);
  };
  const build = emittedBuild(plan);
  const watching: ProgramFunction<GeneratedLibrary> = (library, stops) =>
    build.program(
      {
        ...library,
        typeCheck(check, place, value) {
          if (!check.place.startsWith(LABEL)) return library.typeCheck(check, place, value);
          const { at, value: from, into, own } = given[Number(check.place.slice(LABEL.length))]!;
          const real = toCanonical(value);
          set(at, real, (path) => moments!.now(from, path));
          const passed = own === undefined ? value : library.typeCheck(own, place, value);
          if (into !== null) set(`${at}, stored`, real, (path) => moments!.mayHold(into, path));
          return passed;
        },
      },
      stops,
    );
  const session = createFreshGeneratedSession(
    { ...build, program: watching },
    { seed: 1, globals: hostValues, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 },
  );
  session.run();
  for (let turns = 0; session.view().status === "waiting" && turns < 200; turns += 1) {
    const view = session.view();
    const playing = session.mediaPlaybackProjection().filter(({ state }) => state === "running");
    const unloaded = playing.find(({ loaded }) => !loaded);
    if (unloaded !== undefined) {
      session.reportMediaLoad(unloaded.mediaId, { kind: "loaded", durationMs: MEDIA_MS });
      session.run();
      continue;
    }
    const now = view.currentSessionTimeMs;
    const due = runtimeTimedWork(view).map(({ deadlineMs }) => Math.max(deadlineMs, now));
    const to = Math.min(...due, ...playing.map(() => now + MEDIA_MS / 10));
    if (to === Infinity) break;
    const progress = playing.map((media) => ({
      mediaId: media.mediaId,
      segment: media.segment,
      progressMs: Math.min(
        media.reportedProgressMs + to - now,
        media.terminalProgressMs ?? Infinity,
      ),
    }));
    session.observeTime(to, progress);
    session.run();
  }
  const { status, failure } = session.view();
  return { values, wrong: [...wrong], ended: failure?.code ?? status, refused, moments, program };
}

type Ask = (path: readonly string[]) => HoldsNow | MayHold;

/** How many of a value's parts have a known answer, and those of a kind the answer lacks. */
function unlike(
  value: SerializableRuntimeValue,
  ask: Ask,
  path: readonly string[],
): readonly [number, readonly (readonly [readonly string[], string, string])[]] {
  const answer = ask(path);
  if (answer.answer === "not known") return [0, []];
  const kind = valueKindOf(value);
  // (what no value passes a test to is there for the code alone: a value there is one too many)
  const kinds = answer.answer === "nothing" || answer.unmet ? [] : answer.kinds;
  const allowed =
    (answer.answer === "known" && answer.outside) ||
    kinds.includes(kind) ||
    (kind === "integer" && kinds.includes("number"));
  if (!allowed) return [1, [[path, kind, kinds.join("|") || "nothing"]]];
  let count = 1;
  const refused: (readonly [readonly string[], string, string])[] = [];
  for (const [step, part] of partsOf(value)) {
    const [parts, wrong] = unlike(part, ask, [...path, step]);
    count += parts;
    refused.push(...wrong);
  }
  return [count, refused];
}

function partsOf(
  value: SerializableRuntimeValue,
): readonly (readonly [string, SerializableRuntimeValue])[] {
  if (typeof value !== "object" || value === null) return [];
  if (value.kind === "list" || value.kind === "set")
    return value.items.map((item) => ["element", item]);
  if (value.kind === "dict") return value.entries.map((entry) => ["element", entry.value]);
  if (value.kind === "object")
    return value.properties.map((property) => [propertyStep(property.name), property.value]);
  return [];
}

/** Each statement and argument that hands a value on, with that value and the place that takes the whole of it. */
function* storesOf(
  program: CoreProgram,
): Generator<readonly [RuntimeCheckSite, Pick<Given, "at" | "value">, PlaceId | null]> {
  for (const [file, { program: tree }] of program.files.entries()) {
    const given = (expression: Expression): Pick<Given, "at" | "value"> | null => {
      const value = placeAt(program, file, expression.span);
      const { line } = expression.span.start;
      return value === undefined
        ? null
        : { at: `${file}:${line} ${textOf(program, file, expression)}`, value };
    };
    const pending: unknown[] = [tree];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      if (typeof node !== "object" || node === null) continue;
      // EVIDENCE: invariant: `site` is read only where its kind is one of a statement's or an expression's.
      const site = node as RuntimeCheckSite;
      for (const [key, child] of Object.entries(node)) if (key !== "span") pending.push(child);
      if (site.kind === "callExpression" && callsScript(program, file, site))
        for (const argument of site.arguments) {
          const value = given(argument.value);
          if (value !== null) yield [argument, value, null];
        }
      const expression = handedOn(site);
      const value = expression === null ? null : given(expression);
      if (value !== null) yield [site, value, takerOf(program, file, site)];
    }
  }
}

function handedOn(site: RuntimeCheckSite): Expression | null {
  switch (site.kind) {
    case "letStatement":
      return site.initializer;
    case "assignmentStatement":
      return isWhole(site) ? site.value : null;
    case "returnStatement":
      return site.value;
    default:
      return null;
  }
}

function callsScript(program: CoreProgram, file: number, call: CallExpression): boolean {
  const value = placeAt(program, file, call.span);
  return value !== undefined && program.callSites.has(value);
}

const isWhole = ({ operator, target }: AssignmentStatement): boolean =>
  operator === "=" && target.kind === "identifier";

function takerOf(program: CoreProgram, file: number, site: RuntimeCheckSite): PlaceId | null {
  // (of a written type the plan's own check holds the place to it, and a lack there is no fault of the table)
  if (site.kind !== "letStatement" || site.typeAnnotation !== null) return null;
  const { start } = site.span;
  const taken = program.places.find(
    ({ kind, site: at }) =>
      kind.kind === "binding" &&
      kind.name === site.name.name &&
      at?.file === file &&
      at.start === start.offset,
  );
  return taken?.id ?? null;
}

const textOf = (program: CoreProgram, file: number, { span }: Expression): string =>
  program.textAt({ file, start: span.start.offset, end: span.end.offset });

/** The value that a `let` of `name` takes. */
export function givenTo(program: CoreProgram, name: string): PlaceId | undefined {
  for (const c of program.constraints) {
    if (c.kind !== "store" || c.how !== "initializer") continue;
    const { kind } = program.place(c.into);
    if (kind.kind === "binding" && kind.name === name) return c.value;
  }
  return undefined;
}
