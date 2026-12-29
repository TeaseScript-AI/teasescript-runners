import type { FunctionDeclaration } from "../../../ast.js";
import type { FunctionSignature, Place, PlaceId } from "../../graph.js";
import type { CoreConstraint as Constraint } from "../program.js";
import type { WorkLedger } from "../budget.js";
import { copied, each, holds, some } from "../charged-iteration.js";
import type { FunctionRegion } from "../flow-graph/model.js";
import { dictMethod } from "../../../dict-operations.js";
import { handleMethodNames } from "../../../handle-members.js";
import { listMethod } from "../../../list-methods.js";
import { isTextMethod } from "../../../text-operations.js";
import { methodCategory } from "../method-categories.js";
import { callDependence, placesOf } from "./dependence.js";
import { bareOf, factOf } from "./producers.js";
import type { SourceCall } from "./source-calls.js";

/** The counter the region's walks charge. */
const STEPS = "regionSteps";

/** What the screen reads of the root: the function's constraints and places, its region and its source calls. */
export interface ScreenInput {
  readonly signature: FunctionSignature;
  /** The declaration as its author wrote it (the inventory's), and its file. */
  readonly declaration: FunctionDeclaration;
  readonly file: number;
  readonly region: FunctionRegion | undefined;
  /** Whether the region is in a cycle of calls, or a block may run it, and which; else `null`. */
  readonly cyclic: "recursion" | "a block's reach" | null;
  /** The functions the request copies, the declaration's own included: the only ones a `call` of its may name. */
  readonly copied: ReadonlySet<FunctionSignature["id"]>;
  readonly calls: readonly SourceCall[];
  /** Whether the request answers one call of the function (a stub's own): its source calls are not applications. */
  readonly context: boolean;
  /** Whether a source call has a live call site in the flow graph. */
  readonly live: (call: SourceCall) => boolean;
  /** The constraints whose region is the function's, or a block's that it sets. */
  readonly constraints: readonly Constraint[];
  readonly places: readonly Place[];
  readonly work: WorkLedger;
}

const SCALAR_ATOMS: ReadonlySet<string> = new Set([
  "integer",
  "number",
  "string",
  "boolean",
  "null",
]);
/** The written scalar types, by name: what a written formal, an outer `let` and a stub's result may be. */
export const WRITTEN_SCALARS: ReadonlyMap<string, WrittenScalar> = new Map([
  ["integer", "integer"],
  ["number", "number"],
  ["string", "string"],
  ["boolean", "boolean"],
]);
/**
 * A speaker, kept off the exception below: a request does not declare the project's speakers again, and a declared
 * one returned beside another kind of result passed there without the base's TSV044 (#2768).
 */
const SPEAKER = "speaker";
const FAMILIES: ReadonlySet<string> = new Set([
  "operator",
  "comparison",
  "logic",
  "unary",
  "typeTest",
  "interpolation",
  "say",
]);
const KINDS: ReadonlySet<Constraint["kind"]> = new Set([
  "has",
  "read",
  "return",
  "exit",
  "knownValue",
  "test",
  "store",
  "operation",
  "call",
]);

/**
 * Why a function keeps the base's answer, or `null` where the screen admits it (`README.md`, "The screen"): a flow
 * region in no cycle or block's reach, its constraints the table's on its own places (a call only of a copied
 * function), its written formals scalar without a default, at most one default, and, unless the request answers one
 * call, every source call outside a default, loop head or block, one of them live.
 */
