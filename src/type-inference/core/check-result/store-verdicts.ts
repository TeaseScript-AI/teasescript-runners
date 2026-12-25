import type {
  AssignmentStatement,
  CallExpression,
  Expression,
  ForStatement,
  FunctionDeclaration,
  LetStatement,
  Statement,
} from "../../../ast.js";
import { compileChild, type CompileTask, runCompileTask } from "../../../compile-continuation.js";
import { writeJson } from "../../../compiler/javascript/json.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../../../diagnostics.js";
import type {
  CallCheckPlan,
  CallReaderPlan,
  PartCheckPlan,
  TypeCheckPlan,
  TypePlan,
} from "../../../plan/model.js";
import { typePlan } from "../../../type-plans.js";
import type { SourceSpan } from "../../../source.js";
import { VALUE_KIND_NAMES, VALUE_KINDS } from "../../../values/value-kinds.js";
import { undeclaredPropertyMessage } from "../../../object-properties.js";
import { bareReturnMessage, endMessage } from "../../../store-fixes.js";
import { typeFromAnnotation } from "../../../static-types/annotations.js";
import { type CallChecks, NO_CORE_CHECKS, type RuntimeCheckSite, type TypeCheckResult } from "../../backend.js";
import type { Answers } from "../answers.js";
import type { HandleStores } from "../consumers.js";
import { defaultOf, termAt, writtenOf } from "../contract.js";
import type { CallNumbers } from "../moments/views.js";
import type { DefinitionIndex } from "../definitions.js";
import type { FunctionId, PlaceId, SourceSite } from "../../graph.js";
import { messageSource, staticCode } from "../messages.js";
import { type StorageRule, storageMessage } from "../messages/storage.js";
import { StoreWords, type ToldAt } from "../messages/verdict-facts.js";
import { momentsOf } from "../moments/moments.js";
import {
  CHECKED,
  COLLECTIONS,
  EITHER,
  kindsIn,
  OBJECT,
  SUMMED,
  UNMET,
} from "../moments/values.js";
import { FRACTION, NULL } from "../narrowing/kind-bits.js";
import { type Judged, type JudgedForm, judgeStores, type Need } from "../moments/verdict.js";
import { type CoreProgram, siteKey } from "../program.js";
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
  /** The checks that hang on the call, with the numbers by which the calls are told apart. */
  readonly calls: CallChecks | undefined;
  readonly partChecks: ReadonlyMap<LetStatement | AssignmentStatement, readonly PartCheckPlan[]>;
  /** The stores that a speaker without the property may meet, where the run stops (V30 §15, §37). */
  readonly requireExisting: ReadonlySet<AssignmentStatement>;
  readonly refused: readonly Refused[];
  /** The loads of a key of which some calls were told that they disagree with an earlier one, by their sites. */
  readonly keysTold: ReadonlySet<string>;
}

interface Refused {
  readonly file: number;
  readonly span: SourceSpan;
  readonly what: string;
}

const noCheck = (index: SliceIndex, at: Expression | Statement, what: string): Refused => ({
  file: index.fileOf(at),
  span: at.kind === "assignmentStatement" ? at.value.span : at.span,
  what,
});

