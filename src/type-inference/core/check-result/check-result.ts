import type { Statement, CallExpression, Expression, Identifier } from "../../../ast.js";
import { messageColorDiagnostics } from "../../../authored-presentation.js";
import { checksKnownText } from "../../../builtin-call-checks.js";
import { isConversion, type Conversion, CONVERSIONS } from "../../../conversions.js";
import { type Diagnostic, createDiagnostic, DiagnosticSeverity } from "../../../diagnostics.js";
import { isRepeatCount } from "../../../loop-rules.js";
import { expressionLabel } from "../../../operation-check-support.js";
import { isRegex } from "../../../values/value-predicates.js";
import {
  isTextMethod,
  TEXT_METHODS,
  type DomainValue,
  takesText,
  takesRegex,
  stringLength,
} from "../../../text-operations.js";
import { literalRange } from "../../../switch-cases.js";
import { type TypePlan } from "../../../plan/model.js";
import { createSourceSpan, type SourcePosition, createSourcePosition } from "../../../source.js";
import {
  type KnownValue,
  KnownValues,
  findVisibleOverflows,
  isStaticDuration,
} from "../../../static-evaluation.js";
import { isCalendar, unitValue } from "../../../duration.js";
import { type StaticType, members, UNKNOWN_TYPE, union, openType } from "../../../static-types.js";
import { staticText } from "../../../expression-children.js";
import { typeFromAnnotation } from "../../../static-types/annotations.js";
import { typeKey } from "../../../storage-types.js";
import type { FactSite, SolvedTypeFacts, TypeCheckResult } from "../../backend.js";
import type { SourceSite, PlaceId } from "../../graph.js";
import { type Answers, coreResult, outsidePart } from "../answers.js";
import { BudgetExhausted } from "../budget.js";
import { knownDurationErrors } from "./known-durations.js";
import { unsearchableRegexErrors } from "./known-regexes.js";
import { messageReceived } from "./message-text.js";
import { speakerFlowInput } from "./speaker-flow-input.js";
import {
  type ContractResult,
  levelWalk,
  levelProof,
  typeOfLevels,
  SliceDepth,
  COLLECTIONS,
  typeOfKinds,
} from "../contract-descriptors.js";
import { withoutEmpty } from "../exact-path.js";
import {
  type FallbackUses,
  otherwiseChains,
  provesNonNull,
  unusedFallbackRule,
} from "./otherwise.js";
import { type ItemTag } from "../items.js";
import { type CoreAnalysisRequest, siteKey as sourceKey } from "../program.js";
import { type MessageSource, coreMessage, messageSource, staticCode } from "../messages.js";
import { writtenTypeErrors } from "../written.js";
import {
  type CheckedDiagnostic,
  type CoreResult,
  ofWrittenRange,
  outcomeOf,
  readChecksItself,
  type StaticDiagnostic,
  type StaticErrorRule,
  type StaticRule,
  type CoreDiagnostic,
} from "../result.js";
import {
  OutsideContract,
  SliceIndex,
  declarations,
  factSite,
  flowNodeAt,
  nodeOf,
  outsideStructure,
  siteKey,
  statementPlace,
  unwrap,
} from "./slice-index.js";
import type { RunChecked } from "../slice-syntax.js";
import type { LiftedAdds } from "./insertions.js";
import { answerComparisons } from "./answer-comparisons.js";
import type { WrittenValue } from "./argument-values.js";
import { knownArgumentErrors } from "./known-arguments.js";
import { choiceButtonErrors } from "./choice-buttons.js";
import { ownHandlesRefused } from "./own-handles.js";
import { runtimeChecks, settledOwed } from "./runtime-plan.js";
import { literalCellChecks } from "./literal-cell-checks.js";
import { literalCellRule, wholeRead } from "./literal-cell-rule.js";
import { analysisRefusal } from "../stop-diagnostics.js";
import { changedCopies } from "./changed-copies.js";
import { constantWrites } from "./constant-writes.js";
import { duplicateDictKeys } from "./dict-keys.js";
import { startValueRefusal, startValueUses } from "./start-values.js";
import { Contracts } from "./store-contracts.js";
import { cannotRunWays, publishedWays } from "./ways.js";
import { unreachableNoValue } from "./no-value-ways.js";
import { sessionDefaults, storageKeyDiagnostics, storageKeysOutside } from "./storage.js";
import { queryFromProblems } from "./query-from.js";
import { emptyPicks } from "./tag-picks.js";
import { formShapes } from "./form-shapes.js";
import { missingNames } from "../../missing-names.js";
import { HeldNamesIndex } from "./held-names.js";
import { knownElementReads, type ElementReads } from "./element-reads.js";
import { knownLengthProblems, type TodayValues } from "./lengths.js";
import { operandErrors } from "./operand-errors.js";
import { emptyLiteralPrefills, submitsByItself } from "../slice-syntax/operand-rules.js";
import { liveNodes, reachedNodes } from "./reached.js";
import { parkedFault, parkedOf } from "./parked-faults.js";
import { reservedCells } from "./reserved-cells.js";
import { emptyListWays, ruledOutSelections } from "./ruled-out-selections.js";

/*
 * The consumer of the coarse core: one walk over the source with the core's answers, which makes what the compiler
 * consumes, `TypeCheckResult`, and the facts the analysis settled on, for the slice `CORE_BACKEND` accepts
 * (`backend.ts`).
 */

/**
 * A diagnostic of the core as the compiler reports it: its rule's code (D3 (a)), the severity of its class, its
 * sentences (`messages.ts`, D1) and its site's span (D2).
 */
function diagnosticOf(diagnostic: CheckedDiagnostic, source: MessageSource): Diagnostic {
  return createDiagnostic(
    diagnostic.class === "compile-error" ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
    diagnostic.code,
    coreMessage(diagnostic, source),
    createSourceSpan(
      positionAt(source, diagnostic.site.file, diagnostic.site.start),
      positionAt(source, diagnostic.site.file, diagnostic.site.end),
    ),
  );
}

/** A source position at an offset of a file, its line and column from the source's line index (each file's once). */
function positionAt(source: MessageSource, file: number, offset: number): SourcePosition {
  const site = { file, start: offset, end: offset };
  return createSourcePosition(offset, source.line(site) - 1, source.column(site));
}

/**
 * What the compiler consumes of the analysis of a program inside the slice. Each of its own refusals goes to `refuse`,
 * which throws or goes on (`meet` in `outcomeOf`); a literal cell's region goes to `late`, met after every other gate.
 * `heard` hears each published diagnostic, with the core's it renders and their source (#5691), those the screen made
 * in place of its refusals (`nullOperands`) among them.
 */
