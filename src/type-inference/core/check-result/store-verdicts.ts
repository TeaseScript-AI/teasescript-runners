import type {
  AssignmentStatement,
  Expression,
  ForStatement,
  FunctionParameter,
  LetStatement,
  Statement,
} from "../../../ast.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../../../diagnostics.js";
import type { PartCheckPlan, TypeCheckPlan, TypePlan } from "../../../plan/model.js";
import { typePlan } from "../../../type-plans.js";
import type { SourceSpan } from "../../../source.js";
import { VALUE_KIND_NAMES, VALUE_KINDS } from "../../../values/value-kinds.js";
import { bareReturnMessage, endMessage } from "../../../store-fixes.js";
import { typeFromAnnotation } from "../../../static-types/annotations.js";
import {
  type ChosenCheck,
  type FirstCheck,
  NO_CORE_CHECKS,
  type RuntimeCheckSite,
  type TypeCheckResult,
} from "../../backend.js";
import type { Answers } from "../answers.js";
import type { HandleStores } from "../consumers.js";
import { termAt, writtenOf } from "../contract.js";
import { type Judged, judgeStores, type Need } from "../moments/verdict.js";
import type { DefinitionIndex } from "../definitions.js";
import type { FunctionId } from "../../graph.js";
import type { CoreProgram } from "../program.js";
import { propertyName, propertyStep } from "../projection-steps.js";
import { transferOf } from "../result.js";
import { type SliceIndex, declarations, OutsideContract, unwrap } from "./slice-index.js";
import { Contracts, obligationStore, writtenTermType } from "./store-contracts.js";
import { PARKED_SENTENCE } from "./parked-faults.js";

/*
 * TRIAL (`pj-switch`). Where the verdict on the stores (`moments/verdict.ts`) becomes errors, warnings and checks. An owed
 * store has its check at the store where the plan has one, else at the expression that gives the value (`cellChecks`: the
 * lowering lays it at any expression). One that can have none is refused by name.
 */

export interface StoreVerdicts {
  readonly diagnostics: readonly (readonly Diagnostic[])[];
  readonly errs: boolean;
  readonly checks: ReadonlyMap<RuntimeCheckSite, TypeCheckPlan>;
  readonly cellChecks: ReadonlyMap<Expression, TypeCheckPlan>;
  readonly chosenChecks: ReadonlyMap<AssignmentStatement, ChosenCheck>;
  readonly firstChecks: ReadonlyMap<AssignmentStatement, FirstCheck>;
  readonly partChecks: ReadonlyMap<LetStatement | AssignmentStatement, readonly PartCheckPlan[]>;
  /** The type by which a load or a parse is read, where the walk knows more of it than the older reader. */
  readonly reads: ReadonlyMap<Expression, TypePlan>;
  readonly refused: readonly Refused[];
}

interface Refused {
  readonly file: number;
  readonly span: SourceSpan;
  readonly what: string;
}

const noCheck = (index: SliceIndex, one: Judged, at: Expression | Statement): Refused => ({
  file: index.fileOf(at),
  span: at.kind === "assignmentStatement" ? at.value.span : at.span,
  what: `a check of a value whose place the plan cannot hold it to (${one.how}: ${one.lacks ?? "no site"})`,
});

/** A verdict on what the source has no expression for, at the statement in which it stands. */
function noNode(index: SliceIndex, { how, site }: Judged): Refused {
  const holds = ({ span }: Statement): boolean =>
    span.start.offset <= site.start && span.end.offset >= site.end;
  const around = index.statements.filter((each) => index.fileOf(each) === site.file && holds(each));
  const at = around.at(-1) ?? index.statements.find((each) => index.fileOf(each) === site.file)!;
  return {
    file: site.file,
    span: at.span,
    what: `a check of a value with no expression of its own (${how})`,
  };
}