/** A verdict on what the source has no expression for, at the statement in which it stands. */
function noNode(index: SliceIndex, { site }: Judged, what: string): Refused {
  const holds = ({ span }: Statement): boolean =>
    span.start.offset <= site.start && span.end.offset >= site.end;
  const around = index.statements.filter((each) => index.fileOf(each) === site.file && holds(each));
  const at = around.at(-1) ?? index.statements.find((each) => index.fileOf(each) === site.file)!;
  return { file: site.file, span: at.span, what };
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

/** A non-null value still in the variable has already passed the check of the call that it is in.
 * If a test here pins it and the new value to the same scalar kind, the check cannot stop. */
function testedTogether(answers: Answers, one: Judged): boolean {
  if (
    one.byCall === null || one.how !== "assignment" ||
    one.node === null || one.value === null || one.place === null || one.path.length !== 0
  ) return false;
  const { found } = momentsOf(answers.program(), answers.definitions());
  const held = found.heldAt(one.node, one.place);
  const given = found.seen.get(one.value);
  if (held === undefined || given === undefined || (held.marks & CHECKED) === 0) return false;
  if (!held.known || !given.known || ((held.marks | given.marks) & (SUMMED | UNMET | EITHER)) !== 0) return false;
  if (held.kinds !== given.kinds || (held.kinds & (NULL | FRACTION | COLLECTIONS | OBJECT)) !== 0)
    return false;
  const kinds = kindsIn(held.kinds);
  return kinds.length === 1 && one.byCall.asks.some((ask) => kindsOf(ask?.check ?? null).includes(kinds[0]!));
}

function verdicts(answers: Answers, index: SliceIndex): StoreVerdicts {
  const program = answers.program();
  const contracts = new Contracts(answers, index, declarations(answers, index));
  const judged = answers.judged();
  const defaults = new Map(
    judged
      .filter((one) => one.how === "fallback" && one.runs && !one.isProved)
      .map((one) => [one.value, one.word]),
  );
  const checks = new Map<RuntimeCheckSite, TypeCheckPlan>();
  const cellChecks = new Map<Expression, TypeCheckPlan>();
  const callChecks = new Map<Expression, readonly OfCall[]>();
  const partChecks = new Map<LetStatement | AssignmentStatement, readonly PartCheckPlan[]>();
  const requireExisting = new Set<AssignmentStatement>();
  const refused: Refused[] = [];
  const words = new StoreWords(answers);
  // (what is told at each site: an error before a warning, else the first)
  const told = new Map<string, ToldAt>();
  const diagnostics: Diagnostic[][] = program.files.map(() => []);
  let errs = false;
  // (each verdict ends here told, refused, or as one the run itself checks: `ended`)
  let ended = 0;
  const keysTold = new Set<string>();
  // (what each verdict that laid a check goes by, to hold the finished plan to it: `isCovered`)
  const laidFor: {
    readonly one: Judged;
    readonly at: Finder;
    readonly value: Expression | undefined;
    readonly pieces: (own: OfCall) => readonly Piece[];
  }[] = [];
  for (const one of [...judged].sort((a, b) => Number(a.isProved) - Number(b.isProved))) {
    const { site } = one;
    note(one, "judged");
    if (one.undeclared !== undefined) {
      ended += 1;
      const { name, speakers } = one.undeclared;
      const all = one.word === "wrong";
      if (!one.runs && !all) continue;
      const store = index.storeAt(site);
      const isSet = store?.kind === "assignmentStatement" && store.target.kind === "propertyAccessExpression";
      const at = isSet ? store.target.object.span : undefined;
      if (all) errs ||= one.runs;
      else if (isSet) requireExisting.add(store);
      else refused.push(noNode(index, one, "a store of a property that a speaker may lack"));
      const { source } = program.files[site.file]!;
      const receiver = at === undefined ? null : source.slice(at.start.offset, at.end.offset);
      diagnostics[site.file]!.push(
        createDiagnostic(
          all && one.runs ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
          "TSV043",
          undeclaredPropertyMessage(receiver, name, speakers, all),
          all ? index.spanAt(site) : (at ?? index.spanAt(site)),
        ),
      );
      continue;
    }
    if (one.firstUse !== undefined) {
      ended += 1;
      errs = true;
      const copy = program.files[site.file]!.source.slice(site.start, site.end);
      const line = index.spanAt(site).start.line + 1;
      const { file, start, end } = one.firstUse;
      const use = program.files[file]!.source.slice(start, end);
      const when = file === site.file && start === site.start ? "on the first pass" : "on a later pass";
      diagnostics[file]!.push(
        createDiagnostic(
          DiagnosticSeverity.Error,
          "TSV041",
          `The copy of '${copy}' on line ${line} brings ${one.misfits.join(" or ")} to '${use}' ${when}. Its type was already decided.`,
          index.spanAt(one.firstUse),
        ),
      );
      continue;
    }
    if (one.how === "no-value") {
      ended += 1;
      if (one.runs) errs = true;
      diagnostics[site.file]!.push(tellNoValue(index, one));
      continue;
    }
      if (one.key !== null) {
        ended += 1;
        if (one.runs) errs = true;
        keysTold.add(siteKey(site));
        for (const call of one.calls) diagnostics[call.file]!.push(tellKey(program, index, one, call));
        continue;
      }
    // (a loop's variable has no value of its own in the source: what the loop goes through is checked)
    const loop = one.how === "loop variable" ? loopOf(answers, index, one) : undefined;
    const expression = loop?.iterable ?? index.findExpressionAt(site);
    const at = expression ?? index.findStatementAt(site);
    if (one.isProved) {
      ended += 1;
      const store = expression === undefined ? at : obligationStore(index, expression);
      const value = expression === undefined ? undefined : unwrap(expression);
      const isFree = ![checks, partChecks].some((laid) =>
        (laid as ReadonlyMap<unknown, unknown>).has(store),
      );
      if (at === undefined || !isFree || (value !== undefined && cellChecks.has(value))) continue;
      const place = words.place(one);
      if (one.byCall !== null) layByCall(index, one, loop, expression, place, callChecks);
      if (one.lacks !== null || (value !== undefined && callChecks.has(value))) continue;
      const check = { type: inOneType(one)!, place };
      lay(index, one, loop, expression, at as Expression, check, checks, cellChecks);
      continue;
    }
    if (at === undefined) {
      ended += 1;
      note(one, "no node");
      if (one.word === "wrong" && one.runs) errs = true;
      if (one.runs) refused.push(noNode(index, one, words.refused(one)));
      continue;
    }
    const typed = expression === undefined ? undefined : unwrap(expression);
    const from = {
      at: loop === undefined ? site : index.site(at),
      entries: loop?.entries ?? false,
    };
    const key = `${site.file}:${site.start}:${site.end}`;
    if (one.word === "wrong") {
      ended += 1;
      if (one.runs) errs = true;
      const there = told.get(key)?.one;
      if (there?.word !== "wrong" || !there.runs) told.set(key, { one, ...from });
      continue;
    }
    if (!one.runs) {
      ended += 1;
      continue;
    }
    // (a built-in speaker field and a handle's own property are checked where they are set)
    const byItself =
      one.how === "speaker field" ||
      (one.check === null && one.lacks === null && one.parts.length === 0);
    const place = words.place(one);
    const read = typed === undefined ? null : readBy(contracts, typed);
    const whole = inOneType(one);
    let laid = byItself;
    if (!byItself && one.lacks === null) {
      const store = expression === undefined ? at : obligationStore(index, expression);
      if (
        one.parts.length > 0 &&
        !BESIDE_A_STORE.has(one.how) &&
        (store?.kind === "letStatement" ||
          // (a `+=` is judged as the whole that it stores, for which the source has no expression, or as what it adds)
          (store?.kind === "assignmentStatement" &&
            (store.operator === "=" || expression === undefined)))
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
            place: words.place({ ...one, at: [...one.at, ...path] }),
          })),
        );
        laid = true;
      } else if (whole !== null) {
        const on = at as Expression | AssignmentStatement;
        laid = lay(index, one, loop, expression, on, { type: whole, place }, checks, cellChecks);
      }
      if (!laid) note(one, "no site");
    } else if (!byItself && one.byCall !== null) {
      laid = layByCall(index, one, loop, expression, place, callChecks);
      if (!laid) note(one, "a check for each call, and no site for it");
    } else if (!byItself) note(one, one.lacks ?? "no check");
    ended += 1;
    if (!laid) {
      refused.push(noCheck(index, at, words.refused(one)));
      continue;
    }
    if (!byItself)
      laidFor.push({
        one,
        at: at as Finder,
        value: typed,
        pieces: (own) => piecesAt(index, one, loop, expression, at as Finder, own, { checks, partChecks }),
      });
    // A runtime-only domain has no plan type to compare. The read checks the saved value, but a default can
    // still fail in one call even when every saved value that passes the read fits the store.
    const op = one.value === null ? undefined : program.opOf.get(one.value);
    const right =
      op?.kind === "load" ? op.fallback : op?.kind === "operation" && read !== null ? defaultOf(op) : null;
    const fallback = right == null ? undefined : defaults.get(right);
    if (fallback === "wrong") continue;
    if (
      read !== null &&
      whole !== null &&
      one.lacks === null &&
      (one.misfits.length === 0 || fallback === "owed") &&
      covers(read, whole, typed?.kind === "loadExpression")
    )
      continue;
    if (testedTogether(answers, one)) continue;
    if (!told.has(key)) told.set(key, { one, ...from });
  }
  if (ended !== judged.length)
    throw new Error(`${judged.length - ended} verdicts on a store were neither told nor refused.`);
  // (one expression has one check, for all calls or by the call)
  for (const [value, own] of callChecks) {
    const fixed = cellChecks.get(value);
    if (fixed === undefined) continue;
    const all = own.map((each) => both(each, fixed));
    if (all.includes("neither")) continue;
    callChecks.set(value, all as readonly OfCall[]);
    cellChecks.delete(value);
  }
  // (a check that asks less than the place requires, whatever part of the compiler lost it, is no check)
  for (const { one, at, value, pieces } of laidFor) {
    const fixed = value === undefined ? undefined : cellChecks.get(value);
    const byCall = value === undefined ? undefined : callChecks.get(value);
    const asks = one.byCall?.asks;
    const isLaid =
      byCall === undefined
        ? isCovered(one.needs, pieces(fixed))
        : fixed === undefined &&
          byCall.every((own, number) => {
            const needs = asks === undefined ? one.needs : (asks[number]?.needs ?? []);
            return own === undefined || isCovered(needs, pieces(own));
          });
    if (isLaid) continue;
    note(one, "the plan asks less");
    refused.push(noCheck(index, at, words.refused(one)));
  }
  const { readers } = momentsOf(program, answers.definitions());
  const numbers =
    judged.find(({ byCall }) => byCall !== null)?.byCall?.numbers ??
    readers.values().next().value?.numbers;
  const calls =
    callChecks.size === 0 && readers.size === 0
      ? undefined
      : callsOf(program, index, numbers!, callChecks, readers);
  const { files } = program;
  const sayings = words.said([...told.values()], (made) =>
    messageSource(
      files.map((file) => file.source),
      [...made, ...answers.diagnostics],
      (base) => answers.keptName(base),
      (units) => answers.messageWork(units),
      files.map((file) => file.path),
    ),
  );
  for (const { site, code, message, word, runs } of sayings) {
    const parked = word === "wrong" && !runs;
    diagnostics[site.file]!.push(
      createDiagnostic(
        word === "wrong" && runs ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
        code,
        parked ? `${message} ${PARKED_SENTENCE}` : message,
        index.spanAt(site),
      ),
    );
  }
  return {
    diagnostics,
    errs,
    checks,
    cellChecks,
    calls,
    partChecks,
    requireExisting,
    refused,
    keysTold,
  };
}

