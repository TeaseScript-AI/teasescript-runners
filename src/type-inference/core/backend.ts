import type { AssignmentStatement, Expression, LetStatement, Statement } from "../../ast.js";
import { sessionDeclarations } from "../../project-globals.js";
import { validateProjectSemantics } from "../../semantic.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "../../diagnostics.js";
import type { SourceSpan } from "../../source.js";
import {
  NO_CORE_CHECKS,
  TypeAnalysisRefused,
  type TypeAnalysisBackend,
  type TypeAnalysisOutcome,
  type TypeAnalysisRequest,
  type SolvedTypeFacts,
  type TypeCheckResult,
  type CoreRuntimeChecks,
} from "../backend.js";
import type { FunctionSignature, SourceSite } from "../graph.js";
import { analyseCore, type Answers, type OccurrenceAnswer } from "./answers.js";
import { BudgetExhausted, type Debit, type WorkLedger } from "./budget.js";
import type { LiftedAdds } from "./check-result/insertions.js";
import {
  asked,
  coreCheckResult,
  coreFacts,
  constantWriteErrors,
  provedErrors,
  settleKnownReads,
  writtenTypeResult,
} from "./check-result/check-result.js";
import { callShapeResult } from "./check-result/call-shapes.js";
import { VALUE_DEPTH } from "./contract-descriptors.js";
import {
  type Answered,
  type Publication,
  publishInvocations,
} from "./check-result/invocation-checks.js";
import { chosenCheck, parameterStore } from "./check-result/chosen-check.js";
import { parkedRefusal, refusalCannotRun } from "./check-result/parked-faults.js";
import { perCallStores, sharedStoreChecks } from "./check-result/per-call-stores.js";
import { outsideParts } from "./consumers/reports/origins.js";
import type { FlowNode } from "./flow-graph.js";
import {
  factSite,
  type FunctionPlaceReason,
  type FunctionPlaceRefusal,
  LIMIT_REASONS,
  SliceIndex,
  OutsideContract,
} from "./check-result/slice-index.js";
import { checkedOnSource, identityView, type IdentityView } from "./identity-view.js";
import { Retained } from "./retained/retained.js";
import type { Item } from "./items.js";
import type { CheckedDiagnostic } from "./result.js";
import { type MessageSource, warningGivesFix } from "./messages.js";
import { runCheckedWarning } from "./messages/run-checked.js";
import { debitedArray, mapped } from "./charged-iteration.js";
import {
  type CallMode,
  type CoreAnalysisRequest,
  type CoreFile,
  type CoreProgram,
  type LaterAnalysis,
  siteKey,
} from "./program.js";
import type { RegionalRequest } from "./region/request.js";
import { WRITTEN_SCALARS } from "./region/eligible.js";
import { type Receiver, receiverIndex } from "./region/receiving.js";
import { bareOf, provedKind } from "./region/producers.js";
import { type SourceGraph, sourceTypes } from "./region/source-type.js";
import {
  type CensusReason,
  type Proofs,
  type RegionalOutput,
  specialize,
} from "./region/specialize.js";
import { analysisRefusal } from "./stop-diagnostics.js";
import {
  hostFunctions,
  isRunChecked,
  outsideSyntax,
  type Outside,
  type RunChecked,
  runChecked,
  speakerNames,
} from "./slice-syntax.js";
import { neverMatching, nullOperands, outsideAnswers } from "./slice-answers.js";
import { keyDeclarations, readsOf, unionCellReads, unionReads } from "./written-union-reads.js";

/*
 * long-comment -- invariant: where each kind of refusal is thrown and how the compiler reports it
 * The coarse core as the compiler's type analysis backend (#5692): complete for a stated slice of the language. A
 * program outside the slice throws `CandidateOutsideSlice` at the first refusal the route establishes, before, during
 * or after the analysis (its syntax's first construct outside the slice, then the answers' first), which the compiler
 * reports as `TSC014` without a plan. One in code that cannot run is a `TSC014` warning instead, where its stage
 * (`meet`) and its place (`refusalCannotRun`) allow it.
 *
 * An analysis past a limit of the compiler is no such refusal: it throws `TypeAnalysisRefused` (ADR 0021 rule 1.10,
 * #2801), which the compiler reports as `TSC012` without a plan, so no stopped analysis reaches the answers' gates; the
 * gates' stop reasons (`LIMIT_REASONS`, #2080) and `limit` go with the stop's machinery. A value past the facts' depth
 * is that limit too, at the value or at the store whose capture met it (`leftSlice`, `outsideSlice`, #6874).
 */

/** A program outside the core's slice, at the first refusal the route establishes (see above). */
export class CandidateOutsideSlice extends Error {
  public constructor(
    /** The project path of the construct's file. */
    readonly path: string,
    /** The construct's site: its file's index in the project and its span's offsets. */
    readonly site: SourceSite,
    /** The construct in words, as the message names it. */
    readonly what: string,
    /** A function place's refusal, by its reason (#2768): the route answers it per call, else over all calls. */
    readonly functionPlace: FunctionPlaceReason | null = null,
  ) {
    super(
      `The candidate type analysis does not cover ${what} yet (${path}, offset ${site.start}).`,
    );
    this.name = "CandidateOutsideSlice";
    this.limit = LIMIT_REASONS.includes(what);
  }
  /** Whether its reason is one the stop's gates or rule (R) decline with (`LIMIT_REASONS`, #2080). */
  readonly limit: boolean;
  /** The errors the refused analysis proved apart from what was refused (`constantWriteErrors`), told in its place. */
  proved: TypeCheckResult | null = null;
}

/** The coarse core's backend, for the stated slice (see above). */
export const CORE_BACKEND: TypeAnalysisBackend = {
  name: "core",
  analyze(request: TypeAnalysisRequest): TypeAnalysisOutcome {
    const core = coreRequest(request);
    const early = syntaxErrorOutcome(core);
    if (early !== null) return early;
    const globals = new Set(request.options.globals ?? []);
    const before = outsideSyntax(
      core.files,
      globals,
      hostFunctions(request.options.builtins ?? []),
    );
    if (before !== null) throw outsideSlice(core, before);
    try {
      return routeOutcome(request, "refused");
    } catch (error) {
      if (!(error instanceof CandidateOutsideSlice) || error.proved === null) throw error;
      return { checked: error.proved, facts: () => NO_FACTS };
    }
  },
};

/**
 * The outcome of a request with errors read from its syntax alone, ahead of the screen and of the analysis, whose
 * refusals would hide them: the written types the union rule refuses, TSV075 (`writtenTypeResult`, #3965), else the
 * built-in calls in a shape V30 calls wrong (`callShapeResult`, #5697); `null` where it has none.
 */
function syntaxErrorOutcome(request: CoreAnalysisRequest): TypeAnalysisOutcome | null {
  const checked = writtenTypeResult(request) ?? callShapeResult(request);
  return checked === null ? null : { checked, facts: () => NO_FACTS };
}

/** The facts of an outcome no analysis made. */
const NO_FACTS: SolvedTypeFacts = {
  bindings: [],
  values: [],
  reads: [],
  functions: [],
  speakers: [],
  uncheckedProperties: [],
  storage: [],
};

/** How the route meets a refusal: thrown, as the route does; passed with the answers' (`"past"`); listed (`"every"`). */
type Refusals = "refused" | "past" | "every";

/**
 * `checked` with `TSV078` at each run-checked site, or one of its standing warnings in its place: the first whose fix
 * says how (`creator can act`, `actionable`), else the first; either records its kind and gate (`runCheck`, #5691). A
 * displaced fixed check's `TSV041` warnings are dropped (`displacesFixed`, #3706), with none in their place where it
 * says `alone`. An error there stands, and no plan is made (rulings 81629 on #5869 and 81957 on #5691).
 */
