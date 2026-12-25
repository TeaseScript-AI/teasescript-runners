import type {
  AssignmentStatement,
  Expression,
  IfStatement,
  LetStatement,
  Statement,
} from "../../../ast.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../../../diagnostics.js";
import { nestedStatements } from "../../../expression-children.js";
import { typeFromAnnotation } from "../../../static-types/annotations.js";
import { typeKey } from "../../../storage-types.js";
import { scalarKey } from "../../../switch-cases.js";
import { type ChosenCheck, NO_CORE_CHECKS, type TypeAnalysisOutcome } from "../../backend.js";
import type { FunctionId, PlaceId, SourceSite } from "../../graph.js";
import { fits } from "../admission/kinds.js";
import type { Answers } from "../answers.js";
import { keptParts, keptSteps } from "../budget.js";
import { each, some, sorted } from "../charged-iteration.js";
import type { IdentityView } from "../identity-view.js";
import type { FlowNode, FunctionRegion } from "../flow-graph/model.js";
import {
  arrivalsOf,
  type Arrivals,
  type Chain,
  type Inventory,
  type InventoryReader,
  type Proof,
  type Reaching,
  type Row,
} from "../invocations/arrivals.js";
import { type Item, type ItemTag, marksSeveralCalls, REASON } from "../items.js";
import { perCallStoreError, sharedStoreError } from "../messages/errors.js";
import {
  type CallLine,
  chosenCheckWarning,
  storeCheckWarning,
  testedStoreWarning,
  withOutsideCalls,
} from "../messages/warnings.js";
import { pathPhrase } from "../messages/words.js";
import { internalStep } from "../projection-steps.js";
import { bareOf, factOf, type FactKind, isKind } from "../region/producers.js";
import { wordedPath } from "../result.js";
import { untypedParameter } from "../slice-answers.js";
import { definite } from "./chosen-check.js";
import { declarations, flowNodeAt, type SliceIndex } from "./slice-index.js";
import { kindsPlan } from "./store-contracts.js";
import { type Bucket, bucketsOfTag, typeTest, type TypeTest } from "./subject-domain.js";

// A store in a function, judged per call (V30 §§11-12, ADR 0021 rules 1.1 and 1.5; accepted record r4-466, "A store
// per call"): the place an untyped `let` that reads a parameter without a written type, that parameter or its list's
// part; the value such a parameter, a literal, or in a tested branch the tested name (#7414). Each call whose facts make
// the store one of another type gets its error, a tested branch's only where they pass its test.

const STEPS = "arrivals";

/** A call's kind of a place or a value: a scalar's, or a list's, its element's kind with `[]` (V30 §12, #7351). */
type Kind = FactKind | `${string}[]`;

/**
 * A call's fact of a value: its kind, a number with the bucket its literal shows where it shows one (`2.0` whole,
 * `0.5` fractional), which a type test reads (V30 §13) and the store's kinds do not.
 */
type KnownFact = Kind | `number@${"whole" | "fraction"}`;

/** A fact, or a value from outside data alone, which a tested store's check reads (#7414) and no kind is. */
type Fact = KnownFact | "outside";

type Family = ChosenCheck["kinds"][number];

/** The order a chosen check tests its families in. */
const FAMILIES: readonly Family[] = ["integer", "number", "string", "boolean"];

/** One judged store: the parameter whose call decides its place, and its value's parameter or kind. */
interface Judged {
  readonly fn: FunctionId;
  readonly statement: AssignmentStatement;
  /** The place as the error names it: the `let`'s or the parameter's name. */
  readonly place: string;
  readonly deciding: PlaceId;
  /** How many list levels below the deciding parameter's value the store writes: 0, or 1 for a part `x[i]`. */
  readonly depth: number;
  /** The line (1-based) where the place's type is decided: the `let`'s, the function's for its parameter, a store's. */
  readonly decidedLine: number;
  /**
   * Where the place's first store decides (`FirstStore`): the parameter it starts as, whose fact in the call is `null`,
   * or `"null"` for a `let` that starts so. Else `null`: its start decides.
   */
  readonly start: PlaceId | "null" | null;
  readonly value: { readonly formal: PlaceId } | { readonly kind: Kind };
  /** Where the store stands in a tested branch: the test, which a call runs only where its own fact passes. */
  readonly tested: Tested | null;
  /** How the store is reached, in a tested branch where a call's own fact passes the test. */
  readonly reached: Chain;
  /**
   * Where the store is one of a name into a name, as written (a chosen check's): the place and the value's binding,
   * and the value's name; else `null`.
   */
  readonly named: {
    readonly place: PlaceId;
    readonly value: PlaceId;
    readonly name: string;
  } | null;
}

/**
 * A place's first store, an untyped parameter's value, and its line: it decides a place that starts as `null` (V30 §12:
 * the first value that is not `null`).
 */
interface FirstStore {
  readonly formal: PlaceId;
  readonly line: number;
}

/**
 * A type test that guards a branch: the tested name's binding, the test, and the own parameter whose fact in each call
 * is the name's value at the test (the name itself, or the one it was set from).
 */
interface Tested {
  readonly binding: PlaceId;
  readonly test: TypeTest;
  readonly source: PlaceId;
}

/**
 * `outcome` with the error (`TSV041`) of each call whose facts make a store of the closed form above wrong, where it has
 * none already, or the chosen check of a store a chain of calls leaves unproved (`chainCheck`). `keepsErrors`: a store
 * no check can stand at keeps the base's error where the function may be left before it (158644).
 */