export function coreCheckResult(
  answers: Answers,
  index: SliceIndex,
  request: CoreAnalysisRequest,
  refuse: (refused: OutsideContract, diagnostic?: CheckedDiagnostic) => void = (refused) => {
    throw refused;
  },
  late: (refused: OutsideContract) => void = refuse,
  heard: (
    published: Diagnostic,
    diagnostic: CheckedDiagnostic,
    source: MessageSource,
  ) => void = () => {},
  lifted: LiftedAdds = new Map(),
  warn: (outside: RunChecked) => void = () => {},
  nullOperands: readonly CoreDiagnostic[] = [],
): TypeCheckResult {
  const diagnostics: Diagnostic[][] = request.files.map(() => []);
  const { checks, core, places, waived } = runtimeChecks(
    answers,
    index,
    request,
    (diagnostics) => reportedDiagnostics(answers, diagnostics),
    refuse,
    lifted,
    warn,
  );
  const expected = lookup(core.expected);
  const known = knownValues(answers, index, expected);
  const reserved = reservedCells(answers, index);
  const cells = literalCellChecks(
    answers,
    index,
    checks,
    core.fallbackChecks,
    known,
    core.addChecks ?? new Map(),
    reserved,
  );
  const rule = literalCellRule(
    answers,
    index,
    request.options.written,
    cells.checks,
    (store) => checks.get(store)?.type ?? null,
    reserved,
  );
  // (on known values of its own, so the known-value work its walk spends is not the checks')
  const own = knownValuesOf(answers, index, expected);
  for (const refused of knownAmountsRefused(index, own, request))
    refuse(new OutsideContract(refused, "this unit expression"));
  const knownArguments = knownArgumentErrors(index, own);
  for (const { play, what } of ownHandlesRefused(answers, index))
    refuse(new OutsideContract(play, what));
  // (the type a start value's check enforces: its plan's check, else the check its store would carry, whose contracts
  // are built only for a global with no plan check; none where a start value's TSV055 leaves the script no plan, so
  // that error is told with the others, not after the part refusal, #5939)
  let startContracts: Contracts | undefined;
  const uses = startValueUses(answers, index);
  const atStart =
    uses.length > 0
      ? null
      : startValueRefusal(
          answers,
          index,
          erredOperands(answers, index).errors,
          (global) =>
            (
              checks.get(global) ??
              (startContracts ??= new Contracts(
                answers,
                index,
                declarations(answers, index),
              )).stored(global)
            )?.type ?? null,
        );
  if (atStart !== null) refuse(atStart);
  const fallbacks = fallbackUses(answers, index);
  const constants = constantWrites(answers, index, request.files);
  const storage = storageKeyDiagnostics(
    answers,
    index,
    request.files.map((file) => file.path),
    (load) => checks.get(load)?.type ?? null,
    false,
    refuse,
  );
  // (#5758: a checked cell's own warning where the analysis gives no `ofAnotherType` inside the cell nor, for a cell not
  // reserved, at an expression that holds it, no error at such an expression or inside its literal; a cell whose warning
  // the route would refuse, its value taken from a function's transfers, keeps the base's answer, its check dropped
  // with it, but for a reserved one)
  const ruleChecks = new Map(rule.checks);
  const said = [...answers.diagnostics, ...storage.diagnostics, ...uses];
  const siteKey = (file: number, start: number, end: number): string => `${file}:${start}:${end}`;
  const sites = new Set(
    said.flatMap((diagnostic) =>
      ofAnotherType(diagnostic) || diagnostic.class === "compile-error"
        ? [siteKey(diagnostic.site.file, diagnostic.site.start, diagnostic.site.end)]
        : [],
    ),
  );
  const errorSites = new Set(
    said.flatMap((diagnostic) =>
      diagnostic.class === "compile-error"
        ? [siteKey(diagnostic.site.file, diagnostic.site.start, diagnostic.site.end)]
        : [],
    ),
  );
  /** Each file's starts of the diagnostics `pick` takes, in order. */
  const startsOf = (pick: (diagnostic: CheckedDiagnostic) => boolean): number[][] => {
    const starts = request.files.map((): number[] => []);
    for (const diagnostic of said)
      if (pick(diagnostic)) starts[diagnostic.site.file]!.push(diagnostic.site.start);
    for (const each of starts) each.sort((a, b) => a - b);
    return starts;
  };
  const errorStarts = startsOf((diagnostic) => diagnostic.class === "compile-error");
  const warningStarts = startsOf(ofAnotherType);
  /** Whether one of `starts` lies inside `expression`. */
  const inside = (starts: readonly number[], expression: Expression): boolean => {
    let low = 0;
    let high = starts.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (starts[middle]! < expression.span.start.offset) low = middle + 1;
      else high = middle;
    }
    return low < starts.length && starts[low]! < expression.span.end.offset;
  };
  // (a value read whole that this rule warns of at an earlier read against one type, in source order, or a store's
  // own warning names anywhere against the same kinds, below, has its warning: one per value and receiving type; a
  // warning or a store's in code that never runs, which is not reported, takes no value's place)
  const warned = new Set<string>();
  const ruleValues = new Map<CheckedDiagnostic, string | null>();
  const reported = new Set(
    reportedDiagnostics(
      answers,
      rule.warnings.map((each) => each.warning),
    ),
  );
  const ruleWarnings = [...rule.warnings]
    .sort(
      (a, b) =>
        a.warning.site.file - b.warning.site.file || a.warning.site.start - b.warning.site.start,
    )
    .flatMap(({ warning, cell, same, top, value }) => {
      // (a reserved cell's check and warning stay where its value goes on into an untyped place: its literal's kind
      // rests on the check, which V30 §13 publishes with its warning, #4551)
      if (!reserved.has(cell) && places.refusal(warning) !== null) {
        ruleChecks.delete(cell);
        return [];
      }
      if (value !== null && reported.has(warning)) {
        const type = rule.checks.get(cell)!.type;
        answers.messageWork(1);
        const key = `${value} ${planKey(type)}`;
        if (warned.has(key)) return [];
        warned.add(key);
        const kinds = scalarKinds(type);
        ruleValues.set(warning, kinds === null ? null : `${value} ${kinds}`);
      }
      const { file } = warning.site;
      // (a holder's `ofAnotherType` stands for an unreserved cell's warning, the store's check covering it; a reserved
      // cell's check is its own, beside the holder's store, so only an error there silences it: ruling 138648)
      const silencing = reserved.has(cell) ? errorSites : sites;
      return same.some((other) =>
        silencing.has(siteKey(file, other.span.start.offset, other.span.end.offset)),
      ) ||
        inside(warningStarts[file]!, cell) ||
        inside(errorStarts[file]!, top)
        ? []
        : [warning];
    });
  const result = checkedOf(
    answers,
    index,
    known,
    fallbacks,
    request,
    storage.diagnostics,
    uses,
    knownArguments,
    ruleWarnings,
    nullOperands,
  );
  const ways = {
    ...publishedWays(answers, index, initializerOf(answers, index), known, fallbacks),
    cannotRun: cannotRunWays(answers, index),
  };
  const unreachableExit = unreachableNoValue(answers, index, ways);
  // (a selection's empty-check is the read's own check when it runs, which the route publishes no warning for; a
  // waived warning goes with its path's check, #4024)
  const left = new Set<CheckedDiagnostic>(waived);
  const elsewhere = new Set<string>();
  // (only a reported store's warning stands for a value's: one in code that never runs is not shown, #4551)
  const storeWarnings = result.diagnostics.filter(
    (diagnostic) =>
      "rule" in diagnostic && diagnostic.rule.rule === "store" && !ruleValues.has(diagnostic),
  );
  for (const diagnostic of reportedDiagnostics(answers, storeWarnings))
    if ("rule" in diagnostic && diagnostic.rule.rule === "store") {
      answers.messageWork(1);
      const read = index.findExpressionAt(diagnostic.site);
      const value = read === undefined ? null : wholeRead(answers, index, read);
      if (value !== null)
        elsewhere.add(`${value} ${[...new Set(diagnostic.rule.type)].sort().join("|")}`);
    }
  for (const [warning, key] of ruleValues)
    if (key !== null && elsewhere.has(key)) left.add(warning);
  const published = result.diagnostics.filter(
    (diagnostic) =>
      !readChecksItself(diagnostic) && !left.has(diagnostic) && !unreachableExit(diagnostic.site),
  );
  // (a function's place without a written type and the use of an untyped parameter's value, for every diagnostic
  // alike: `FunctionPlaces`; but a step with no result, whose proof reads no name, is that error wherever it stands,
  // also in an untyped function's result, 107216 point 3, and a written range's warning reads literals alone)
  for (const diagnostic of published) {
    const refused =
      (diagnostic.kind === "static" && diagnostic.code === "TSV050") || ofWrittenRange(diagnostic)
        ? null
        : places.refusal(diagnostic);
    if (refused !== null) refuse(refused, diagnostic);
    // (a store's check the analysis judged unable to stand in, by its rule's reason, #1749)
    else if (
      "rule" in diagnostic &&
      diagnostic.rule.rule === "store" &&
      diagnostic.rule.refused !== undefined
    ) {
      const at = index.findExpressionAt(diagnostic.site) ?? index.findStatementAt(diagnostic.site);
      if (at !== undefined) refuse(new OutsideContract(at, diagnostic.rule.refused), diagnostic);
    }
  }
  // (a program the analysis rejects has no plan to let a value through: nothing to decline; an error rule 1.11 parks
  // rejects nothing)
  if (
    !published.some(
      (diagnostic) =>
        !places.superseded(diagnostic) &&
        diagnostic.class === "compile-error" &&
        !parkedFault(answers, index, diagnostic),
    )
  ) {
    settledOwed(answers, index);
    for (const refusal of cells.refused) late(refusal);
  }
  // (on first need: a message asks it only at a storage key, and its work is charged where it runs)
  let flow: ReturnType<typeof speakerFlowInput> | undefined;
  const speakerFlow = () => (flow ??= speakerFlowInput(answers, index));
  const source = messageSource(
    request.files.map((file) => file.source),
    published,
    answers,
    (units) => answers.messageWork(units),
    request.files.map((file) => file.path),
    (speakers, property) => speakerFlow().gives(speakers, property),
  );
  const shown = new Set(reportedDiagnostics(answers, published));
  // A literal may store several outside values at one site. For each writer, the value's own
  // warnings stand for its parts, otherwise show the shallowest part in site order.
  // `runtimeChecks` has already taken every part's obligation.
  const warningsByWriter = new Map<string, { diagnostic: CheckedDiagnostic; depth: number }>();
  for (const diagnostic of shown) {
    if (
      diagnostic.class !== "warning-runtime-check" ||
      diagnostic.rule.rule !== "store" ||
      diagnostic.obligation.kind !== "copy-type" ||
      diagnostic.kinds[0] !== "unknown" ||
      (diagnostic.provenance.context !== "unknown" && diagnostic.provenance.context !== "later") ||
      places.superseded(diagnostic)
    )
      continue;
    const depth = outsidePart(diagnostic.obligation) ? diagnostic.rule.steps.length : 0;
    const writer = diagnostic.provenance.writers[0];
    const key = sourceKey(diagnostic.site) + "/" + (writer === undefined ? "" : sourceKey(writer));
    const previous = warningsByWriter.get(key);
    if (previous !== undefined) {
      if (depth > 0 && previous.depth <= depth) {
        shown.delete(diagnostic);
        continue;
      }
      if (previous.depth > 0) shown.delete(previous.diagnostic);
    }
    warningsByWriter.set(key, { diagnostic, depth });
  }
  // (each list of calls of unknown actuals by its warning's file, its labels made once: every verdict with unknown
  // actuals of one formal shares one list, made once per formal in `composeDirect`)
  const labels = new Map<readonly SourceSite[], Map<number, { text: string; count: number }>>();
  const labelsOf = (
    unknown: readonly SourceSite[],
    file: number,
  ): { text: string; count: number } => {
    let byFile = labels.get(unknown);
    if (byFile === undefined) labels.set(unknown, (byFile = new Map()));
    let found = byFile.get(file);
    if (found === undefined) {
      // (each call by its own line, with its file's path where it is not the warning's file, a line named once)
      answers.messageWork(unknown.length);
      const named = new Set(
        unknown.map((at) =>
          at.file === file
            ? `line ${source.line(at)}`
            : `line ${source.line(at)} of ${request.files[at.file]!.path}`,
        ),
      );
      byFile.set(file, (found = { text: [...named].join(", "), count: named.size }));
    }
    return found;
  };
  for (const diagnostic of published)
    if (shown.has(diagnostic) && !places.superseded(diagnostic)) {
      const verdict = places.keptVerdict(diagnostic);
      const grouped = places.groupedWarning(diagnostic);
      const shownOne = diagnosticOf(grouped, source);
      // (heard as the analysis gave it: rule 1.11 parks a fault where it is shown)
      const shown = parkedFault(answers, index, grouped)
        ? parkedOf
        : (published: Diagnostic) => published;
      const calls = verdict?.unknown ?? places.joinCalls(diagnostic);
      if (calls === undefined) {
        diagnostics[diagnostic.site.file]!.push(shown(shownOne));
        heard(shownOne, grouped, source);
        continue;
      }
      // (the grouped warning's sentence naming its calls, made for the author after the analysis: a step a label)
      const lines = labelsOf(calls, diagnostic.site.file);
      answers.messageWork(lines.count);
      const named = {
        ...shownOne,
        message: `${shownOne.message} The calls on ${lines.text} are checked here when the script runs.`,
      };
      diagnostics[diagnostic.site.file]!.push(shown(named));
      heard(named, grouped, source);
    }
  // by site, so a file's order does not follow the core's consumer order (a receiver's and a member's warnings start alike)
  for (const list of diagnostics) list.sort(bySite);
  // (on known values of their own, here and in the ways below, so that these messages spend none of the work that
  // another check has for its known values; and a written text needs no work, so its name is always read)
  const values = knownValuesOf(answers, index, expected);
  const valueOf = (expression: Expression) => staticText(expression) ?? values.known(expression);
  const missing = missingNames(
    answers.identity.source.files,
    new HeldNamesIndex(answers, index, valueOf).bySite(),
    {
      known: (expression) => valueOf(answers.identity.viewOf(expression)),
      nonNull: (expression) => {
        const node = flowNodeAt(answers, index, answers.identity.viewOf(expression));
        return node !== undefined && provesNonNull(answers.at(node)?.items ?? null);
      },
    },
    diagnostics,
  );
  const tests = new Set<Expression>(missing.tests.map((test) => answers.identity.viewOf(test)));
  const untoldWays = (): TypeCheckResult["untoldWays"] => {
    const untold = knownValuesOf(answers, index, expected, (call) => tests.has(call));
    const untoldOf = (expression: Expression) => untold.known(expression);
    return {
      ...publishedWays(answers, index, initializerOf(answers, index), untoldOf, fallbacks, {
        condition: () => undefined,
        empty: () => false,
        found: (step) => (tests.has(step) ? "either" : undefined),
      }),
      cannotRun: ways.cannotRun,
    };
  };
  return {
    diagnostics: missing.diagnostics,
    runtimeChecks: checks,
    coreChecks: {
      ...core,
      cellChecks: new Map([...cells.checks, ...ruleChecks]),
      constantWrites: constants.checked,
    },
    formShapes: formShapes(answers, index),
    ways,
    unreachable: unreachable(answers, index),
    speakerFlow: speakerFlow().input,
    storageTypes: storage.types,
    known,
    untoldWays: tests.size === 0 ? null : untoldWays(),
  };
}