function withRunChecked(
  checked: TypeCheckResult,
  warned: readonly RunChecked[],
  actionable: ReadonlySet<string>,
  published?: Published,
): TypeCheckResult {
  if (warned.length === 0) return checked;
  const diagnostics = checked.diagnostics.map((list) => [...list]);
  // (each site's diagnostics, by their places in their file's list)
  const taken = new Map<string, number[]>();
  diagnostics.forEach((list, file) =>
    list.forEach((d, at) => {
      const site = siteOf(file, d.span);
      const standing = taken.get(site);
      if (standing === undefined) taken.set(site, [at]);
      else standing.push(at);
    }),
  );
  const recorded = new Set<string>();
  // (each site's gates, all of which a published diagnostic stands for)
  const gates = new Map<string, RunChecked[]>();
  for (const outside of warned) {
    const site = siteOf(outside.file, outside.span);
    const list = gates.get(site);
    if (list === undefined) gates.set(site, [outside]);
    else list.push(outside);
  }
  // (the `TSV041` warnings of the fixed checks run-checked sites displace, dropped once every site is placed)
  const dropped = new Set<Diagnostic>();
  for (const outside of warned) {
    const site = siteOf(outside.file, outside.span);
    if (recorded.has(site)) continue;
    if (outside.displacesFixed !== "alone") recorded.add(site);
    const list = diagnostics[outside.file]!;
    const standing = (taken.get(site) ?? []).filter((at) => {
      const displaced =
        outside.displacesFixed !== undefined &&
        list[at]!.code === "TSV041" &&
        list[at]!.severity === DiagnosticSeverity.Warning;
      if (displaced) dropped.add(list[at]!);
      return !displaced;
    });
    if (outside.displacesFixed === "alone") continue;
    if (standing.length === 0) {
      const made = Object.freeze({
        ...createDiagnostic(DiagnosticSeverity.Warning, "TSV078", outside.message, outside.span),
        runCheck: { kind: outside.kind, gate: outside.what },
      });
      list.push(made);
      published?.set(made, { gates: gates.get(site)!, original: null });
    } else if (standing.every((at) => list[at]!.severity === DiagnosticSeverity.Warning)) {
      const acts = standing.find((at) => actionable.has(publishedKey(outside.file, list[at]!)));
      const at = acts ?? standing[0]!;
      const original = list[at]!;
      list[at] = Object.freeze({
        ...list[at]!,
        runCheck: {
          kind: acts === undefined ? outside.kind : "creator can act",
          gate: outside.what,
        },
      });
      published?.set(list[at]!, { gates: gates.get(site)!, original });
    }
  }
  const kept =
    dropped.size === 0
      ? diagnostics
      : diagnostics.map((list) => list.filter((d) => !dropped.has(d)));
  for (const list of kept) list.sort(bySpan);
  return { ...checked, diagnostics: kept };
}

function siteOf(file: number, span: SourceSpan): string {
  return `${file}:${span.start.offset}:${span.end.offset}`;
}

/**
 * `checked` with one warning at each place of a refusal in code that cannot run (rule 1.11, #7947), alone there: any
 * other warning at that place rests on a form the checker does not cover.
 */
function withParkedRefusals(checked: TypeCheckResult, parked: readonly Outside[]): TypeCheckResult {
  if (parked.length === 0) return checked;
  const byFile = new Map<number, Map<string, Diagnostic>>();
  for (const { file, span, what } of parked) {
    let sites = byFile.get(file);
    if (sites === undefined) byFile.set(file, (sites = new Map()));
    const site = siteOf(file, span);
    if (!sites.has(site)) sites.set(site, parkedRefusal(what, span));
  }
  const diagnostics = checked.diagnostics.map((list, file) => {
    const sites = byFile.get(file);
    if (sites === undefined) return list;
    const kept = list.filter(
      ({ severity, span }) =>
        severity !== DiagnosticSeverity.Warning || !sites.has(siteOf(file, span)),
    );
    return [...kept, ...sites.values()].sort(bySpan);
  });
  return { ...checked, diagnostics };
}

/** A published diagnostic's identity in its file's list: its site, code and message. */
function publishedKey(file: number, diagnostic: Diagnostic): string {
  return `${siteOf(file, diagnostic.span)}:${diagnostic.code}:${diagnostic.message}`;
}

function bySpan(a: Diagnostic, b: Diagnostic): number {
  return a.span.start.offset - b.span.start.offset || a.span.end.offset - b.span.end.offset;
}

/**
 * Where in the route a gate stands: the analysis's capture, its answers, what it publishes, its stores of outside data,
 * the stores where landing discovery is cut (`Answers.cycleStores`), its literal cells whose region no check holds
 * (`literalCellChecks`).
 */
export type GateStage =
  "capture" | "answers" | "publication" | "outside data" | "copy cycles" | "literal cells";

/** Test-only: a gate the route meets (`coreGates`), as the route would throw it, and its stage. */
export interface CoreGate {
  readonly refusal: CandidateOutsideSlice;
  readonly stage: GateStage;
  /** Which of its gate's conditions refused it, where the gate names them (`Outside`'s `because`). */
  readonly because?: () => string;
  /**
   * A function place's gate the answer over all calls stands in for (`OverAllCalls`' kind), which the route goes on
   * past; absent where that answer cannot, and the route holds the script there unless its answers per call do.
   */
  readonly lift?: "checked" | "named" | "unowed";
}

/**
 * Test-only: the gates `coreGates` lists, and what ended the analysis it continued before its end: `null` for none,
 * `"gate"` for the last gate listed (one that throws) or `"allowance"`; any other error is thrown.
 */
export interface CoreGates {
  readonly gates: readonly CoreGate[];
  readonly end: string | null;
}

/**
 * A run of `asked` that met a gate in `"every"`: its gates, as the route would stop at its first, and its checked result
 * where the analysis went on to its end (`end` `null`).
 */
class GatesMet extends Error {
  public constructor(
    readonly answers: Answers,
    readonly index: SliceIndex,
    readonly gates: readonly CoreGate[],
    readonly end: string | null,
    readonly checked: TypeCheckResult | null = null,
  ) {
    super("The route met a gate.");
  }
}

/**
 * Test-only (`refusal-count.mjs --gates`, whose header says which are listed): the refusals the route meets past its
 * screen, in its order, the analysis going on past each in the run of `asked` the route stops in. A construct gives its
 * first refused part; a refusal thrown in a gate's helper, the capture's exit and the allowance end the list (`end`).
 *
 * @public (tools/refusal-count.mjs reads it from a built tree)
 */
export function coreGates(request: TypeAnalysisRequest): CoreGates {
  // (a source with an error read from its syntax alone meets none: the route answers those errors alone)
  if (syntaxErrorOutcome(coreRequest(request)) !== null) return { gates: [], end: null };
  try {
    listGates(request);
    return { gates: [], end: null };
  } catch (error) {
    if (error instanceof GatesMet) return { gates: error.gates, end: error.end };
    if (error instanceof CandidateOutsideSlice)
      return { gates: [{ refusal: error, stage: "capture" }], end: "gate" };
    throw error;
  }
}

/**
 * Test-only: what keeps each liftable refusal of the route: the gates of `coreGates`, each liftable one by its holder
 * (`holdersOf`, `null` for none), each holder's outcome after the driver's check pass and its own attempt's reasons
 * (`specialize`'s census; neither is the route's answer); `stopped` where the allowance ended it, with no holder.
 * @public (tools/screen-census.mjs reads it from a built tree)
 */
export function coreScreenCensus(request: TypeAnalysisRequest): ScreenCensus {
  // Use the answers that gave the final gates, after any retries of the route.
  try {
    listGates(request);
    return { gates: [], end: null, sites: [], holders: [], stopped: null };
  } catch (error) {
    if (error instanceof CandidateOutsideSlice)
      return {
        gates: [{ refusal: error, stage: "capture" }],
        end: "gate",
        sites: [],
        holders: [],
        stopped: null,
      };
    if (error instanceof GatesMet) return censusOf(request, error);
    throw error;
  }
}

function censusOf(request: TypeAnalysisRequest, met: GatesMet): ScreenCensus {
  const { answers, index, gates, end } = met;
  const liftable = (gate: CoreGate): boolean =>
    gate.stage === "publication" && gate.refusal.functionPlace !== null;
  const sites = gates.filter(liftable).map((gate) => gate.refusal);
  const others = gates.filter((gate) => !liftable(gate));
  if (sites.length === 0) return { gates: others, end, sites: [], holders: [], stopped: null };
  try {
    const held = census(request, answers, index, sites);
    return { gates: others, end, ...held, stopped: null };
  } catch (error) {
    if (!(error instanceof BudgetExhausted)) throw error;
    const unheld = sites.map((refusal) => ({ refusal, holder: null }));
    return { gates: others, end, sites: unheld, holders: [], stopped: "allowance" };
  }
}