type Finder = Expression | AssignmentStatement;
/** What is checked in calls of one number: `null` for nothing, `undefined` where no such call comes. */
type OfCall = TypeCheckPlan | null | undefined;

/** The one check that lets through what two let through; `neither` where they differ in more than how much they ask. */
function both(a: OfCall, b: OfCall): OfCall | "neither" {
  if (a === undefined || b === undefined || a === null || b === null) return a ?? b;
  return covers(a.type, b.type, false) ? a : covers(b.type, a.type, false) ? b : "neither";
}

/** Lays the check that each kind of call asks where its value is given, for the plan to pick it by the call's number. */
function layByCall(
  index: SliceIndex,
  one: Judged,
  loop: Loop | undefined,
  expression: Expression | undefined,
  place: string,
  callChecks: Map<Expression, readonly OfCall[]>,
): boolean {
  if (expression === undefined) return false;
  if (!BESIDE_A_STORE.has(one.how) && obligationStore(index, expression) === undefined) return false;
  const value = unwrap(expression);
  const there = callChecks.get(value);
  const all = one.byCall!.asks.map((ask, number) => {
    const type = ask === undefined || ask === null ? null : inOneType(ask);
    if (type === null && ask !== undefined && ask !== null && !one.isProved) return "neither";
    const own = type === null ? (ask === undefined ? undefined : null) : { type: givenWith(one, loop, type), place };
    return both(there?.[number], own);
  });
  if (all.includes("neither")) return false;
  callChecks.set(value, all as readonly OfCall[]);
  return true;
}