/** Diagnostics by site, then code and sentence. */
function bySite(a: Diagnostic, b: Diagnostic): number {
  return (
    a.span.start.offset - b.span.start.offset ||
    a.span.end.offset - b.span.end.offset ||
    (a.code < b.code ? -1 : a.code > b.code ? 1 : 0) ||
    (a.message < b.message ? -1 : a.message > b.message ? 1 : 0)
  );
}

/**
 * The errors an operand's own kinds prove (#4455), as the compiler reports them, with nothing a plan needs: such an
 * error depends on that operand alone, whose items carry no untyped parameter's mark (`settles`), so none of the gates
 * that certify a plan stands before it; with them, a start value's random selection its answers prove (`startValueUses`,
 * #5939). `null` where no operator error the analysis proved may run (ADR 0021 rule 1.11).
 */
export function provedErrors(
  answers: Answers,
  request: CoreAnalysisRequest,
  index: SliceIndex,
): TypeCheckResult | null {
  const operators = answers.diagnostics.filter(
    (diagnostic) =>
      diagnostic.class === "compile-error" &&
      "rule" in diagnostic &&
      diagnostic.rule.rule === "operator" &&
      diagnostic.rule.proved !== undefined,
  );
  // (only one that can run leaves the script no plan: rule 1.11 parks the others, shown beside it as warnings)
  if (!operators.some((diagnostic) => !parkedFault(answers, index, diagnostic))) return null;
  return provedOnly(answers, request, index, operators);
}

/**
 * The errors of the writes into constants' data (V30 §12), with any of the start values, for a script the route refuses
 * elsewhere: each depends on its own path's kinds, not on what was refused. `null` where no such write may run.
 */
export function constantWriteErrors(
  answers: Answers,
  request: CoreAnalysisRequest,
  index: SliceIndex,
): TypeCheckResult | null {
  return constantWrites(answers, index, request.files).diagnostics.some(
    (diagnostic) =>
      diagnostic.class === "compile-error" && !parkedFault(answers, index, diagnostic),
  )
    ? provedOnly(answers, request, index, [])
    : null;
}

/** These operator errors with the others proved apart from the gates: start values' and constants'. */
function provedOnly(
  answers: Answers,
  request: CoreAnalysisRequest,
  index: SliceIndex,
  operators: readonly CheckedDiagnostic[],
): TypeCheckResult {
  const proved = [
    ...operators,
    ...startValueUses(answers, index),
    ...constantWrites(answers, index, request.files).diagnostics,
  ];
  const source = messageSource(
    request.files.map((file) => file.source),
    proved,
    answers,
    (units) => answers.messageWork(units),
  );
  return errorsAlone(request, proved, source, (diagnostic) =>
    parkedFault(answers, index, diagnostic),
  );
}

/**
 * The errors of the written types the union rule refuses (TSV075, V30 §13, `writtenTypeErrors`), as the compiler
 * reports them, with nothing a plan needs: they read the written types alone, so the route gives them before its
 * screen and its analysis (#3965). `null` where the request has none.
 */
export function writtenTypeResult(request: CoreAnalysisRequest): TypeCheckResult | null {
  const written = writtenTypeErrors(request.files.map((file) => file.program));
  if (written.length === 0) return null;
  const source = messageSource(
    request.files.map((file) => file.source),
    written,
  );
  return errorsAlone(request, written, source);
}

/** A result of these errors alone, by file and site. */
function errorsAlone(
  request: CoreAnalysisRequest,
  errors: readonly CheckedDiagnostic[],
  source: MessageSource,
  parked: (diagnostic: CheckedDiagnostic) => boolean = () => false,
): TypeCheckResult {
  const diagnostics: Diagnostic[][] = request.files.map(() => []);
  for (const diagnostic of errors)
    diagnostics[diagnostic.site.file]!.push(
      parked(diagnostic)
        ? parkedOf(diagnosticOf(diagnostic, source))
        : diagnosticOf(diagnostic, source),
    );
  for (const list of diagnostics) list.sort(bySite);
  return {
    diagnostics,
    runtimeChecks: new Map(),
    formShapes: new Map(),
    ways: { paths: new Map(), operands: new Map(), cannotRun: new Set() },
    unreachable: new Set(),
    speakerFlow: { reads: new Map(), stores: new Map(), defaults: new Map() },
    storageTypes: [],
    known: NO_KNOWN,
    untoldWays: null,
  };
}

/** No known value, made at module scope: a published callback that holds nothing of an analysis. */
const NO_KNOWN = (): undefined => undefined;

/**
 * The known values of a program, shared with the answers. The compiler asks them after the outcome too (a presentation
 * value's checks, V30 §37), within the same limit: a question past it refuses the analysis (`TypeAnalysisRefused`, #2801);
 * on the candidate route they ask it nothing then (`ReadKinds`).
 */