/** The loop whose variable a verdict is on, and whether that is the value beside a key. */
function loopOf(answers: Answers, index: SliceIndex, { place }: Judged): Loop | undefined {
  const site = place === null ? null : answers.program().place(place).site;
  const loop = site === null ? undefined : index.loopAt(site);
  return loop === undefined
    ? undefined
    : { iterable: loop.iterable, entries: loop.valueVariable?.span.start.offset === site!.start };
}

interface Loop {
  readonly iterable: ForStatement["iterable"];
  readonly entries: boolean;
}

/** The verdict on the stores of a pass, whose stores into handles' own properties are `handles`. */
export function judgedStores(
  program: CoreProgram,
  definitions: DefinitionIndex,
  { handleKinds, handleStores }: HandleStores,
  mustAgree: (fn: FunctionId) => boolean,
): readonly Judged[] {
  return judgeStores(
    program,
    definitions,
    (place, path) => {
      const term = writtenOf(program.place(place).kind);
      const at = term === null ? null : termAt(term, path);
      return at === null ? null : typePlan(writtenTermType(at));
    },
    (node) => {
      if (!handleKinds.has(node)) return null;
      const takes = handleStores.get(node)?.takes;
      return takes === undefined || !Object.hasOwn(VALUE_KINDS, takes)
        ? "own"
        : (takes as keyof typeof VALUE_KINDS);
    },
    (term) => typePlan(writtenTermType(term)),
    mustAgree,
  );
}

const KNOWN = new WeakMap<object, StoreVerdicts>();

/** The verdict on every store of the program `answers` read, once. */
export function storeVerdicts(answers: Answers, index: SliceIndex): StoreVerdicts {
  let made = KNOWN.get(answers.graph);
  if (made === undefined) KNOWN.set(answers.graph, (made = verdicts(answers, index)));
  return made;
}

