import type {
  AssignmentStatement,
  Expression,
  IfStatement,
  LetStatement,
  Statement,
} from "../../../ast.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../../../diagnostics.js";
import { typeFromAnnotation } from "../../../static-types/annotations.js";
import { typeKey } from "../../../storage-types.js";
import { scalarKey } from "../../../switch-cases.js";
import { type ChosenCheck, NO_CORE_CHECKS, type TypeAnalysisOutcome } from "../../backend.js";
import type { FunctionId, PlaceId } from "../../graph.js";
import { fits } from "../admission/kinds.js";
import type { Answers } from "../answers.js";
import { CapReached } from "../budget.js";
import { each, some, sorted } from "../charged-iteration.js";
import type { IdentityView } from "../identity-view.js";
import { arrivalsOf, type Arrivals, type Reaching } from "../invocations/arrivals.js";
import { type ItemTag, marksSeveralCalls, REASON } from "../items.js";
import { perCallStoreError } from "../messages/errors.js";
import { chosenCheckWarning, testedStoreWarning } from "../messages/warnings.js";
import { bareOf, factOf, type FactKind, isKind } from "../region/producers.js";
import { untypedParameter } from "../slice-answers.js";
import { flowNodeAt, type SliceIndex } from "./slice-index.js";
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
  /** The line (1-based) where the place's type is decided: the `let`'s, or the function's for its parameter. */
  readonly decidedLine: number;
  readonly value: { readonly formal: PlaceId } | { readonly kind: Kind };
  /** Where the store stands in a tested branch: the test, which a call runs only where its own fact passes. */
  readonly tested: Tested | null;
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
 * A type test that guards a branch: the tested name's binding, the test, and the own parameter whose fact in each call
 * is the name's value at the test (the name itself, or the one it was set from).
 */
interface Tested {
  readonly binding: PlaceId;
  readonly test: TypeTest;
  readonly source: PlaceId;
}

/**
 * `outcome` with the error of each call that the store's facts in it make wrong (`TSV041`, the store's own code), for
 * each certain store of the closed form above that the outcome has no error at already, and the chosen check of each
 * such store a chain of calls leaves unproved, where `chainCheck` admits it; `outcome` itself without either.
 */