/** `coreScreenCensus`'s sites by holder and the holders' census, on the answers' allowance. */
function census(
  request: TypeAnalysisRequest,
  answers: Answers,
  index: SliceIndex,
  sites: readonly CandidateOutsideSlice[],
): Pick<ScreenCensus, "sites" | "holders"> {
  const program = answers.program();
  const found = holdersOf(
    program,
    sites.map((refusal) => refusal.site),
    answers.work,
    true,
  );
  const keys = new Map<FunctionSignature | Statement, number>();
  const keyOf = (holder: FunctionSignature | Receiver): number => {
    const key = "statement" in holder ? holder.statement : holder;
    let at = keys.get(key);
    if (at === undefined) {
      at = keys.size;
      keys.set(key, at);
    }
    return at;
  };
  const holders: ScreenCensus["holders"][number][] = [];
  const functions = new Set<FunctionSignature>();
  const receivers = new Map<Statement, Receiver>();
  for (const holder of found.of)
    if (holder !== undefined) {
      keyOf(holder);
      if ("statement" in holder) receivers.set(holder.statement, holder);
      else functions.add(holder);
    }
  specialize(
    program,
    [...functions],
    [...receivers.values()],
    found.receiverOf,
    (regional, debit) =>
      regionalOutput(request, regional, debit, !answers.ownsAny, program.outsideParts),
    proofsOf(request, answers, index, !answers.ownsAny),
    (holder, outcome, reasons) => {
      holders[keys.get(holder)!] = {
        statement: !("parameters" in holder && "result" in holder),
        outcome,
        reasons,
      };
    },
  );
  return {
    sites: sites.map((refusal, i) => {
      const holder = found.of[i];
      return { refusal, holder: holder === undefined ? null : keyOf(holder) };
    }),
    holders,
  };
}

/**
 * Test-only (`coreScreenCensus`): the route's other gates and what ended its list, as `coreGates` gives them; each
 * liftable refusal with its holder's index (`null` where none holds it); each holder's outcome after the driver's check
 * pass (its reason to keep the base's answer, `null` where that pass found none; the build may still refuse it) and
 * its own attempt's reasons; `"allowance"` where the allowance ended the census before the holders, else `null`.
 */
export interface ScreenCensus {
  readonly gates: readonly CoreGate[];
  readonly end: string | null;
  readonly sites: readonly {
    readonly refusal: CandidateOutsideSlice;
    readonly holder: number | null;
  }[];
  readonly holders: readonly {
    readonly statement: boolean;
    readonly outcome: string | null;
    readonly reasons: readonly CensusReason[];
  }[];
  readonly stopped: "allowance" | null;
}

/**
 * The core's outcome for a request, past the slice's syntax check (`CORE_BACKEND`'s route after it). Exported only for
 * the tests that read a finished compile of a source the check refuses, as of a function (#2493). `answers: "past"`
 * passes the answers' refusals too (`outsideAnswers`), as for an author function's list argument; `base` runs the base
 * dispatch alone (r4-483).
 */
export function coreOutcome(
  request: TypeAnalysisRequest,
  answers: "refused" | "past" = "refused",
  base = false,
): TypeAnalysisOutcome {
  return syntaxErrorOutcome(coreRequest(request)) ?? routeOutcome(request, answers, null, base);
}

/** A liftable refusal `outcomeOf` went on past, with what it takes from the answer over all calls (`OverAllCalls`). */
interface Liftable {
  readonly refusal: CandidateOutsideSlice;
  /** The site of the diagnostic it refuses (`siteKey`), which the checked result still holds. */
  readonly site: string | null;
  /** Whether the answer over all calls cannot stand in for it. */
  readonly held: boolean;
  /** The refusal, where it stands in code that cannot run (`refusalCannotRun`): held, it is a warning (`parkHeld`). */
  readonly parks: Outside | null;
  /** The stores that owe no check. */
  readonly unchecked: readonly RunChecked[];
  /** The warning that owed a store's check the answer over all calls drops, by site and code, `siteKey:code`. */
  readonly withdrawn: string | null;
}

/** What `outcomeOf` settled: its outcome, and in `"refused"` the liftable refusals it went on past, in its order. */
interface Settled {
  readonly outcome: TypeAnalysisOutcome;
  readonly marked: readonly string[];
  readonly liftable: readonly Liftable[];
  /** `outcomeOf`'s published warnings whose fix says how, for `withRunChecked`. */
  readonly actionable: ReadonlySet<string>;
}

/** A listing meets even gates the route can lift. Ask the route which analysis to list first. */
function listGates(request: TypeAnalysisRequest): void {
  const choice: { later: LaterAnalysis | undefined } = { later: undefined };
  try {
    routeOutcome(request, "refused", null, false, choice);
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice || error instanceof TypeAnalysisRefused))
      throw error;
  }
  const { later } = choice;
  routeWithEnvironmentRetry(
    later === undefined ? request : { ...request, later },
    "every",
    false,
  ).finish(false);
}

interface RouteAnswer {
  /** The attempt's last base answer: what the route chooses on, as `main` does. */
  readonly outcome: TypeAnalysisOutcome;
  readonly marked: readonly string[];
  readonly view: IdentityView;
  readonly index: SliceIndex;
  readonly work: WorkLedger;
  /**
   * Called once for each answer, after the route's choice: the chosen answer with the shared stores' proof made on it
   * (`shared`, #7509, ruling 138429), then the ledger sealed. A limit the proof meets refuses the script (#7643).
   */
  readonly finish: (shared: boolean) => TypeAnalysisOutcome;
}

/**
 * The program's answer. Where the analysis left a default's field open (`nullParts`) and is refused at a construct, the
 * answer is the base's, which types the field `null` (#8305). Where it made outside-part obligations, a further analysis
 * without them keeps the new checks only where the rest of the answer agrees (#6463). An analysis past the work limit
 * refuses the program: no further one stands in for it, whose answer could lack a check (#7643).
 */
// DEPTH: two calls: the second reports no open field (`nullParts.met`), so it makes no third
function routeOutcome(
  request: LaterRequest,
  refusals: Refusals,
  regional: Extract<CallMode, { kind: "regional" }> | null = null,
  base = false,
  choice?: { later: LaterAnalysis | undefined },
): TypeAnalysisOutcome {
  // A region answers no call in an environment and leaves the comparison to its parent.
  if (regional !== null) return routeAttempt(request, refusals, regional, base).finish(false);
  /** The analysis after this one, for a listing too. */
  const next = (parts: Pick<LaterAnalysis, "outsideParts" | "nullParts">): LaterRequest => {
    const later = { ...parts, earlierWork: dispatchWork(dispatches, request.later?.earlierWork) };
    if (choice !== undefined) choice.later = later;
    return { ...request, later };
  };
  // Keep the stores of different ownership and environment attempts apart. An analysis may
  // stop after making an obligation but before returning its answers.
  const stores = new Map<WorkLedger, Set<FlowNode>>();
  const onOutsidePart = (work: WorkLedger, store?: FlowNode): void => {
    let claimed = stores.get(work);
    if (claimed === undefined) stores.set(work, (claimed = new Set()));
    if (store !== undefined) claimed.add(store);
  };
  let open = false;
  const dispatches = new Map<WorkLedger, number>();
  const final: FinalRefusal = {};
  let first: RouteAnswer | undefined;
  try {
    first = routeWithEnvironmentRetry(
      { ...request, onOutsidePart, onNullPart: () => void (open = true) },
      refusals,
      base,
      dispatches,
      final,
    );
    if (stores.size === 0) return first.finish(true);
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice || error instanceof TypeAnalysisRefused))
      throw error;
    if (error instanceof TypeAnalysisRefused && error.limit === "work") throw error;
    if (stores.size === 0) {
      // (#2768: the final refusal of one ordinary dispatch, its check chosen at the write where every fact holds)
      const chosen =
        choice === undefined && dispatches.size === 1 && final.refusal === error
          ? chosenOutcome(final)
          : null;
      if (chosen !== null) return chosen;
    }
    if (open && error instanceof CandidateOutsideSlice) {
      forget(final);
      const closed = next({ outsideParts: true, nullParts: false });
      return routeOutcome(closed, refusals, null, base, choice);
    }
    if (stores.size === 0) throw error;
  }
  forget(final);
  // A refusal of the second analysis is itself the answer.
  const again = routeWithEnvironmentRetry(
    next({ outsideParts: false, nullParts: request.later?.nullParts ?? true }),
    refusals,
    base,
  );
  const second = again.outcome;
  if (first === undefined) return again.finish(true);
  const { outcome, view, index, marked, work } = first;
  const claimed = new Set<string>();
  for (const { file, statement } of stores.get(work) ?? [])
    if (statement !== undefined) claimed.add(siteOf(file, view.sourceOf(statement).span));
  // (the compiler asks known values of the analysis the rest of the answer must agree with)
  const candidate = { ...outcome, checked: { ...outcome.checked, known: second.checked.known } };
  if (
    !sameOutsideClaims(candidate, second, marked, (store) =>
      claimed.has(siteOf(index.fileOf(view.viewOf(store)), store.span)),
    )
  ) {
    first.finish(false);
    return again.finish(true);
  }
  if (choice !== undefined) choice.later = request.later;
  again.finish(false);
  const chosen = first.finish(true);
  return { ...chosen, checked: { ...chosen.checked, known: second.checked.known } };
}