/** Keep equal answers together, omitting only numbers for calls that cannot reach the expression. */
function grouped<T>(answers: readonly (T | undefined)[]) {
  const groups = new Map<string, { numbers: number[]; answer: T }>();
  for (const [number, answer] of answers.entries()) {
    if (answer === undefined) continue;
    const key = writeJson(answer);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { numbers: [number], answer });
    else group.numbers.push(number);
  }
  return [...groups.values()];
}

/** The checks and readers by call as lowering reads them, with the number that each call hands on. */
function callsOf(
  program: CoreProgram,
  index: SliceIndex,
  numbers: CallNumbers,
  callChecks: ReadonlyMap<Expression, readonly OfCall[]>,
  reads: ReturnType<typeof momentsOf>["readers"],
): CallChecks {
  const kinds = new Map<FunctionDeclaration, number>();
  for (const [fn, count] of numbers.kinds) kinds.set(program.functionRegion(fn)!.declaration, count);
  const handed = new Map<CallExpression, number | readonly number[]>();
  const callOf = (result: PlaceId): CallExpression => {
    const site = program.place(result).site!;
    const call = index.findExpressionAt(site);
    const at = call === undefined ? undefined : unwrap(call);
    if (at?.kind !== "callExpression") throw new Error(`No call at ${site.file}:${site.start}, which has a number.`);
    return at;
  };
  for (const [result, own] of numbers.calls) handed.set(callOf(result), own);
  const checks = new Map<Expression, CallCheckPlan>();
  for (const [value, own] of callChecks) {
    const byCall = grouped(own).map(({ numbers, answer }) => ({ numbers, check: answer }));
    if (byCall.length > 0) checks.set(value, { byCall });
  }
  const readers = new Map<CallExpression, CallReaderPlan>();
  for (const [result, { types }] of reads) {
    const byCall = grouped(types).map(({ numbers, answer }) => ({ numbers, type: answer }));
    if (byCall.length > 0) readers.set(callOf(result), { byCall });
  }
  return { kinds, numbers: handed, checks, readers };
}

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
  /** What is checked of the value itself, in all calls or in one kind of them. */
  own: OfCall,
  { checks, partChecks }: Pick<StoreVerdicts, "checks" | "partChecks">,
): readonly Piece[] {
  if (one.how === "join" || one.how === "loop variable" || (one.how === "elements" &&
      (one.byCall !== null || (one.onSpeaker === true && own != null)))) {
    if (own === undefined || own === null) return [];
    // (a loop with one variable has a dict's keys and a range's numbers, which are of one kind)
    const isElement = ({ kind }: TypePlan): boolean => loop?.entries === true || (kind !== "dict" && kind !== "range");
    const type: TypePlan = { kind: "union", members: membersOf(own.type).filter(isElement) };
    return [{ path: [], type, from: ["element"] }];
  }
  const pieces: Piece[] = own === undefined || own === null ? [] : [{ path: [], type: own.type, from: [] }];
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
function letsThrough(type: TypePlan | null, path: readonly string[]): ReadonlySet<string> | null {
  const all = new Set<string>();
  const pending = [{ type, at: 0 }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.type === null) return null;
    const { at, type: own } = next;
    const step = path[at];
    if (own.kind === "union") {
      for (let i = own.members.length - 1; i >= 0; i -= 1) pending.push({ type: own.members[i]!, at });
    } else if (step === undefined) all.add(own.kind);
    else if ("element" in own && step === "element") pending.push({ type: own.element, at: at + 1 });
    else if (own.kind === "object" && step !== "element") {
      const part = own.properties.find(({ name }) => name === propertyName(step));
      pending.push({ type: part?.type ?? null, at: at + 1 });
    }
  }
  return all;
}