export function perCallStores(
  a: Answers,
  ix: SliceIndex,
  view: IdentityView,
  outcome: TypeAnalysisOutcome,
  kindOf: () => (expression: Expression) => FactKind | null,
  keepsErrors = true,
): TypeAnalysisOutcome {
  const program = a.program();
  if (program.functions.length === 0) return outcome;
  const work = a.work;
  work.charge(STEPS);
  const arrivals = arrivalsOf(program);
  // (one path proof for the stores and for the calls that reach them, the shared stores' own, #7944)
  const decls: Lets = { declarations: declarations(a, ix), copies: new Map() };
  const reader = inventoryReader(a, ix, decls);
  const inventory = arrivals.inventory(reader);
  const { proofOf } = inventory;
  const summaryOf = summaries(a, inventory, reader.fact);
  // (what the calls bring a parameter, `null` where one of their rows is a gap: the shared stores' own reading of it)
  const broughtTo = (formal: PlaceId): Summary | null =>
    inventory.vertex(formal).gap === null ? summaryOf(formal) : null;
  // (each function's statements with a path proof, in order, those of an arm or a loop that surely runs among them, with
  // how each is reached, the statements before it and the `let`s among them by the variable they declare)
  const walk = (
    visit: (
      fn: FunctionId,
      fnLine: number,
      statement: Statement,
      reached: Chain,
      lets: ProvedLet,
      before: readonly Statement[],
    ) => void,
  ): void => {
    for (const signature of each(work, STEPS, program.functions)) {
      const declaration = program.functionRegion(signature.id)?.declaration;
      if (declaration === undefined) continue;
      const fnLine = declaration.span.start.line + 1;
      const before: Statement[] = [];
      const lets: ProvedLet = (binding) => {
        work.charge(STEPS);
        const declared = decls.declarations.get(binding);
        return declared !== undefined && proofOf(signature.id, declared) !== null
          ? declared
          : undefined;
      };
      const lists: { readonly of: readonly Statement[]; next: number }[] = [
        { of: declaration.body.statements, next: 0 },
      ];
      for (let list = lists.at(-1); list !== undefined; list = lists.at(-1)) {
        work.charge(STEPS);
        const statement = list.of[list.next++];
        const proof = statement === undefined ? null : proofOf(signature.id, statement);
        if (statement === undefined || proof === null) {
          lists.pop();
          continue;
        }
        if (statement.kind !== "letStatement") {
          const afterStraight = arrivals.afterStraight(signature.id, statement);
          const reached = { proved: proof === "proved", afterStraight };
          visit(signature.id, fnLine, statement, reached, lets, before);
        }
        before.push(statement);
        // (an arm the condition does not choose holds no statement with a proof)
        const inner: Statement[] = [];
        for (const at of each(work, STEPS, nestedStatements(statement)))
          if (proofOf(signature.id, at) !== null) inner.push(at);
        if (inner.length > 0) lists.push({ of: inner, next: 0 });
      }
    }
  };
  const stores: Judged[] = [];
  // (each place's first store, where every store into it that may run is one of these and a parameter gives its value,
  // else `null`)
  const firsts = new Map<PlaceId, FirstStore | null>();
  walk((fn, fnLine, statement, reached, lets) => {
    if (statement.kind !== "assignmentStatement") return;
    const judged = judgedStore(a, ix, arrivals, fn, lets, statement, fnLine, null, reached);
    if (judged !== null) stores.push(judged);
    const node = statement.target.kind === "identifier" ? flowNodeAt(a, ix, statement) : undefined;
    const place = node === undefined ? null : a.storedPlace(node);
    if (place === null) return;
    const first = firsts.get(place.id);
    if (first === undefined) {
      const formal = statement.operator === "=" ? ownParameter(a, ix, fn, statement.value) : null;
      const decides =
        formal !== null &&
        arrivals.runningWritersOf(formal).length === 0 &&
        !some(work, STEPS, arrivals.runningWritersOf(place.id), (site) => {
          const writer = ix.findStatementAt(site);
          return writer === undefined || proofOf(fn, writer) === null;
        });
      firsts.set(place.id, decides ? { formal, line: statement.span.start.line + 1 } : null);
    } else if (first !== null) {
      const later = judgedStore(a, ix, arrivals, fn, lets, statement, fnLine, null, reached, first);
      if (later !== null) stores.push(later);
    }
  });
  const nameOf = (id: PlaceId): string => {
    const kind = program.place(id).kind;
    return kind.kind === "parameter" ? kind.name : "";
  };
  const core = outcome.checked.coreChecks ?? NO_CORE_CHECKS;
  const checks: Checks = {
    chosen: new Map(core.chosenChecks ?? []),
    cells: core.cellChecks ?? new Map(),
    stores: outcome.checked.runtimeChecks,
  };
  const said = new Set<string>();
  const linesOf = callLinesOf(a, view);
  // (the arguments' source types and the errors there already, made once, when a store is first judged)
  let prepared: {
    readonly sourceKind: (expression: Expression) => FactKind | null;
    readonly covered: ReturnType<typeof errorSpans>;
  } | null = null;
  const prepare = (): NonNullable<typeof prepared> =>
    (prepared ??= { sourceKind: kindOf(), covered: errorSpans(work, outcome.checked.diagnostics) });
  // (a call's argument, whose kind is its fact)
  const argument = (value: PlaceId): Expression | undefined => {
    work.charge(STEPS);
    const site = program.place(value).site;
    return site === null ? undefined : ix.findExpressionAt(site);
  };
  const diagnostics = outcome.checked.diagnostics.map((list) => [...list]);
  let added = false;
  let checked = false;
  /** Judges each of `judged` by `reaching` into `diagnostics` and `checks`. */
  const judgeAll = (
    judged: readonly Judged[],
    reaching: (fn: FunctionId, needed: readonly PlaceId[]) => Reaching<KnownFact>,
  ): void => {
    const { covered } = prepare();
    for (const store of each(work, STEPS, judged)) {
      const storeFile = ix.fileOf(store.statement);
      const value = view.sourceOf(store.statement.value);
      if (covered(storeFile, value.span)) continue;
      const reached = reaching(store.fn, neededOf(store));
      let followed = true;
      // (the wrong calls the function may be left before the store in: the store's check in place of their errors, or
      // where it takes none, the errors the base gives, ruling 158644)
      let doubted = false;
      const unlessChecked: (() => void)[] = [];
      for (const reason of each(work, STEPS, reached.incomplete))
        switch (reason) {
          case "block":
          case "cycle":
          case "reach":
          case "relayed":
          case "fact":
          case "binding":
            // (a chain the relation does not follow gives no error: its store gets the check its old value chooses,
            // where it is of that form, else the base's answer stands for it, unchanged)
            followed = false;
            break;
          default:
            reason satisfies never;
        }
      for (const arrived of each(work, STEPS, reached.arrived)) {
        const facts = arrived.facts;
        // (V30 §13: a call whose own fact does not pass the test, or may not, keeps its answer)
        if (
          store.tested !== null &&
          !passes(work, store.tested.test, facts.get(store.tested.source)!)
        )
          continue;
        if (typeof store.start === "number" && facts.get(store.start) !== "null") continue;
        const whole = kindIn(facts.get(store.deciding)!);
        const place = below(work, whole, store.depth);
        const stored =
          "formal" in store.value ? kindIn(facts.get(store.value.formal)!) : store.value.kind;
        // (V30 §12: a place that starts as `null` takes its first non-null value's type, a stored `null` makes it
        // optional, and an untyped place widens to a `number`; a part of a value that is no list is another rule's)
        if (place === null || fitsKind(work, stored, place)) continue;
        const errAt = (call: CallSite): void => {
          const key = keptParts(
            work,
            call.call.site.file,
            call.call.site.start,
            storeFile,
            store.statement.span.start.offset,
          );
          if (said.has(key)) return;
          said.add(key);
          const expression = program.syntaxAt(call.call.site);
          if (expression === null) return;
          const span = view.sourceOf(expression).span;
          const line = (at: number): string =>
            storeFile === call.call.site.file
              ? `line ${at}`
              : `line ${at} of '${program.pathOf(storeFile)}'`;
          const [decided, decidedDepth] = tagged(work, whole);
          const [storedTag, storedDepth] = tagged(work, stored);
          diagnostics[call.call.site.file]!.push(
            createDiagnostic(
              DiagnosticSeverity.Error,
              "TSV041",
              perCallStoreError({
                place: store.place,
                fn: program.functionRegion(store.fn)?.declaration.name.name ?? "",
                decided,
                decidedDepth,
                decidedFrom: nameOf(store.deciding),
                decidedAt: line(store.decidedLine),
                part: store.depth > 0,
                stored: storedTag,
                storedDepth,
                storedFrom: "formal" in store.value ? nameOf(store.value.formal) : null,
                storedAt: line(store.statement.span.start.line + 1),
                callLine: span.start.line + 1,
              }),
              span,
            ),
          );
          added = true;
        };
        for (const [call, chain] of each(work, STEPS, arrived.calls))
          if (store.reached.proved && chain.proved) errAt(call);
          else {
            doubted = true;
            if (keepsErrors && store.reached.afterStraight && chain.afterStraight)
              unlessChecked.push(() => errAt(call));
          }
      }
      if (!doubted && (followed || store.tested !== null)) continue;
      // (the chosen check has no arm for an old `null`)
      const check =
        store.start !== null
          ? "none"
          : chainCheck(
              a,
              view,
              broughtTo,
              linesOf,
              store,
              doubted,
              storeFile,
              diagnostics[storeFile]!,
              checks,
            );
      if (check === "made") {
        added = true;
        checked = true;
      } else if (check === "none") for (const err of each(work, STEPS, unlessChecked)) err();
    }
  };
  // (the stores outside a tested branch)
  if (stores.length > 0) {
    const { sourceKind } = prepare();
    const reaching = arrivals.reacher<Kind>((value) => {
      const expression = argument(value);
      return expression === undefined ? null : withLists(work, expression, sourceKind);
    }, proofOf);
    judgeAll(stores, reaching);
  }
  // (#7414: the stores of a tested branch)
  const guarded: Judged[] = [];
  walk((fn, fnLine, statement, at, lets, before) => {
    if (statement.kind !== "ifStatement") return;
    const tested = testedBy(a, ix, arrivals, fn, statement, lets, before);
    if (tested === null) return;
    // (the stores of its own branch, in order while each runs once the one before it has)
    let reached = at;
    for (const inner of each(work, STEPS, statement.thenBlock.statements)) {
      if (inner.kind === "assignmentStatement") {
        const judged = judgedStore(a, ix, arrivals, fn, lets, inner, fnLine, tested, reached);
        if (judged !== null) guarded.push(judged);
      }
      const passed = arrivals.straight(inner);
      if (passed === null) break;
      reached = {
        proved: reached.proved && passed === "proved",
        afterStraight: reached.afterStraight && arrivals.baseStraight(inner),
      };
    }
  });
  if (guarded.length > 0) {
    const { sourceKind, covered } = prepare();
    judgeAll(
      guarded,
      arrivals.reacher<KnownFact>((value) => {
        const expression = argument(value);
        return expression === undefined ? null : scalarOf(a, expression, sourceKind);
      }, proofOf),
    );
    // (#7414: the check of a tested store a call feeds from outside data alone)
    const reaching = arrivals.reacher<Fact>((value) => {
      const expression = argument(value);
      if (expression === undefined) return null;
      return (
        scalarOf(a, expression, sourceKind) ?? (outsideValue(a, ix, expression) ? "outside" : null)
      );
    }, proofOf);
    for (const store of each(work, STEPS, guarded)) {
      const storeFile = ix.fileOf(store.statement);
      if (covered(storeFile, view.sourceOf(store.statement.value).span)) continue;
      // EVIDENCE: invariant: every store of `guarded` was judged with its branch's test (`testedBy` above).
      const source = store.tested!.source;
      const fed = some(
        work,
        STEPS,
        reaching(store.fn, neededOf(store)).arrived,
        (arrived) => arrived.facts.get(source) === "outside",
      );
      if (
        fed &&
        chainCheck(
          a,
          view,
          broughtTo,
          linesOf,
          store,
          false,
          storeFile,
          diagnostics[storeFile]!,
          checks,
        ) === "made"
      ) {
        added = true;
        checked = true;
      }
    }
  }
  if (!added) return outcome;
  return {
    ...outcome,
    checked: {
      ...outcome.checked,
      diagnostics,
      ...(checked ? { coreChecks: { ...core, chosenChecks: checks.chosen } } : {}),
    },
  };
}

/** The chosen checks a chain's stores add to the outcome's, by store; the cells' checks it has, by value, and the stores'. */
interface Checks {
  readonly chosen: Map<AssignmentStatement, ChosenCheck>;
  readonly cells: ReadonlyMap<Expression, unknown>;
  readonly stores: TypeAnalysisOutcome["checked"]["runtimeChecks"];
}

/** The `let` that declares a function's own variable, where it has a path proof. */
type ProvedLet = (binding: PlaceId) => LetStatement | undefined;

/**
 * The calls of a function as a warning in a file lists them, made once per function and file: each once by its file and
 * line, the file's own first, then the others' by number, each in line order.
 */
function callLinesOf(
  a: Answers,
  view: IdentityView,
): (fn: FunctionId, file: number) => readonly CallLine[] {
  const { work } = a;
  const program = a.program();
  const made = new Map<string, readonly CallLine[]>();
  return (fn, file) => {
    const key = keptParts(work, fn, file);
    const found = made.get(key);
    if (found !== undefined) return found;
    const sites = new Map<string, { readonly file: number; readonly line: number }>();
    for (const call of each(work, STEPS, a.arrivals().callsOf(fn))) {
      const at = program.syntaxAt(call.site.call.site);
      if (at === null) continue;
      const site = { file: call.site.call.site.file, line: view.sourceOf(at).span.start.line + 1 };
      sites.set(`${site.file}:${site.line}`, site);
    }
    const rank = (at: number): number => (at === file ? -1 : at);
    const lines = sorted(
      work,
      STEPS,
      [...sites.values()],
      (x, y) => rank(x.file) - rank(y.file) || x.line - y.line,
    ).map(({ file: at, line }) => ({
      line,
      path: at === file ? null : view.request.files[at]!.path,
    }));
    made.set(key, lines);
    return lines;
  };
}

/**
 * #7352: `store` where a chain is not followed, or brings another family unless left before (`known`). A name into a
 * name whose place holds scalar families, with no check of its own and a value that may hold a kind one does not take
 * (in a tested branch its test lets one through, #7414; outside data may hold any, #7944): the check its old value
 * chooses (r4-540's lowering) and one warning in `diagnostics` (its file's), or whether it has a check already.
 */
