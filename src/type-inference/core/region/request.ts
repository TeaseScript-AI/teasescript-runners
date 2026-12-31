import type {
  CallArgument,
  Expression,
  FileTarget,
  FunctionDeclaration,
  Identifier,
  Program,
  Statement,
} from "../../../ast.js";
import { createSourcePosition, createSourceSpan, type SourceSpan } from "../../../source.js";
import type { WorkLedger } from "../budget.js";
import { copied as copiedItems, each, mapped, steps } from "../charged-iteration.js";
import type { WrittenScalar } from "./eligible.js";
import { bareOf, type Fact, factOf, REPRESENTATIVE } from "./producers.js";
import { copiedText } from "./syntax-walks.js";

/** The counter the region's walks charge. */
const STEPS = "regionSteps";

/** What the builder hands a regional request's call for one formal: a proved fact, or a written formal's host read. */
export type RequestFact = Fact | { readonly kind: "host" };

/** The file of a regional request (#2768): the declaration and its copied callees, their text and the path. */
export interface RegionalFile {
  readonly path: string;
  readonly program: Program;
  readonly source: string;
  readonly picks: ReadonlyMap<FileTarget, readonly string[]>;
}

/** A regional request's parts, which the route analyses as any request. */
export interface RegionalRequest {
  readonly file: RegionalFile;
  /** The host values the request reads: the request's own names and the written formals' host read. */
  readonly globals: readonly string[];
  /** Where each copied callee starts in the request, in the order given. */
  readonly copies: readonly number[];
  /** Where the generated call starts, whose type is the request's result; `null` in a root statement's request. */
  readonly call: number | null;
}

/**
 * A callee a request holds by its result alone (#2768, form 4): its declaration and the one scalar kind it returns, or
 * `host`, the host's value, where the request only proves its actuals (`specialize.ts`, `probeOf`) or an actual of
 * its call has no value of its own in it (`stubsOf`).
 */
export interface StubbedCallee {
  readonly declaration: FunctionDeclaration;
  readonly kind: WrittenScalar | "host";
  /** The formals its one call in the request names, which keep their names; the others take the host's. */
  readonly named: ReadonlySet<string>;
  /** Each formal's default as a stub holds it, `stubDefaults` once for the callee. */
  readonly defaults: readonly StubDefault[];
}

/** A formal's default as a stub holds it (the screen's one form): an earlier formal's read, or a literal's fact. */
export type StubDefault = { readonly read: string } | { readonly fact: Fact } | null;

/**
 * A callee's formals' defaults, each without its parentheses: what every stub of the callee takes, so that no stub walks
 * the defaults again; `null` where one is not of the screen's form (a callee its proof's request holds unscreened,
 * `specialize.ts`, `probeOf`).
 */
export function stubDefaults(
  work: WorkLedger,
  declaration: FunctionDeclaration,
): StubDefault[] | null {
  work.charge(STEPS);
  const earlier = new Set<string>();
  const defaults: StubDefault[] = [];
  for (const { name, defaultValue } of each(work, STEPS, declaration.parameters)) {
    earlier.add(name.name);
    if (defaultValue === null) {
      defaults.push(null);
      continue;
    }
    const bare = bareOf(work, defaultValue);
    const fact = factOf(work, bare);
    if (bare.kind === "identifier" && earlier.has(bare.name) && bare.name !== name.name)
      defaults.push({ read: bare.name });
    else if (fact !== null) defaults.push({ fact });
    else return null;
  }
  return defaults;
}

/** The value a stub returns, one of its kind, under its written result (`README.md`, "The request"). */
const STUB_VALUE: Readonly<Record<WrittenScalar, Fact>> = REPRESENTATIVE;

/** A callee the request copies after the declaration: its declaration and the text of its file. */
export interface CopiedCallee {
  readonly declaration: FunctionDeclaration;
  readonly text: string;
}

const FACT_KINDS: ReadonlySet<string> = new Set([
  "integer",
  "number",
  "string",
  "boolean",
  "null",
  "host",
]);

/**
 * The request of one application or obligation (`README.md`, "The request"): a copy of the declaration, positions moved
 * back by its start, then each callee's, then a call of it with each fact as a literal node, by name, and `exit`; its
 * text theirs, each generated position `debit`ed before its node is made (`at`). A formal the facts leave out is
 * omitted, so its default runs. An unknown formal or a wrong value throws.
 */