function verdicts(answers: Answers, index: SliceIndex): StoreVerdicts {
  const program = answers.program();
  const contracts = new Contracts(answers, index, declarations(answers, index));
  const judged = answers.judged();
  const checks = new Map<RuntimeCheckSite, TypeCheckPlan>();
  const cellChecks = new Map<Expression, TypeCheckPlan>();
  const chosenChecks = new Map<AssignmentStatement, ChosenCheck>();
  const firstChecks = new Map<AssignmentStatement, FirstCheck>();
  const partChecks = new Map<LetStatement | AssignmentStatement, readonly PartCheckPlan[]>();
  const reads = new Map<Expression, TypePlan>();
  const refused: Refused[] = [];
  const told = new Map<string, { readonly file: number; readonly diagnostic: Diagnostic }>();
  let errs = false;
  // (each verdict ends here told, refused, or as one the run itself checks: `ended`)
  let ended = 0;
  // (what each verdict that laid a check goes by, to hold the finished plan to it: `isCovered`)
  const laidFor: { readonly one: Judged; readonly at: Finder; readonly pieces: () => readonly Piece[] }[] = [];
  for (const one of [...judged].sort((a, b) => Number(a.isProved) - Number(b.isProved))) {
    const { site } = one;
    note(one, "judged");
    if (one.how === "no-value") {
      ended += 1;
      if (one.runs) errs = true;
      told.set(`${site.file}:${site.start}:${site.end}`, {
        file: site.file,
        diagnostic: tellNoValue(index, one),
      });
      continue;
    }
    // (a loop's variable has no value of its own in the source: what the loop goes through is checked)
    const loop = one.how === "loop variable" ? loopOf(answers, index, one) : undefined;
    const expression = loop?.iterable ?? index.findExpressionAt(site);
    const at = expression ?? index.findStatementAt(site);
    if (one.how === "read") {
      ended += 1;
      if (expression === undefined) continue;
      const read = unwrap(expression);
      const type = readBy(contracts, read);
      if (!covers(type, one.check)) reads.set(read, met(type, one.check)!);
      continue;
    }
    if (one.isProved) {
      ended += 1;
      const store = expression === undefined ? at : obligationStore(index, expression);
      const value = expression === undefined ? undefined : unwrap(expression);
      const isFree = ![checks, partChecks, chosenChecks, firstChecks].some((laid) =>
        (laid as ReadonlyMap<unknown, unknown>).has(store),
      );
      if (at === undefined || !isFree || (value !== undefined && cellChecks.has(value))) continue;
      const type = one.parts.reduce<TypePlan | null>(
        (own, { path, type: part }) => withPart(own, path, part),
        one.check,
      );
      const check = { type: type!, place: placeText(answers, one) };
      lay(index, one, loop, expression, at as Expression, check, checks, cellChecks);
      continue;
    }
    if (at === undefined) {
      ended += 1;
      note(one, "no node");
      if (one.word === "wrong" && one.runs) errs = true;
      if (one.runs) refused.push(noNode(index, one));
      continue;
    }
    const typed = expression === undefined ? undefined : unwrap(expression);
    const key = `${site.file}:${site.start}:${site.end}`;
    if (one.word === "wrong") {
      ended += 1;
      const parked = !one.runs;
      if (!parked) errs = true;
      if (told.get(key)?.diagnostic.severity !== DiagnosticSeverity.Error)
        told.set(key, {
          file: site.file,
          diagnostic: tell(answers, one, at.span, parked, callsText(answers, index, one)),
        });
      continue;
    }
    if (!one.runs) {
      ended += 1;
      continue;
    }
    // (a speaker's field and a handle's own property are checked by the run itself, where they are set)
    const byItself =
      one.how === "speaker field" ||
      (one.check === null && one.lacks === null && one.parts.length === 0);
    const place = placeText(answers, one);
    const read = typed === undefined ? null : (reads.get(typed) ?? readBy(contracts, typed));
    if (byItself && read !== null) {
      ended += 1;
      continue;
    }
    // (whatever the value was held to, in one type)
    const whole = one.parts.reduce<TypePlan | null>(
      (type, { path, type: part }) => withPart(type, path, part),
      one.check,
    );
    let laid = byItself;
    if (!byItself && one.lacks === null) {
      const store = expression === undefined ? at : obligationStore(index, expression);
      if (
        one.parts.length > 0 &&
        !BESIDE_A_STORE.has(one.how) &&
        (store?.kind === "letStatement" ||
          (store?.kind === "assignmentStatement" && store.operator === "="))
      ) {
        // (only these have checks of a part, which name it where they stop)
        if (one.check !== null) checks.set(store, { type: one.check, place });
        partChecks.set(
          store,
          one.parts.map(({ path, type }) => ({
            path: path.map((step) =>
              step === "element" ? { element: true } : { property: propertyName(step) },
            ),
            type,
            place: placeText(answers, { ...one, path: [...one.at, ...path] }),
          })),
        );
        laid = true;
      } else if (whole !== null) {
        const on = at as Expression | AssignmentStatement;
        laid = lay(index, one, loop, expression, on, { type: whole, place }, checks, cellChecks);
      }
      if (!laid) note(one, "no site");
    } else if (!byItself && one.chosen !== null) {
      const store = expression === undefined ? undefined : obligationStore(index, expression);
      // (the lowering reads both names again, so only a name stored into a name)
      if (
        one.first === null &&
        store?.kind === "assignmentStatement" &&
        store.operator === "=" &&
        store.target.kind === "identifier" &&
        unwrap(store.value).kind === "identifier"
      ) {
        const kinds = one.chosen as ChosenCheck["kinds"];
        chosenChecks.set(store, { kinds, place });
        laid = true;
      } else if (one.how === "literal cell") {
        laid = layLiteral(index, one, expression, place, cellChecks);
        if (!laid) note(one, "chosen, but no literal of one kind");
      } else if (one.first !== null) {
        const { declaration } = program.functionRegion(one.first.fn) ?? {};
        const stores = layFirst(index, one, declaration, place, firstChecks);
        laid = stores !== null;
        if (stores === null) note(one, "first, but no whole stores");
        else if (typed !== undefined && index.storeOf(typed)?.kind === "letStatement") {
          ended += 1;
          // (what it starts with is the first value, so a later store is what stops)
          for (const { value } of stores) {
            const { file, start, end } = index.site(value);
            const own = `${file}:${start}:${end}`;
            if (!told.has(own))
              told.set(own, { file, diagnostic: tell(answers, one, value.span, false) });
          }
          continue;
        }
      } else note(one, "chosen, but no name into a name");
    } else if (!byItself) note(one, one.lacks ?? "no check");
    ended += 1;
    if (!laid) {
      refused.push(noCheck(index, one, at));
      continue;
    }
    // (a load is read by the type of what stands in for it: a check that asks no more of it than that needs no word, and
    // of what stands in for it `#fallbacks` speaks)
    if (!byItself && one.lacks === null)
      laidFor.push({
        one,
        at: at as Finder,
        pieces: () => piecesAt(index, one, loop, expression, at as Finder, { checks, partChecks, cellChecks }),
      });
    if (read !== null && one.lacks === null && covers(read, whole)) continue;
    if (!told.has(key))
      told.set(key, { file: site.file, diagnostic: tell(answers, one, at.span, false) });
  }
  if (ended !== judged.length)
    throw new Error(`${judged.length - ended} verdicts on a store were neither told nor refused.`);
  // (a check that asks less than the place requires, whatever part of the compiler lost it, is no check)
  for (const { one, at, pieces } of laidFor)
    if (!isCovered(one.needs, pieces())) {
      note(one, "the plan asks less");
      refused.push(noCheck(index, one, at));
    }
  const diagnostics: Diagnostic[][] = program.files.map(() => []);
  for (const { file, diagnostic } of told.values()) diagnostics[file]!.push(diagnostic);
  return {
    diagnostics,
    errs,
    checks,
    cellChecks,
    chosenChecks,
    firstChecks,
    partChecks,
    reads,
    refused,
  };
}

