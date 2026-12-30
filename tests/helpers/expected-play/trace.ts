import { captureExternalData } from "../../../src/external-data-capture.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  type BuildTable,
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { RuntimeCapabilities } from "../../../src/runtime/host-data/capabilities.js";
import type { ActionCompletionOptions } from "../../../src/runtime/operations/complete-action.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { checkedTable } from "../generated-play/checked-table.js";
import { emittedEntries, missingFrom } from "../generated-play/emitted-calls.js";
import { PlayHost } from "../generated-play/fixtures.js";
import type { ComparedSession, OperationResult } from "../generated-play/generated-side.js";
import type { HostOperation } from "../generated-play/play.js";
import { type PlainData, projectEvents, projectRecord } from "../generated-play/record.js";
import type { WaitingFixture } from "../generated-waiting/waiting-side.js";
import { waitingSide } from "../generated-waiting/waiting-side.js";
import { canonicalText } from "../runtime-state-comparison.js";

// Layer one of the expected plays (`expected-play.ts` is layer two): a play of generated code on the production session
// (`src/runtime/chain/`), given its operations, and its trace projected (`projectRecord` over `waitingSide`'s state, and
// the call stack). It checks nothing against stored data, so a test may compare a trace with values it states itself.

/** An operation a play applies, as `Play` decides one (`HostOperation` without its `answers`). */
export type PlayOperation =
  | { readonly kind: "run" }
  | {
      readonly kind: "observeTime";
      readonly nowMs: number;
      readonly reports: Extract<HostOperation, { kind: "observeTime" }>["reports"];
    }
  | {
      readonly kind: "completeAction";
      readonly request: Readonly<Record<string, unknown>>;
      /**
       * The kinds of captured media the host admits for this completion, of the references it hands out (`PlayHost`),
       * where they are not `PlayHost`'s own admission; `null`, no admission given.
       */
      readonly admission?: readonly string[] | null;
    }
  | { readonly kind: "updateInteraction"; readonly request: Readonly<Record<string, unknown>> }
  | { readonly kind: "reportMediaLoad"; readonly mediaId: number; readonly report: unknown }
  | { readonly kind: "pressPermanentButton"; readonly buttonId: number };

/**
 * An operation, or a function that makes it from the trace of the operations before it, for an input only a play gives:
 * the id of the action the last operation left pending, a media id, a button id.
 */
export type PlayStep = PlayOperation | ((before: readonly OperationTrace[]) => PlayOperation);

/** What a play runs: a module's text and its table, or a waiting fixture. */
export type PlayProgram =
  { readonly module: string; readonly table: unknown } | { readonly fixture: WaitingFixture };

/** The most operations a play's driver (`more`) gives: a play past them does not end. */
const MORE_LIMIT = 200;

/**
 * What an operation gave: its events, outcome, the suspended action, the call stack, and the projected state after.
 * For a step that is a function, `operation` is the operation it made.
 */
export interface OperationTrace {
  readonly operation: PlayOperation;
  readonly events: PlainData;
  readonly outcome: PlainData;
  readonly interrupt: PlainData;
  readonly calls: PlainData;
  readonly state: PlainData;
}

export interface PlayTrace {
  /** The projected state of the fresh session, before the first operation. */
  readonly start: PlainData;
  readonly operations: readonly OperationTrace[];
  /**
   * `halted` or `failed`, the session's status after the last operation when it is one of them; else `running`: the
   * operations ended before the session did.
   */
  readonly ending: "halted" | "failed" | "running";
  /** The bindings of main's root activation at the end, as plain data; `null` for a continued play. */
  readonly variables: PlainData;
  /** The last failure's code and message, or `null`. */
  readonly failure: { readonly code: string; readonly message: string } | null;
  /** The fresh session's inputs, as the play was given them. */
  readonly fresh: FreshRuntimeOptions;
}

/** Restored or forked at every stop: `waitingSide`'s own ways, each of which checks the save it continues from. */
export interface Continuation {
  readonly restoreAtStops?: boolean;
  readonly forkRestored?: boolean;
  readonly forkAtStops?: boolean;
}

/**
 * The build of `program` for `plan`: the table captured and checked (`checkedTable`); the names the text reads from
 * `rt` read before the import, a text that reads no `rt.fault` (the waiting form's catch) refused; the default export
 * required a function; at the program's call, those names checked against the session's library, reached or not. A
 * fixture's build is `loadBuild`'s.
 */