export function perCallStores(
  a: Answers,
  ix: SliceIndex,
  view: IdentityView,
  outcome: TypeAnalysisOutcome,
  kindOf: () => (expression: Expression) => FactKind | null,
): TypeAnalysisOutcome {
  const program = a.program();
  if (program.functions.length === 0) return outcome;
  const work = a.work;
  work.charge(STEPS);
  const arrivals = arrivalsOf(program);
  // (each function's top-level statements its calls certainly run, in order, with the body's top-level `let`s before
  // each, by name: the last is the one a store writes, V30 §12; and the statements before it)
  const walk = (
    visit: (
      fn: FunctionId,
      fnLine: number,
      statement: Statement,
      lets: ReadonlyMap<string, LetStatement>,
      before: readonly Statement[],
    ) => void,
  ): void => {
    for (const signature of each(work, STEPS, program.functions)) {
      const declaration = program.functionRegion(signature.id)?.declaration;
      if (declaration === undefined) continue;
      const fnLine = declaration.span.start.line + 1;
      const lets = new Map<string, LetStatement>();
      const before: Statement[] = [];
      for (const statement of each(work, STEPS, declaration.body.statements)) {
        if (!arrivals.certainIn(signature.id, statement)) break;
        if (statement.kind === "letStatement") lets.set(statement.name.name, statement);
        else visit(signature.id, fnLine, statement, lets, before);
        before.push(statement);
      }
    }
  };
  const stores: Judged[] = [];
  walk((fn, fnLine, statement, lets) => {
    if (statement.kind !== "assignmentStatement") return;
    const judged = judgedStore(a, ix, arrivals, fn, lets, statement, fnLine, null);
    if (judged !== null) stores.push(judged);
  });
  const nameOf = (id: PlaceId): string => {
    const kind = program.place(id).kind;
    return kind.kind === "parameter" ? kind.name : "";
  };
  const core = outcome.checked.coreChecks ?? NO_CORE_CHECKS;
  const checks: Checks = {
    chosen: new Map(core.chosenChecks ?? []),
    cells: core.cellChecks ?? new Map(),
  };
  const said = new Set<string>();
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
  const settled = (diagnostics: Diagnostic[][], checked: Checks | null): TypeAnalysisOutcome => ({
    ...outcome,
    checked: {
      ...outcome.checked,
      diagnostics,
      ...(checked !== null ? { coreChecks: { ...core, chosenChecks: checked.chosen } } : {}),
    },
  });
  /**
   * Judges each of `judged` by `reaching` into `diagnostics` and `checks`: `added`, whether it added an error or a
   * check, and `checked`, whether it added a check.
   */
  const judgeAll = (
    judged: readonly Judged[],
    reaching: (fn: FunctionId, needed: readonly PlaceId[]) => Reaching<KnownFact>,
    diagnostics: Diagnostic[][],
    checks: Checks,
  ): { readonly added: boolean; readonly checked: boolean } => {
    const { covered } = prepare();
    let added = false;
    let checked = false;
    for (const store of each(work, STEPS, judged)) {
      const storeFile = ix.fileOf(store.statement);
      const value = view.sourceOf(store.statement.value);
      if (covered(storeFile, value.span)) continue;
      const reached = reaching(store.fn, neededOf(store));
      let followed = true;
      for (const reason of each(work, STEPS, reached.incomplete))
        switch (reason) {
          case "block":
          case "cycle":
          case "reach":
          case "relayed":
          case "fact":
          case "binding":
          case "many":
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
        const whole = kindIn(facts.get(store.deciding)!);
        const place = below(work, whole, store.depth);
        const stored =
          "formal" in store.value ? kindIn(facts.get(store.value.formal)!) : store.value.kind;
        // (V30 §12: a place that starts as `null` takes its first non-null value's type, a stored `null` makes it
        // optional, and an untyped place widens to a `number`; a part of a value that is no list is another rule's)
        if (place === null || fitsKind(work, stored, place)) continue;
        for (const call of each(work, STEPS, arrived.calls())) {
          const key = `${call.call.site.file}:${call.call.site.start}:${store.statement.span.start.offset}`;
          if (said.has(key)) continue;
          said.add(key);
          const expression = program.syntaxAt(call.call.site);
          if (expression === null) continue;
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
        }
      }
      if (
        !followed &&
        store.tested === null &&
        chainCheck(a, view, arrivals, store, storeFile, diagnostics[storeFile]!, checks)
      ) {
        added = true;
        checked = true;
      }
    }
    return { added, checked };
  };
  // (the stores outside a tested branch, with the work and the answer they had before #7414)
  const diagnostics = outcome.checked.diagnostics.map((list) => [...list]);
  let first = outcome;
  let checked = false;
  if (stores.length > 0) {
    const { sourceKind } = prepare();
    const reaching = arrivals.reacher<Kind>((value) => {
      const expression = argument(value);
      return expression === undefined ? null : withLists(work, expression, sourceKind);
    });
    const judged = judgeAll(stores, reaching, diagnostics, checks);
    checked = judged.checked;
    if (judged.added) first = settled(diagnostics, checked ? checks : null);
  }
  // (#7414: the stores of a tested branch, on what the allowance leaves once the others are judged; where that does not
  // suffice, the others' outcome stands whole, design report 133964 point 4)
  const guarded: Judged[] = [];
  let second = first;
  let secondDiagnostics = diagnostics;
  let secondChecks = checks;
  let secondChecked = checked;
  try {
    walk((fn, fnLine, statement, lets, before) => {
      if (statement.kind !== "ifStatement") return;
      const tested = testedBy(a, ix, arrivals, fn, statement, lets, before);
      if (tested === null) return;
      // (the stores of its own branch, in order while each runs once the one before it has)
      for (const inner of each(work, STEPS, statement.thenBlock.statements)) {
        if (inner.kind === "assignmentStatement") {
          const judged = judgedStore(a, ix, arrivals, fn, lets, inner, fnLine, tested);
          if (judged !== null) guarded.push(judged);
        }
        if (!arrivals.straight(inner)) break;
      }
    });
    if (guarded.length === 0) return first;
    const { sourceKind } = prepare();
    const reaching = arrivals.reacher<KnownFact>((value) => {
      const expression = argument(value);
      return expression === undefined ? null : scalarOf(a, expression, sourceKind);
    });
    // (copies, so that a cap leaves the others' outcome as it was)
    const all = diagnostics.map((list) => [...list]);
    const more: Checks = { chosen: new Map(checks.chosen), cells: checks.cells };
    const judged = judgeAll(guarded, reaching, all, more);
    if (judged.added) {
      secondChecked = checked || judged.checked;
      second = settled(all, secondChecked ? more : null);
      secondDiagnostics = all;
      secondChecks = more;
    }
  } catch (error) {
    if (!(error instanceof CapReached)) throw error;
    return first;
  }
  // (#7414: the check of a tested store a call feeds from outside data alone, on what the allowance leaves once every
  // store is judged; where that does not suffice, those judgements stand whole)
  try {
    const { sourceKind, covered } = prepare();
    const reaching = arrivals.reacher<Fact>((value) => {
      const expression = argument(value);
      if (expression === undefined) return null;
      return (
        scalarOf(a, expression, sourceKind) ?? (outsideValue(a, ix, expression) ? "outside" : null)
      );
    });
    const all = secondDiagnostics.map((list) => [...list]);
    const more: Checks = { chosen: new Map(secondChecks.chosen), cells: secondChecks.cells };
    let added = false;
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
      if (fed && chainCheck(a, view, arrivals, store, storeFile, all[storeFile]!, more))
        added = true;
    }
    return added ? settled(all, more) : second;
  } catch (error) {
    if (!(error instanceof CapReached)) throw error;
    return second;
  }
}