export function regionalRequest(
  work: WorkLedger,
  path: string,
  text: string,
  declaration: FunctionDeclaration,
  facts: ReadonlyMap<string, RequestFact>,
  globals: readonly string[],
  host: string,
  debit: (units: number) => void,
  callees: readonly CopiedCallee[] = [],
  stubs: readonly StubbedCallee[] = [],
): RegionalRequest {
  work.charge(STEPS);
  const formals = new Set<string>();
  for (const parameter of each(work, STEPS, declaration.parameters))
    formals.add(parameter.name.name);
  for (const [formal, fact] of each(work, STEPS, facts)) {
    if (!formals.has(formal)) throw new Error(`A regional fact names no formal: '${formal}'.`);
    if (!FACT_KINDS.has(fact.kind) || !valueOfKind(work, fact))
      throw new Error(`A regional fact is no fact: '${formal}'.`);
  }
  const { own, copied, copies } = copiedText(text, declaration, callees);
  const length = own.length;
  // (the generated call stands past the copied text and a separator, one position for each of its nodes)
  const at = positions(work, length, debit);
  const callee: Identifier = { kind: "identifier", name: declaration.name.name, span: at() };
  const args: CallArgument[] = [];
  for (const parameter of each(work, STEPS, declaration.parameters)) {
    const fact = facts.get(parameter.name.name);
    if (fact === undefined) continue;
    const where = at();
    args.push({
      kind: "namedArgument",
      name: { kind: "identifier", name: parameter.name.name, span: at() },
      value: literal(work, fact, host, where),
      span: where,
    });
  }
  const callSpan = at();
  const statements = copiedItems(work, STEPS, copied);
  statements.push(
    {
      kind: "expressionStatement",
      expression: {
        kind: "callExpression",
        callee,
        arguments: args,
        argumentStyle: args.length === 0 ? "none" : "named",
        span: callSpan,
      },
      span: callSpan,
    },
    { kind: "exitStatement", span: at() },
  );
  for (const stub of each(work, STEPS, stubsFrom(work, stubs, at, host))) statements.push(stub);
  const whole = at();
  const names = copiedItems(work, STEPS, globals);
  names.push(host);
  return {
    file: {
      path,
      program: {
        kind: "program",
        statements,
        lastingIds: [],
        span: createSourceSpan(createSourcePosition(0, 1, 0), whole.end),
      },
      source: own + " ".repeat(whole.end.offset + 1 - length),
      picks: new Map<FileTarget, readonly string[]>(),
    },
    globals: names,
    copies,
    call: callSpan.start.offset,
  };
}

/**
 * Each stub at the next positions (`at`, ruling 47590): a synthetic declaration of the callee's name and formals, each
 * written type and its one default as a literal of its kind or an earlier formal's read, whose body returns a value of
 * the proved kind under that written result, or the host's value with no written result; one position a node, none of
 * the callee's body, text or span.
 */
function stubsFrom(
  work: WorkLedger,
  stubs: readonly StubbedCallee[],
  at: () => SourceSpan,
  host: string,
): Statement[] {
  work.charge(STEPS);
  return mapped(
    work,
    STEPS,
    stubs,
    ({ declaration, kind, named, defaults }): FunctionDeclaration => {
      const name: Identifier = { kind: "identifier", name: declaration.name.name, span: at() };
      // (a formal its call does not name takes a short name of the host's, so no request repeats a formal's spelling)
      const renamed = new Map<string, string>();
      return {
        kind: "functionDeclaration",
        global: declaration.global,
        name,
        // (a default reads only an earlier formal, `stubDefaults`, renamed before it)
        parameters: mapped(work, STEPS, declaration.parameters, (parameter, i) => {
          const own = named.has(parameter.name.name) ? parameter.name.name : `${host}_${i}`;
          const name: Identifier = { kind: "identifier", name: own, span: at() };
          renamed.set(parameter.name.name, own);
          return {
            kind: "functionParameter" as const,
            name,
            typeAnnotation:
              parameter.typeAnnotation?.kind === "namedType"
                ? { kind: "namedType" as const, name: parameter.typeAnnotation.name, span: at() }
                : null,
            defaultValue:
              defaults[i] === null ? null : defaultOf(work, defaults[i]!, renamed, at()),
            span: at(),
          };
        }),
        returnTypeAnnotation:
          kind === "host" ? null : { kind: "namedType", name: kind, span: at() },
        body: {
          kind: "block",
          statements: [
            {
              kind: "returnStatement",
              value:
                kind === "host"
                  ? literal(work, { kind: "host" }, host, at())
                  : literal(work, STUB_VALUE[kind], "", at()),
              span: at(),
            },
          ],
          span: at(),
        },
        span: at(),
      };
    },
  );
}

/**
 * The positions of a request's generated nodes, past its copied text of `length` and a separator, each `debit`ed
 * before it is given (two nodes may share one), the separator first: one unit a character of its generated text.
 */
function positions(
  work: WorkLedger,
  length: number,
  debit: (units: number) => void,
): () => SourceSpan {
  work.charge(STEPS);
  let next = length + 1;
  debit(1);
  return () => {
    work.charge(STEPS);
    debit(1);
    const position = createSourcePosition(next, 0, 0);
    next += 1;
    return createSourceSpan(position, position);
  };
}

/** A stub's default: an earlier formal's read, renamed as the stub renames it, else a literal of its own kind. */
function defaultOf(
  work: WorkLedger,
  value: NonNullable<StubDefault>,
  renamed: ReadonlyMap<string, string>,
  span: SourceSpan,
): Expression {
  work.charge(STEPS);
  if ("read" in value)
    return { kind: "identifier", name: renamed.get(value.read) ?? value.read, span };
  const { fact } = value;
  return literal(work, fact.kind === "null" ? fact : STUB_VALUE[fact.kind], "", span);
}