function chainCheck(
  a: Answers,
  view: IdentityView,
  broughtTo: (formal: PlaceId) => Summary | null,
  linesOf: ReturnType<typeof callLinesOf>,
  store: Judged,
  known: boolean,
  file: number,
  diagnostics: Diagnostic[],
  checks: Checks,
): "made" | "stands" | "none" {
  const { work } = a;
  work.charge(STEPS);
  if (store.named === null) return "none";
  // (the parameter that decides the place stored back into it: it fits in every call, V30 §12)
  if ("formal" in store.value && store.value.formal === store.deciding) return "none";
  // (#7414: in a tested branch, only a store of the tested value, which the test bounds)
  if (
    store.tested !== null &&
    !("formal" in store.value && store.value.formal === store.tested.source)
  )
    return "none";
  const program = a.program();
  const source = view.sourceOf(store.statement);
  const value = view.sourceOf(store.statement.value);
  if (checks.chosen.has(source) || checks.cells.has(value) || checks.stores.has(source))
    return "stands";
  const outside = store.tested === null && holdsOutside(a, store.named.value);
  const families = outside
    ? decidedFamilies(a, broughtTo(store.deciding), store.named.place)
    : familiesOf(a, store.named.place);
  const values =
    store.tested !== null
      ? passing(work, store.tested.test)
      : outside
        ? FAMILIES
        : familiesOf(a, store.named.value);
  if (
    families === null ||
    families.length === 0 ||
    values === null ||
    !some(work, STEPS, values, (kind) =>
      some(work, STEPS, families, (family) => !fitsKind(work, kind, family)),
    )
  )
    return "none";
  const kind = program.place(store.named.place).kind;
  const name = kind.kind === "binding" || kind.kind === "parameter" ? kind.name : store.place;
  checks.chosen.set(source, { kinds: families, place: `'${name}'` });
  const calls = linesOf(store.fn, file);
  // (the warning's text names each)
  work.charge(STEPS, calls.length);
  const defaulted = program.parameterDefaults.has(store.deciding);
  diagnostics.push(
    createDiagnostic(
      DiagnosticSeverity.Warning,
      "TSV041",
      store.tested === null
        ? chosenCheckWarning(name, store.named.name, families, calls, defaulted)
        : testedStoreWarning(
            name,
            store.named.name,
            store.tested.test.identity,
            families,
            calls,
            defaulted,
            known,
          ),
      value.span,
    ),
  );
  return "made";
}

/** The families with a value `test` lets through (V30 §13): a number's where it lets a whole number through. */
function passing(work: Answers["work"], test: TypeTest): Family[] {
  work.charge(STEPS);
  return FAMILIES.filter((family) =>
    bucketsOfTag(family).some((bucket) => test.outcome(bucket) !== "never"),
  );
}

/**
 * The scalar families a place's contract holds, each definite, a whole number beside a number a number; beside them
 * the unknown a parameter of several calls defers, which stands for those calls' own values (as `contractFamilies`
 * reads it); `null` for any other kind.
 */
function familiesOf(a: Answers, id: PlaceId): Family[] | null {
  const { work } = a;
  const found = new Set<Family>();
  for (const item of each(work, STEPS, a.place(id).contract.kinds)) {
    if (marksSeveralCalls(item)) continue;
    if (item.cert !== "def" || item.extOnly === true) return null;
    if (
      item.tag === "integer" ||
      item.tag === "number" ||
      item.tag === "string" ||
      item.tag === "boolean"
    )
      found.add(item.tag);
    else return null;
  }
  if (found.has("number")) found.delete("integer");
  return FAMILIES.filter((family) => found.has(family));
}

/** Whether some call brings outside data into a parameter, beside kinds and what its other calls defer alone. */
function holdsOutside(a: Answers, id: PlaceId): boolean {
  const external = (item: Item): boolean =>
    item.tag === "unknown" && (item.reasons & REASON.external) !== 0;
  return some(a.work, STEPS, a.place(id).contract.kinds, external);
}

/**
 * The scalar families a place holds that starts as a parameter's value, by that parameter's `summary`, a whole number
 * where the place holds a number a number; `null` where the place may hold a known value of no family (a stored `null`
 * makes it optional, V30 §12), or some call brings the parameter none the inventory proves: a whole number there may be a
 * `number` that holds one, whose check as an `integer` would stop a right fraction (143408).
 */
function decidedFamilies(a: Answers, summary: Summary | null, place: PlaceId): Family[] | null {
  if (summary === null || summary.outside.length > 0 || summary.nullable) return null;
  const { kinds } = a.place(place).contract;
  if (some(a.work, STEPS, kinds, (item) => item.tag !== "unknown" && !isFamily(item.tag)))
    return null;
  const widened = summary.widens || some(a.work, STEPS, kinds, (item) => item.tag === "number");
  const held = new Set(summary.first.keys());
  if (widened && held.delete("integer")) held.add("number");
  return FAMILIES.filter((family) => held.has(family));
}

/** A kind's element tag and how many lists deep it stands. */
function parsed(
  work: Answers["work"],
  kind: Kind,
): { readonly tag: FactKind; readonly depth: number } {
  let at: string = kind;
  let depth = 0;
  while (at.endsWith("[]")) {
    at = at.slice(0, -2);
    depth += 1;
  }
  if (!isKind(work, at)) throw new Error(`per-call stores: '${kind}' is no kind`);
  return { tag: at, depth };
}

/** What a request for `store` asks: its deciding parameter, its value's, its start's, and in a tested branch the tested one's. */
function neededOf(store: Judged): PlaceId[] {
  const needed = [store.deciding];
  if ("formal" in store.value && store.value.formal !== store.deciding)
    needed.push(store.value.formal);
  if (typeof store.start === "number" && !needed.includes(store.start)) needed.push(store.start);
  // (#7414: the tested value's fact in the same request, so each answer is one invocation's)
  if (store.tested !== null && !needed.includes(store.tested.source))
    needed.push(store.tested.source);
  return needed;
}

/** An argument's fact in a tested branch: its kind, a number literal's with the bucket `scalarKey` gives its value. */
function scalarOf(
  a: Answers,
  expression: Expression,
  sourceKind: (expression: Expression) => FactKind | null,
): KnownFact | null {
  const kind = withLists(a.work, expression, sourceKind);
  if (kind !== "number") return kind;
  const literal = factOf(a.work, expression);
  if (literal === null || typeof literal.value !== "number") return kind;
  return scalarKey(literal.value).of === "integer" ? "number@whole" : "number@fraction";
}

/** A fact's kind, its bucket aside. */
function kindIn(fact: KnownFact): Kind {
  return fact === "number@whole" || fact === "number@fraction" ? "number" : fact;
}

/** Whether every value a fact allows passes `test` (V30 §13), by the buckets it allows. */
function passes(work: Answers["work"], test: TypeTest, fact: KnownFact): boolean {
  work.charge(STEPS);
  const buckets: readonly Bucket[] =
    fact === "number@whole"
      ? ["whole"]
      : fact === "number@fraction"
        ? ["fraction"]
        : fact.endsWith("[]")
          ? bucketsOfTag("list")
          : bucketsOfTag(parsed(work, kindIn(fact)).tag);
  return buckets.every((bucket) => test.outcome(bucket) === "always");
}

/** The kind of `tag` `depth` lists deep. */
function kindAt(tag: FactKind, depth: number): Kind {
  return depth === 0 ? tag : `${tag}${"[]".repeat(depth - 1)}[]`;
}

/** A kind `depth` list levels below `kind`, `null` where it is no list that deep. */
function below(work: Answers["work"], kind: Kind, depth: number): Kind | null {
  const { tag, depth: whole } = parsed(work, kind);
  return whole < depth ? null : kindAt(tag, whole - depth);
}

/** The kind's element tag and how many lists deep it stands, for the error's words. */
function tagged(work: Answers["work"], kind: Kind): readonly [ItemTag, number] {
  const { tag, depth } = parsed(work, kind);
  return [tag, depth];
}

/**
 * Whether a value of kind `stored` may go into a place of kind `place` (V30 §12): `null` at any level either way, a
 * whole number into a number and the other way (the place widens), and a list into a list whose elements so fit.
 */
function fitsKind(work: Answers["work"], stored: Kind, place: Kind): boolean {
  const value = parsed(work, stored);
  const into = parsed(work, place);
  if (value.tag === "null" && value.depth <= into.depth) return true;
  if (into.tag === "null" && into.depth <= value.depth) return true;
  return value.depth === into.depth && fits(value.tag, into.tag, false);
}

/** The two kinds as one list's elements (V30 §12): equal, or a whole number beside a number a number; else `null`. */
function joined(work: Answers["work"], x: Kind, y: Kind): Kind | null {
  const one = parsed(work, x);
  const other = parsed(work, y);
  if (one.tag === "null" && one.depth <= other.depth) return y;
  if (other.tag === "null" && other.depth <= one.depth) return x;
  if (one.depth !== other.depth) return null;
  if (one.tag === other.tag) return x;
  const numbers = new Set([one.tag, other.tag]);
  return numbers.has("integer") && numbers.has("number") ? kindAt("number", one.depth) : null;
}

/**
 * A value's kind, a list literal's from its elements' (`leaf` gives each other element's), walked with an explicit
 * stack: `null` where an element has none, they do not join, or a list is empty or holds only `null`s.
 */
function withLists(
  work: Answers["work"],
  expression: Expression,
  leaf: (expression: Expression) => Kind | null,
): Kind | null {
  work.charge(STEPS);
  const start = bareOf(work, expression);
  if (start.kind !== "listLiteral") return leaf(expression);
  // (each open list: its elements, the next to read, and the kind of those read so far)
  const open: { readonly elements: readonly Expression[]; next: number; kind: Kind | null }[] = [
    { elements: start.elements, next: 0, kind: null },
  ];
  while (open.length > 0) {
    work.charge(STEPS);
    const top = open.at(-1)!;
    let kind: Kind | null;
    if (top.next === top.elements.length) {
      open.pop();
      kind = top.kind === null || top.kind === "null" ? null : `${top.kind}[]`;
      if (kind === null || open.length === 0) return kind;
    } else {
      const element = top.elements[top.next]!;
      top.next += 1;
      const bare = bareOf(work, element);
      if (bare.kind === "listLiteral") {
        open.push({ elements: bare.elements, next: 0, kind: null });
        continue;
      }
      kind = leaf(element);
      if (kind === null) return null;
    }
    const into = open.at(-1)!;
    into.kind = into.kind === null ? kind : joined(work, into.kind, kind);
    if (into.kind === null) return null;
  }
  return null;
}

/** A literal's kind: a number, text, boolean or `null` literal's own (V30 §3), or a list literal's of such. */
function literalKind(work: Answers["work"], expression: Expression): Kind | null {
  return withLists(
    work,
    expression,
    (element) => factOf(work, bareOf(work, element))?.kind ?? null,
  );
}

/**
 * Whether an error of `diagnostics` covers `span` in `file`: each file's errors sorted once by their start, with the
 * furthest end of those up to each, so that each question is a search.
 */