type Finder = Expression | AssignmentStatement;
/** A check that the finished plan has at a store: of what stands at a path of the value. */
interface Piece {
  readonly path: readonly string[];
  readonly type: TypePlan;
  /** The step from what is checked to the value itself, for a check of the collection that it comes out of. */
  readonly from: readonly string[];
}

/** The checks that the finished plan runs on a value before its place takes it. */
function piecesAt(
  index: SliceIndex,
  one: Judged,
  loop: Loop | undefined,
  expression: Expression | undefined,
  at: Finder,
  { checks, partChecks, cellChecks }: Pick<StoreVerdicts, "checks" | "partChecks" | "cellChecks">,
): readonly Piece[] {
  const own = expression === undefined ? undefined : cellChecks.get(unwrap(expression));
  if (one.how === "join" || one.how === "loop variable") {
    if (own === undefined) return [];
    // (a loop with one variable has a dict's keys and a range's numbers, which are of one kind)
    const isElement = ({ kind }: TypePlan): boolean => loop?.entries === true || (kind !== "dict" && kind !== "range");
    const type: TypePlan = { kind: "union", members: membersOf(own.type).filter(isElement) };
    return [{ path: [], type, from: ["element"] }];
  }
  const pieces: Piece[] = own === undefined ? [] : [{ path: [], type: own.type, from: [] }];
  const store = expression === undefined ? at : obligationStore(index, expression);
  if (store === undefined || BESIDE_A_STORE.has(one.how)) return pieces;
  const whole = checks.get(store as RuntimeCheckSite);
  if (whole !== undefined) pieces.push({ path: [], type: whole.type, from: [] });
  for (const { path, type } of partChecks.get(store as LetStatement) ?? [])
    pieces.push({
      path: path.map((step) => ("property" in step ? propertyStep(step.property) : "element")),
      type,
      from: [],
    });
  return pieces;
}

