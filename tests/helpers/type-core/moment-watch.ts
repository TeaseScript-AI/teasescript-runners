import assert from "node:assert/strict";

import type {
  AssignmentStatement,
  CallArgument,
  CallExpression,
  Expression,
  ForStatement,
  ParenthesizedExpression,
} from "../../../src/ast.js";
import { compileProjectWithBackend, type CompileOptions } from "../../../src/compiler.js";
import { unwrap } from "../../../src/expression-children.js";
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
import type { PlaceId, TypeTerm } from "../../../src/type-inference/graph.js";
import { type ValueKind, valueKindOf } from "../../../src/values/value-kinds.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { emittedBuild } from "./emitted-build.js";
import type { SourceFile } from "../type-core-analysis.js";

/*
 * The moment table against real runs. The script compiles as always, with one more check at each place in it that hands a
 * value on (`storesOf`), which the generated module makes through its library: there each real value is set against the
 * table's answer for the expression that gave it, and for the place that takes it where that has no written type. What
 * this does not see: the last section of the walk's README.
 */

/**
 * At how many places of a script that hand a value on (`storesOf`) its run set one against a known answer, however often it
 * came there, and why it did not at the others.
 */
export interface Handed {
  readonly compared: number;
  /** The table answers `not known`. */
  readonly notKnown: number;
  /** The run never came there. */
  readonly notReached: number;
  /** `storesOf` lays no check there. */
  readonly noCheck: number;
}

/** A value given to a place: the expression's place in the program, and the place's. */
interface Given {
  readonly at: string;
  readonly value: PlaceId;
  readonly into: PlaceId | null;
  /** The check the plan has there without the watch. */
  readonly own: TypeCheckPlan | undefined;
}