function errorSpans(
  work: Answers["work"],
  diagnostics: readonly (readonly Diagnostic[])[],
): (file: number, span: Diagnostic["span"]) => boolean {
  const byFile = new Map<number, { readonly starts: number[]; readonly ends: number[] }>();
  return (file, span) => {
    work.charge(STEPS);
    let errors = byFile.get(file);
    if (errors === undefined) {
      const own: Diagnostic[] = [];
      for (const d of each(work, STEPS, diagnostics[file] ?? []))
        if (d.severity === DiagnosticSeverity.Error) own.push(d);
      const starts: number[] = [];
      const ends: number[] = [];
      for (const d of each(
        work,
        STEPS,
        sorted(work, STEPS, own, (x, y) => x.span.start.offset - y.span.start.offset),
      )) {
        starts.push(d.span.start.offset);
        ends.push(Math.max(d.span.end.offset, ends.at(-1) ?? -1));
      }
      byFile.set(file, (errors = { starts, ends }));
    }
    // (the last error that starts at or before the span: the furthest end up to it covers it or none does)
    let low = 0;
    let high = errors.starts.length;
    while (low < high) {
      work.charge(STEPS);
      const middle = (low + high) >> 1;
      if (errors.starts[middle]! <= span.start.offset) low = middle + 1;
      else high = middle;
    }
    return low > 0 && errors.ends[low - 1]! >= span.end.offset;
  };
}

/** The binding a read of a name whole is of, where the walk met it; `null` for anything else. */
function bindingOf(a: Answers, ix: SliceIndex, expression: Expression): PlaceId | null {
  a.work.charge(STEPS);
  if (expression.kind !== "identifier" || !ix.knows(expression)) return null;
  const node = flowNodeAt(a, ix, expression);
  return node === undefined ? null : a.bindingAt(node);
}

/**
 * Whether the checker answers `expression` as outside data alone (#7414, 134753): some kind of its value unknown for
 * that reason alone, every other `null`; a value it knows, or has not worked out (deferred, opaque, missing), is not.
 */
function outsideValue(a: Answers, ix: SliceIndex, expression: Expression): boolean {
  a.work.charge(STEPS);
  const node = ix.knows(expression) ? flowNodeAt(a, ix, expression) : undefined;
  if (node === undefined) return false;
  const items = a.valueContract(node, []);
  const outside = (item: (typeof items)[number]): boolean =>
    item.tag === "unknown" && item.reasons === REASON.external;
  return items.some(outside) && items.every((item) => item.tag === "null" || outside(item));
}

/** The function's own parameter without a written type that `expression` reads whole, else `null`. */
function ownParameter(
  a: Answers,
  ix: SliceIndex,
  fn: FunctionId,
  expression: Expression,
): PlaceId | null {
  const id = bindingOf(a, ix, expression);
  if (id === null || !untypedParameter(a, id)) return null;
  const place = a.program().place(id).kind;
  return place.kind === "parameter" && place.fn === fn ? id : null;
}

/**
 * The type test a proved `if` holds as its whole condition (#7414, design report 133964 point 1): `name is T` of one
 * scalar type, not negated, whose name is the function's own untyped parameter no store goes into, an untyped
 * `let name = p` in scope no store goes into, or its own untyped parameter stored into once, by an earlier proved whole
 * `name = p` (`before`); `p` such a parameter no store goes into. `null` for any other `if`.
 */
function testedBy(
  a: Answers,
  ix: SliceIndex,
  arrivals: Arrivals,
  fn: FunctionId,
  statement: IfStatement,
  lets: ProvedLet,
  before: readonly Statement[],
): Tested | null {
  const { work } = a;
  work.charge(STEPS);
  const condition = bareOf(work, statement.condition);
  if (
    condition.kind !== "typeTestExpression" ||
    condition.negated ||
    condition.type.kind !== "namedType"
  )
    return null;
  const name = condition.type.name;
  if (name !== "integer" && name !== "number" && name !== "string" && name !== "boolean")
    return null;
  const read = bareOf(work, condition.value);
  const binding = bindingOf(a, ix, read);
  if (binding === null) return null;
  const type = typeFromAnnotation(condition.type);
  const tested = (source: PlaceId | null): Tested | null =>
    source === null || arrivals.runningWritersOf(source).length > 0
      ? null
      : { binding, test: typeTest(work, type, typeKey(type)), source };
  const own = ownParameter(a, ix, fn, read) === binding;
  const writers = arrivals.runningWritersOf(binding);
  if (writers.length === 0) {
    if (own) return tested(binding);
    const kind = a.program().place(binding).kind;
    if (kind.kind !== "binding" || kind.declared !== "let" || kind.written !== null) return null;
    const decided = lets(binding);
    return decided === undefined
      ? null
      : tested(ownParameter(a, ix, fn, bareOf(work, decided.initializer)));
  }
  if (writers.length > 1 || !own) return null;
  // (its one store: a whole `name = p` that surely runs before the test, the name itself its target)
  const site = writers[0]!;
  for (const store of each(work, STEPS, before)) {
    if (
      store.kind !== "assignmentStatement" ||
      ix.fileOf(store) !== site.file ||
      site.start < store.span.start.offset ||
      store.span.end.offset < site.end
    )
      continue;
    const at = flowNodeAt(a, ix, store);
    const stored = at === undefined ? null : a.storedPlace(at);
    if (
      store.operator !== "=" ||
      stored === null ||
      stored.id !== binding ||
      stored.path.length > 0
    )
      return null;
    return tested(ownParameter(a, ix, fn, bareOf(work, store.value)));
  }
  return null;
}

/** The store's place and value where both are of the closed form, else `null`; the place as `first` decides it, if given. */
function judgedStore(
  a: Answers,
  ix: SliceIndex,
  arrivals: Arrivals,
  fn: FunctionId,
  lets: ProvedLet,
  statement: AssignmentStatement,
  fnLine: number,
  tested: Tested | null,
  reached: Chain,
  first: FirstStore | null = null,
): Judged | null {
  const work = a.work;
  work.charge(STEPS);
  if (statement.operator !== "=") return null;
  const program = a.program();
  const own = (expression: Expression): PlaceId | null => ownParameter(a, ix, fn, expression);
  let place: {
    deciding: PlaceId;
    depth: number;
    line: number;
    name: string;
    named: PlaceId | null;
  };
  let start: Judged["start"] = null;
  const target = statement.target;
  if (target.kind === "identifier") {
    const at = flowNodeAt(a, ix, statement);
    const stored = at === undefined ? null : a.storedPlace(at);
    if (stored === null || stored.path.length > 0) return null;
    const kind = program.place(stored.id).kind;
    if (kind.kind === "binding" && kind.declared === "let" && kind.written === null) {
      // (its declaration before the store, which surely runs: the start value decides its type, V30 §12)
      const decided = lets(stored.id);
      if (decided === undefined) return null;
      const from = own(decided.initializer);
      if (from !== null && arrivals.runningWritersOf(from).length > 0) return null;
      const deciding = from ?? first?.formal;
      if (deciding === undefined) return null;
      if (from === null) {
        if (bareOf(work, decided.initializer).kind !== "nullLiteral") return null;
        start = "null";
      }
      place = {
        deciding,
        depth: 0,
        line: decided.span.start.line + 1,
        name: kind.name,
        named: stored.id,
      };
    } else if (kind.kind === "parameter" && kind.fn === fn && kind.written === null)
      // (its call's argument decides its type, whatever else it stores, V30 §12)
      place = { deciding: stored.id, depth: 0, line: fnLine, name: kind.name, named: stored.id };
    else return null;
    if (first !== null) {
      start ??= place.deciding;
      place = { ...place, deciding: first.formal, line: first.line };
    }
  } else if (target.kind === "indexExpression") {
    const deciding = own(bareOf(work, target.object));
    if (deciding === null) return null;
    const kind = program.place(deciding).kind;
    place = {
      deciding,
      depth: 1,
      line: fnLine,
      name: kind.kind === "parameter" ? kind.name : "",
      named: null,
    };
  } else return null;
  const read = bareOf(work, statement.value);
  // (a name stored into a name on the source: the lowering's chosen check reads both, #7352)
  const source = bareOf(work, program.identity.sourceOf(statement.value));
  const named = (valueBinding: PlaceId | null): Judged["named"] =>
    place.named === null || valueBinding === null || source.kind !== "identifier"
      ? null
      : { place: place.named, value: valueBinding, name: source.name };
  // (the base gives no error where one of these has a store, one that cannot run included)
  const written = (id: PlaceId): boolean =>
    arrivals.writersOf(id).length > arrivals.runningWritersOf(id).length;
  const judged = (value: Judged["value"], valueBinding: PlaceId | null): Judged => ({
    fn,
    statement,
    place: place.name,
    deciding: place.deciding,
    depth: place.depth,
    decidedLine: place.line,
    start,
    value,
    named: named(valueBinding),
    tested,
    reached: {
      ...reached,
      afterStraight:
        reached.afterStraight &&
        first === null &&
        !(place.named !== null && place.named !== place.deciding && written(place.deciding)) &&
        !("formal" in value && value.formal !== place.deciding && written(value.formal)) &&
        !(tested !== null && (written(tested.source) || written(tested.binding))),
    },
  });
  const value = read;
  if (value.kind === "identifier") {
    // (#7414: a read of the tested name is its source parameter's value in each call that runs the branch)
    if (tested !== null && bindingOf(a, ix, value) === tested.binding)
      return judged({ formal: tested.source }, tested.binding);
    const formal = own(value);
    if (formal === null || arrivals.runningWritersOf(formal).length > 0) return null;
    return judged({ formal }, formal);
  }
  // (a literal's own type, V30 §3, a list literal's by its elements: the fact an actual proves)
  const literal = literalKind(work, value);
  return literal === null ? null : judged({ kind: literal }, null);
}

// A store into a shared place in a function's own code, not a block's (#7509, ADR 0021 rule 1.5, V30 §11, ruling
// 138187's construction B): the place a global or a seeded `let`, whole, a part, or one cell `[p]`; the value a parameter
// without a written type, read whole or through unchanged `let` copies. Each place and path is decided once over all
// its writers' rows; a gap anywhere leaves that decision the base's answer.

/** What a call brings to a shared place's store: outside data alone, or with `null`; `null` alone; one known family. */
type Supplied = Family | "outside" | "outside or null" | "null";

/** A call a row names. */
type CallSite = Row<Supplied>["call"];

/** A terminal row of a known family, the call that brings it or the known store that writes it. */
interface Known {
  readonly fact: Family;
  readonly site: SourceSite;
  /** The call, `null` for a known store into the place. */
  readonly call: CallSite | null;
}

/** A known road or store at a place, with the store that writes it there. */
interface Placed extends Known {
  readonly store: SourceSite;
}

/** What a parameter's roads bring, merged once per parameter: each family's earliest road, outside data, null, widening. */
interface Summary {
  readonly first: ReadonlyMap<Family, Known>;
  /** The calls that bring outside data, each once, in the order of the roads. */
  readonly outside: readonly CallSite[];
  readonly nullable: boolean;
  readonly widens: boolean;
}