export function screen(
  input: ScreenInput,
  /** Hears every reason with its detail, the screen going on past each (the census, `tools/screen-census.mjs`). */
  report?: ScreenReport,
): string | null {
  input.work.charge(STEPS);
  const work = input.work;
  const { declaration, region, signature } = input;
  const fail = failing(work, report);
  if (region === undefined) {
    fail.stop("no flow region", "");
    return "no flow region";
  }
  if (input.cyclic !== null && fail.stop("in a cycle of calls or a block's reach", input.cyclic))
    return fail.first;
  const start = declaration.span.start.offset;
  const end = declaration.span.end.offset;
  const own = (id: PlaceId): boolean => {
    work.charge(STEPS);
    return within(work, input.places, id, input.file, start, end) || id === signature.result;
  };
  // (made at the exception's first query, once)
  let dependence: ((c: Constraint) => boolean) | null = null;
  const dependent = (c: Constraint): boolean => {
    work.charge(STEPS);
    dependence ??= callDependence({
      constraints: input.constraints,
      formals: signature.parameters,
      work: input.work,
    });
    return dependence(c);
  };
  if (admitted(input, own, "a place outside its declaration", undefined, fail, dependent))
    return fail.first;
  let defaults = 0;
  const earlier = new Set<string>();
  for (const parameter of each(work, STEPS, declaration.parameters)) {
    const written = parameter.typeAnnotation;
    if (written !== null) {
      if (
        (written.kind !== "namedType" || !WRITTEN_SCALARS.has(written.name)) &&
        fail.stop("a written formal of no scalar type", written.kind)
      )
        return fail.first;
      if (parameter.defaultValue !== null && fail.stop("a default of a written formal", ""))
        return fail.first;
    } else if (parameter.defaultValue !== null) {
      defaults += 1;
      const value = bareOf(work, parameter.defaultValue);
      if (
        factOf(work, value) === null &&
        !(value.kind === "identifier" && earlier.has(value.name)) &&
        fail.stop("a default that is no literal and no earlier formal", value.kind)
      )
        return fail.first;
    }
    earlier.add(parameter.name.name);
  }
  if (defaults > 1 && fail.stop("several defaults", "")) return fail.first;
  if (input.context) return fail.first;
  if (input.calls.length === 0 && fail.stop("no source call", "")) return fail.first;
  for (const call of each(work, STEPS, input.calls)) {
    if (
      call.within !== null &&
      fail.stop(
        `a call in ${call.within === "default" ? "another function's default" : `a ${call.within}`}`,
        "",
      )
    )
      return fail.first;
  }
  if (!some(work, STEPS, input.calls, input.live) && fail.stop("no live call", ""))
    return fail.first;
  return fail.first;
}

/**
 * What a screen tells its census of each reason it keeps the base's answer for: the reason the route reads, and a
 * detail of no source text (the constraint's kind, the place's kind, the type, an operation's name where the language
 * fixes it: `operationName`).
 */
export type ScreenReport = (why: string, detail: string) => void;

/**
 * A screen's failures: the first reason, which the route reads, and whether the screen stops there (no `report`) or
 * goes on, telling `report` each; `told` for a step that told `report` its own reasons.
 */
export interface Failing {
  first: string | null;
  stop(why: string, detail: string): boolean;
  told(why: string): boolean;
}

export function failing(work: WorkLedger, report: ScreenReport | undefined): Failing {
  work.charge(STEPS);
  const fail: Failing = {
    first: null,
    stop(why, detail) {
      work.charge(STEPS);
      fail.told(why);
      if (report === undefined) return true;
      report(why, detail);
      return false;
    },
    told(why) {
      work.charge(STEPS);
      fail.first ??= why;
      return report === undefined;
    },
  };
  return fail;
}

/** What the statement screen reads of the root (#2768, form 4): the statement's constraints and the copied functions. */
export interface StatementScreenInput {
  readonly file: number;
  readonly start: number;
  readonly end: number;
  readonly copied: ReadonlySet<FunctionSignature["id"]>;
  /** The places of the copied functions' parameters and results, which a call in the statement names. */
  readonly theirs: ReadonlySet<PlaceId>;
  readonly constraints: readonly Constraint[];
  readonly places: readonly Place[];
  readonly work: WorkLedger;
}

/**
 * Why a root statement keeps the base's answer, else the root `let`s of a written scalar type outside it that it reads
 * or stores: its constraints the table's on its own places, those `let`s' and the copied functions'. With `report`, as
 * `screen`'s.
 */
export function screenStatement(
  input: StatementScreenInput,
  report?: ScreenReport,
): string | readonly { readonly name: string; readonly type: WrittenScalar }[] {
  input.work.charge(STEPS);
  const work = input.work;
  const outer = new Map<PlaceId, { readonly name: string; readonly type: WrittenScalar }>();
  const own = (id: PlaceId): boolean => {
    work.charge(STEPS);
    if (within(work, input.places, id, input.file, input.start, input.end) || input.theirs.has(id))
      return true;
    const kind = input.places[id]?.kind;
    if (kind?.kind !== "binding" || kind.declared !== "let" || kind.written?.kind !== "atom")
      return false;
    const type = WRITTEN_SCALARS.get(kind.written.name);
    if (type === undefined) return false;
    outer.set(id, { name: kind.name, type });
    return true;
  };
  const fail = failing(work, report);
  admitted(
    input,
    own,
    "a place outside its statement",
    (id) => {
      work.charge(STEPS);
      return outer.has(id);
    },
    fail,
  );
  return fail.first ?? copied(work, STEPS, outer.values());
}

/** A written scalar type: what a written formal, an outer `let` and a stub's result may be. */
export type WrittenScalar = "integer" | "number" | "string" | "boolean";

function within(
  work: WorkLedger,
  places: readonly Place[],
  id: PlaceId,
  file: number,
  start: number,
  end: number,
): boolean {
  work.charge(STEPS);
  const site = places[id]?.site;
  return (
    site !== null &&
    site !== undefined &&
    site.file === file &&
    start <= site.start &&
    site.end <= end
  );
}