function knownValues(
  answers: Answers,
  index: SliceIndex,
  expected: (call: CallExpression) => TypePlan | undefined,
): (expression: Expression) => KnownValue | undefined {
  const values = knownValuesOf(answers, index, expected);
  const reads = readKindsOf(answers);
  const known = (expression: Expression) => {
    try {
      return values.known(expression);
    } catch (error) {
      if (!(error instanceof BudgetExhausted)) throw error;
      throw reads.refusal(error);
    }
  };
  answers.shareKnown(known);
  return known;
}

/** `map`'s lookup, made in a scope of its own: the closure holds the map alone, not a caller's other variables. */
function lookup<K, V>(map: ReadonlyMap<K, V>): (key: K) => V | undefined {
  return (key) => map.get(key);
}

/** The initializer whose value a read of a variable gets, as today's checker's (`keeps`), from the answers' stored map. */
function initializerOf(
  answers: Answers,
  index: SliceIndex,
): (identifier: Identifier) => Expression | undefined {
  const initializers = answers.initializers;
  return (identifier) => {
    const initializer = initializers.get(siteKey(index.fileOf(identifier), identifier.span));
    return initializer === undefined ? undefined : index.expressionAt(initializer);
  };
}

/**
 * A program's known values for the length checks (`lengths.ts`), by initializers alone as today's checker's `#known`
 * (no call's expected type nor a branch's narrowing), but none of a `fromJson` result: the run reads its JSON as its
 * expected type and gives its default where the JSON does not fit (ADR 0021 rule 1.7).
 */
function knownAsToday(
  answers: Answers,
  index: SliceIndex,
): TodayValues & { readonly stopped: (expression: Expression) => boolean } {
  const initializer = initializerOf(answers, index);
  let read = false;
  const values = new KnownValues(
    (identifier) => {
      read = true;
      return initializer(identifier);
    },
    undefined,
    undefined,
    readsJson,
  );
  const known = (expression: Expression): KnownValue | undefined => {
    try {
      return values.known(expression);
    } catch (error) {
      if (!(error instanceof BudgetExhausted)) throw error;
      throw analysisRefusal(answers.graph, answers.work, error.limit, null);
    }
  };
  return {
    known,
    stopped: (expression) => values.stopped(expression),
    read: (expression) => {
      read = false;
      const value = known(expression);
      return { value, literal: value !== undefined && !read };
    },
  };
}

/** The text `expression`'s known value is (`knownAsToday`), if any: the property a line's `y:` or `x:` names (V30 §16). */
export function knownText(
  answers: Answers,
  index: SliceIndex,
  expression: Expression,
): string | undefined {
  const value = knownAsToday(answers, index).known(expression);
  return typeof value === "string" ? value : undefined;
}

/** Each program's fold of the texts its conversions read, one for all, so that a chain of copies is walked once. */
const CONVERTED_TEXTS = new WeakMap<Answers, TodayValues>();

/**
 * The text a conversion's value is known to be (`knownAsToday`), if any (V30 §13). Its fold's work limit is its own: past
 * it a conversion warns, where a line's `y:` that is not known (`knownText`) refuses the script.
 */
export function convertedText(
  answers: Answers,
  index: SliceIndex,
  value: Expression,
): string | undefined {
  let values = CONVERTED_TEXTS.get(answers);
  if (values === undefined) CONVERTED_TEXTS.set(answers, (values = knownAsToday(answers, index)));
  const known = values.known(value);
  return typeof known === "string" ? known : undefined;
}

/** Makes the fold of what the program knows (`knownAsToday`), variables that keep their first value included. */
export function programValues(answers: Answers, index: SliceIndex): WrittenValue {
  return knownAsToday(answers, index).known;
}

/** Makes the fold of what is written alone, which `argument-values.ts` then asks for each expression. */
export function writtenValues(): WrittenValue {
  const values = new KnownValues(undefined, undefined, undefined, readsJson);
  return (expression) => values.known(expression);
}

/** The number `expression`'s known value is (`knownAsToday`), if any: as a `pow` base the compiler sees (V30 §12). */
export function knownNumber(
  answers: Answers,
  index: SliceIndex,
  expression: Expression,
): number | undefined {
  const value = knownAsToday(answers, index).known(expression);
  return typeof value === "number" ? value : undefined;
}

/**
 * Each program's element reads its known values decide (`knownElementReads`), found once by a fold of their own, so the
 * gate (`selectionAdmitted`) and the publication take the same answer (#3748).
 */
const ELEMENT_READS = new WeakMap<Answers, ElementReads>();

function elementReadsOf(answers: Answers, index: SliceIndex): ElementReads {
  let found = ELEMENT_READS.get(answers);
  if (found === undefined)
    ELEMENT_READS.set(
      answers,
      (found = knownElementReads(index, knownAsToday(answers, index), (read) =>
        answers.program().onTestedPath(index.site(read)),
      )),
    );
  return found;
}

/** The reads of `elementReadsOf` that fail, and the selections it could not decide. */
export function elementReadProofs(
  answers: Answers,
  index: SliceIndex,
): { readonly failing: ReadonlySet<Expression>; readonly undecided: ReadonlySet<Expression> } {
  const { found, undecided } = elementReadsOf(answers, index);
  return { failing: new Set(found.map(({ read }) => read)), undecided };
}

/** A program's known values, not shared with the answers. */
function knownValuesOf(
  answers: Answers,
  index: SliceIndex,
  expected: (call: CallExpression) => TypePlan | undefined,
  withheld?: (call: CallExpression) => boolean,
): KnownValues {
  const reads = readKindsOf(answers);
  return new KnownValues(
    initializerOf(answers, index),
    expected,
    // (the branch's narrowing at each read the walk evaluates, an operand's included, #1073 PR 2: where it admits no
    // kind of the value, as `n` under `if n is integer` with `n = 1.5`, the read never runs with it, so a dead branch is
    // no static error; constant work per read, inside the walk's own iteration, #1884)
    (identifier, value) => {
      const kinds = reads.of(index, identifier);
      return kinds === null || kinds.includes("unknown") || admitsKnown(kinds, value);
    },
    withheld,
  );
}

/**
 * Each read's admitted kinds, the known values' only question that charges the analysis (#7643): asked of the
 * analysis until `settle` stores every read's, before the candidate route publishes its answer, and drops the
 * answers; from then on a known value's callbacks reach the stored kinds, initializers (`initializerOf`) and expected
 * types (`lookup`), each made where no other closure's variables are, so the published known values hold no ledger.
 */
class ReadKinds {
  #answers: Answers | null;
  readonly #stored = new Map<string, readonly string[] | null>();

  public constructor(answers: Answers) {
    this.#answers = answers;
  }

  /**
   * A read's admitted kinds, `null` where the analysis has no answer at it; once settled, the stored ones, `null` at a
   * site that is no read (`SliceIndex.reads`), which the analysis answers at no identifier.
   */
  public of(index: SliceIndex, identifier: Identifier): readonly string[] | null {
    const site = index.site(identifier);
    const answers = this.#answers;
    if (answers === null) return this.#stored.get(`${site.file}:${site.start}:${site.end}`) ?? null;
    const node = answers.graph.expressionAt(site);
    const read = node === undefined ? undefined : answers.at(node);
    return read === undefined || read === null
      ? null
      : withoutEmpty(read.items).map((item) => item.tag);
  }

  /** The analysis's refusal at a limit an answer met; once settled no answer is asked, so none is met. */
  public refusal(error: BudgetExhausted): Error {
    const answers = this.#answers;
    return answers === null
      ? error
      : analysisRefusal(answers.graph, answers.work, error.limit, null);
  }

  /** Stores every read's kinds, each charged, and drops the answers. */
  public settle(index: SliceIndex): void {
    const answers = this.#answers;
    if (answers === null) return;
    for (const read of index.reads) {
      answers.work.charge("checks");
      const site = index.site(read);
      this.#stored.set(`${site.file}:${site.start}:${site.end}`, this.of(index, read));
    }
    this.#answers = null;
  }
}

/** Each analysis's `ReadKinds`, one for every known value made of it. */
const READ_KINDS = new WeakMap<Answers, ReadKinds>();

function readKindsOf(answers: Answers): ReadKinds {
  let found = READ_KINDS.get(answers);
  if (found === undefined) READ_KINDS.set(answers, (found = new ReadKinds(answers)));
  return found;
}

/**
 * Settles the analysis's `ReadKinds`, before the candidate route publishes its answer, so that the compiler's later
 * known values ask it nothing; a work refusal here refuses the script (#7643).
 */
export function settleKnownReads(answers: Answers, index: SliceIndex): void {
  readKindsOf(answers).settle(index);
}

/** A `fromJson` call, whose result a run may replace by its default: a reader of today's values does not know it. */
function readsJson(call: CallExpression): boolean {
  const callee = unwrap(call.callee);
  return callee.kind === "identifier" && callee.name === "fromJson";
}

/**
 * Each calendar amount whose known value gives no duration a run can hold. The view's steps are walked first, as
 * before #5796 gave a step that has no result its own check (`knownOverflowErrors`), so this check and the built-in
 * arguments' after it meet the known values with the work they had then; that walk's verdict is not this check's.
 */