/**
 * `outcome` with each shared store's check, warning and errors, and the parameters whose every use such a check covers
 * (`coveredUses`): the argument gates that fill them owe nothing more; `outcome` itself without any. A decision with a
 * gap in its rows adds no error, no check and covers nothing.
 */
export function sharedStoreChecks(
  a: Answers,
  ix: SliceIndex,
  view: IdentityView,
  outcome: TypeAnalysisOutcome,
): { readonly outcome: TypeAnalysisOutcome; readonly covered: readonly PlaceId[] } {
  const program = a.program();
  const work = a.work;
  work.charge(STEPS);
  const unchanged = { outcome, covered: [] };
  if (program.functions.length === 0 || program.writes.size === 0) return unchanged;
  const { inventory, places, fact, decls } = placeInventory(a, ix);
  if (places.length === 0) return unchanged;
  const entered = provedEntry(a, inventory);
  const summaryOf = summaries(a, inventory, fact);
  const core = outcome.checked.coreChecks ?? NO_CORE_CHECKS;
  const checks = new Map(outcome.checked.runtimeChecks);
  const diagnostics = outcome.checked.diagnostics.map((list) => [...list]);
  // (each file's `TSV041` warnings by where they start, and where its errors start, made once)
  const standing = new Map<string, number[]>();
  const errors = new Set<string>();
  diagnostics.forEach((list, file) => {
    for (const [at, d] of each(work, STEPS, list.entries())) {
      if (d.severity === DiagnosticSeverity.Error)
        errors.add(keptParts(work, file, d.span.start.offset));
      if (d.code === "TSV041" && d.severity === DiagnosticSeverity.Warning) {
        const key = keptParts(work, file, d.span.start.offset);
        const found = standing.get(key);
        if (found === undefined) standing.set(key, [at]);
        else found.push(at);
      }
    }
  });
  const where = (site: SourceSite, file: number): CallLine => ({
    line: ix.spanAt(site).start.line + 1,
    path: site.file === file ? null : program.pathOf(site.file),
  });
  // (a parameter's outside calls, its summary's, as a warning in `file` names them, distinct, made once per parameter
  // and file)
  const callLines = new Map<string, readonly CallLine[]>();
  const linesOf = (calls: readonly CallSite[], file: number): readonly CallLine[] => {
    const named = new Map<string, CallLine>();
    for (const call of each(work, STEPS, calls)) {
      const at = where(call.call.site, file);
      named.set(keptParts(work, at.path ?? "", at.line), at);
    }
    return [...named.values()];
  };
  const callsIn = (formal: PlaceId, summary: Summary, file: number): readonly CallLine[] => {
    const key = keptParts(work, formal, file);
    let lines = callLines.get(key);
    if (lines === undefined) callLines.set(key, (lines = linesOf(summary.outside, file)));
    return lines;
  };
  const checkedReads = new Set<Expression>();
  const decided: PlaceId[] = [];
  const blamed = new Set<string>();
  for (const place of each(work, STEPS, places))
    for (const group of each(work, STEPS, pathGroups(work, place, inventory))) {
      const stores = group.stores;
      const start = startOf(a, ix, decls, place.place, group.path);
      if (start === undefined) continue;
      const admitted = a.admittedType(place.place, group.path);
      // (a place's kinds as written, or as its own stores decide them, and whether a written domain's copy decided
      // them; any other answer leaves the place the base's)
      let kinds: readonly ItemTag[];
      let inherited: boolean;
      switch (admitted.by) {
        case "written":
          kinds = admitted.kinds;
          inherited = false;
          break;
        case "decided":
          kinds = admitted.kinds;
          inherited = admitted.inherited;
          break;
        default:
          continue;
      }
      const families = kinds.filter(isFamily);
      if (start.seeded && families.length !== 1) continue;
      // (the place's roads and known stores, merged: each family's earliest, by the store's file and position, a call's
      // own only among the calls of one store: V30 §12, "wherever the store is")
      const first = new Map<Family, Placed>();
      let outside = false;
      let nullable = start.initial.some((item) => item.tag === "null");
      let widens = false;
      const precedes = (found: Placed, held: Placed): boolean =>
        before(found.store, held.store) ||
        (!before(held.store, found.store) && before(found.site, held.site));
      const earlier = (found: Placed): void => {
        const held = first.get(found.fact);
        if (held === undefined || precedes(found, held)) first.set(found.fact, found);
      };
      // (a store whose parameter has no summary, a cycle of copies, leaves the decision the base's)
      const summed: { readonly store: StoreForm; readonly summary: Summary }[] = [];
      for (const store of stores) {
        const summary = summaryOf(store.parameter);
        if (summary === null) break;
        summed.push({ store, summary });
      }
      if (summed.length < stores.length) continue;
      for (const { store, summary } of each(work, STEPS, summed)) {
        const at = ix.site(store.statement);
        for (const found of each(work, STEPS, summary.first.values()))
          earlier({ ...found, store: at });
        outside ||= summary.outside.length > 0;
        nullable ||= summary.nullable;
        widens ||= summary.widens;
      }
      for (const known of each(work, STEPS, group.known))
        if (known.fact === "null") nullable = true;
        else if (isFamily(known.fact))
          earlier({ fact: known.fact, site: known.site, call: null, store: known.site });
      const earliest = [...first.values()].reduce<Placed | undefined>(
        (held, found) => (held === undefined || precedes(found, held) ? found : held),
        undefined,
      );
      if (earliest === undefined && !start.seeded) continue;
      const decision = start.seeded ? families[0]! : earliest!.fact;
      if (!some(work, STEPS, kinds, (kind) => kind !== "unknown" && fits(decision, kind, true)))
        continue;
      const conflicting = [...first.values()].filter(
        (found) => !fits(found.fact, decision, true) && !fits(decision, found.fact, true),
      );
      // (what the decision admits, everything else the base's answer: with no conflict, a seed its known roads and
      // stores fit, or the earliest known road or store; with one, only a decision of the earliest store in an unseeded
      // place whose decision is not inherited, every conflicting family a call's, and no error of the base's at the
      // stores, ruling 138187's residuals)
      const fitsSeed =
        !start.seeded || earliest === undefined || fits(earliest.fact, decision, true);
      const erred = (): boolean =>
        stores.some((store) =>
          [store.statement, store.value].some((at) =>
            errors.has(
              keptParts(work, ix.fileOf(store.statement), view.sourceOf(at).span.start.offset),
            ),
          ),
        );
      const errs = (): boolean =>
        !start.seeded &&
        earliest !== undefined &&
        earliest.call !== null &&
        conflicting.every((found) => found.call !== null) &&
        !inherited &&
        !erred();
      if (conflicting.length === 0 ? !fitsSeed : !errs()) continue;
      decided.push(...stores.map((store) => store.parameter));
      const wrongFamilies = new Set(conflicting.map((found) => found.fact));
      const wrongRows = (parameters: readonly PlaceId[]): ReturnType<typeof terminals> =>
        wrongFamilies.size === 0
          ? []
          : terminals(
              work,
              inventory,
              parameters,
              (row) => isFamily(row.fact) && wrongFamilies.has(row.fact),
            );
      const parameters = stores.map((store) => store.parameter);
      // (an error only where every store and road is proved without condition; where the function may be left before one
      // (`Proof`), the store's check and its warning instead)
      if (
        conflicting.length > 0 &&
        group.proved &&
        roadsProved(work, inventory, entered, parameters)
      ) {
        for (const { row: wrong, start } of each(work, STEPS, wrongRows(parameters))) {
          const site = wrong.call.call.site;
          const fact = wrong.fact;
          if (!isFamily(fact)) continue;
          const key = keptParts(work, site.file, site.start, place.place, ...group.path);
          if (blamed.has(key)) continue;
          blamed.add(key);
          // (the store the wrong call's road reaches first, in the stores' source order)
          const receiving = stores[start]!;
          const statement = receiving.statement;
          const file = ix.fileOf(statement);
          diagnostics[site.file]!.push(
            createDiagnostic(
              DiagnosticSeverity.Error,
              "TSV041",
              sharedStoreError({
                place: place.name,
                part: partOf(receiving),
                stored: fact,
                storedAt: {
                  line: view.sourceOf(statement).span.start.line + 1,
                  path: file === site.file ? null : program.pathOf(file),
                },
                decided: earliest!.fact,
                decidedAt: where(earliest!.site, site.file),
              }),
              ix.spanAt(site),
            ),
          );
        }
        continue;
      }
      if (!outside && conflicting.length === 0) continue;
      const required = start.seeded
        ? decision
        : decision === "integer" && widens
          ? "number"
          : decision;
      const optional = start.seeded ? kinds.includes("null") : nullable;
      const checked: readonly ItemTag[] = optional ? [required, "null"] : [required];
      const type = kindsPlan([...checked])!;
      // (the calls whose value the store's check guards, and whether one brings a known value; made once per parameter
      // and file)
      const guarded = new Map<string, { lines: readonly CallLine[]; known: boolean }>();
      const guardedIn = (formal: PlaceId, summary: Summary, file: number) => {
        const key = keptParts(work, formal, file);
        let found = guarded.get(key);
        if (found === undefined) {
          const wrong = wrongRows([formal]).map(({ row }) => row.call);
          const lines =
            wrong.length === 0
              ? callsIn(formal, summary, file)
              : linesOf([...summary.outside, ...wrong], file);
          guarded.set(key, (found = { lines, known: wrong.length > 0 }));
        }
        return found;
      };
      for (const { store, summary } of each(work, STEPS, summed)) {
        const file = ix.fileOf(store.statement);
        const calls = guardedIn(store.parameter, summary, file);
        if (calls.lines.length === 0) continue;
        const source = view.sourceOf(store.statement);
        const value = view.sourceOf(store.written);
        const chosen = core.chosenChecks !== undefined && core.chosenChecks.has(source);
        const cell = core.cellChecks !== undefined && core.cellChecks.has(value);
        if (chosen || cell) continue;
        const parameter = program.place(store.parameter).kind;
        if (checks.has(source)) {
          // (the store's own check already stands and covers the value: where one `TSV041` starts at the value, or at
          // the cell's list, it names the calls)
          checkedReads.add(store.value);
          const list = view.sourceOf(bareOf(work, store.statement.value));
          const here = [value, list].map(
            (at) => standing.get(keptParts(work, file, at.span.start.offset)) ?? [],
          );
          const one = here.find((found) => found.length === 1);
          if (one === undefined || summary.outside.length === 0) continue;
          const d = diagnostics[file]![one[0]!]!;
          diagnostics[file]![one[0]!] = {
            ...d,
            message: withOutsideCalls(d.message, callsIn(store.parameter, summary, file)),
          };
          continue;
        }
        checks.set(source, {
          type: store.cell ? { kind: "list", element: type } : type,
          place: pathPhrase(
            { code: place.name },
            wordedPath(store.cell ? store.path.slice(0, -1) : store.path, (above) => {
              const level = a.admittedType(place.place, above);
              return level.by === "undecided" ? null : level.kinds;
            }),
          ),
        });
        diagnostics[file]!.push(
          createDiagnostic(
            DiagnosticSeverity.Warning,
            "TSV041",
            storeCheckWarning(
              place.name,
              partOf(store),
              parameter.kind === "parameter" ? parameter.name : "",
              checked,
              calls.lines,
              calls.known,
            ),
            value.span,
          ),
        );
        checkedReads.add(store.value);
      }
    }
  return {
    outcome: { ...outcome, checked: { ...outcome.checked, diagnostics, runtimeChecks: checks } },
    covered:
      checkedReads.size === 0 ? [] : coveredUses(a, ix, decls, inventory, decided, checkedReads),
  };
}