/** For a count of what cannot be checked. */
const note = (one: Judged, why: string): void =>
  (globalThis as { uncheckedStore?: (one: Judged, why: string) => void }).uncheckedStore?.(
    one,
    why,
  );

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

function membersOf(type: TypePlan): readonly TypePlan[] {
  const members: TypePlan[] = [];
  const pending = [type];
  for (let own = pending.pop(); own !== undefined; own = pending.pop()) {
    if (own.kind !== "union") members.push(own);
    else for (let i = own.members.length - 1; i >= 0; i -= 1) pending.push(own.members[i]!);
  }
  return members;
}

/** Whether each value that `type` lets through fits `wanted` too. */
function covers(type: TypePlan | null, wanted: TypePlan | null, load: boolean): boolean {
  return runCompileTask(coversTask(type, wanted, load));
}

function* coversTask(type: TypePlan | null, wanted: TypePlan | null, load: boolean): CompileTask<boolean> {
  if (wanted === null) return true;
  if (type === null) return false;
  const theirs = membersOf(wanted);
  for (const own of membersOf(type)) {
    let covered = false;
    for (const other of theirs) {
      if (yield* coversMember(own, other, load)) {
        covered = true;
        break;
      }
    }
    if (!covered) return false;
  }
  return true;
}

function* coversMember(own: TypePlan, other: TypePlan, load: boolean): CompileTask<boolean> {
  if (own.kind !== other.kind) return own.kind === "integer" && other.kind === "number";
  if ("element" in own && "element" in other)
    return yield* compileChild(coversTask(own.element, other.element, load));
  if (own.kind !== "object" || other.kind !== "object") return true;
  for (const { name, type } of other.properties) {
    const part = own.properties.find((each) => each.name === name);
    // A load can keep the saved field when its template has none to repair it with.
    if (load && part?.presence !== undefined) return false;
    if (!(yield* compileChild(coversTask(part?.type ?? null, type, load)))) return false;
  }
  return true;
}