/**
 * The table's constraint kinds, on places `own` holds, each `call` of a copied function; an operation of a family, or a
 * type other than a speaker, the table does not name only where `dependent` finds no connection to a formal (#2768).
 * That proves no agreement of the requests' answers: publication compares checks across requests and against
 * corresponding base checks. Whether `fail` stopped at a constraint that is not.
 */
function admitted(
  input: {
    readonly copied: ReadonlySet<FunctionSignature["id"]>;
    readonly constraints: readonly Constraint[];
    readonly places: readonly Place[];
    readonly work: WorkLedger;
  },
  own: (id: PlaceId) => boolean,
  outside: string,
  assignable: ((id: PlaceId) => boolean) | undefined,
  fail: Failing,
  /** Whether a constraint can depend on the call's values; each can, where absent. */
  dependent?: (c: Constraint) => boolean,
): boolean {
  input.work.charge(STEPS);
  const work = input.work;
  const kindOf = (id: PlaceId): string => {
    work.charge(STEPS);
    return placeKind(work, input.places[id]?.kind);
  };
  for (const c of each(work, STEPS, input.constraints)) {
    // (a root replacement of an outer written `let`'s value, which the request declares again)
    if (c.kind === "assign" && own(c.binding) && assignable?.(c.binding) === true && own(c.value))
      continue;
    if (!KINDS.has(c.kind)) {
      const detail = c.kind === "assign" || c.kind === "mutate" ? kindOf(c.binding) : "";
      if (fail.stop(`a ${c.kind} constraint`, detail)) return true;
      continue;
    }
    // (a call the root's flow makes that the inventory does not hold names a function the request lacks)
    if (
      c.kind === "call" &&
      !input.copied.has(c.fn) &&
      fail.stop("a call of a function the request does not copy", "")
    )
      return true;
    for (const id of each(work, STEPS, placesOf(work, c)))
      if (!own(id) && fail.stop(outside, kindOf(id))) return true;
    if (
      c.kind === "has" &&
      !(c.type.kind === "atom" && SCALAR_ATOMS.has(c.type.name)) &&
      ((c.type.kind === "atom" && c.type.name === SPEAKER) ||
        dependent === undefined ||
        dependent(c)) &&
      fail.stop("a type that is no scalar", c.type.kind === "atom" ? c.type.name : c.type.kind)
    )
      return true;
    if (
      c.kind === "operation" &&
      !FAMILIES.has(c.contract.family) &&
      (dependent === undefined || dependent(c)) &&
      fail.stop(`an operation of the family ${c.contract.family}`, operationName(work, c.contract))
    )
      return true;
    if (c.kind === "store") {
      if (c.how === "parameter default") continue;
      if ((c.how === "assignment" || c.how === "compound") && assignable?.(c.into) === true)
        continue;
      const into = input.places[c.into]?.kind;
      // (a `let` makes its own place, which only its initializer stores: a second store has another `how`)
      if (
        (c.how !== "initializer" || into?.kind !== "binding" || into.declared !== "let") &&
        fail.stop(
          "a store other than a local's initializer",
          `${c.how} into ${placeKind(work, into)}`,
        )
      )
        return true;
    }
  }
  return false;
}

/** A place by its kind alone, with no name: what a census tells of it. */
function placeKind(work: WorkLedger, kind: Place["kind"] | undefined): string {
  work.charge(STEPS);
  if (kind === undefined) return "no place";
  switch (kind.kind) {
    case "binding":
      return `${kind.declared} ${kind.written === null ? "unwritten" : kind.written.kind === "atom" ? `written ${kind.written.name}` : `written ${kind.written.kind}`}`;
    case "value":
    case "target":
      return `${kind.kind} ${kind.node}`;
    case "parameter":
    case "result":
      return `${kind.kind} ${kind.written === null ? "unwritten" : "written"}`;
    default:
      return kind.kind;
  }
}

/**
 * An operation's name as a census tells it: the name where the language fixes it (a built-in, an operator, a keyword's
 * form); a method by its name only where the language names that method, and a profile field by its family alone, since
 * both names are the source's.
 */
function operationName(
  work: WorkLedger,
  contract: { readonly family: string; readonly name: string },
): string {
  work.charge(STEPS);
  if (contract.family === "speakerField") return "a profile field";
  if (contract.family !== "method") return contract.name;
  const { name } = contract;
  const named =
    methodCategory(name) !== undefined ||
    listMethod(name) !== undefined ||
    dictMethod(name) !== undefined ||
    isTextMethod(name) ||
    holds(work, STEPS, handleMethodNames(), name);
  return named ? name : "a method the language does not name";
}