/** A store's part as its texts name it: one cell `[p]` of the place, another part, or the place itself. */
function partOf(store: StoreForm): "cell" | "part" | null {
  return store.path.length === 0 ? null : store.cell && store.path.length === 1 ? "cell" : "part";
}

/** Whether `site` comes before `other`, by file and position. */
function before(site: SourceSite, other: SourceSite): boolean {
  return site.file < other.file || (site.file === other.file && site.start < other.start);
}

/** The family of a kind or a supplied fact, `null` and outside data aside. */
function isFamily(kind: string): kind is Family {
  return kind === "integer" || kind === "number" || kind === "string" || kind === "boolean";
}

/** One decision of a place (138171 item 4): a path, its stores of the shared form, and its known stores. */
interface PathGroup {
  readonly path: readonly string[];
  readonly stores: readonly StoreForm[];
  /** Whether each of `stores` is proved without condition (`Proof`). */
  readonly proved: boolean;
  readonly known: readonly { readonly site: SourceSite; readonly fact: Supplied }[];
}

/**
 * The decisions of a place whose rows are complete, one per path a store of the shared form writes: each running writer
 * at that path a proved store whose parameter has no gap, or a known store; one at a path above it a known `null`; none
 * below it. A writer of a disjoint sibling path stays out; a gap leaves out each path it may write at, above or below.
 */
function pathGroups(
  work: Answers["work"],
  place: PlaceRows,
  inventory: Inventory<Supplied>,
): PathGroup[] {
  // (the running writers by their path, and each strict prefix of one, so that a path looks up its writers at it, above
  // it and below it instead of scanning them all)
  const at = new Map<string, Exclude<WriterRow, { kind: "parked" | "gap" }>[]>();
  const prefixes = new Set<string>();
  // (a gap's path up to its first step that is no property, which alone tells two paths apart; each prefix of one)
  const gaps = new Set<string>();
  const aboveGaps = new Set<string>();
  const groups = new Map<string, readonly string[]>();
  for (const writer of each(work, STEPS, place.writers)) {
    if (writer.kind === "parked") continue;
    if (writer.kind === "gap") {
      const known = namedPart(writer.path);
      gaps.add(keptParts(work, ...known));
      for (let step = 0; step <= known.length; step += 1)
        aboveGaps.add(keptParts(work, ...known.slice(0, step)));
      continue;
    }
    const path = writer.kind === "shared" ? writer.form.path : writer.path;
    const key = keptParts(work, ...path);
    const list = at.get(key);
    if (list === undefined) at.set(key, [writer]);
    else list.push(writer);
    for (let step = 0; step < path.length; step += 1)
      prefixes.add(keptParts(work, ...path.slice(0, step)));
    if (writer.kind === "shared") groups.set(key, path);
  }
  const decided: PathGroup[] = [];
  for (const [key, path] of each(work, STEPS, groups)) {
    // (a writer below the path)
    if (prefixes.has(key)) continue;
    // (a gap at the path, above it or below it)
    const named = namedPart(path);
    if (aboveGaps.has(keptParts(work, ...named))) continue;
    let gap = false;
    for (let step = 0; step < named.length && !gap; step += 1)
      gap = gaps.has(keptParts(work, ...named.slice(0, step)));
    if (gap) continue;
    const stores: StoreForm[] = [];
    const known: { readonly site: SourceSite; readonly fact: Supplied }[] = [];
    let complete = true;
    let proved = true;
    for (let step = 0; step < path.length && complete; step += 1)
      for (const writer of each(work, STEPS, at.get(keptParts(work, ...path.slice(0, step))) ?? []))
        if (writer.kind !== "known" || writer.fact !== "null") complete = false;
    for (const writer of each(work, STEPS, at.get(key) ?? [])) {
      if (!complete) break;
      if (writer.kind === "known") known.push(writer);
      else if (writer.proof === null || inventory.vertex(writer.form.parameter).gap !== null)
        complete = false;
      else {
        stores.push(writer.form);
        proved &&= writer.proof === "proved";
      }
    }
    if (complete) decided.push({ path, stores, proved, known });
  }
  return decided;
}

/**
 * Each parameter's `Summary`, made only once the summaries of every parameter it copies are made, so that the order of
 * the declarations decides nothing; `null` for a parameter whose copies come back to it (a real cycle, a gap). Widened
 * by a number road or a default of a number, used or not; one source's outside calls are shared, not copied.
 */
function summaries(
  a: Answers,
  inventory: Inventory<Supplied>,
  fact: (value: PlaceId) => Supplied | null,
): (formal: PlaceId) => Summary | null {
  const program = a.program();
  const work = a.work;
  const made = new Map<PlaceId, Summary | null>();
  const sources = (formal: PlaceId): readonly PlaceId[] =>
    inventory.vertex(formal).rows.flatMap((row) => (row.kind === "relay" ? [row.from] : []));
  return (start) => {
    const found = made.get(start);
    if (found !== undefined) return found;
    // (depth first along the copies, each source answered before the parameter that copies it; a source on the path
    // itself is a cycle)
    const path: { readonly formal: PlaceId; readonly from: readonly PlaceId[]; next: number }[] =
      [];
    const onPath = new Set<PlaceId>();
    const enter = (formal: PlaceId): void => {
      path.push({ formal, from: sources(formal), next: 0 });
      onPath.add(formal);
    };
    enter(start);
    while (path.length > 0) {
      work.charge(STEPS);
      const top = path.at(-1)!;
      let cycle = false;
      let entered = false;
      while (top.next < top.from.length && !entered && !cycle) {
        const from = top.from[top.next++]!;
        if (made.has(from)) continue;
        if (onPath.has(from)) cycle = true;
        else {
          enter(from);
          entered = true;
        }
      }
      if (entered) continue;
      path.pop();
      onPath.delete(top.formal);
      made.set(top.formal, cycle ? null : summarize(top.formal));
    }
    return made.get(start) ?? null;
  };

  /** A parameter's summary from its own rows and its sources' made summaries; `null` where a source has none. */
  function summarize(formal: PlaceId): Summary | null {
    const { rows } = inventory.vertex(formal);
    const first = new Map<Family, Known>();
    // (a default widens where its fact is a number, used or not; a known family or `null` does not; any other, no
    // single fact or outside data, leaves no summary, rulings 138796 and 139234)
    const used = program.parameterDefaults.get(formal);
    let widens = false;
    if (used !== undefined)
      switch (fact(used)) {
        case "number":
          widens = true;
          break;
        case "integer":
        case "string":
        case "boolean":
        case "null":
          break;
        default:
          return null;
      }
    let nullable = false;
    const own: CallSite[] = [];
    const shared: (readonly CallSite[])[] = [];
    const earlier = (found: Known): void => {
      const held = first.get(found.fact);
      if (held === undefined || before(found.site, held.site)) first.set(found.fact, found);
    };
    // (the rows named here; any other, a gap among them, leaves no summary)
    for (const row of each(work, STEPS, rows))
      switch (row.kind) {
        case "parked":
          break;
        case "relay": {
          const from = made.get(row.from);
          if (from === undefined || from === null) return null;
          for (const known of from.first.values()) earlier(known);
          if (from.outside.length > 0) shared.push(from.outside);
          nullable ||= from.nullable;
          widens ||= from.widens;
          break;
        }
        case "terminal":
          switch (row.fact) {
            case "outside":
              own.push(row.call);
              break;
            case "outside or null":
              own.push(row.call);
              nullable = true;
              break;
            case "null":
              nullable = true;
              break;
            case "number":
              widens = true;
              earlier({ fact: row.fact, site: row.call.call.site, call: row.call });
              break;
            case "integer":
            case "string":
            case "boolean":
              earlier({ fact: row.fact, site: row.call.call.site, call: row.call });
              break;
            default:
              return null;
          }
          break;
        default:
          return null;
      }
    // (one source's outside calls and none of its own: that source's list itself)
    let outside: readonly CallSite[] = own;
    if (own.length === 0 && shared.length === 1) outside = shared[0]!;
    else if (shared.length > 0) {
      const merged = [...own];
      const brought = new Set<CallSite>(own);
      for (const list of shared)
        for (const call of each(work, STEPS, list))
          if (!brought.has(call)) {
            brought.add(call);
            merged.push(call);
          }
      outside = merged;
    }
    return { first, outside, nullable, widens };
  }
}

/**
 * The terminal rows `keep` selects among the parameters `starts` copy, each parameter walked once, with the index of
 * the first start whose copies reach it.
 */
function terminals(
  work: Answers["work"],
  inventory: Inventory<Supplied>,
  starts: readonly PlaceId[],
  keep: (row: { readonly fact: Supplied }) => boolean,
): { readonly row: Extract<Row<Supplied>, { kind: "terminal" }>; readonly start: number }[] {
  const found: {
    readonly row: Extract<Row<Supplied>, { kind: "terminal" }>;
    readonly start: number;
  }[] = [];
  const seen = new Set<PlaceId>();
  starts.forEach((first, start) => {
    const pending = [first];
    for (let formal = pending.pop(); formal !== undefined; formal = pending.pop()) {
      work.charge(STEPS);
      if (seen.has(formal)) continue;
      seen.add(formal);
      for (const row of each(work, STEPS, inventory.vertex(formal).rows))
        if (row.kind === "relay") pending.push(row.from);
        else if (row.kind === "terminal" && keep(row)) found.push({ row, start });
    }
  });
  return found;
}