/** The chosen checks a chain's stores add to the outcome's, by store, and the cells' checks it has, by value. */
interface Checks {
  readonly chosen: Map<AssignmentStatement, ChosenCheck>;
  readonly cells: ReadonlyMap<Expression, unknown>;
}

/**
 * #7352: a chain not followed leaves `store` unproved in some call. Where it is a name stored into a name, its place
 * holds scalar families, its value may hold a kind one of them does not take (in a tested branch, its test lets one
 * through, #7414), and it has no check of its own at its value, its old value chooses the check before it runs (r4-540's
 * lowering), with one warning in `diagnostics` (its file's); whether it added them.
 */
function chainCheck(
  a: Answers,
  view: IdentityView,
  arrivals: Arrivals,
  store: Judged,
  file: number,
  diagnostics: Diagnostic[],
  checks: Checks,
): boolean {
  const { work } = a;
  work.charge(STEPS);
  if (store.named === null) return false;
  // (the parameter that decides the place stored back into it: it fits in every call, V30 §12)
  if ("formal" in store.value && store.value.formal === store.deciding) return false;
  // (#7414: in a tested branch, only a store of the tested value, which the test bounds)
  if (
    store.tested !== null &&
    !("formal" in store.value && store.value.formal === store.tested.source)
  )
    return false;
  const program = a.program();
  const source = view.sourceOf(store.statement);
  const value = view.sourceOf(store.statement.value);
  if (checks.chosen.has(source) || checks.cells.has(value)) return false;
  const families = familiesOf(a, store.named.place);
  const values =
    store.tested === null ? familiesOf(a, store.named.value) : passing(work, store.tested.test);
  if (
    families === null ||
    families.length === 0 ||
    values === null ||
    !some(work, STEPS, values, (kind) =>
      some(work, STEPS, families, (family) => !fitsKind(work, kind, family)),
    )
  )
    return false;
  // (each call once by its file and line: the store's file first, then the others by number, each in line order)
  const sites = new Map<string, { readonly file: number; readonly line: number }>();
  for (const call of each(work, STEPS, arrivals.callsOf(store.fn))) {
    const at = program.syntaxAt(call.site.call.site);
    if (at === null) continue;
    const site = { file: call.site.call.site.file, line: view.sourceOf(at).span.start.line + 1 };
    sites.set(`${site.file}:${site.line}`, site);
  }
  const kind = program.place(store.named.place).kind;
  const name = kind.kind === "binding" || kind.kind === "parameter" ? kind.name : store.place;
  checks.chosen.set(source, { kinds: families, place: `'${name}'` });
  const rank = (at: number): number => (at === file ? -1 : at);
  const calls = sorted(
    work,
    STEPS,
    [...sites.values()],
    (x, y) => rank(x.file) - rank(y.file) || x.line - y.line,
  ).map(({ file: at, line }) => ({
    line,
    path: at === file ? null : view.request.files[at]!.path,
  }));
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
          ),
      value.span,
    ),
  );
  return true;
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