/** Whether checks let nothing through that a place does not take, at each path that it requires something of. */
function isCovered(needs: readonly Need[], pieces: readonly Piece[]): boolean {
  return needs.every(({ path, kinds }) =>
    pieces.some((piece) => {
      if (!piece.path.every((step, at) => step === path[at])) return false;
      const through = letsThrough(piece.type, [...piece.from, ...path.slice(piece.path.length)]);
      return (
        through !== null &&
        [...through].every(
          (kind) =>
            (kinds as readonly string[]).includes(kind) || (kind === "integer" && kinds.includes("number")),
        )
      );
    }),
  );
}

/** The kinds that a check lets through at a path of a value; `null` where it asks nothing of what stands there. */
// DEPTH: the steps of one path, and the members of a union at each
function letsThrough(type: TypePlan | null, path: readonly string[]): ReadonlySet<string> | null {
  if (type === null) return null;
  const all = new Set<string>();
  const [step, ...rest] = path;
  for (const own of membersOf(type)) {
    if (step === undefined) {
      all.add(own.kind);
      continue;
    }
    let below: ReadonlySet<string> | null = new Set();
    if ("element" in own && step === "element") below = letsThrough(own.element, rest);
    else if (own.kind === "object" && step !== "element")
      below = letsThrough(own.properties.find(({ name }) => name === propertyName(step))?.type ?? null, rest);
    if (below === null) return null;
    for (const kind of below) all.add(kind);
  }
  return all;
}

/** For a count of what cannot be checked. */
const note = (one: Judged, why: string): void =>
  (globalThis as { uncheckedStore?: (one: Judged, why: string) => void }).uncheckedStore?.(one, why);

/** Lays the check of a variable whose first value decides at each of its stores; `null` where the plan has no place for one. */
function layFirst(
  index: SliceIndex,
  { chosen, first }: Judged,
  fn: { readonly parameters: readonly FunctionParameter[] } | undefined,
  place: string,
  firstChecks: Map<AssignmentStatement, FirstCheck>,
): readonly AssignmentStatement[] | null {
  let declaration: FirstCheck["declaration"] | undefined;
  const stores: AssignmentStatement[] = [];
  for (const site of first?.stores ?? []) {
    const expression = index.findExpressionAt(site);
    const store = expression === undefined ? undefined : index.storeOf(expression);
    if (store?.kind === "letStatement" && declaration === undefined) declaration = store;
    else if (
      store?.kind === "assignmentStatement" &&
      store.operator === "=" &&
      store.target.kind === "identifier"
    )
      stores.push(store);
    else return null;
  }
  const [store] = stores;
  if (store?.target.kind !== "identifier") return null;
  const { name } = store.target;
  // (a parameter starts with what the call brings)
  declaration ??= fn?.parameters.find((p) => p.name.name === name);
  if (declaration === undefined) return null;
  const kinds = chosen as ChosenCheck["kinds"];
  for (const each of stores) firstChecks.set(each, { kinds, place, declaration });
  return stores;
}

/**
 * Lays the check of a literal whose cells are of one kind, though which one differs from call to call, at the literal
 * itself: a collection of the one or a collection of the other.
 */
function layLiteral(
  index: SliceIndex,
  { chosen }: Judged,
  expression: Expression | undefined,
  place: string,
  cellChecks: Map<Expression, TypeCheckPlan>,
): boolean {
  let literal = expression === undefined ? undefined : index.parentOf(expression);
  while (literal?.kind === "parenthesizedExpression") literal = index.parentOf(literal);
  const kind = { listLiteral: "list", setLiteral: "set", dictLiteral: "dict" } as const;
  if (literal === undefined || !Object.hasOwn(kind, literal.kind) || chosen === null) return false;
  const of = kind[literal.kind as keyof typeof kind];
  const empty = chosen.includes("null");
  const members = (chosen as ChosenCheck["kinds"])
    .filter((each) => (each as string) !== "null")
    .map((each): TypePlan => ({
      kind: of,
      element: empty
        ? { kind: "union", members: [{ kind: each }, { kind: "null" }] }
        : { kind: each },
    }));
  const type: TypePlan = members.length === 1 ? members[0]! : { kind: "union", members };
  const there = cellChecks.get(literal);
  if (there !== undefined) return JSON.stringify(there.type) === JSON.stringify(type);
  cellChecks.set(literal, { type, place });
  return true;
}