function* knownAmountsRefused(
  index: SliceIndex,
  values: KnownValues,
  request: CoreAnalysisRequest,
): Generator<Expression, void, undefined> {
  for (const { program } of request.files) findVisibleOverflows(program, values);
  for (const unit of index.units) {
    if (unit.kind !== "unitExpression" || !unit.calendar) continue;
    const amount = values.quantity(unit.operand);
    if (typeof amount === "number" && typeof unitValue(amount, unit) === "string") yield unit;
  }
}

const OVERFLOW_MESSAGES = {
  zero: "This divides by zero, so it has no result. Divide by a value other than zero.",
  number: "This calculation gives a number too large to represent. Use smaller values.",
  duration: "This calculation gives a duration too long to represent. Use a shorter duration.",
  angle: "This calculation gives an angle too large to represent. Use a smaller angle.",
} as const;

/**
 * V30 §4 "Arithmetic operators": each step the compiler can prove has no result (TSV050) from the source alone, a fold
 * that reads no name's value (109019 on #6664): a step whose proof would need a name, its first value included, plans
 * and fails when it runs (#5796), since a branch's test, a comparison too, may exclude that value at the read.
 */
function knownOverflowErrors(answers: Answers, index: SliceIndex): StaticDiagnostic[] {
  const view = answers.identity;
  const values = new KnownValues(undefined, undefined, undefined, readsJson);
  const found: StaticDiagnostic[] = [];
  try {
    for (const [file, { program }] of view.source.files.entries())
      for (const { span, cause } of findVisibleOverflows(program, values)) {
        const message = OVERFLOW_MESSAGES[cause];
        const site = { file, start: span.start.offset, end: span.end.offset };
        found.push({
          class: "compile-error",
          kind: "static",
          code: "TSV050",
          site,
          at: index.findExpressionAt(site),
          rule: { rule: "operand", code: "TSV050", message },
        });
      }
  } catch (error) {
    if (!(error instanceof BudgetExhausted)) throw error;
    throw analysisRefusal(answers.graph, answers.work, error.limit, null);
  }
  return found;
}

/**
 * Whether a read's kinds admit a known scalar: `null`, text, a boolean, a whole number as an `integer` or a `number`, a
 * fraction as a `number`, a duration of its own kind.
 */
function admitsKnown(kinds: readonly string[], value: KnownValue): boolean {
  if (value === null) return kinds.includes("null");
  if (typeof value === "number")
    return kinds.includes("number") || (Number.isInteger(value) && kinds.includes("integer"));
  if (typeof value === "string") return kinds.includes("string");
  if (typeof value === "boolean") return kinds.includes("boolean");
  if (isStaticDuration(value)) return kinds.includes(value.kind);
  // (a structured value: its kinds are not decided here, so it keeps its known value)
  return true;
}

/** The operands' own errors (`operandErrors`), as the result and the plan's checks read them. */
const erredOperands = (answers: Answers, index: SliceIndex): ReturnType<typeof operandErrors> =>
  operandErrors(
    answers,
    index,
    () => expressionTypes(answers, index),
    writtenValues,
    () => programValues(answers, index),
  );

/**
 * The core's result with the checks that owe the runtime nothing (`StaticDiagnostic`, #1072):
 * the one list of diagnostics its record (`coreRecord`) and the compiler's diagnostics are both made from.
 * A rule goes into this function, not to a caller: the evidence tools count what `checkedResult` gives (#7988).
 */
function checkedOf(
  answers: Answers,
  index: SliceIndex,
  known: (expression: Expression) => KnownValue | undefined,
  fallbacks: FallbackUses,
  { files, options }: Pick<CoreAnalysisRequest, "files" | "options">,
  storage: readonly StaticDiagnostic[],
  startUses: readonly StaticDiagnostic[],
  knownArguments: ReturnType<typeof knownArgumentErrors>,
  /** The warnings of the plan's literal-cell checks (`literalCellRule`), which `checkedResult`, without a plan, lacks. */
  cellWarnings: readonly StaticDiagnostic[],
  /** Those the screen made in place of its refusals (`nullOperands`, slice-answers.ts). */
  nullOperands: readonly CoreDiagnostic[] = [],
  /** `checkedResult`'s, as `sessionDefaults` takes it. */
  outside = false,
): CoreResult {
  const own = [
    ...storage,
    ...sessionDefaults(answers, index, outside),
    ...startUses,
    ...cellWarnings,
    ...constantWrites(answers, index, files).diagnostics,
    ...queryFromProblems(index, options),
    ...emptyPicks(index, options),
    ...knownOverflowErrors(answers, index),
    ...choiceButtonErrors(answers, index),
    ...erredOperands(answers, index).buttons.warnings.map(
      ({ message, site }): StaticDiagnostic => ({
        class: "warning",
        kind: "static",
        code: "TSV029",
        site,
        rule: { rule: "replaceable-button", message },
      }),
    ),
    ...answerComparisons(answers, index),
    ...nullOperands,
  ];
  // (each in the analysis's site order, before the first diagnostic of a later site: a record's lists are in source
  // order; the duration check after the others, whose known values it leaves as they were)
  const statics = staticDiagnostics(answers, index, known, fallbacks);
  const durations = knownDurationErrors(index, known, (expression) =>
    (answers.at(nodeOf(answers, index, expression))?.items ?? []).map((item) => item.tag),
  );
  const at = (site: SourceSite): string => `${site.file}:${site.start}:${site.end}`;
  // (a known argument outside its built-in's domain is one problem with one diagnostic, the run's sentence: another
  // error at that argument, or past its parentheses, goes, as `round(2.5, decimals: 1.5)`'s integer error, #2720)
  const argued = new Set(knownArguments.atArguments.map(at));
  const found = [
    ...statics.filter((d) => d.class !== "compile-error" || !argued.has(at(d.site))),
    ...durations,
    ...unsearchableRegexErrors(index),
    ...own,
    ...knownArguments.errors,
  ].sort((a, b) => siteOrder(a.site, b.site));
  // (a known calendar offset, decision 6, a known duration operation the runtime refuses, #4914, or a step with no
  // result, #5796, is one problem with one diagnostic: the analysis's own warning of the operation at that site goes)
  const decided = new Set(
    [
      ...found.filter(
        (d) => ("rule" in d && d.rule.rule === "calendar-offset") || d.code === "TSV050",
      ),
      ...durations,
    ].map((d) => at(d.site)),
  );
  // (a wrong button has one error, which stands for what the analysis says of the value it returns)
  const { replaced } = erredOperands(answers, index).buttons;
  const analysed = answers.diagnostics.filter(
    (d) =>
      !replaced.has(d) &&
      !(d.class === "warning-runtime-check" && d.kind === "operator" && decided.has(at(d.site))) &&
      !(d.class === "compile-error" && argued.has(at(d.site))),
  );
  const diagnostics: CheckedDiagnostic[] = [];
  let next = 0;
  for (const diagnostic of analysed) {
    while (next < found.length && siteOrder(found[next]!.site, diagnostic.site) < 0)
      diagnostics.push(found[next++]!);
    diagnostics.push(diagnostic);
  }
  // (one at a time: a script sets how many there are, one per literal cell)
  while (next < found.length) diagnostics.push(found[next++]!);
  return { outcome: outcomeOf(diagnostics), diagnostics, checks: coreResult(answers).checks };
}

/**
 * V30 §18 (#1072): each chain of `otherwise` with the first link whose left side is never `null` (`provesNonNull` of
 * the core's answer at that read, through the one read route, `Answers.at`), `null` for none: the one decision the
 * warning that its fallbacks are never used (TSV062) and the ways the plan's checks follow (`publishedWays`) both read,
 * made once. A link's left side is read only while no earlier link proved its own: a chain is decided at its first.
 */
function fallbackUses(answers: Answers, index: SliceIndex): FallbackUses {
  return otherwiseChains(index.expressions)
    .map((chain) => ({
      chain,
      first: chain.findIndex((link) =>
        provesNonNull(answers.at(nodeOf(answers, index, link.left))?.items ?? null),
      ),
    }))
    .map(({ chain, first }) => ({ chain, first: first < 0 ? null : first }));
}

/** Two sites in source order: by file, start and end. */
function siteOrder(a: SourceSite, b: SourceSite): number {
  return a.file - b.file || a.start - b.start || a.end - b.end;
}

/**
 * What `ask` makes of a finished analysis's answers, its questions spending the analysis's allowance: one past it
 * refuses the analysis (`TypeAnalysisRefused`, ADR 0021 rule 1.10, #2801), so nothing of it is published. The
 * backend's outcome and the test-only checked result (`checkedResult`) both ask so.
 */
export function asked<T>(answers: Answers, ask: (answers: Answers) => T): T {
  try {
    return ask(answers);
  } catch (error) {
    if (!(error instanceof BudgetExhausted)) throw error;
    throw analysisRefusal(answers.graph, answers.work, error.limit, null);
  }
}

/**
 * Test-only: the core's result for a request, as the compiler reads it (`checkedOf`, `asked`), also outside the slice
 * (a typed parse not followed there has no expected type, a load's default no session-value error), but without the
 * literal cells' warnings and the calls' shape errors (`callShapeResult`), and with a parked fault (`parkedFault`) as
 * its error. `request` is not read: the answers keep the identity view the analysis read (#2493).
 */