/** Result maps and sets use source nodes or strings as keys. Their values and the facts are
 * data. Walk nested type plans without recursing on the depth of the source. */
function equal(left: unknown, right: unknown): boolean {
  const record = (value: unknown): value is Readonly<Record<string, unknown>> =>
    value !== null && typeof value === "object";
  const pending: [unknown, unknown][] = [[left, right]];
  while (pending.length > 0) {
    const [a, b] = pending.pop()!;
    if (a === b) continue;
    if (!record(a) || !record(b)) return false;
    if (a instanceof Map || b instanceof Map) {
      if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
      for (const [key, value] of a) {
        if (!b.has(key)) return false;
        pending.push([value, b.get(key)]);
      }
    } else if (a instanceof Set || b instanceof Set) {
      if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false;
      for (const key of a) if (!b.has(key)) return false;
    } else if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) pending.push([a[i], b[i]]);
    } else {
      const keys = Object.keys(a);
      if (keys.length !== Object.keys(b).length) return false;
      for (const key of keys) {
        if (!Object.hasOwn(b, key)) return false;
        pending.push([a[key], b[key]]);
      }
    }
  }
  return true;
}

/**
 * #6463: only the new obligations' own warnings and the checks at their receiving stores
 * may differ. Account for every field, including optional checks, on both results.
 */