/** The type by which the plan reads a load or a `fromJson`; `null` for one it reads by none, and for any other value. */
function readBy(contracts: Contracts, value: Expression): TypePlan | null {
  if (
    value.kind !== "loadExpression" &&
    (value.kind !== "callExpression" ||
      value.callee.kind !== "identifier" ||
      value.callee.name !== "fromJson")
  )
    return null;
  try {
    return contracts.expected(value);
  } catch (error) {
    if (!(error instanceof OutsideContract)) throw error;
    return null;
  }
}

const membersOf = (type: TypePlan): readonly TypePlan[] =>
  type.kind === "union" ? type.members.flatMap(membersOf) : [type];

/** Whether each value that `type` lets through fits `wanted` too. */
// DEPTH: the steps of a plan's type
function covers(type: TypePlan | null, wanted: TypePlan | null): boolean {
  if (wanted === null) return true;
  if (type === null) return false;
  const theirs = membersOf(wanted);
  return membersOf(type).every((own) =>
    theirs.some((other) => {
      if (own.kind !== other.kind) return own.kind === "integer" && other.kind === "number";
      if ("element" in own && "element" in other) return covers(own.element, other.element);
      if (own.kind !== "object" || other.kind !== "object") return true;
      return other.properties.every(({ name, type: want }) =>
        covers(own.properties.find((each) => each.name === name)?.type ?? null, want),
      );
    }),
  );
}

/** What two types both hold a value to: where they name one kind, the parts of each. */
// DEPTH: the steps of a plan's type
function met(a: TypePlan | null, b: TypePlan | null): TypePlan | null {
  if (a === null || b === null) return a ?? b;
  if ("element" in a && "element" in b && a.kind === b.kind)
    return { kind: a.kind, element: met(a.element, b.element) };
  if (a.kind !== "object" || b.kind !== "object") return b;
  const own = a.properties.map((each) => ({
    ...each,
    type: met(each.type, b.properties.find(({ name }) => name === each.name)?.type ?? null)!,
  }));
  const more = b.properties.filter(({ name }) => own.every((each) => each.name !== name));
  return { ...a, properties: [...own, ...more] };
}

/** The verdicts on an expression inside the value of a store, or on what a loop goes through: that store takes another value. */
const BESIDE_A_STORE: ReadonlySet<string> = new Set(["literal cell", "join", "fallback", "loop variable"]);

/** Every kind of value, whatever its parts. */
const ANY_KIND: TypePlan = {
  kind: "union",
  members: VALUE_KIND_NAMES.map((kind): TypePlan =>
    kind === "object"
      ? { kind, properties: [] }
      : kind === "list" || kind === "set" || kind === "dict"
        ? { kind, element: null }
        : { kind },
  ),
};

/** A type that holds a value to `type`, and what it has at `path` to `part`. */
// DEPTH: the steps of one path, and the members of a union at each
function withPart(type: TypePlan | null, path: readonly string[], part: TypePlan): TypePlan {
  const [step, ...rest] = path;
  if (step === undefined) return part;
  const own = type ?? ANY_KIND;
  if (own.kind === "union")
    return { ...own, members: own.members.map((each) => withPart(each, path, part)) };
  if ("element" in own)
    return step === "element" ? { ...own, element: withPart(own.element, rest, part) } : own;
  if (own.kind !== "object" || step === "element") return own;
  const name = propertyName(step);
  const there = own.properties.find((each) => each.name === name);
  const made = { name, type: withPart(there?.type ?? null, rest, part) };
  return {
    ...own,
    properties:
      there === undefined
        ? [...own.properties, made]
        : own.properties.map((each) => (each === there ? { ...each, ...made } : each)),
  };
}