export function checkedResult(answers: Answers, request: CoreAnalysisRequest): CoreResult {
  void request;
  // (the analysis read the request through its identity view, which its answers keep)
  const viewed = answers.identity.request;
  const index = new SliceIndex(viewed.files.map((file) => file.program));
  return asked(answers, (answers) => {
    let contracts: Contracts | null = null;
    const expected = (call: CallExpression): TypePlan | undefined => {
      contracts ??= new Contracts(answers, index, declarations(answers, index));
      try {
        return contracts.expected(call) ?? undefined;
      } catch (error) {
        if (error instanceof OutsideContract) return undefined;
        throw error;
      }
    };
    const storage = storageKeysOutside(
      answers,
      index,
      viewed.files.map((file) => file.path),
      () => {
        contracts ??= new Contracts(answers, index, declarations(answers, index));
        return contracts;
      },
    );
    return checkedOf(
      answers,
      index,
      knownValues(answers, index, expected),
      fallbackUses(answers, index),
      viewed,
      storage,
      startValueUses(answers, index),
      knownArgumentErrors(index, knownValuesOf(answers, index, expected)),
      [],
      [],
      true,
    );
  });
}

/**
 * The diagnostics no run can change, owing the runtime nothing, from the core's finished answers, each with its rule
 * (`StaticRule`). The repeat-count and text-argument checks skip a site the analysis diagnoses; a known length
 * (`lengths.ts`) runs beside such a diagnostic, as today's does.
 */
function staticDiagnostics(
  answers: Answers,
  index: SliceIndex,
  known: (expression: Expression) => KnownValue | undefined,
  fallbacks: FallbackUses,
): StaticDiagnostic[] {
  // (every one, a warning or a selection's note that is never published, `readChecksItself`, included)
  const analysisSites = new Set<string>();
  for (const diagnostic of answers.diagnostics)
    analysisSites.add(`${diagnostic.site.file}:${diagnostic.site.start}:${diagnostic.site.end}`);
  const found: StaticDiagnostic[] = [];
  const report = (
    at: Expression | Statement,
    rule: StaticErrorRule,
    site: SourceSite = index.site(at),
  ): void => {
    found.push({ class: "compile-error", kind: "static", code: staticCode(rule), site, at, rule });
  };
  for (const statement of index.statements)
    if (statement.kind === "repeatStatement") {
      const count = unwrap(statement.count);
      if (analysisSites.has(siteKey(index.fileOf(statement), count.span))) continue;
      const value = known(statement.count);
      if (typeof value === "number" && !isRepeatCount(value))
        report(statement.count, { rule: "repeat-count", value });
    }
  for (const call of index.calls) {
    const conversion = knownConversionError(answers, index, call);
    if (conversion !== null) report(conversion.value, conversion.rule);
    // (V30 §16: a known negative position of `removeAt`, today's TSV045 at the index, unless the analysis diagnoses it,
    // a `number` there)
    if (
      call.callee.kind === "propertyAccessExpression" &&
      call.callee.property.name === "removeAt" &&
      call.arguments.length === 1 &&
      call.arguments[0]!.kind === "positionalArgument"
    ) {
      const position = call.arguments[0]!.value;
      const value = known(position);
      if (
        typeof value === "number" &&
        value < 0 &&
        !analysisSites.has(siteKey(index.fileOf(position), unwrap(position).span))
      )
        report(position, {
          rule: "negative-index",
          value,
          list: expressionLabel(call.callee.object),
        });
    }
    // (an argument the analysis found a problem with is not read: its own diagnostic stands)
    const diagnosed = (argument: Expression): boolean =>
      analysisSites.has(siteKey(index.fileOf(argument), unwrap(argument).span));
    for (const found of knownTextArguments(answers, index, call, known, diagnosed))
      report(found.at, { rule: "text-argument", message: found.message });
  }
  for (const [operand, errors] of erredOperands(answers, index).errors)
    for (const { site, code, message } of errors)
      report(operand, { rule: "operand", code, message }, site);
  for (const { at, key } of duplicateDictKeys(index)) report(at, { rule: "dict-key", key });
  // V30 §37: a literal replacement text stored with `=` where only message handles receive it has its markup colours
  // checked like a say's text (#4478)
  for (const statement of index.statements) {
    if (statement.kind !== "assignmentStatement" || statement.operator !== "=") continue;
    if (!messageReceived(answers, index, statement)) continue;
    for (const { message, span } of messageColorDiagnostics(statement.value))
      report(
        statement,
        { rule: "operand", code: "TSC008", message },
        { file: index.fileOf(statement), start: span.start.offset, end: span.end.offset },
      );
  }
  for (const { at, message } of changedCopies(answers, index).errors)
    report(at, { rule: "changed-copy", message });
  const today = knownAsToday(answers, index);
  for (const { at, span, rule } of knownLengthProblems(answers, index, today))
    report(at, rule, { file: index.fileOf(at), start: span.start.offset, end: span.end.offset });
  // (V30 §§13, 16: no error at a selection that a check the core decides keeps from running, #7135; on the length
  // checks' fold, which nothing reads after them, and as work apart, so no check finds the fold's or the analysis's
  // allowance spent and no stop moves)
  const reads = elementReadsOf(answers, index).found;
  const selections = reads.flatMap(({ read }) =>
    read.kind === "propertyAccessExpression" ? [read] : [],
  );
  const withheld: ReadonlySet<Expression> =
    selections.length === 0
      ? new Set()
      : answers.work.apart(() =>
          ruledOutSelections(
            answers,
            index,
            publishedWays(
              answers,
              index,
              initializerOf(answers, index),
              today.known,
              fallbacks,
              emptyListWays(answers, today.known),
            ),
            selections,
          ),
        );
  for (const { read, at, message } of reads)
    if (!withheld.has(read)) report(at, { rule: "element-read", message });
  // V30 §20 (owner, 2026-11-29, #4794): a literal `null` or blank start as the source writes it, not an identity
  // call's argument, an ordinary warning; the field opens empty
  for (const node of [...index.asks, ...index.commands]) {
    if (node.kind !== "interactionExpression" && node.kind !== "importTextExpression") continue;
    for (const { written, literal, name, option, empty } of emptyLiteralPrefills(node)) {
      if (answers.identity.substitutes(answers.identity.sourceOf(written))) continue;
      const submits = submitsByItself(node);
      const rule = { rule: "empty-prefill", name, option, empty, submits } as const;
      found.push({
        class: "warning",
        kind: "static",
        code: staticCode(rule),
        site: index.site(literal),
        rule,
      });
    }
  }
  // V30 §18 (#1072): a chain's fallbacks from its first link whose left side is never `null` on never run, an ordinary
  // warning with no runtime check, from the one decision (`fallbackUses`); they stay checked (ADR 0021 1.8)
  for (const { chain, first } of fallbacks) {
    if (first === null) continue;
    const link = chain[first]!;
    found.push({
      class: "warning",
      kind: "static",
      code: "TSV062",
      site: {
        file: index.fileOf(link),
        start: link.operatorSpan.start.offset,
        end: chain.at(-1)!.span.end.offset,
      },
      rule: unusedFallbackRule(chain, first, (object) => {
        const kinds = withoutEmpty(answers.at(nodeOf(answers, index, object))?.items ?? []);
        return kinds.length > 0 && kinds.every((item) => item.tag === "list")
          ? "list"
          : kinds.length > 0 && kinds.every((item) => item.tag === "dict")
            ? "dict"
            : null;
      }),
    });
  }
  // V30 §6: a written range that holds no number, an ordinary warning; `written`, the range as the source writes it (a
  // bound that an identity call gives is not written, r4-452)
  const empty = (
    range: Expression,
    use: Extract<StaticRule, { rule: "empty-range" }>["use"],
    written = range,
  ): void => {
    const bounds = literalRange(written);
    if (
      bounds === undefined ||
      // (a loop, `toList()` and a draw take whole bounds, so another one is an error or stops the run)
      (use !== null && ![bounds.startText, bounds.endText].every((text) => /^-?\d+$/.test(text))) ||
      (bounds.inclusive ? bounds.end >= bounds.start : bounds.end > bounds.start)
    )
      return;
    found.push({
      class: "warning",
      kind: "static",
      code: "TSV046",
      site: index.site(range),
      rule: {
        rule: "empty-range",
        use,
        start: bounds.startText,
        end: bounds.endText,
        inclusive: bounds.inclusive,
      },
    });
  };
  // ADR 0026 §5, decision 6 on #1072: a date or a local date and time moved by a known calendar duration with an exact
  // offset, beside the operation's own check (F16), the binary form at its operation and the compound one at its statement
  const offset = (
    target: readonly ItemTag[],
    operand: Expression,
    operation: Expression | Statement,
  ): void => {
    const kinds = target.filter((tag) => tag !== "empty");
    const moved =
      kinds.length > 0 && kinds.every((tag) => tag === "date")
        ? "date"
        : kinds.length > 0 && kinds.every((tag) => tag === "datetime")
          ? "datetime"
          : null;
    const value = known(operand);
    if (
      moved === null ||
      !isStaticDuration(value) ||
      !isCalendar(value) ||
      value.milliseconds === 0
    )
      return;
    report(operation, { rule: "calendar-offset", target: moved, duration: value });
  };
  for (const expression of index.expressions)
    if (
      expression.kind === "binaryExpression" &&
      (expression.operator === "+" || expression.operator === "-")
    )
      offset(
        (answers.at(nodeOf(answers, index, expression.left))?.items ?? []).map((item) => item.tag),
        expression.right,
        expression,
      );
  for (const statement of index.statements)
    if (statement.kind === "assignmentStatement" && statement.operator !== "=") {
      // (the target's current value, read before the operand as the compound operation reads it, `collector.ts`: a
      // variable's read, or its root's value below its properties and elements)
      const file = index.fileOf(statement);
      const steps: string[] = [];
      let root: Expression = statement.target;
      for (;;)
        if (root.kind === "propertyAccessExpression") {
          steps.unshift(answers.accessStep(root).stored);
          root = root.object;
        } else if (root.kind === "indexExpression") {
          steps.unshift("element");
          root = root.object;
        } else if (root.kind === "parenthesizedExpression") root = root.expression;
        else break;
      const read = answers.graph.expressionAt({
        file,
        start: root.span.start.offset,
        end: root.span.end.offset,
      });
      if (read !== undefined)
        offset(
          answers.valueAt(read, steps).items.map((item) => item.tag),
          statement.value,
          statement,
        );
    }
  // (each range once: read in place, or else as a value where no error speaks of it, with the parentheses around it, or
  // of a bound; a `case` with such a range stops the type check, TSV047)
  const judged = new Set<Expression>();
  for (const statement of index.statements)
    if (statement.kind === "forStatement") {
      judged.add(unwrap(statement.iterable));
      empty(statement.iterable, "loop");
    }
  for (const call of index.calls)
    if (call.callee.kind === "propertyAccessExpression" && call.callee.property.name === "toList") {
      judged.add(unwrap(call.callee.object));
      empty(call.callee.object, "list");
    } else if (
      call.callee.kind === "identifier" &&
      call.callee.name === "randomInteger" &&
      call.arguments.length === 1 &&
      call.arguments[0]!.kind === "positionalArgument"
    ) {
      const drawn = call.arguments[0]!.value;
      const written = answers.identity.sourceOf(drawn);
      if (unwrap(written).kind === "rangeExpression") judged.add(unwrap(drawn));
      empty(drawn, "draw", written);
    }
  const faulted = new Set(
    [...answers.diagnostics, ...found].flatMap(({ class: severity, site }) =>
      severity === "compile-error" ? [`${site.file}:${site.start}:${site.end}`] : [],
    ),
  );
  const grouped = (range: Expression): Expression[] => {
    const found = [range];
    for (
      let around = index.parentOf(range);
      around?.kind === "parenthesizedExpression";
      around = index.parentOf(around)
    )
      found.push(around);
    return found;
  };
  for (const range of index.expressions)
    if (
      range.kind === "rangeExpression" &&
      !judged.has(range) &&
      ![...grouped(range), range.start, range.end, unwrap(range.start), unwrap(range.end)].some(
        (part) => faulted.has(siteKey(index.fileOf(range), part.span)),
      )
    )
      empty(range, null, answers.identity.sourceOf(range));
  return found;
}