function sameOutsideClaims(
  first: TypeAnalysisOutcome,
  second: TypeAnalysisOutcome,
  marked: readonly string[],
  claimed: (store: LetStatement | AssignmentStatement) => boolean,
): boolean {
  const a = first.checked;
  const b = second.checked;
  const diagnostics = (): boolean => {
    if (a.diagnostics.length !== b.diagnostics.length) return false;
    const left = new Map<string, number>();
    for (const key of marked) left.set(key, (left.get(key) ?? 0) + 1);
    return a.diagnostics.every((list, file) => {
      // Match the whole diagnostic, including runCheck. Subtract each marked occurrence once.
      const counts = new Map<string, number>();
      for (const diagnostic of b.diagnostics[file]!) {
        const key = JSON.stringify(diagnostic);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      for (const diagnostic of list) {
        const mark = publishedKey(file, diagnostic);
        const n = left.get(mark) ?? 0;
        if (n > 0) {
          left.set(mark, n - 1);
          continue;
        }
        const key = JSON.stringify(diagnostic);
        const count = counts.get(key);
        if (count === undefined) return false;
        if (count === 1) counts.delete(key);
        else counts.set(key, count - 1);
      }
      return counts.size === 0;
    });
  };
  const whole = (): boolean => {
    for (const site of b.runtimeChecks.keys()) if (!a.runtimeChecks.has(site)) return false;
    for (const [site, plan] of a.runtimeChecks) {
      if (equal(plan, b.runtimeChecks.get(site))) continue;
      if ((site.kind !== "letStatement" && site.kind !== "assignmentStatement") || !claimed(site))
        return false;
    }
    return true;
  };
  const parts = (
    x: CoreRuntimeChecks["partChecks"],
    y: CoreRuntimeChecks["partChecks"],
  ): boolean => {
    for (const store of y.keys()) if (!x.has(store)) return false;
    for (const [store, checks] of x) {
      const old = y.get(store);
      if (!claimed(store)) {
        if (!equal(checks, old)) return false;
        continue;
      }
      // Part checks execute in order. All the previous checks must still run in that order.
      let next = 0;
      for (const check of checks) if (equal(check, old?.[next])) next++;
      if (next !== (old?.length ?? 0)) return false;
    }
    return true;
  };
  const core = (x?: CoreRuntimeChecks, y?: CoreRuntimeChecks): boolean => {
    if (x === undefined || y === undefined) return x === y;
    const fields: Record<keyof CoreRuntimeChecks, boolean> = {
      cellChecks: equal(x.cellChecks, y.cellChecks),
      requireExisting: equal(x.requireExisting, y.requireExisting),
      indexChecks: equal(x.indexChecks, y.indexChecks),
      fallbackChecks: equal(x.fallbackChecks, y.fallbackChecks),
      expected: equal(x.expected, y.expected),
      repairs: equal(x.repairs, y.repairs),
      partChecks: parts(x.partChecks, y.partChecks),
      addChecks: equal(x.addChecks, y.addChecks),
      chosenChecks: equal(x.chosenChecks, y.chosenChecks),
      constantWrites: equal(x.constantWrites, y.constantWrites),
    };
    return Object.values(fields).every(Boolean);
  };
  const fields: Record<keyof TypeCheckResult, boolean> = {
    diagnostics: diagnostics(),
    runtimeChecks: whole(),
    formShapes: equal(a.formShapes, b.formShapes),
    ways: equal(a.ways, b.ways),
    unreachable: equal(a.unreachable, b.unreachable),
    speakerFlow: equal(a.speakerFlow, b.speakerFlow),
    storageTypes: equal(a.storageTypes, b.storageTypes),
    known: a.known === b.known,
    untoldWays: equal(a.untoldWays, b.untoldWays),
    coreChecks: core(a.coreChecks, b.coreChecks),
  };
  return Object.values(fields).every(Boolean) && equal(first.facts(), second.facts());
}

/** Count even a dispatch that stopped before returning answers. Its earlier attempts have their own entries. */
function dispatchWork(dispatches: ReadonlyMap<WorkLedger, number>, prior = 0): number {
  let units = prior;
  for (const [work, recorded] of dispatches) units += work.whole - recorded;
  return units;
}

/**
 * A dispatch's refusal after its analysis finished, with the attempt at that refusal of a check chosen where the store
 * runs (`chosenCheck`), which reads the same answers, index and view, and spends the same ledger.
 */
interface FinalRefusal {
  refusal?: CandidateOutsideSlice | undefined;
  attempt?: (() => TypeAnalysisOutcome | null) | undefined;
}

/**
 * #7361: a retry is a dispatch of its own, after which the route asks no chosen check, so the first dispatch's refusal
 * and chosen check go before it: either would keep that dispatch's analysis alive (the check's closure over its
 * answers, the refusal's stack over the closures it was thrown from).
 */
function forget(final: FinalRefusal | undefined): void {
  if (final === undefined) return;
  final.refusal = undefined;
  final.attempt = undefined;
}

/** The attempt's outcome, or `null` where it found the refusal stands or met another; a limit it meets is thrown. */
function chosenOutcome(final: FinalRefusal): TypeAnalysisOutcome | null {
  try {
    return final.attempt?.() ?? null;
  } catch (error) {
    if (error instanceof CandidateOutsideSlice) return null;
    throw error;
  }
}

/** The base screen may be the only dispatch that charged environments (#2768, r4-483). */
function environmentRetry(
  ledgers: readonly WorkLedger[],
  dispatches: ReadonlyMap<WorkLedger, number>,
  prior?: number,
): CallMode | null {
  if (!ledgers.some((work) => work.charged("environments"))) return null;
  // Preserve the ordinary route's accounting. With a prior route, a fallback can
  // include both the owned dispatch and its screen, already in the ledger list.
  const previousWork =
    prior === undefined
      ? ledgers.reduce((units, work) => units + work.whole, 0)
      : dispatchWork(dispatches, prior);
  return { kind: "retryWithoutEnvironments", previousWork };
}

/** A gate that cannot distinguish calls by environment must defer to the answer over all calls (#2768 step 3a). */
function routeWithEnvironmentRetry(
  request: LaterRequest & Pick<CoreAnalysisRequest, "onOutsidePart" | "onNullPart">,
  refusals: Refusals,
  base: boolean,
  dispatches = new Map<WorkLedger, number>(),
  final?: FinalRefusal,
): RouteAnswer {
  const ledgers: WorkLedger[] = [];
  const root = { ...request, dispatches };
  let retry: CallMode | null = null;
  try {
    return routeAttempt(root, refusals, { kind: "environments" }, base, ledgers, false, final);
  } catch (error) {
    // A gate listed in "every" counts only where the route would stop there.
    if (!(
      (error instanceof CandidateOutsideSlice && !error.limit) ||
      (error instanceof GatesMet &&
        (error.end === "gate" || error.gates.some((gate) => gate.lift === undefined)))
    ))
      throw error;
    retry = environmentRetry(ledgers, dispatches, request.later?.earlierWork);
    if (retry === null) throw error;
  }
  forget(final);
  return routeAttempt(root, refusals, retry, base);
}

type LaterRequest = TypeAnalysisRequest & Pick<CoreAnalysisRequest, "later">;

/** The route owns the dispatch ledgers. They must stay outside the program frozen at indexing. */
type DispatchRequest = LaterRequest & { readonly dispatches?: Map<WorkLedger, number> };

// DEPTH: the base screen sets `base`, so it cannot recurse again.
function routeAttempt(
  request: DispatchRequest,
  refusals: Refusals,
  callMode: CallMode,
  base: boolean,
  ledgers?: WorkLedger[],
  screen = false,
  final?: FinalRefusal,
): RouteAnswer {
  const { view, index, answers } = analysed(request, callMode, base, screen);
  ledgers?.push(answers.work);
  // (a region's allowance is the compile's, which it debits too, so a limit it meets is the compile's: #7643)
  const limited = {
    ...request,
    options: { ...request.options, typeAnalysisWorkLimit: answers.work.allowance },
  };
  // (clause 6 of #3979's design: where the request's table owns a read, the base dispatch's eligibility verdict comes
  // first, its regional lift included, and its refusal stands with its own site and reason)
  if (!base && refusals === "refused" && answers.ownsAny)
    routeAttempt(request, refusals, callMode, true, ledgers, true).finish(false);
  let settledOnce: Settled | undefined;
  try {
    // (the questions after the analysis spend the same allowance: `asked`)
    const settled = asked(answers, (asked) => outcomeOf(asked, index, view, refusals));
    settledOnce = settled;
    // (a request the analysis left to the base dispatch keeps it in its regions: clause 3 of #3979's design round 2)
    // (over all calls: each argument gate's publication, so that the shared stores' proof below can withdraw it whole)
    const published: Published = new Map();
    const reached = pastLiftable(
      limited,
      answers,
      index,
      settled,
      base || !answers.ownsAny,
      published,
    );
    // (a region publishes its parent's known values, and its parent judges its stores)
    const regional = callMode.kind === "regional";
    const outcome = regional
      ? reached
      : asked(answers, (asked) => {
          settleKnownReads(asked, index);
          // (#7245: the route's dispatch adds the error of each call its arguments make wrong at a store)
          return screen || refusals !== "refused"
            ? reached
            : perCallStores(asked, index, view, reached, () =>
                sourceTypes(sourceGraph(asked, index)),
              );
        });
    // (#7509, ruling 138429: the route chooses on this last base answer; the shared stores' proof is made after, on the
    // chosen answer alone)
    let finished = false;
    const finish = (shared: boolean): TypeAnalysisOutcome => {
      if (finished) throw new Error("A route answer is finished once.");
      finished = true;
      if (regional) return outcome;
      return sealedOutcome(answers, (asked) =>
        shared && !screen ? sharedOutcome(asked, index, view, outcome, published) : outcome,
      );
    };
    return { outcome, marked: settled.marked, view, index, work: answers.work, finish };
  } catch (error) {
    if (
      error instanceof CandidateOutsideSlice &&
      refusals === "refused" &&
      callMode.kind !== "regional"
    )
      error.proved ??= provedConstantWrites(answers, index, view);
    if (
      final !== undefined &&
      error instanceof CandidateOutsideSlice &&
      !base &&
      !answers.speculative &&
      refusals === "refused"
    ) {
      final.refusal = error;
      final.attempt = () => {
        // (a refusal met before the outcome settled stands: the check has no outcome to change)
        if (settledOnce === undefined) return null;
        const settled = settledOnce;
        const store = parameterStore(answers, index, error);
        return store === null
          ? null
          : sealedOutcome(answers, (asked) => {
              settleKnownReads(asked, index);
              const published: Published = new Map();
              const chosen = chosenCheck(asked, index, view, error, store, (passes) =>
                overAllCalls(
                  parkHeld({
                    ...settled,
                    liftable: settled.liftable.filter(({ refusal }) => !passes(refusal)),
                  }),
                  published,
                ),
              );
              if (chosen === null) return null;
              // (#7955: the last steps of every answer of the route, over the rest of the script; the per-call step is
              // the change's own here, so it keeps no error of the base's)
              const types = () => sourceTypes(sourceGraph(asked, index));
              const last = perCallStores(asked, index, view, chosen, types, false);
              return sharedOutcome(asked, index, view, last, published);
            });
      };
    }
    throw error;
  }
}

/**
 * What the route's last step `ask` makes of the answers, and the ledger sealed after it. Every answer the compiler asks
 * for later (each read's admitted kinds) is stored by then (`settleKnownReads`), so no question past the route can meet
 * the limit.
 */
function sealedOutcome<T>(answers: Answers, ask: (answers: Answers) => T): T {
  const outcome = asked(answers, ask);
  answers.work.seal();
  return outcome;
}

/** `constantWriteErrors` on the source, or `null` for none. */
function provedConstantWrites(
  answers: Answers,
  index: SliceIndex,
  view: IdentityView,
): TypeCheckResult | null {
  return asked(answers, (asked) => {
    const found = constantWriteErrors(asked, view.request, index);
    return found === null ? null : checkedOnSource(view, found, asked.work);
  });
}

/** A request's analysis as the route makes it: its view, the index of the view's files, and the core's answers. */
function analysed(
  { dispatches, ...request }: DispatchRequest,
  callMode: CallMode,
  base: boolean,
  screen = false,
): { readonly view: IdentityView; readonly index: SliceIndex; readonly answers: Answers } {
  const core: CoreAnalysisRequest = { ...coreRequest(request), callMode };
  // (the route ends at the first refusal the analysis establishes, the capture's depth exit or a rule's own sentence,
  // at its request's site: never at unfinished work, a stop or a work count)
  const leftSlice = (site: SourceSite, what?: string): never => {
    throw outsideSlice(core, {
      file: site.file,
      span: index.spanAt(site),
      what: what ?? VALUE_DEPTH,
    });
  };
  // the analysis reads each identity call as its argument (`identity-view.ts`); its sites are the view's
  const view = identityView({ ...core, leftSlice });
  // the walk of each file once, in project order, where the progress callback hears of it
  const index = new SliceIndex(
    view.request.files.map((file) => file.program),
    request.onFile,
  );
  return {
    view,
    index,
    answers: analyseCore(
      view.request,
      !base,
      dispatches,
      !screen,
      callMode.kind !== "regional" && (index.lists.length || index.dicts.length)
        ? index
        : undefined,
    ),
  };
}

/**
 * The outcome past its liftable refusals: the answers per call, else the answer over all calls. A refusal neither
 * takes, in code that cannot run, is a warning, and the others are then asked again without it, so that it stops no
 * code that runs (ADR 0021 rule 1.11).
 */
function pastLiftable(
  request: TypeAnalysisRequest,
  answers: Answers,
  index: SliceIndex,
  settled: Settled,
  base: boolean,
  published: Published,
): TypeAnalysisOutcome {
  if (settled.liftable.length === 0) return settled.outcome;
  const perCall = lifted(request, answers, index, settled, base);
  if (perCall !== null) return perCall;
  const rest = parkHeld(settled);
  if (rest === settled) return overAllCalls(settled, published);
  if (rest.liftable.length === 0) return rest.outcome;
  return lifted(request, answers, index, rest, base) ?? overAllCalls(rest, published);
}

/** `settled` with each held refusal in code that cannot run as its warning; `settled` itself without one. */
function parkHeld(settled: Settled): Settled {
  const parked = settled.liftable.flatMap(({ held, parks }) => (held && parks ? [parks] : []));
  if (parked.length === 0) return settled;
  const { checked, facts } = settled.outcome;
  return {
    ...settled,
    outcome: { checked: withParkedRefusals(checked, parked), facts },
    liftable: settled.liftable.filter(({ held, parks }) => !held || parks === null),
  };
}

/**
 * The base's outcome with its liftable refusals lifted (#2768), or `null` where the answers per call cannot be
 * published: each function whose declaration holds one answered per call by its regional requests, run as the route runs
 * a request, its refusals listed, each unit also the compile's. A stop of the compile's ledger there is its own
 * (`analysisRefusal`).
 */
function lifted(
  request: TypeAnalysisRequest,
  answers: Answers,
  index: SliceIndex,
  settled: Settled,
  base = false,
): TypeAnalysisOutcome | null {
  const program = answers.program();
  let publication: Publication;
  try {
    const found = holdersOf(
      program,
      settled.liftable.map(({ refusal }) => refusal.site),
      answers.work,
    );
    const holders = new Set<FunctionSignature>();
    const receivers = new Map<Statement, Receiver>();
    for (const holder of found.of) {
      if (holder === undefined) return null;
      if ("statement" in holder) receivers.set(holder.statement, holder);
      else holders.add(holder);
    }
    const answered = specialize(
      program,
      [...holders],
      [...receivers.values()],
      found.receiverOf,
      (regional, debit) => regionalOutput(request, regional, debit, base, program.outsideParts),
      proofsOf(request, answers, index, base),
    );
    const functions: Answered[] = [];
    for (const outcome of answered.values()) {
      if (typeof outcome === "string") return null;
      const [own, ...callees] = outcome.parts;
      functions.push({
        declaration: own!.declaration,
        file: own!.file,
        outputs: outcome.outputs,
        callees,
      });
    }
    const refusedDiagnostics = new Set(settled.liftable.map(({ site }) => site));
    publication = publishInvocations(
      settled.outcome.checked,
      functions,
      (file, diagnostic) =>
        refusedDiagnostics.has(
          siteKey({ file, start: diagnostic.span.start.offset, end: diagnostic.span.end.offset }),
        ),
      answers.work,
    );
  } catch (error) {
    if (error instanceof BudgetExhausted)
      throw analysisRefusal(answers.graph, answers.work, error.limit, null);
    // (a regional request's own refusal: the base passed every gate but the liftable ones)
    if (error instanceof CandidateOutsideSlice && !error.limit) return null;
    throw error;
  }
  if (publication.kind !== "lifted") return null;
  return { checked: publication.checked, facts: settled.outcome.facts };
}

/**
 * The answer over all calls where the answers per call cannot be published (#2768, V30 "Valid code"), or the first
 * refusal it cannot stand in for (`OverAllCalls`): each diagnostic with its check as that answer gives it, and at each
 * store that owes no check a run-checked warning, in place of a warning that owed the store's check.
 */
function overAllCalls(settled: Settled, published?: Published): TypeAnalysisOutcome {
  const held = settled.liftable.find((each) => each.held);
  if (held !== undefined) throw held.refusal;
  const { checked, facts } = settled.outcome;
  const unchecked = settled.liftable.flatMap((each) => each.unchecked);
  const withdrawn = new Set(settled.liftable.flatMap((each) => each.withdrawn ?? []));
  const kept =
    withdrawn.size === 0
      ? checked
      : {
          ...checked,
          diagnostics: checked.diagnostics.map((list, file) =>
            list.filter(
              (d) =>
                !withdrawn.has(
                  `${siteKey({ file, start: d.span.start.offset, end: d.span.end.offset })}:${d.code}`,
                ),
            ),
          ),
        };
  return { checked: withRunChecked(kept, unchecked, settled.actionable, published), facts };
}

/**
 * Each diagnostic an argument gate published over all calls (`withRunChecked`): the gates of its site, and the standing
 * warning it annotated (`null` where it is the gate's own `TSV078`).
 */
type Published = Map<
  Diagnostic,
  { readonly gates: readonly RunChecked[]; readonly original: Diagnostic | null }
>;

/**
 * The shared stores' checks, warnings and errors (#7509) on the base's last answer, without each publication every one
 * of whose gates fills a covered parameter (the standing warning it annotated in its place).
 */
function sharedOutcome(
  answers: Answers,
  index: SliceIndex,
  view: IdentityView,
  outcome: TypeAnalysisOutcome,
  published: Published,
): TypeAnalysisOutcome {
  const shared = sharedStoreChecks(answers, index, view, outcome);
  if (shared.outcome === outcome) return outcome;
  const covered = new Set(shared.covered);
  const withdrawn = (gate: RunChecked): boolean =>
    gate.parameter !== undefined && covered.has(gate.parameter);
  // (each file's diagnostics in their order again, the shared stores' among the base's)
  const diagnostics = shared.outcome.checked.diagnostics.map((list) =>
    list
      .flatMap((d) => {
        const publication = published.get(d);
        if (publication === undefined || !publication.gates.every(withdrawn)) return [d];
        return publication.original === null ? [] : [publication.original];
      })
      .sort(bySpan),
  );
  return { ...shared.outcome, checked: { ...shared.outcome.checked, diagnostics } };
}

/**
 * Each liftable refusal's holder, in order: the function whose declaration holds its site, else the root statement
 * that answers it (`receiverIndex`); the list ends at the first site neither holds, as `undefined`, unless `whole`,
 * which goes on past it (the census).
 */
function holdersOf(
  program: CoreProgram,
  sites: readonly SourceSite[],
  work: WorkLedger,
  whole = false,
): {
  readonly of: readonly (FunctionSignature | Receiver | undefined)[];
  readonly receiverOf: (site: SourceSite) => Receiver | undefined;
} {
  // (each function's declaration by its file, in source order, so each refusal finds its holder by a search)
  const declared = new Map<
    number,
    { readonly start: number; readonly end: number; readonly fn: FunctionSignature }[]
  >();
  for (const signature of program.functions) {
    work.charge("regionSteps");
    const region = program.functionRegion(signature.id);
    if (region === undefined) continue;
    const list = declared.get(region.file) ?? [];
    list.push({
      start: region.declaration.span.start.offset,
      end: region.declaration.span.end.offset,
      fn: signature,
    });
    declared.set(region.file, list);
  }
  for (const list of declared.values()) list.sort((a, b) => a.start - b.start);
  const receiverOf = receiverIndex(program);
  const of: (FunctionSignature | Receiver | undefined)[] = [];
  for (const site of sites) {
    work.charge("regionSteps", Math.ceil(Math.log2(program.functions.length + 2)));
    const holder = holderOf(declared.get(site.file) ?? [], site) ?? receiverOf(site);
    of.push(holder);
    if (holder === undefined && !whole) break;
  }
  return { of, receiverOf };
}

/** The function whose declaration, of `sorted` (disjoint, by start), holds a site, by a binary search. */
function holderOf(
  sorted: readonly {
    readonly start: number;
    readonly end: number;
    readonly fn: FunctionSignature;
  }[],
  site: SourceSite,
): FunctionSignature | undefined {
  let low = 0;
  let high = sorted.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const declaration = sorted[middle]!;
    if (site.start < declaration.start) high = middle - 1;
    else if (site.start >= declaration.end) low = middle + 1;
    else return site.end <= declaration.end ? declaration.fn : undefined;
  }
  return undefined;
}