/** Lays a check where the plan has a place for it; whether it has. */
function lay(
  index: SliceIndex,
  one: Judged,
  loop: Loop | undefined,
  expression: Expression | undefined,
  at: Expression | AssignmentStatement,
  check: TypeCheckPlan,
  checks: Map<RuntimeCheckSite, TypeCheckPlan>,
  cellChecks: Map<Expression, TypeCheckPlan>,
): boolean {
  const listed = (type: TypePlan): readonly TypePlan[] => [
    { kind: "list", element: type },
    { kind: "set", element: type },
  ];
  if (one.how === "join" || one.how === "loop variable") {
    if (expression === undefined) return false;
    const value = unwrap(expression);
    // (a dict gives a loop with one variable its keys, and a range gives it whole numbers)
    const kinds = loop === undefined ? [] : kindsOf(check.type);
    const more: TypePlan[] = [];
    if (kinds.includes("string")) more.push({ kind: "dict", element: null });
    if (kinds.includes("integer") || kinds.includes("number")) more.push({ kind: "range" });
    const type: TypePlan =
      loop?.entries === true
        ? { kind: "dict", element: check.type }
        : { kind: "union", members: [...listed(check.type), ...more] };
    const there = cellChecks.get(value);
    if (there !== undefined && JSON.stringify(there.type) !== JSON.stringify(type)) return false;
    cellChecks.set(value, { ...check, type });
    return true;
  }
  if (one.how === "literal cell" || one.how === "fallback") {
    if (expression === undefined) return false;
    cellChecks.set(unwrap(expression), check);
    return true;
  }
  if (expression === undefined) {
    if (at.kind !== "assignmentStatement") return false;
    checks.set(at, check);
    return true;
  }
  const store = obligationStore(index, expression);
  if (store !== undefined) {
    checks.set(store, check);
    return true;
  }
  return false;
}

const words = (kinds: readonly string[]): string =>
  kinds
    .map((kind) =>
      Object.hasOwn(VALUE_KINDS, kind) ? VALUE_KINDS[kind as keyof typeof VALUE_KINDS].description : kind,
    )
    .join(" or ");

function kindsOf(type: TypePlan | null): string[] {
  if (type === null) return [];
  return type.kind === "union" ? type.members.flatMap(kindsOf) : [type.kind];
}

function placeText(answers: Answers, { place, path, how }: Judged): string {
  if (place === null) return `the ${how}`;
  const { kind } = answers.program().place(place);
  const name = "name" in kind && typeof kind.name === "string" ? kind.name : "the result";
  const steps = path.map((step) => (step === "element" ? "[…]" : `.${propertyName(step)}`));
  return `'${name}${steps.join("")}'`;
}

/** The calls that bring what a store is wrong for (V30 §11: an error names both places). */
// DEPTH: the steps of a path in a plan's type
function partOf(type: TypePlan | null, path: readonly string[]): TypePlan | null {
  const [step, ...rest] = path;
  if (type === null || step === undefined) return type;
  if (type.kind === "union") {
    const own = type.members.map((each) => partOf(each, path)).filter((each) => each !== null);
    return own.length === 1 ? own[0]! : null;
  }
  if (step === "element") return "element" in type ? partOf(type.element, rest) : null;
  if (type.kind !== "object" || !("properties" in type)) return null;
  return partOf(type.properties?.find(({ name }) => name === propertyName(step))?.type ?? null, rest);
}