export interface Watched {
  /** `null` where the script has no plan. */
  readonly handed: Handed | null;
  /** How many comparisons a run made: each value that came, for its expression and for its place, and each of its parts. */
  readonly values: number;
  /** The expressions whose values a run brought. */
  readonly came: ReadonlySet<PlaceId>;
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

/** What else a caller sees of a run, or has done otherwise in it. */
interface Watching {
  /** In place of the type checker's own; `made` is the table that the run is set against. */
  readonly analyze?: (
    request: Parameters<TypeAnalysisBackend["analyze"]>[0],
    made: { readonly program: CoreProgram; readonly moments: Moments },
  ) => ReturnType<TypeAnalysisBackend["analyze"]>;
  /**
   * Hears of each value that a place of `storesOf` hands on, whatever the table knows: `now`, for the expression that gave
   * it, and `ever`, for the place that takes it, of a written type too, once the value has passed the check there.
   */
  readonly arrived?: (
    when: "now" | "ever",
    place: PlaceId,
    value: SerializableRuntimeValue,
  ) => void;
}

/** What the player answers to an ask of `kind`; `null` where the run ends there. */
function answerTo(kind: string) {
  switch (kind) {
    case "choice":
      return { kind: "selectedOption", optionIndex: 0 };
    case "form":
      return { kind: "submit" };
    case "text":
      return { kind: "submittedText", submittedText: "x" };
    case "number":
      return { kind: "submittedText", submittedText: "1" };
    default:
      return null;
  }
}

/**
 * Compiles and runs `files` to their end, to a stop for a player who does more than answer by `answerTo` and press each
 * permanent button once, or to 200 turns, and sets each value that a place of `storesOf` hands on against the table.
 */
export function watchMoments(
  files: readonly SourceFile[],
  options: CompileOptions &
    Watching & { readonly hostValues?: Record<string, SerializableRuntimeValue> } = {},
): Watched {
  const { hostValues = {}, analyze, arrived, ...compile } = options;
  const given: Given[] = [];
  let noCheck = 0;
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
      const outcome = analyze?.(request, { program, moments }) ?? CORE_BACKEND.analyze(request);
      const { checked } = outcome;
      const runtimeChecks = new Map(checked.runtimeChecks);
      for (const handed of storesOf(program)) {
        if (handed === null) {
          noCheck += 1;
          continue;
        }
        const [site, value, into] = handed;
        // (the plan is made of the source, where the program reads an identity function's call as its argument)
        // EVIDENCE: invariant: a site's counterpart is its copy, or the call that stands where an expression may.
        const source = program.identity.sourceOf(site) as RuntimeCheckSite;
        given.push({ ...value, into, own: runtimeChecks.get(source) });
        runtimeChecks.set(source, {
          type: { kind: "string" },
          place: `${LABEL}${given.length - 1}`,
        });
      }
      return { checked: { ...checked, runtimeChecks }, facts: () => outcome.facts() };
    },
  };
  const unwatched = (refused: readonly string[]): Watched => ({
    handed: null,
    values: 0,
    came: new Set(),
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
  /** By its number in `given`, whether the table knew an answer for a value the run brought. */
  const known = new Map<number, boolean>();
  const came = new Set<PlaceId>();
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
          const index = Number(check.place.slice(LABEL.length));
          const { at, value: from, into, own } = given[index]!;
          const real = toCanonical(value);
          const before = values;
          came.add(from);
          arrived?.("now", from, real);
          set(at, real, (path) => moments!.now(from, path));
          const passed = own === undefined ? value : library.typeCheck(own, place, value);
          if (into !== null) {
            arrived?.("ever", into, real);
            // (of a written type the plan's own check holds the place to it, and a lack there is no fault of the table)
            if (writtenOf(program!, into) === null)
              set(`${at}, stored`, real, (path) => moments!.mayHold(into, path));
          }
          known.set(index, known.get(index) === true || values > before);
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
  const pressed = new Set<number>();
  for (let turns = 0; session.view().status === "waiting" && turns < 200; turns += 1) {
    const view = session.view();
    const shown = session.permanentButtonProjection().find((each) => !pressed.has(each.buttonId));
    if (shown !== undefined) {
      pressed.add(shown.buttonId);
      session.pressPermanentButton(shown.buttonId);
      session.run();
      continue;
    }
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
    if (to === Infinity) {
      // (nothing is left to wait for but the player)
      const action = view.foregroundAction;
      if (action?.kind !== "interaction") break;
      const payload = answerTo(action.ui.kind);
      if (payload === null) break;
      session.completeAction({
        actionId: action.actionId,
        actionKind: "interaction",
        interactionKind: action.interactionKind,
        payload,
      });
      session.run();
      continue;
    }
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
  const compared = [...known.values()].filter(Boolean).length;
  return {
    handed: {
      compared,
      notKnown: known.size - compared,
      notReached: given.length - known.size,
      noCheck,
    },
    values,
    came,
    wrong: [...wrong],
    ended: failure?.code ?? status,
    refused,
    moments,
    program,
  };
}

type Ask = (path: readonly string[]) => HoldsNow | MayHold;

/**
 * Whether a value of `kind` may be there by `answer`.
 *
 * @public (`tools/moment-table/play.mjs` loads this file by a path it is given, not by an import)
 */
export function allows(answer: HoldsNow | MayHold, kind: ValueKind): boolean {
  if (answer.answer !== "known") return answer.answer === "not known";
  // (what no value passes a test to is there for the code alone: a value there is one too many)
  const kinds = answer.unmet ? [] : answer.kinds;
  return answer.outside || kinds.includes(kind) || (kind === "integer" && kinds.includes("number"));
}

/** How many of a value's parts have a known answer, and those of a kind the answer lacks. */
function unlike(
  value: SerializableRuntimeValue,
  ask: Ask,
  path: readonly string[],
): readonly [number, readonly (readonly [readonly string[], string, string])[]] {
  const answer = ask(path);
  if (answer.answer === "not known") return [0, []];
  const kind = valueKindOf(value);
  if (!allows(answer, kind)) {
    const kinds = answer.answer === "nothing" || answer.unmet ? [] : answer.kinds;
    return [1, [[path, kind, kinds.join("|") || "nothing"]]];
  }
  let count = 1;
  const refused: (readonly [readonly string[], string, string])[] = [];
  for (const [step, part] of partsOf(value)) {
    const [parts, wrong] = unlike(part, ask, [...path, step]);
    count += parts;
    refused.push(...wrong);
  }
  return [count, refused];
}

/**
 * The parts of a value, each with the step that leads to it.
 *
 * @public (`tools/moment-table/play.mjs` loads this file by a path it is given, not by an import)
 */
export function partsOf(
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

/**
 * Each `let`, assignment to a whole variable, `return`, argument and parameter's default, with its value and the place
 * that takes it; and `null` alone for a value handed on where no check can be laid: a global's start value, a store into
 * a part, an `add` or `addAll` and a `for`'s variable, whose checks the runtime makes itself or not at all.
 */
function* storesOf(
  program: CoreProgram,
): Generator<readonly [RuntimeCheckSite, Pick<Given, "at" | "value">, PlaceId | null] | null> {
  const takers = takersOf(program);
  const takerOf = ({ value }: Pick<Given, "value">): PlaceId | null => takers.get(value) ?? null;
  for (const [file, { program: tree }] of program.files.entries()) {
    const given = (
      expression: Expression | AssignmentStatement,
    ): Pick<Given, "at" | "value"> | null => {
      // (as the program's stores have it: parentheses, and an identity function's call that it reads so, are no place)
      const { span } = expression.kind === "assignmentStatement" ? expression : unwrap(expression);
      const value = placeAt(program, file, span);
      const { line } = expression.span.start;
      return value === undefined
        ? null
        : { at: `${file}:${line} ${textOf(program, file, expression)}`, value };
    };
    const pending: unknown[] = [tree];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      if (typeof node !== "object" || node === null) continue;
      // EVIDENCE: invariant: `site` is read only where its kind is one of a statement's or an expression's.
      const site = node as RuntimeCheckSite | ForStatement | ParenthesizedExpression;
      for (const [key, child] of Object.entries(node)) if (key !== "span") pending.push(child);
      if (site.kind === "callExpression" && callsScript(program, file, site))
        for (const argument of site.arguments) {
          const value = given(argument.value);
          yield value === null ? null : [argument, value, takerOf(value)];
        }
      if (site.kind === "parenthesizedExpression") {
        const relayed = relayedBy(program, file, site);
        const value = given(site.expression);
        if (relayed !== null && value !== null) yield [relayed.argument, value, relayed.parameter];
        continue;
      }
      if (site.kind === "forStatement") {
        yield null;
        if (site.valueVariable !== null) yield null;
        continue;
      }
      if (isUnchecked(site)) yield null;
      const expression = handedOn(site);
      if (expression === null) continue;
      const value = given(expression);
      yield value === null ? null : [site, value, takerOf(value)];
    }
  }
}

/** The expression whose value `site` hands on; a `+=` itself, for what it makes. */
function handedOn(site: RuntimeCheckSite): Expression | AssignmentStatement | null {
  switch (site.kind) {
    case "letStatement":
      return site.initializer;
    case "assignmentStatement":
      if (site.target.kind !== "identifier") return null;
      return site.operator === "=" ? site.value : site;
    case "returnStatement":
      return site.value;
    case "functionParameter":
      return site.defaultValue;
    default:
      return null;
  }
}

function callsScript(program: CoreProgram, file: number, call: CallExpression): boolean {
  const value = placeAt(program, file, call.span);
  return value !== undefined && program.callSites.has(value);
}

/** Whether `site` hands a value on that the watcher lays no check at. */
function isUnchecked(site: RuntimeCheckSite): boolean {
  if (site.kind === "globalStatement") return true;
  if (site.kind === "assignmentStatement") return site.target.kind !== "identifier";
  if (site.kind !== "callExpression") return false;
  const callee = unwrap(site.callee);
  return callee.kind === "propertyAccessExpression" && /^add(All)?$/.test(callee.property.name);
}

/** What a whole variable, parameter or result has for a written type, `null` for none; `undefined` for another place. */
function writtenOf(program: CoreProgram, place: PlaceId): TypeTerm | null | undefined {
  const { kind } = program.place(place);
  const whole = kind.kind === "binding" || kind.kind === "parameter" || kind.kind === "result";
  return whole ? kind.written : undefined;
}

/** The variable, parameter or result that takes the whole of each value. */
function takersOf(program: CoreProgram): ReadonlyMap<PlaceId, PlaceId> {
  const takers = new Map<PlaceId, PlaceId>();
  const take = (value: PlaceId | null, into: PlaceId | undefined): void => {
    if (value === null || into === undefined) return;
    if (writtenOf(program, into) !== undefined) takers.set(value, into);
  };
  for (const c of program.constraints) {
    if (c.kind === "store") take(c.value, c.into);
    else if (c.kind === "return") take(c.value, program.functions[c.fn]?.result);
  }
  for (const call of program.callSites.values())
    call.eachArgument((_, parameter, value) => take(value, parameter));
  return takers;
}

/** The argument and the parameter of an identity function's call, where the program reads parentheses in its place. */
function relayedBy(
  program: CoreProgram,
  file: number,
  parentheses: ParenthesizedExpression,
): { readonly argument: CallArgument; readonly parameter: PlaceId | null } | null {
  const call = program.identity.sourceOf(parentheses);
  if (call.kind !== "callExpression" || call.callee.kind !== "identifier") return null;
  const { name } = call.callee;
  const named = program.functions.filter((each) => each.name === name);
  const relay = named.find(({ site }) => site.file === file) ?? named[0];
  const [argument] = call.arguments;
  if (argument === undefined || relay === undefined) return null;
  const parameter = relay.parameters[0]!;
  return { argument, parameter };
}

const textOf = (
  program: CoreProgram,
  file: number,
  { span }: Expression | AssignmentStatement,
): string => program.textAt({ file, start: span.start.offset, end: span.end.offset });

/** The value that a `let` of `name` takes. */
export function givenTo(program: CoreProgram, name: string): PlaceId | undefined {
  for (const c of program.constraints) {
    if (c.kind !== "store" || c.how !== "initializer") continue;
    const { kind } = program.place(c.into);
    if (kind.kind === "binding" && kind.name === name) return c.value;
  }
  return undefined;
}

/** The variable or parameter called `name`. */
export function placeNamed(program: CoreProgram, name: string): PlaceId | undefined {
  const at = program.ownPlaces.findIndex(
    ({ kind }) => (kind.kind === "binding" || kind.kind === "parameter") && kind.name === name,
  );
  return at < 0 ? undefined : at;
}