/**
 * Whether a chain of calls that each are `proved` enters a function: the per-call step's own relation, asked for no
 * parameter.
 */
function provedEntry(a: Answers, inventory: Inventory<Supplied>): (fn: FunctionId) => boolean {
  const reaching = arrivalsOf(a.program()).reacher(() => null, inventory.proofOf);
  return (fn) =>
    some(a.work, STEPS, reaching(fn, []).arrived, ({ calls }) =>
      some(a.work, STEPS, calls.values(), ({ proved }) => proved),
    );
}

/**
 * Whether no function is left before a call on the roads into `parameters`: each row is `proved` (`Proof`), and the
 * function that a road starts in is `entered` so.
 */
function roadsProved(
  work: Answers["work"],
  inventory: Inventory<Supplied>,
  entered: (fn: FunctionId) => boolean,
  parameters: readonly PlaceId[],
): boolean {
  const seen = new Set<PlaceId>();
  const pending = [...parameters];
  for (let formal = pending.pop(); formal !== undefined; formal = pending.pop()) {
    work.charge(STEPS);
    if (seen.has(formal)) continue;
    seen.add(formal);
    for (const row of each(work, STEPS, inventory.vertex(formal).rows)) {
      if (row.kind !== "relay" && row.kind !== "terminal") continue;
      if (row.reached === "unless left") return false;
      if (row.kind === "relay") pending.push(row.from);
      else {
        const { region } = row.call.call;
        if (region.kind === "function" && !entered(region.fn)) return false;
      }
    }
  }
  return true;
}

/**
 * The parameters whose every running use is covered (138171 item 5): a checked store's value, an argument that fills a
 * parameter which is covered, or an unchanged `let` copy's start whose own uses all are; counted backwards from the
 * checked uses, so a use of another kind, or a cycle, keeps the parameter's gate.
 */
function coveredUses(
  a: Answers,
  ix: SliceIndex,
  decls: Lets,
  inventory: Inventory<Supplied>,
  decided: readonly PlaceId[],
  checked: ReadonlySet<Expression>,
): PlaceId[] {
  const program = a.program();
  const work = a.work;
  const arrivals = arrivalsOf(program);
  // (each running read by the binding it reads)
  const uses = new Map<PlaceId, Expression[]>();
  for (const read of each(work, STEPS, ix.reads)) {
    const node = flowNodeAt(a, ix, read);
    if (node === undefined || !arrivals.mayRun(node)) continue;
    const id = a.bindingAt(node);
    if (id === null) continue;
    const list = uses.get(id);
    if (list === undefined) uses.set(id, [read]);
    else list.push(read);
  }
  // (each binding's running reads as the program's read constraints name them: a binding the syntax reads above do not
  // all find keeps its gate, and so does one with a read whose node is not found, ruling 138796)
  const occurrences = new Map<PlaceId, number>();
  const unplaced = new Set<PlaceId>();
  for (const [occurrence, binding] of each(work, STEPS, program.occurrenceOf)) {
    const node = program.occNode.get(occurrence);
    if (node === null || node === undefined) {
      unplaced.add(binding);
      continue;
    }
    if (!arrivals.mayRun(node)) continue;
    occurrences.set(binding, (occurrences.get(binding) ?? 0) + 1);
  }
  // (each unchanged `let` copy by the expression that starts it)
  const copies = new Map<Expression, PlaceId>();
  for (const [id, declaration] of decls.declarations) {
    const kind = program.place(id).kind;
    if (
      kind.kind === "binding" &&
      kind.declared === "let" &&
      kind.written === null &&
      !program.writes.has(id)
    )
      copies.set(bareOf(work, declaration.initializer), id);
  }
  // (the parameters the decided stores' roads pass through, and each argument that fills one, by the parameter it binds)
  const fills = new Map<Expression, PlaceId>();
  const asked = new Set<PlaceId>();
  const pending = [...decided];
  for (let formal = pending.pop(); formal !== undefined; formal = pending.pop()) {
    work.charge(STEPS);
    if (asked.has(formal)) continue;
    asked.add(formal);
    for (const row of each(work, STEPS, inventory.vertex(formal).rows))
      if (row.kind === "relay") pending.push(row.from);
    const kind = program.place(formal).kind;
    if (kind.kind !== "parameter") continue;
    for (const arrival of each(work, STEPS, arrivals.callsOf(kind.fn))) {
      const written = arrival.bound?.get(formal)?.written;
      if (written !== undefined) fills.set(bareOf(work, written), formal);
    }
  }
  // (each binding's uses not yet covered, and who waits on a binding: counted down from the checked uses)
  const open = new Map<PlaceId, number>();
  const waiting = new Map<PlaceId, PlaceId[]>();
  const blocked = new Set<PlaceId>();
  const ready: PlaceId[] = [];
  const classify = (id: PlaceId): void => {
    if (open.has(id) || blocked.has(id)) return;
    const reads = uses.get(id) ?? [];
    if (unplaced.has(id) || reads.length === 0 || (occurrences.get(id) ?? 0) !== reads.length) {
      blocked.add(id);
      return;
    }
    let count = 0;
    for (const read of each(work, STEPS, reads)) {
      if (checked.has(read)) continue;
      const into = fills.get(read) ?? copies.get(read);
      if (into === undefined) {
        blocked.add(id);
        return;
      }
      count += 1;
      const list = waiting.get(into);
      if (list === undefined) waiting.set(into, [id]);
      else list.push(id);
    }
    open.set(id, count);
    if (count === 0) ready.push(id);
  };
  const seen = new Set<PlaceId>();
  const toClassify = [...asked];
  for (let id = toClassify.pop(); id !== undefined; id = toClassify.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    classify(id);
    for (const read of uses.get(id) ?? []) {
      const into = fills.get(read) ?? copies.get(read);
      if (into !== undefined) toClassify.push(into);
    }
  }
  const covered = new Set<PlaceId>();
  for (let id = ready.pop(); id !== undefined; id = ready.pop()) {
    work.charge(STEPS);
    if (blocked.has(id) || covered.has(id)) continue;
    covered.add(id);
    for (const user of waiting.get(id) ?? []) {
      // (no count: the waiting binding was blocked before its count was made, so it keeps its gate)
      const count = open.get(user);
      if (count === undefined) continue;
      const left = count - 1;
      open.set(user, left);
      if (left === 0) ready.push(user);
    }
  }
  return [...covered].filter((id) => program.place(id).kind.kind === "parameter");
}

/**
 * The start value's items at `path` of `place`, a global or a `let` that is seeded or written; `undefined` where the
 * `let` is unseeded in a function (#6305's fresh local), its seed is no literal, or its declaration is not found.
 */
function startOf(
  a: Answers,
  ix: SliceIndex,
  decls: Lets,
  id: PlaceId,
  path: readonly string[],
): { readonly initial: readonly Item[]; readonly seeded: boolean } | undefined {
  const program = a.program();
  const place = program.place(id).kind;
  if (place.kind !== "binding") return undefined;
  let start: Expression;
  let local = false;
  if (place.declared === "global") {
    const declaration = ix.globalNamed(place.name);
    if (declaration === undefined) return undefined;
    start = declaration.initial;
  } else {
    const declaration = decls.declarations.get(id);
    if (declaration === undefined) return undefined;
    local = ix.functionRegistering(declaration) !== undefined;
    start = declaration.initializer;
  }
  const node = flowNodeAt(a, ix, start);
  if (node === undefined) return undefined;
  const initial = a.valueContract(node, path);
  const seeded =
    place.written !== null ||
    some(
      a.work,
      STEPS,
      initial,
      (item) => item.tag !== "null" && item.tag !== "empty" && item.tag !== "unknown",
    );
  if (local && !seeded) return undefined;
  // (a seeded local's start that is no literal decides by its own analysis, which this rule does not repeat)
  if (local && place.written === null && factOf(a.work, start) === null) return undefined;
  return { initial, seeded };
}

/** The judgement's `let` declarations, made once, and each binding's copied parameter as `copiedParameter` found it. */
interface Lets {
  readonly declarations: ReturnType<typeof declarations>;
  readonly copies: Map<PlaceId, PlaceId | null>;
}

/**
 * The parameter without a written type `expression` reads, whole or through `let`s stored into nowhere else; each
 * binding on the way remembered with the answer, so that a chain is walked once.
 */
function copiedParameter(
  a: Answers,
  ix: SliceIndex,
  decls: Lets,
  expression: Expression,
): PlaceId | null {
  const program = a.program();
  const node = flowNodeAt(a, ix, expression);
  if (node === undefined) return null;
  const walked = new Set<PlaceId>();
  const answer = (found: PlaceId | null): PlaceId | null => {
    for (const id of walked) decls.copies.set(id, found);
    return found;
  };
  for (let id = a.bindingAt(node); id !== null && !walked.has(id);) {
    a.work.charge(STEPS);
    const known = decls.copies.get(id);
    if (known !== undefined) return answer(known);
    walked.add(id);
    const kind = program.place(id).kind;
    if (kind.kind === "parameter") return answer(kind.written === null ? id : null);
    if (
      kind.kind !== "binding" ||
      kind.declared !== "let" ||
      kind.written !== null ||
      program.writes.has(id)
    )
      return answer(null);
    const declaration = decls.declarations.get(id);
    const start =
      declaration === undefined ? undefined : flowNodeAt(a, ix, declaration.initializer);
    id = start === undefined ? null : a.bindingAt(start);
  }
  return answer(null);
}

// Construction B's inventory on the judgement's answers (#7509, ruling 138187): the reader of a value's fact and of the
// caller's parameter an argument copies, and each shared place's writers as rows, which `sharedStoreChecks` decides on.

/** A store of the shared form: its place, path and cell, the parameter its value reads, and its function. */
interface StoreForm {
  readonly statement: AssignmentStatement;
  /** The value as its read stands, without parentheses, which a use's coverage matches. */
  readonly value: Expression;
  /** The value as written, a cell's element with its own parentheses, where the warning stands. */
  readonly written: Expression;
  readonly cell: boolean;
  readonly place: PlaceId;
  readonly path: readonly string[];
  readonly parameter: PlaceId;
  readonly fn: FunctionId;
}