export async function loadPlay(
  plan: InstructionPlan,
  program: PlayProgram,
): Promise<GeneratedBuild<GeneratedLibrary>> {
  if ("fixture" in program)
    return loadBuild(plan, program.fixture.table, program.fixture.program, { unadmitted: "stop" });
  const files = plan.files.map((file) => file.path).join(", ");
  const captured = captureExternalData(program.table, "table");
  if (!captured.ok)
    throw new TypeError(
      `A generated table must be plain data: ${captured.failure.kind} at ${captured.failure.path}.`,
    );
  checkedTable(captured.value, plan);
  let names: ReadonlyMap<string, boolean>;
  try {
    names = emittedEntries(program.module);
  } catch (error) {
    throw new TypeError(`A generated module of ${files}: ${String(error)}`);
  }
  if (!names.has("fault"))
    throw new TypeError(
      `The module of ${files} is not in the waiting form: it reads no rt.fault, which each region's catch calls.`,
    );
  const module: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(program.module).toString("base64")}`
  );
  if (
    typeof module !== "object" ||
    module === null ||
    !("default" in module) ||
    typeof module.default !== "function"
  )
    throw new TypeError("A generated module's default export must be its program function.");
  // EVIDENCE: the default export is the module's `program(rt)`, checked a function above; the build checks the rest.
  const programFunction = module.default as ProgramFunction<GeneratedLibrary>;
  // EVIDENCE: validation: the captured table, checked by `checkedTable` and by `loadBuild`, which reads each field.
  const table = captured.value as BuildTable;
  return loadBuild(
    plan,
    table,
    (rt, d) => {
      const missing = missingFrom(names, new Map(Object.entries(rt)));
      if (missing.length > 0)
        throw new TypeError(
          `A generated module of ${files} reads what the runtime library does not have: ${missing.join(", ")}.`,
        );
      return programFunction(rt, d);
    },
    Object.hasOwn(table, "unadmitted") ? { unadmitted: "stop" } : {},
  );
}

/**
 * The play of `operations` on a fresh session of `build`, each step made when its turn comes, with host functions from
 * `host` (called once), then the operations `more` makes from the trace so far until it gives `null`, and its trace.
 * With `continued`, the session is saved and continued at every stop as `waitingSide` does it, and the trace has no
 * variables (`null`): the session `waitingSide` ends on is its own.
 */
export function playTrace(input: {
  readonly build: GeneratedBuild<GeneratedLibrary>;
  readonly fresh: FreshRuntimeOptions;
  readonly operations: readonly PlayStep[];
  /** After `operations`: the next operation from the trace so far, or `null`; past `MORE_LIMIT` the play throws. */
  readonly more?: (before: readonly OperationTrace[]) => PlayOperation | null;
  readonly host?: () => RuntimeCapabilities["builtins"];
  readonly continued?: Continuation;
}): PlayTrace {
  const builtins = input.host?.();
  const session: GeneratedRuntimeSession = createFreshGeneratedSession(
    input.build,
    input.fresh,
    builtins,
  );
  const side = waitingSide(session, input.build, { ...input.continued, builtins });
  const host = new PlayHost();
  const start = projected({ events: [], outcome: null }, side).state;
  const operations: OperationTrace[] = [];
  const traced = (operation: PlayOperation): OperationTrace => {
    const record = projected(apply(side, operation, host), side);
    return {
      operation,
      events: record.events,
      outcome: record.outcome,
      interrupt: record.interrupt,
      calls: JSON.parse(canonicalText(side.calls?.() ?? [])),
      state: record.state,
    };
  };
  for (const step of input.operations)
    operations.push(traced(typeof step === "function" ? step(operations.slice()) : step));
  for (let count = 0; input.more !== undefined; count += 1) {
    const operation = input.more(operations.slice());
    if (operation === null) break;
    if (count === MORE_LIMIT)
      throw new Error(`A play's driver gave more than ${MORE_LIMIT} operations: it does not end.`);
    operations.push(traced(operation));
  }
  // EVIDENCE: invariant: `projectRecord`'s state is a projected snapshot, an object with `status` and `failure`.
  const last = (operations.at(-1)?.state ?? start) as {
    readonly status: string;
    readonly failure: { readonly code: string; readonly message: string } | null;
  };
  const root = input.continued === undefined ? session.inspectState().chain[0] : undefined;
  return {
    start,
    operations,
    ending: last.status === "halted" || last.status === "failed" ? last.status : "running",
    variables: root === undefined ? null : projectEvents(root.bindings),
    failure:
      last.failure === null ? null : { code: last.failure.code, message: last.failure.message },
    fresh: input.fresh,
  };
}

function projected(result: OperationResult, side: ComparedSession) {
  return projectRecord({ events: result.events, outcome: result.outcome, ...side.state() });
}

/** `operation` applied to `side`. */
export function apply(
  side: ComparedSession,
  operation: PlayOperation,
  host: PlayHost,
): OperationResult {
  switch (operation.kind) {
    case "run":
      return side.run();
    case "observeTime":
      return side.observeTime(operation.nowMs, operation.reports);
    case "completeAction":
      return side.completeAction(operation.request, admitted(operation.admission, host));
    case "updateInteraction":
      return side.updateInteraction(operation.request);
    case "reportMediaLoad":
      return side.reportMediaLoad(operation.mediaId, operation.report);
    case "pressPermanentButton":
      return side.pressPermanentButton(operation.buttonId);
  }
}

/** A completion's options: `PlayHost`'s admission, none (`null`), or one of `host`'s references of `kinds` only. */
export function admitted(
  kinds: readonly string[] | null | undefined,
  host: PlayHost,
): ActionCompletionOptions {
  if (kinds === undefined) return { capturedMedia: host.admission };
  if (kinds === null) return {};
  return {
    capturedMedia: {
      holds: (reference, kind) => kinds.includes(kind) && host.admission.holds(reference, kind),
    },
  };
}