/** The verdicts on an expression inside the value of a store, or on what a loop goes through: that store takes another value. */
const BESIDE_A_STORE: ReadonlySet<string> = new Set<JudgedForm | "loop variable">([
  "literal cell",
  "join",
  "fallback",
  "loop variable",
]);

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
function* withPart(type: TypePlan | null, path: readonly string[], part: TypePlan, at = 0): CompileTask<TypePlan> {
  const step = path[at];
  if (step === undefined) return part;
  const own = type ?? ANY_KIND;
  if (own.kind === "union") {
    const members: TypePlan[] = [];
    for (const each of own.members) members.push(yield* compileChild(withPart(each, path, part, at)));
    return { ...own, members };
  }
  if ("element" in own)
    return step === "element" ? { ...own, element: yield* compileChild(withPart(own.element, path, part, at + 1)) } : own;
  if (own.kind !== "object" || step === "element") return own;
  const name = propertyName(step);
  const there = own.properties.find((each) => each.name === name);
  const made = { name, type: yield* compileChild(withPart(there?.type ?? null, path, part, at + 1)) };
  return {
    ...own,
    properties:
      there === undefined
        ? [...own.properties, made]
        : own.properties.map((each) => (each === there ? { ...each, ...made } : each)),
  };
}

/** Whatever a value was held to, in one type. */
const inOneType = ({ check, parts }: Pick<Judged, "check" | "parts">): TypePlan | null =>
  parts.reduce<TypePlan | null>((type, { path, type: part }) => runCompileTask(withPart(type, path, part)), check);