/** One writer of a shared place: code that may not run, a store of the form and its path proof, a known value, a gap. */
type WriterRow =
  | { readonly kind: "parked"; readonly site: SourceSite }
  | {
      readonly kind: "shared";
      readonly site: SourceSite;
      readonly form: StoreForm;
      /** The store's path proof (`Inventory.proofOf`), `null` without one. */
      readonly proof: Proof | null;
    }
  | {
      readonly kind: "known";
      readonly site: SourceSite;
      readonly path: readonly string[];
      readonly fact: Supplied;
    }
  | {
      readonly kind: "gap";
      readonly site: SourceSite;
      readonly reason: "form";
      /** The path it writes at, or below which it may write anywhere. */
      readonly path: readonly string[];
    };

/** A place some store of the shared form writes, and every one of its writers as a row. */
interface PlaceRows {
  readonly place: PlaceId;
  readonly name: string;
  readonly writers: readonly WriterRow[];
}

/**
 * The inventory of the judgement's parameters, the rows of each place a store of the shared form writes, the reader's
 * fact of a value, and the judgement's `let` declarations, made once.
 */
function placeInventory(
  a: Answers,
  ix: SliceIndex,
): {
  readonly inventory: Inventory<Supplied>;
  readonly places: readonly PlaceRows[];
  readonly fact: (value: PlaceId) => Supplied | null;
  readonly decls: Lets;
} {
  const program = a.program();
  const work = a.work;
  work.charge(STEPS);
  const arrivals = arrivalsOf(program);
  const decls: Lets = { declarations: declarations(a, ix), copies: new Map() };
  const reader = inventoryReader(a, ix, decls);
  const inventory = arrivals.inventory(reader);
  // (the forms by place, in source order)
  const forms = new Map<PlaceId, Map<AssignmentStatement, StoreForm>>();
  for (const statement of each(work, STEPS, ix.assignments)) {
    const form = storeForm(a, ix, decls, statement);
    if (form === null) continue;
    const found = forms.get(form.place);
    if (found === undefined) forms.set(form.place, new Map([[statement, form]]));
    else found.set(statement, form);
  }
  const places: PlaceRows[] = [];
  for (const [place, byStatement] of forms) {
    const writers: WriterRow[] = [];
    for (const site of each(work, STEPS, program.writes.get(place) ?? [])) {
      const node = program.exprAt(site) ?? program.flow.statementAt(site);
      if (node !== null && node !== undefined && !arrivals.mayRun(node)) {
        writers.push({ kind: "parked", site });
        continue;
      }
      // (the writer's statement as the slice index finds it at its site; one that is no assignment is no form)
      const statement = ix.findStatementAt(site);
      if (statement === undefined || statement.kind !== "assignmentStatement") {
        writers.push({ kind: "gap", site, reason: "form", path: changedPath(a, ix, site, place) });
        continue;
      }
      const form = byStatement.get(statement);
      if (form !== undefined) {
        writers.push({ kind: "shared", site, form, proof: inventory.proofOf(form.fn, statement) });
        continue;
      }
      const known = knownStore(a, ix, statement, place);
      writers.push(
        known === null
          ? { kind: "gap", site, reason: "form", path: storedPath(a, ix, statement, place) }
          : { kind: "known", site, ...known },
      );
    }
    const kind = program.place(place).kind;
    places.push({ place, name: kind.kind === "binding" ? kind.name : "", writers });
  }
  return { inventory, places, fact: reader.fact, decls };
}

/** The path `statement` stores at below `place`; the root's where it names no path of that place. */
function storedPath(
  a: Answers,
  ix: SliceIndex,
  statement: AssignmentStatement,
  place: PlaceId,
): readonly string[] {
  const node = flowNodeAt(a, ix, statement);
  const target = node === undefined ? null : a.storedPlace(node);
  return target === null || target.id !== place ? [] : target.path;
}

/** The path below `place` that a change of a collection there writes below, its call at `site`; the root's for any other. */
function changedPath(
  a: Answers,
  ix: SliceIndex,
  site: SourceSite,
  place: PlaceId,
): readonly string[] {
  const call = a.program().syntaxAt(site);
  if (call?.kind !== "callExpression" || call.callee.kind !== "propertyAccessExpression") return [];
  const node = flowNodeAt(a, ix, call.callee.object);
  const changed = node === undefined ? null : (a.at(node)?.place ?? null);
  return changed === null || changed.id !== place ? [] : changed.path;
}

/** A path's steps up to its first that is no property: two that differ in a property's step are apart (V30 §12). */
function namedPart(path: readonly string[]): readonly string[] {
  const end = path.findIndex(internalStep);
  return end === -1 ? path : path.slice(0, end);
}

/** The shared store `statement` is (`StoreForm`), in its function's own code; `null` for any other statement. */
function storeForm(
  a: Answers,
  ix: SliceIndex,
  decls: Lets,
  statement: AssignmentStatement,
): StoreForm | null {
  const program = a.program();
  const work = a.work;
  work.charge(STEPS);
  if (statement.operator !== "=") return null;
  const node = flowNodeAt(a, ix, statement);
  if (node === undefined) return null;
  // (a function's own code: the node's own region is the function; a block's handler, a file's code or any other region
  // is no form)
  const own = program.flow.regions[node.region];
  let fn: FunctionRegion;
  switch (own?.kind) {
    case "function":
      fn = own;
      break;
    default:
      return null;
  }
  const target = a.storedPlace(node);
  if (target === null) return null;
  const place = program.place(target.id).kind;
  if (place.kind !== "binding" || (place.declared !== "global" && place.declared !== "let"))
    return null;
  const bare = bareOf(work, statement.value);
  const element =
    bare.kind === "listLiteral" && bare.elements.length === 1 ? bare.elements[0]! : null;
  // (the cell's value without its own parentheses, as a read of it stands)
  const value = element === null ? bare : bareOf(work, element);
  const parameter = copiedParameter(a, ix, decls, value);
  if (parameter === null) return null;
  const owner = program.place(parameter).kind;
  if (owner.kind !== "parameter") return null;
  const region = program.functionRegion(owner.fn);
  if (region === undefined || region !== fn) return null;
  return {
    statement,
    value,
    written: element ?? bare,
    cell: element !== null,
    place: target.id,
    path: element === null ? target.path : keptSteps(work, target.path, ["element"]),
    parameter,
    fn: owner.fn,
  };
}

/** A store `=` into `place` of a value with a fact (`factAt`), or one cell `[v]` of one; `null` for any other. */
function knownStore(
  a: Answers,
  ix: SliceIndex,
  statement: AssignmentStatement,
  place: PlaceId,
): { readonly path: readonly string[]; readonly fact: Supplied } | null {
  const work = a.work;
  if (statement.operator !== "=") return null;
  const node = flowNodeAt(a, ix, statement);
  const target = node === undefined ? null : a.storedPlace(node);
  if (target === null || target.id !== place) return null;
  const bare = bareOf(work, statement.value);
  const element =
    bare.kind === "listLiteral" && bare.elements.length === 1 ? bare.elements[0]! : null;
  const value = element === null ? bare : bareOf(work, element);
  const at = flowNodeAt(a, ix, value);
  const fact = at === undefined ? null : factAt(a, ix, at, value);
  if (fact === null) return null;
  return { path: element === null ? target.path : keptSteps(work, target.path, ["element"]), fact };
}

/**
 * The one supplier fact of a value at `at` (138171 item 3): outside data alone or with `null` (`outsideValue`), `null`
 * alone, or one definite family, a whole number a number where its contract holds one, else a fact only of a literal
 * (`writtenInteger`): a number a test or a copy shows whole stays a `number` (ADR 0021 rule 5.2). `null` otherwise.
 */
function factAt(
  a: Answers,
  ix: SliceIndex,
  at: FlowNode,
  expression: Expression | undefined,
): Supplied | null {
  const work = a.work;
  work.charge(STEPS);
  const items = a.at(at)?.items;
  if (items === undefined || items.length === 0) return null;
  work.charge(STEPS, items.length);
  if (items.every((item) => item.tag === "null")) return "null";
  if (expression !== undefined && outsideValue(a, ix, expression))
    return items.some((item) => item.tag === "null") ? "outside or null" : "outside";
  const proved = definite(items);
  if (proved !== "integer") return proved;
  if (
    some(
      work,
      STEPS,
      a.valueContract(at, []),
      (item) => item.tag === "number" && item.extOnly === undefined,
    )
  )
    return "number";
  return expression !== undefined && writtenInteger(a, ix, expression) ? proved : null;
}

/**
 * Whether the source itself writes a whole-number literal at `expression`, signed or in parentheses: not a call of an
 * identity function, which the view shows as its argument (#3856) and another call may widen (V30 §11).
 */
function writtenInteger(a: Answers, ix: SliceIndex, expression: Expression): boolean {
  const { work } = a;
  const { identity } = a.program();
  let at = expression;
  for (
    let above = ix.parentOf(at);
    above?.kind === "parenthesizedExpression";
    above = ix.parentOf(at)
  ) {
    work.charge(STEPS);
    at = above;
  }
  for (;;) {
    work.charge(STEPS);
    if (identity.sourceOf(at).kind === "callExpression") return false;
    if (at.kind === "parenthesizedExpression") at = at.expression;
    else if (at.kind === "unaryExpression" && at.operator === "-") at = at.operand;
    else return at.kind === "numberLiteral" && at.numericType === "integer";
  }
}

/**
 * The inventory's reader: a value's fact (`factAt`), and the caller's own parameter without a written type that an
 * argument reads unchanged, whole or through `let` copies, where no test narrows the argument's read; a condition's one
 * value by ADR 0021 rule 1.11's list, where it is a boolean literal or a switch name.
 */
function inventoryReader(a: Answers, ix: SliceIndex, decls: Lets): InventoryReader<Supplied> {
  const program = a.program();
  const work = a.work;
  return {
    fact: (value) => {
      work.charge(STEPS);
      const site = program.place(value).site;
      if (site === null) return null;
      const at = program.exprAt(site);
      if (at === null || at === undefined) return null;
      return factAt(a, ix, at, ix.findExpressionAt(site));
    },
    // (`null`: no copy is proved, so the row stands on the argument's own fact)
    copy: (bound, arrival) => {
      work.charge(STEPS);
      if (arrival.where.kind !== "function" || a.guardedRead(bound.value)) return null;
      const caller = arrival.where.fn;
      if (bound.relay !== null) return bound.relay;
      if (bound.written === undefined) return null;
      const copied = copiedParameter(a, ix, decls, bareOf(work, bound.written));
      if (copied === null) return null;
      const kind = program.place(copied).kind;
      return kind.kind === "parameter" && kind.fn === caller ? copied : null;
    },
    condition: (expression) => {
      const { kind } = bareOf(work, expression);
      return kind === "booleanLiteral" || kind === "identifier"
        ? program.flow.listedTruth(expression)
        : null;
    },
  };
}