/** What a request for `store` asks: its deciding parameter, its value's, and in a tested branch the tested one's. */
function neededOf(store: Judged): PlaceId[] {
  const needed = [store.deciding];
  if ("formal" in store.value && store.value.formal !== store.deciding)
    needed.push(store.value.formal);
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
 * The type test a top-level `if` holds as its whole condition (#7414, design report 133964 point 1): `name is T` of one
 * scalar type, not negated, whose name is the function's own untyped parameter no store goes into, a top-level untyped
 * `let name = p` no store goes into, or its own untyped parameter stored into once, by an earlier top-level whole
 * `name = p` (`before`); `p` such a parameter no store goes into. `null` for any other `if`.
 */
function testedBy(
  a: Answers,
  ix: SliceIndex,
  arrivals: Arrivals,
  fn: FunctionId,
  statement: IfStatement,
  lets: ReadonlyMap<string, LetStatement>,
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
    source === null || arrivals.writersOf(source).length > 0
      ? null
      : { binding, test: typeTest(work, type, typeKey(type)), source };
  const own = ownParameter(a, ix, fn, read) === binding;
  const writers = arrivals.writersOf(binding);
  if (writers.length === 0) {
    if (own) return tested(binding);
    const kind = a.program().place(binding).kind;
    if (kind.kind !== "binding" || kind.declared !== "let" || kind.written !== null) return null;
    const decided = lets.get(kind.name);
    return decided === undefined
      ? null
      : tested(ownParameter(a, ix, fn, bareOf(work, decided.initializer)));
  }
  if (writers.length > 1 || !own) return null;
  // (its one store: a whole `name = p` at the top level before the test, the name itself its target)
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

/** The store's place and value where both are of the closed form, else `null`. */
function judgedStore(
  a: Answers,
  ix: SliceIndex,
  arrivals: Arrivals,
  fn: FunctionId,
  lets: ReadonlyMap<string, LetStatement>,
  statement: AssignmentStatement,
  fnLine: number,
  tested: Tested | null,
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
  const target = statement.target;
  if (target.kind === "identifier") {
    const at = flowNodeAt(a, ix, statement);
    const stored = at === undefined ? null : a.storedPlace(at);
    if (stored === null || stored.path.length > 0) return null;
    const kind = program.place(stored.id).kind;
    if (kind.kind === "binding" && kind.declared === "let" && kind.written === null) {
      // (its declaration before the store, at the body's top level: the start value decides its type, V30 §12)
      const decided = lets.get(kind.name);
      const deciding = decided === undefined ? null : own(decided.initializer);
      if (decided === undefined || deciding === null || arrivals.writersOf(deciding).length > 0)
        return null;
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
  // (a name stored into a name as written: the lowering's chosen check reads both, #7352)
  const named = (valueBinding: PlaceId | null): Judged["named"] =>
    place.named === null || valueBinding === null || statement.value.kind !== "identifier"
      ? null
      : { place: place.named, value: valueBinding, name: statement.value.name };
  const judged = (value: Judged["value"], valueBinding: PlaceId | null): Judged => ({
    fn,
    statement,
    place: place.name,
    deciding: place.deciding,
    depth: place.depth,
    decidedLine: place.line,
    value,
    named: named(valueBinding),
    tested,
  });
  const value = bareOf(work, statement.value);
  if (value.kind === "identifier") {
    // (#7414: a read of the tested name is its source parameter's value in each call that runs the branch)
    if (tested !== null && bindingOf(a, ix, value) === tested.binding)
      return judged({ formal: tested.source }, tested.binding);
    const formal = own(value);
    if (formal === null || arrivals.writersOf(formal).length > 0) return null;
    return judged({ formal }, formal);
  }
  // (a literal's own type, V30 §3, a list literal's by its elements: the fact an actual proves)
  const literal = literalKind(work, value);
  return literal === null ? null : judged({ kind: literal }, null);
}