/**
 * V30 §8 (#1701): "a visibly negative, out-of-range, or empty argument" of a method of text is a compile error. Each
 * argument domain of the method (`TextDomain`) whose values are all known, the receiver's text where it reads its
 * length, is checked in the method's order with the runtime's sentence, and reported at the last argument it reads (its
 * content, inside parentheses); an argument the analysis or an earlier domain found a problem with is not read, as the
 * current checker does (`operation-checks.ts`). Every argument positional, and the receiver text as the core answers it
 * or as the place it reads is admitted (the invariant below).
 */
function knownTextArguments(
  answers: Answers,
  index: SliceIndex,
  call: CallExpression,
  known: (expression: Expression) => KnownValue | undefined,
  diagnosed: (argument: Expression) => boolean,
): { readonly at: Expression; readonly message: string }[] {
  const callee = call.callee;
  if (callee.kind !== "propertyAccessExpression" || !isTextMethod(callee.property.name)) return [];
  const method = TEXT_METHODS[callee.property.name];
  if (
    call.arguments.length > method.parameters.length ||
    call.arguments.some((argument) => argument.kind !== "positionalArgument")
  )
    return [];
  const receiver = answers.at(nodeOf(answers, index, callee.object));
  if (receiver === null) return [];
  // (the invariant: a method's argument domains apply only where the receiver is answered text, or the place it reads
  // is admitted text, `empty`, an element read's own concern, ignored; nothing else, so a receiver that may be null or
  // of another kind keeps its own check first, and one that only a fallback or a call proves text is #1727's)
  const text = (kinds: readonly ItemTag[]): boolean => {
    const present = kinds.filter((tag) => tag !== "empty");
    return present.length > 0 && present.every((tag) => tag === "string");
  };
  const admitted =
    receiver.place === null ? null : answers.place(receiver.place.id, receiver.place.path).admitted;
  if (
    !text(receiver.items.map((item) => item.tag)) &&
    !(admitted !== null && "kinds" in admitted && text(admitted.kinds))
  )
    return [];
  const receiverText = known(callee.object);
  const values: (DomainValue | undefined | null)[] = call.arguments.map((argument, position) => {
    if (diagnosed(argument.value)) return null;
    const parameter = method.parameters[position]!;
    const value = known(argument.value);
    if (!takesText(parameter) && !takesRegex(parameter))
      return typeof value === "number" ? value : undefined;
    return (takesText(parameter) && typeof value === "string") ||
      (takesRegex(parameter) && value !== undefined && isRegex(value))
      ? value
      : undefined;
  });
  const found: { at: Expression; message: string }[] = [];
  for (const domain of method.domains) {
    const read: DomainValue[] = [];
    for (const position of domain.reads) {
      const value =
        position === "length"
          ? typeof receiverText === "string"
            ? stringLength(receiverText)
            : undefined
          : values[position];
      if (value === undefined || value === null) break;
      read.push(value);
    }
    if (read.length !== domain.reads.length) continue;
    const message = domain.problem(read, method);
    if (message === undefined) continue;
    for (const position of domain.reads) if (position !== "length") values[position] = null;
    const last = Math.max(
      ...domain.reads.map((position) => (position === "length" ? -1 : position)),
    );
    found.push({ at: unwrap(call.arguments[last]!.value), message });
  }
  return found;
}

/**
 * V30 §13: a conversion of a value the compiler knows and the conversion cannot convert is a compile error where
 * `checksKnownText` says (#1105, #4749). The value is the argument's known value through its view. A value of a type
 * the conversion does not take, and the parts of `toDateTime(date, time)`, are the built-in signature check's (C13);
 * the conversions of text keep their fallback for content they cannot read.
 */
function knownConversionError(
  answers: Answers,
  index: SliceIndex,
  call: CallExpression,
): { readonly value: Expression; readonly rule: StaticErrorRule } | null {
  if (call.callee.kind !== "identifier" || !isConversion(call.callee.name)) return null;
  const name = call.callee.name;
  const conversion: Conversion = CONVERSIONS[name];
  const positional = call.arguments.filter((argument) => argument.kind === "positionalArgument");
  if (
    conversion.takes !== "value" ||
    positional.length !== 1 ||
    !checksKnownText(call) ||
    call.arguments.some(
      (argument) => argument.kind === "namedArgument" && argument.name.name !== "default",
    )
  )
    return null;
  const value = positional[0]!.value;
  const text = answers.view(nodeOf(answers, index, value)).known;
  return typeof text === "string" && conversion.textProblem(text) !== undefined
    ? { value, rule: { rule: "conversion", conversion: name, text } }
    : null;
}

/**
 * Test-only: each checked store's contract result (`ContractDescriptors`), by the store's site (`file:start:end`), as
 * the compiler's checks read them (`asked`). `request` is not read: the answers keep the identity view the analysis read
 * (#2493); it stays for the 10 calls of this test-only reader, which pass the request they analysed.
 */
export function storeContracts(
  answers: Answers,
  request: CoreAnalysisRequest,
): ReadonlyMap<string, ContractResult> {
  void request;
  // (the analysis read the request through its identity view, which its answers keep)
  const viewed = answers.identity.request;
  const index = new SliceIndex(viewed.files.map((file) => file.program));
  return asked(answers, (answers) => {
    const out = new Map<string, ContractResult>();
    for (const [store, result] of runtimeChecks(answers, index, viewed, (diagnostics) =>
      reportedDiagnostics(answers, diagnostics),
    ).contracts)
      out.set(`${index.fileOf(store)}:${store.span.start.offset}:${store.span.end.offset}`, result);
    return out;
  });
}