/**
 * A regional request run as the route runs any, its refusals listed; `null` where the region itself ends: a refusal the
 * listing cannot pass or a limit. The driver rethrows a stop recorded by the parent debit. Exported
 * for the test that holds a region's answers independent of its facts' values.
 */
export function regionalOutput(
  request: TypeAnalysisRequest,
  regional: RegionalRequest,
  debit: Debit,
  base = false,
  outsideParts?: CoreProgram["outsideParts"],
): RegionalOutput | null {
  const options = regionalOptions(request.options, regional, debit);
  const asked = { files: [regional.file], options, outsideParts };
  try {
    const outcome = routeOutcome(asked, "every", { kind: "regional", debit }, base);
    let type: string | undefined;
    if (regional.call !== null)
      for (const value of debitedArray(debit, outcome.facts().values)) {
        if (value.site.start === regional.call && value.kind === "callExpression") {
          type = value.type;
          break;
        }
      }
    const result = type === undefined ? null : (WRITTEN_SCALARS.get(type) ?? null);
    const { diagnostics, runtimeChecks, coreChecks = NO_CORE_CHECKS } = outcome.checked;
    return { checked: { diagnostics, runtimeChecks, coreChecks }, refusals: [], result };
  } catch (error) {
    if (error instanceof GatesMet && error.checked !== null) {
      const refusals: RegionalOutput["refusals"][number][] = [];
      for (const { refusal } of debitedArray(debit, error.gates)) {
        refusals.push({ what: refusal.what, start: refusal.site.start, end: refusal.site.end });
      }
      const { diagnostics, runtimeChecks, coreChecks = NO_CORE_CHECKS } = error.checked;
      return { result: null, checked: { diagnostics, runtimeChecks, coreChecks }, refusals };
    }
    if (
      error instanceof GatesMet ||
      error instanceof CandidateOutsideSlice ||
      error instanceof TypeAnalysisRefused ||
      error instanceof BudgetExhausted
    )
      return null;
    throw error;
  }
}