/** The type of the expression that gives a value: a loop, a join and an `addAll` take it out of a collection. */
function givenWith({ how }: Judged, loop: Loop | undefined, type: TypePlan): TypePlan {
  if (how !== "join" && how !== "loop variable" && how !== "elements") return type;
  if (loop?.entries === true) return { kind: "dict", element: type };
  // (a dict gives a loop with one variable its keys, and a range gives it whole numbers)
  const kinds = loop === undefined ? [] : kindsOf(type);
  const members: TypePlan[] = [
    { kind: "list", element: type },
    { kind: "set", element: type },
  ];
  if (kinds.includes("string")) members.push({ kind: "dict", element: null });
  if (kinds.includes("integer") || kinds.includes("number")) members.push({ kind: "range" });
  return { kind: "union", members };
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
  if (one.how === "join" || one.how === "loop variable" ||
      (one.onSpeaker === true && expression !== undefined && obligationStore(index, expression) === undefined)) {
    if (expression === undefined) return false;
    const value = unwrap(expression);
    const type = givenWith(one, loop, check.type);
    const there = cellChecks.get(value);
    if (there !== undefined && writeJson(there.type) !== writeJson(type)) return false;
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

function kindsOf(type: TypePlan | null): string[] {
  if (type === null) return [];
  return membersOf(type).map(({ kind }) => kind);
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

/** An error at a call that gives the load of a key another type of default than an earlier one did (V30 §25). */
function tellKey(
  { files }: CoreProgram,
  index: SliceIndex,
  { check, key, runs }: Judged,
  call: SourceSite,
): Diagnostic {
  const { name, loaded, earlier: at } = key!;
  const path = at.file === call.file ? null : files[at.file]!.path;
  const rule: StorageRule = { rule: "storage-agreement", key: name, loaded, suggest: true, earlier: check!, at, path };
  const text = storageMessage(rule, messageSource(files.map(({ source }) => source), []));
  return createDiagnostic(
    runs ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
    staticCode(rule),
    runs ? text : `${text} ${PARKED_SENTENCE}`,
    index.spanAt(call),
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
      partChecks: stores.partChecks,
      requireExisting: stores.requireExisting,
      ...(stores.calls === undefined ? {} : { calls: stores.calls }),
    },
    formShapes: new Map(),
    ways: { paths: new Map(), operands: new Map(), cannotRun: new Set() },
    unreachable: new Set(),
    speakerFlow: { reads: new Map(), stores: new Map() },
    storageTypes: [],
    known: () => undefined,
  };
}

/** Diagnostics by site, then code and sentence. */
export function bySite(a: Diagnostic, b: Diagnostic): number {
  return (
    a.span.start.offset - b.span.start.offset ||
    a.span.end.offset - b.span.end.offset ||
    (a.code < b.code ? -1 : a.code > b.code ? 1 : 0) ||
    (a.message < b.message ? -1 : a.message > b.message ? 1 : 0)
  );
}

/**
 * `checked` with what `stores` says of the stores (`storesAlone`), which stands for a `TSV078` at the same place, as any
 * other diagnostic does (`withRunChecked`).
 */
export function withStores(checked: TypeCheckResult, stores: TypeCheckResult): TypeCheckResult {
  const core = checked.coreChecks ?? NO_CORE_CHECKS;
  const { calls } = stores.coreChecks!;
  const siteOf = ({ span }: Diagnostic): string => `${span.start.offset}:${span.end.offset}`;
  return {
    ...checked,
    diagnostics: checked.diagnostics.map((list, file) => {
      const own = stores.diagnostics[file]!;
      const told = new Set(own.map(siteOf));
      const isTold = (each: Diagnostic): boolean =>
        each.code === "TSV078" && told.has(siteOf(each));
      const runs = new Map(
        list.filter(isTold).map((each) => [siteOf(each), each.runCheck] as const),
      );
      return [
        ...list.filter((each) => !isTold(each)),
        ...own.map((each) => {
          const runCheck = runs.get(siteOf(each));
          return runCheck === undefined ? each : Object.freeze({ ...each, runCheck });
        }),
      ].sort(bySite);
    }),
    runtimeChecks: new Map([...checked.runtimeChecks, ...stores.runtimeChecks]),
    coreChecks: {
      ...core,
      requireExisting: new Set([...core.requireExisting, ...stores.coreChecks!.requireExisting]),
      partChecks: new Map([...core.partChecks, ...stores.coreChecks!.partChecks]),
      cellChecks: new Map([
        ...[...(core.cellChecks ?? [])].filter(([value]) => calls?.checks.has(value) !== true),
        ...stores.coreChecks!.cellChecks!,
      ]),
      ...(calls === undefined ? {} : { calls }),
    },
  };
}