/**
 * The diagnostics the compiler reports (#1195): every one but a warning whose expression never runs once its file,
 * function or block runs, as code after an `exit` or the right side of `false and …`, which the warning for code that
 * never runs (TSV065) reports; an error there stays one inside the analysis (ADR 0021 rule 1.8), which rule 1.11 may
 * publish as a warning. An expression the flow graph has no node for runs with its statement.
 */
export function reportedDiagnostics(answers: Answers): CoreDiagnostic[];

export function reportedDiagnostics(
  answers: Answers,
  diagnostics: readonly CheckedDiagnostic[],
): CheckedDiagnostic[];

export function reportedDiagnostics(
  answers: Answers,
  diagnostics: readonly CheckedDiagnostic[] = answers.diagnostics,
): CheckedDiagnostic[] {
  const { graph } = answers;
  return diagnostics.filter((diagnostic) => {
    if (diagnostic.class === "compile-error") return true;
    const node = graph.expressionAt(diagnostic.site) ?? graph.statementAt(diagnostic.site);
    return node === undefined || liveNodes(answers).has(node);
  });
}

/**
 * The statements that never run once their file, function or block runs (`TypeCheckResult`), by `reachedNodes`: a
 * statement where it stands (`statementPlace`), not by its own node, which may follow a call that never returns. A
 * function's declaration runs nothing where it stands.
 */
function unreachable(answers: Answers, index: SliceIndex): Set<Statement> {
  const reached = reachedNodes(answers);
  return new Set(
    index.statements.filter((statement) => {
      if (statement.kind === "functionDeclaration") return false;
      const place = statementPlace(answers, index, statement);
      return place === null || !reached.has(place);
    }),
  );
}

/** The element type of a collection type: the union of its collection members' elements, `unknown` without one. */
function elementOf(type: StaticType): StaticType {
  const elements = members(type).flatMap((part) =>
    part.kind === "list" || part.kind === "set" || part.kind === "dict" ? [part.element] : [],
  );
  return elements.length === 0 ? UNKNOWN_TYPE : union(elements);
}

/**
 * A place's type at a path: its contract's kinds, and a collection's elements' below it (`levelWalk`); where they nest
 * deeper than the facts follow, the program leaves the slice at `site` (`a.f=[a.f]` failed the compile, #1646).
 */
function placeType(
  answers: Answers,
  id: PlaceId,
  path: readonly string[],
  site: Expression,
): StaticType {
  return factLevels(
    () => levelWalk((at) => answers.place(id, at).contract.kinds.map((item) => item.tag), path),
    site,
  );
}

/**
 * A place's admitted type at a path (A1–A9): per level its written or decided kinds, a place admission never decided its
 * contract's kinds, and a collection's elements' below it (`levelWalk`, `levelProof`); the slice left at `site` as
 * `placeType` leaves it.
 */
function admittedType(
  answers: Answers,
  id: PlaceId,
  path: readonly string[],
  site: Expression,
): StaticType {
  return factLevels(
    () =>
      levelWalk((at) => {
        const place = answers.place(id, at);
        return levelProof(place.admitted, () => place.contract.kinds).tags;
      }, path),
    site,
  );
}

/** A facts walk's type (`levelWalk`), or the program out of the slice at `site` where the walk passed its depth. */
function factLevels(walk: () => (readonly ItemTag[])[], site: Expression): StaticType {
  try {
    return typeOfLevels(walk());
  } catch (error) {
    if (!(error instanceof SliceDepth)) throw error;
    return outsideStructure(site);
  }
}

/**
 * Each expression's type as the facts give it, read after its operands' (the walk's order reversed), so nesting needs no
 * native recursion; an expression the index does not hold is `unknown`.
 */
export function expressionTypes(
  answers: Answers,
  index: SliceIndex,
): (expression: Expression) => StaticType {
  const types = new Map<Expression, StaticType>();
  const typeOf = (expression: Expression): StaticType => types.get(expression) ?? UNKNOWN_TYPE;
  for (const expression of [...index.expressions].reverse()) {
    if (expression.kind === "parenthesizedExpression") {
      types.set(expression, typeOf(expression.expression));
      continue;
    }
    const answer = answers.at(nodeOf(answers, index, expression));
    // a read of a place with a written type holds that type: every store into it is checked against it (C1, A1)
    const place = answer?.place ?? null;
    if (place !== null && answers.place(place.id, place.path).admitted.by === "written") {
      types.set(expression, placeType(answers, place.id, place.path, expression));
      continue;
    }
    const tags = answer?.items.map((item) => item.tag) ?? ["unknown"];
    let element: StaticType = UNKNOWN_TYPE;
    if (tags.some((tag) => COLLECTIONS.has(tag)))
      if (expression.kind === "listLiteral")
        element =
          expression.elements.length === 0 ? openType() : union(expression.elements.map(typeOf));
      else if (expression.kind === "indexExpression")
        element = elementOf(elementOf(typeOf(expression.object)));
      else if (place !== null)
        element = placeType(answers, place.id, [...place.path, "element"], expression);
    types.set(expression, typeOfKinds(tags, element));
  }
  return typeOf;
}

/** The facts the core settled on for a program inside the slice, by source site (see `SolvedTypeFacts`). */
export function coreFacts(
  answers: Answers,
  index: SliceIndex,
  request: CoreAnalysisRequest,
): SolvedTypeFacts {
  void request;
  const typeOf = expressionTypes(answers, index);
  const lets = declarations(answers, index);
  const bySite = (a: { readonly site: FactSite }, b: { readonly site: FactSite }): number =>
    a.site.file - b.site.file || a.site.start - b.site.start || a.site.end - b.site.end;
  const bindings = index.lets
    .map((statement) => {
      const place = answers.at(nodeOf(answers, index, statement))?.place ?? null;
      // a binding's type: its written type, else its admitted type (every store into it is checked against it)
      const type =
        statement.typeAnnotation !== null
          ? typeFromAnnotation(statement.typeAnnotation)
          : place === null
            ? UNKNOWN_TYPE
            : admittedType(answers, place.id, place.path, statement.initializer);
      return {
        site: factSite(index.fileOf(statement), statement.span),
        kind: statement.kind,
        name: statement.name.name,
        type: typeKey(type, true, true),
      };
    })
    .sort(bySite);
  const reads = index.reads
    .map((read) => {
      const place = answers.at(nodeOf(answers, index, read))?.place ?? null;
      const declaration = place === null ? undefined : lets.get(place.id);
      return {
        site: factSite(index.fileOf(read), read.span),
        name: read.name,
        binding:
          declaration === undefined ? null : factSite(index.fileOf(declaration), declaration.span),
      };
    })
    .sort(bySite);
  const values = index.expressions
    .map((expression) => ({
      site: factSite(index.fileOf(expression), expression.span),
      kind: expression.kind,
      type: typeKey(typeOf(expression), true, true),
    }))
    .sort((a, b) => bySite(a, b) || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  return {
    bindings,
    values,
    reads,
    functions: [],
    speakers: [],
    uncheckedProperties: [],
    storage: [],
  };
}

/** Whether a diagnostic is a value of another type than its place takes: `TSV041`, or a store under a handle's own code. */
function ofAnotherType(diagnostic: CheckedDiagnostic): boolean {
  return diagnostic.code === "TSV041" || ("rule" in diagnostic && diagnostic.rule.rule === "store");
}

/**
 * A cell type's kinds, sorted and joined as a store's warning names them (`rule.type`), where each member is a kind of
 * its own; `null` where one is a collection or a record, whose kinds name nothing of its elements or fields.
 */
function scalarKinds(type: TypePlan): string | null {
  const members = type.kind === "union" ? type.members : [type];
  return members.every(
    (member) =>
      member.kind !== "list" &&
      member.kind !== "set" &&
      member.kind !== "dict" &&
      member.kind !== "object" &&
      member.kind !== "union",
  )
    ? [...new Set(members.map((member) => member.kind))].sort().join("|")
    : null;
}

/** `type` as text, each union's members and each record's fields in sorted order: one text for one type. */
function planKey(type: TypePlan): string {
  const keys = new Map<TypePlan, string>();
  const partsOf = (each: TypePlan): readonly TypePlan[] =>
    each.kind === "union"
      ? each.members
      : each.kind === "object"
        ? each.properties.map((property) => property.type)
        : (each.kind === "list" || each.kind === "set" || each.kind === "dict") &&
            each.element !== null
          ? [each.element]
          : [];
  // (each type after its parts: a work list, so a deep type grows no native stack)
  const pending: [TypePlan, boolean][] = [[type, false]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [each, partsDone] = next;
    const parts = partsOf(each);
    if (!partsDone) {
      pending.push([each, true], ...parts.map((part): [TypePlan, boolean] => [part, false]));
      continue;
    }
    const inner = parts.map((part) => keys.get(part)!);
    keys.set(
      each,
      each.kind === "union"
        ? `(${inner.sort().join("|")})`
        : each.kind === "object"
          ? `{${each.properties
              .map((property, at) => `${property.name}:${inner[at]}`)
              .sort()
              .join(",")}}`
          : each.kind === "list" || each.kind === "set" || each.kind === "dict"
            ? `${each.kind}<${inner[0] ?? ""}>`
            : each.kind,
    );
  }
  return keys.get(type)!;
}