/**
 * Where the driver proves an actual's kind (`Proofs`, `provedKind`), each node by its answer in the view, so an identity
 * call is read as its argument (r4-452): a root call's actual by the base's answers (`viewOf`), a request's by the
 * analysis of the request alone, its node the view's at the site, which ends, `null`, as `regionalOutput`'s run does;
 * the source types once an analysis. A request under the base dispatch keeps it there (`base`).
 */
function proofsOf(
  request: TypeAnalysisRequest,
  answers: Answers,
  index: SliceIndex,
  base: boolean,
): Proofs {
  answers.work.charge("regionSteps");
  const program = answers.program();
  const sources = sourceTypes(sourceGraph(answers, index));
  return {
    root: (actual, file) => {
      answers.work.charge("regionSteps");
      const kind = provedKind(
        answers.work,
        program.identity.viewOf(bareOf(answers.work, actual)),
        occurrence(answers, file),
        sources,
      );
      return kind === "unreached" ? null : kind;
    },
    probe: (regional, debit) => {
      answers.work.charge("regionSteps");
      const asked = {
        files: [regional.file],
        options: regionalOptions(request.options, regional, debit),
        outsideParts: program.outsideParts,
      };
      let made: { readonly answers: Answers; readonly index: SliceIndex };
      try {
        made = analysed(asked, { kind: "regional", debit }, base);
      } catch (error) {
        if (
          error instanceof CandidateOutsideSlice ||
          error instanceof TypeAnalysisRefused ||
          error instanceof BudgetExhausted
        )
          return null;
        throw error;
      }
      const types = sourceTypes(sourceGraph(made.answers, made.index));
      return (start, end) => {
        answers.work.charge("regionSteps");
        try {
          const node = made.index.findExpressionAt({ file: 0, start, end });
          return node === undefined
            ? null
            : provedKind(made.answers.work, node, occurrence(made.answers, 0), types);
        } catch (error) {
          if (
            error instanceof CandidateOutsideSlice ||
            error instanceof TypeAnalysisRefused ||
            error instanceof BudgetExhausted
          )
            return null;
          throw error;
        }
      };
    },
  };
}

/** Each view node's answer in a file, for `provedKind`: its items, `null` for a node the analysis does not answer. */
function occurrence(answers: Answers, file: number): (node: Expression) => readonly Item[] | null {
  answers.work.charge("regionSteps");
  return (node) => {
    answers.work.charge("regionSteps");
    const answer = answerAt(answers, node, file);
    return answer === null ? null : answer.items;
  };
}

/**
 * `Answers.at` at `node`'s own span, not unwrapped as `flowNodeAt` unwraps: its one reader, `provedKind`, hands it an
 * actual with its parentheses peeled (`bareOf`) or an identifier inside one. A group would find its node, answer `null`
 * and prove nothing.
 */
function answerAt(answers: Answers, node: Expression, file: number): OccurrenceAnswer | null {
  answers.work.charge("regionSteps");
  // Two units a syntax link before the read, since `Answers.at` climbs the links twice, for the place and the path.
  for (
    let link: Expression = node;
    link.kind === "propertyAccessExpression" ||
    link.kind === "indexExpression" ||
    link.kind === "parenthesizedExpression";
    link = link.kind === "parenthesizedExpression" ? link.expression : link.object
  )
    answers.work.charge("regionSteps", 2);
  const flow = answers.graph.expressionAt({
    file,
    start: node.span.start.offset,
    end: node.span.end.offset,
  });
  return flow === undefined ? null : answers.at(flow);
}

/**
 * One analysis's places for the source-type proof (`source-type.ts`): a read's binding by its occurrence, a place's
 * declaration, its whole definitions with each stored value's expression in the view (`index`), its contract's count of
 * kinds and its first; each call charged on entry, its walk through `charged-iteration.ts`.
 */
function sourceGraph(answers: Answers, index: SliceIndex): SourceGraph {
  answers.work.charge("regionSteps");
  const program = answers.program();
  const work = answers.work;
  return {
    readOf: (node) => {
      work.charge("regionSteps");
      if (node.kind !== "identifier" || !index.knows(node)) return null;
      const flow = answers.graph.expressionAt(index.site(node));
      const read = flow === undefined ? null : (answers.at(flow)?.place ?? null);
      if (read === null || read.path.length > 0) return null;
      const id = program.occurrenceOf.get(read.id) ?? read.id;
      return answers.isHost(id) ? null : id;
    },
    declaration: (id) => {
      work.charge("regionSteps");
      const place = program.place(id).kind;
      if (place.kind === "binding") return { declared: place.declared, written: place.written };
      return place.kind === "parameter" ? { declared: "parameter", written: place.written } : null;
    },
    sources: (id) => {
      work.charge("regionSteps");
      return mapped(work, "regionSteps", answers.wholeDefinitions(id), (d) => {
        const site =
          d.kind !== "whole" || d.weak || d.value === undefined
            ? null
            : program.place(d.value).site;
        return { how: d.how, value: site === null ? null : (index.findExpressionAt(site) ?? null) };
      });
    },
    contract: (id) => {
      work.charge("regionSteps");
      const { kinds } = answers.place(id).contract;
      return { size: kinds.length, first: kinds[0]?.tag ?? null };
    },
    work,
  };
}

/** The options and semantic facts of the synthetic program. A host global may be written anywhere in it. */
function regionalOptions(
  options: TypeAnalysisRequest["options"],
  regional: RegionalRequest,
  debit: (units: number) => void,
): TypeAnalysisRequest["options"] {
  // One unit per character bounds the hot session-declaration visits after validation.
  debit(regional.file.source.length);
  const { program, path } = regional.file;
  const names = validateProjectSemantics([{ path, program, tags: null }], {
    globals: regional.globals,
    ...(options.builtins === undefined ? {} : { builtins: options.builtins }),
  })[0]!;
  const globals = sessionDeclarations([program]).flatMap(({ declaration }) =>
    declaration.kind === "globalStatement" ? [declaration.name.name] : [],
  );
  return {
    globals: regional.globals,
    ...(options.builtins === undefined ? {} : { builtins: options.builtins }),
    ...(options.typeAnalysisWorkLimit === undefined
      ? {}
      : { typeAnalysisWorkLimit: options.typeAnalysisWorkLimit }),
    sharedWrites: names.sharedWrites,
    written: { lets: names.writtenLets, globals: new Set(globals) },
    speakers: names.speakers,
  };
}