/** A root `let` of a written scalar type that a receiving statement reads or stores, declared again in its request. */
export interface OuterLet {
  readonly name: string;
  readonly type: WrittenScalar;
}

/**
 * The request of a root statement that receives a call's result (#2768, form 4): each outer `let` declared with its
 * written type and a host value, then a copy of the statement, positions moved back by its start, each callee's, and
 * `exit`; its text theirs, the declarations and `exit` past it. It runs the statement once, at the top: a statement the
 * root runs in a loop or past a narrowing gets no fact the root has there, which can only offer less.
 */
export function receivingRequest(
  work: WorkLedger,
  path: string,
  text: string,
  statement: Statement,
  globals: readonly string[],
  callees: readonly CopiedCallee[],
  debit: (units: number) => void,
  outer: readonly OuterLet[] = [],
  host = "regionHost",
  stubs: readonly StubbedCallee[] = [],
): RegionalRequest {
  work.charge(STEPS);
  const { own, copied, copies } = copiedText(text, statement, callees);
  const length = own.length;
  const at = positions(work, length, debit);
  const statements: Statement[] = mapped(work, STEPS, outer, ({ name, type }): Statement => ({
    kind: "letStatement",
    constant: false,
    name: { kind: "identifier", name, span: at() },
    typeAnnotation: { kind: "namedType", name: type, span: at() },
    initializer: { kind: "identifier", name: host, span: at() },
    span: at(),
  }));
  for (const one of each(work, STEPS, copied)) statements.push(one);
  const exit = at();
  statements.push({ kind: "exitStatement", span: exit });
  for (const stub of each(work, STEPS, stubsFrom(work, stubs, at, host))) statements.push(stub);
  const whole = at();
  const names = copiedItems(work, STEPS, globals);
  if (outer.length > 0) names.push(host);
  return {
    file: {
      path,
      program: {
        kind: "program",
        statements,
        lastingIds: [],
        span: createSourceSpan(createSourcePosition(0, 1, 0), whole.end),
      },
      source: own + " ".repeat(whole.end.offset + 1 - length),
      picks: new Map<FileTarget, readonly string[]>(),
    },
    globals: names,
    copies,
    call: null,
  };
}

/**
 * A host value's name, `regionHost<k>` for the smallest free `k` (none, then 1, 2, …), so that it and the stub formals
 * named from it (`<host>_<i>`, `stubsFrom`) are no identifier of the source's syntax, `used`: `k` is taken where a
 * name of `used` is the host or starts with the host and `_`. A name that starts with `regionHost` is read to its first
 * `_`, a unit a character, and keeps no text; `k` is at most the count of such names.
 */
export function hostName(work: WorkLedger, used: ReadonlySet<string>): string {
  work.charge(STEPS);
  const prefix = "regionHost";
  const taken = new Set<number>();
  for (const name of each(work, STEPS, used)) {
    if (!name.startsWith(prefix)) continue;
    // (the digits up to the first `_` or the end, without a leading zero: none is `k` 0)
    let k = 0;
    let at = prefix.length;
    for (const _ of steps(work, STEPS, () => at < name.length && name[at] !== "_")) {
      const digit = name.charCodeAt(at) - 48;
      if (digit < 0 || digit > 9 || (at === prefix.length && digit === 0) || k > used.size) {
        k = -1;
        break;
      }
      k = k * 10 + digit;
      at += 1;
    }
    if (k >= 0) taken.add(k);
  }
  let k = 0;
  for (const _ of steps(work, STEPS, () => taken.has(k))) k += 1;
  return k === 0 ? prefix : `${prefix}${k}`;
}

function valueOfKind(work: WorkLedger, fact: RequestFact): boolean {
  work.charge(STEPS);
  switch (fact.kind) {
    case "integer":
      return Number.isInteger(fact.value);
    case "number":
      return Number.isFinite(fact.value);
    case "string":
      return typeof fact.value === "string";
    case "boolean":
      return typeof fact.value === "boolean";
    case "null":
      return fact.value === null;
    default:
      return true;
  }
}

/** A fact as the language's own literal node, any value of its kind; a written formal's actual reads `host`. */
function literal(work: WorkLedger, fact: RequestFact, host: string, span: SourceSpan): Expression {
  work.charge(STEPS);
  switch (fact.kind) {
    case "host":
      return { kind: "identifier", name: host, span };
    case "integer":
    case "number":
      return {
        kind: "numberLiteral",
        raw: String(fact.value),
        value: fact.value,
        numericType: fact.kind,
        span,
      };
    case "string":
      return {
        kind: "stringLiteral",
        form: "singleLine",
        parts: [{ kind: "stringText", raw: fact.value, value: fact.value, span }],
        span,
      };
    case "boolean":
      return { kind: "booleanLiteral", value: fact.value, span };
    case "null":
      return { kind: "nullLiteral", value: null, span };
  }
}