function callsText(answers: Answers, index: SliceIndex, { calls, site }: Judged): string {
  const paths = answers.program().files;
  const lines = calls.map((call) => {
    const line = `line ${String(index.spanAt(call).start.line + 1)}`;
    return call.file === site.file ? line : `${line} of ${paths[call.file]!.path}`;
  });
  if (lines.length === 0) return "";
  const all = [...new Set(lines)];
  const last = all.pop()!;
  return all.length === 0
    ? ` The call on ${last} brings it.`
    : ` The calls on ${all.join(", ")} and ${last} bring it.`;
}

function tell(
  answers: Answers,
  one: Judged,
  span: SourceSpan,
  parked: boolean,
  calls = "",
): Diagnostic {
  const place = placeText(answers, one);
  const takes = words(kindsOf(partOf(one.check, one.path.slice(one.at.length))));
  const brings = one.misfits.length === 0 ? "a value of another type" : words(one.misfits);
  const holds = takes === "" ? `${place} takes another type` : `${place} takes ${takes}`;
  if (one.word === "wrong")
    return createDiagnostic(
      parked ? DiagnosticSeverity.Warning : DiagnosticSeverity.Error,
      "TSV041",
      `This brings ${brings}, but ${holds}.${calls}${parked ? ` ${PARKED_SENTENCE}` : ""}`,
      span,
    );
  return createDiagnostic(
    DiagnosticSeverity.Warning,
    "TSV041",
    `This may bring ${brings}, but ${holds}. It is checked when the script runs.`,
    span,
  );
}

/** An error at a way out of a function that gives no value, where its written result takes no `null`. */
function tellNoValue(index: SliceIndex, { site, runs }: Judged): Diagnostic {
  const transfer = transferOf(site)!;
  const { fn } = transfer;
  const declared = typeFromAnnotation(fn.returnTypeAnnotation!);
  const bare = transfer.kind === "bare";
  const text = (bare ? bareReturnMessage : endMessage)(fn.name.name, declared);
  return createDiagnostic(
    runs ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
    "TSV041",
    runs ? text : `${text} ${PARKED_SENTENCE}`,
    bare ? index.spanAt(site) : fn.name.span,
  );
}

/** The stores' errors, warnings and checks alone, as a result of their own. */
export function storesAlone(stores: StoreVerdicts): TypeCheckResult {
  return {
    diagnostics: stores.diagnostics,
    runtimeChecks: stores.checks,
    coreChecks: {
      ...NO_CORE_CHECKS,
      cellChecks: stores.cellChecks,
      chosenChecks: stores.chosenChecks,
      firstChecks: stores.firstChecks,
      partChecks: stores.partChecks,
    },
    formShapes: new Map(),
    ways: { paths: new Map(), operands: new Map(), cannotRun: new Set() },
    unreachable: new Set(),
    speakerFlow: { reads: new Map(), stores: new Map() },
    storageTypes: [],
    known: () => undefined,
  };
}

/** `checked` with what `stores` says of the stores (`storesAlone`). */
export function withStores(checked: TypeCheckResult, stores: TypeCheckResult): TypeCheckResult {
  const core = checked.coreChecks ?? NO_CORE_CHECKS;
  return {
    ...checked,
    diagnostics: checked.diagnostics.map((list, file) =>
      [...list, ...stores.diagnostics[file]!].sort(
        (a, b) => a.span.start.offset - b.span.start.offset || a.span.end.offset - b.span.end.offset,
      ),
    ),
    runtimeChecks: new Map([...checked.runtimeChecks, ...stores.runtimeChecks]),
    coreChecks: {
      ...core,
      chosenChecks: stores.coreChecks!.chosenChecks!,
      firstChecks: stores.coreChecks!.firstChecks!,
      partChecks: new Map([...core.partChecks, ...stores.coreChecks!.partChecks]),
      cellChecks: new Map([...(core.cellChecks ?? []), ...stores.coreChecks!.cellChecks!]),
    },
  };
}