/** The compiler's view of the core's answers to a program inside the slice, the facts computed here, before a caller. */
function outcomeOf(
  answers: Answers,
  index: SliceIndex,
  view: IdentityView,
  refusals: Refusals,
): Settled {
  const core = view.request;
  const met: CoreGate[] = [];
  const liftable: Liftable[] = [];
  const warned: RunChecked[] = [];
  // (each published warning at a run-checked site whose fix, in the rendering it was published with, says how)
  const actionable = new Set<string>();
  const marked: string[] = [];
  const parked: Outside[] = [];
  // (a refusal that ended the analysis has no plan to go on to, wherever its place)
  let ended = false;
  let warnedSites: ReadonlySet<string> | undefined;
  const heard = (
    published: Diagnostic,
    diagnostic: CheckedDiagnostic,
    source: MessageSource,
  ): void => {
    warnedSites ??= Retained.set(
      "outcomeOf.warnedSites",
      warned.map((outside) => siteOf(outside.file, outside.span)),
    );
    const file = diagnostic.site.file;
    if (diagnostic.class === "warning-runtime-check" && outsideParts.has(diagnostic.obligation))
      marked.push(publishedKey(file, published));
    if (
      published.severity === DiagnosticSeverity.Warning &&
      warnedSites.has(siteOf(file, published.span)) &&
      warningGivesFix(diagnostic, source)
    )
      actionable.add(publishedKey(file, published));
  };
  const addCandidates: LiftedAdds = new Map();
  let stage: GateStage = "answers";
  // (the route goes past a run-checked gate into `warned`, a function place's refusal into `liftable` and one in code
  // that cannot run into `parked`, and throws at any other, which `"every"` lists. A stage after publication parks
  // none: it names one place of a decision over several, so going past it could take a check from one that runs)
  const meet = (
    outside: Outside,
    diagnostic?: CheckedDiagnostic,
    place?: FunctionPlaceRefusal,
  ): void => {
    if (isRunChecked(outside)) {
      warned.push(outside);
      return;
    }
    const perCall = stage === "publication" ? place : undefined;
    const lift = perCall?.overAllCalls;
    const parks =
      !ended &&
      (stage === "answers" || stage === "publication") &&
      !pastDepth(outside) &&
      refusalCannotRun(answers, index, factSite(outside.file, outside.span), diagnostic);
    const mayLift =
      perCall !== undefined &&
      (refusals === "refused" || (refusals === "every" && lift !== undefined));
    if (parks && !mayLift) {
      parked.push(outside);
      return;
    }
    const refusal = outsideSlice(core, outside, place?.reason ?? null);
    if (refusals === "every")
      met.push({
        refusal,
        stage,
        ...(outside.because === undefined ? {} : { because: outside.because }),
        ...(lift === undefined
          ? {}
          : { lift: lift === "checked" ? lift : "named" in lift ? "named" : "unowed" }),
      });
    else if (refusals === "refused" && perCall !== undefined) {
      const site = diagnostic === undefined ? null : siteKey(diagnostic.site);
      const unchecked: RunChecked[] = [];
      let withdrawn: string | null = null;
      if (lift !== undefined && lift !== "checked") {
        // (named: the run-check record on each use's published warning that names the call, at its own site, ruling
        // 76851)
        if ("unowed" in lift)
          unchecked.push({
            ...runChecked(outside, lift.unowed, "creator can act"),
            ...(lift.parameter === undefined ? {} : { parameter: lift.parameter }),
          });
        else
          for (const use of lift.named)
            unchecked.push(
              runChecked(
                { file: index.fileOf(use), span: use.span, what: outside.what },
                runCheckedWarning({ check: "type", value: use }),
                "creator can act",
              ),
            );
        if (diagnostic !== undefined) withdrawn = `${site}:${diagnostic.code}`;
      }
      liftable.push({
        refusal,
        site,
        held: lift === undefined,
        parks: parks ? outside : null,
        unchecked,
        withdrawn,
      });
    } else throw refusal;
  };
  const meetContract = (error: OutsideContract, diagnostic?: CheckedDiagnostic): void => {
    const outside = {
      file: index.fileOf(error.expression),
      span: error.expression.span,
      what: error.what,
      ...(error.because === undefined ? {} : { because: error.because }),
    };
    meet(
      error.checkedWhenRun === undefined ? outside : runChecked(outside, error.checkedWhenRun),
      diagnostic,
      error.functionPlace,
    );
  };
  try {
    const nulls = nullOperands(answers, index);
    if (refusals !== "past") {
      // (#3965: a store the identity view would make a key's declaration, then a read of a written union at a cell and
      // at every other consumer outside the closed set, first: a later answer's refusal of its use is its consequence)
      const reads = readsOf(answers, index, view);
      for (const outside of keyDeclarations(reads)) meet(outside);
      if (reads.judges) {
        for (const outside of unionCellReads(reads)) meet(outside);
        for (const outside of unionReads(reads)) meet(outside);
      }
      for (const outside of outsideAnswers(
        answers,
        index,
        speakerNames(core.files),
        addCandidates,
        nulls,
      ))
        meet(outside);
      for (const outside of neverMatching(answers, index)) meet(outside);
    }
    stage = "publication";
    // (#4455: an error an operand's own kinds prove is delivered without a plan, before the gates that certify one; a
    // start value's proved random selection too, #5939)
    const proved = met.length === 0 ? provedErrors(answers, core, index) : null;
    if (proved !== null) {
      const checked = withParkedRefusals(
        withRunChecked(checkedOnSource(view, proved, answers.work), warned, actionable),
        parked,
      );
      const facts = coreFacts(answers, index, core);
      const outcome = { checked, facts: () => facts };
      return { outcome, marked, liftable, actionable };
    }
    // (the facts are by site, which the view keeps: a call read as its argument keeps the call's span)
    const late: OutsideContract[] = [];
    const checked = withRunChecked(
      checkedOnSource(
        view,
        coreCheckResult(
          answers,
          index,
          core,
          meetContract,
          (refused) => late.push(refused),
          heard,
          addCandidates,
          (outside) => meet(outside),
          nulls.made,
        ),
        answers.work,
      ),
      warned,
      actionable,
    );
    const facts = coreFacts(answers, index, core);
    // (#6900, after the analysis's own refusals and before the copy cycles' and the literal cells': the first store in
    // source order whose outside data the analysis cannot show fits its place, as admission's decisions record it: R)
    stage = "outside data";
    if (refusals !== "past")
      for (const unproved of answers.unprovedOutsideStores)
        meet({
          file: unproved.site.file,
          span: index.spanAt(unproved.site),
          what: "a store of outside data that the analysis cannot show fits its place",
          because: () => unproved.because,
        });
    // (#4007: the stores of each copy edge where landing discovery is cut)
    stage = "copy cycles";
    if (refusals !== "past")
      for (const cycle of answers.cycleStores)
        meet({
          file: cycle.file,
          span: index.spanAt(cycle),
          what: "a copy cycle that puts a tested part ever deeper",
        });
    stage = "literal cells";
    if (refusals !== "past") for (const refused of late) meetContract(refused);
    const told = withParkedRefusals(checked, parked);
    if (met.length > 0) throw new GatesMet(answers, index, met, null, told);
    return { outcome: { checked: told, facts: () => facts }, marked, liftable, actionable };
  } catch (error) {
    // (a limit is told as one, whatever refusal the route went on past before it)
    if (error instanceof BudgetExhausted && refusals !== "every") throw error;
    if (
      !(error instanceof OutsideContract) &&
      !(error instanceof CandidateOutsideSlice) &&
      !(error instanceof BudgetExhausted)
    )
      throw error;
    // (the route would have stopped at the first liftable refusal it went on past)
    if (liftable.length > 0) throw liftable[0]!.refusal;
    // (thrown by a gate's helper: the route's refusal, and in `"every"` the end of the analysis it continues)
    ended = true;
    if (error instanceof OutsideContract) meetContract(error);
    else if (refusals !== "every") throw error;
    else if (error instanceof CandidateOutsideSlice) met.push({ refusal: error, stage: "capture" });
    if (met.length === 0) throw error;
    throw new GatesMet(
      answers,
      index,
      met,
      error instanceof BudgetExhausted ? "allowance" : "gate",
    );
  }
}

/** The request with what the core reads beside the programs; the compiler gives both for every file. */
function coreRequest(request: TypeAnalysisRequest): CoreAnalysisRequest {
  const files = request.files.map((file): CoreFile => {
    if (file.source === undefined || file.picks === undefined)
      throw new Error(`The coarse core needs the source and the picks of '${file.path}'.`);
    return { ...file, source: file.source, picks: file.picks };
  });
  return { ...request, files };
}

/** The signal of a program outside the slice; a value past the analysis's depth is `TSC012` (`pastValueDepth`). */
function outsideSlice(
  request: CoreAnalysisRequest,
  outside: Outside,
  functionPlace: FunctionPlaceReason | null = null,
): CandidateOutsideSlice {
  if (pastDepth(outside))
    throw new TypeAnalysisRefused("value-depth", outside.file, outside.span, "file");
  return new CandidateOutsideSlice(
    request.files[outside.file]!.path,
    { file: outside.file, start: outside.span.start.offset, end: outside.span.end.offset },
    outside.what,
    functionPlace,
  );
}

/** Whether a refusal is of a value past the analysis's depth (`pastValueDepth`). */
function pastDepth(outside: Outside): boolean {
  return outside.what === VALUE_DEPTH;
}
