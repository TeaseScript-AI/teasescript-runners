import type { Statement } from "../../../ast.js";
import { nestedStatements } from "../../../expression-children.js";
import type { FunctionSignature, PlaceId, SourceSite } from "../../graph.js";
import type { CoreConstraint as Constraint } from "../program.js";
import { each, mapped, passing, some, steps } from "../charged-iteration.js";
import type { CoreProgram } from "../program.js";
import { failing, type ScreenReport, screenStatement } from "./eligible.js";
import { receivingRequest, type RegionalRequest, type StubbedCallee } from "./request.js";
import type { SourceCall, SourceInventory } from "./source-calls.js";
import type { Closure, Located, RegionalOutput, Specialized } from "./specialize.js";

/** The counter the region's walks charge. */
const STEPS = "regionSteps";

/** A root statement that receives a call's result (#2768, form 4), and its file. */
export interface Receiver {
  readonly statement: Statement;
  readonly file: number;
}

/** The root statement kinds whose receiving check of a call's result a request answers. */
const RECEIVING: ReadonlySet<Statement["kind"]> = new Set([
  "assignmentStatement",
  "ifStatement",
  "letStatement",
  "sayStatement",
  "expressionStatement",
]);

/**
 * The statement that answers a site outside every function: the outermost of a receiving kind holding it, through the
 * statements of other kinds that hold it (a loop's body); `undefined` where none holds it, which keeps the base's
 * refusal. One request then answers every receiver inside another. Each file's receivers are found once, by one walk
 * of its root statements, for every site the lookup it gives is asked.
 */
export function receiverIndex(program: CoreProgram): (site: SourceSite) => Receiver | undefined {
  program.work.charge(STEPS);
  const work = program.work;
  const byFile = new Map<number, readonly Statement[]>();
  return (site) => {
    work.charge(STEPS);
    let list = byFile.get(site.file);
    if (list === undefined) {
      list = receiversIn(program, site.file);
      byFile.set(site.file, list);
    }
    // (the receivers are disjoint and in source order: the last one starting at or before the site, by a search)
    const sorted = list;
    let low = 0;
    let high = list.length;
    for (const _ of steps(work, STEPS, () => low < high)) {
      const middle = (low + high) >> 1;
      if (sorted[middle]!.span.start.offset <= site.start) low = middle + 1;
      else high = middle;
    }
    const found = sorted[low - 1];
    if (found === undefined || site.end > found.span.end.offset) return undefined;
    return { statement: found, file: site.file };
  };
}

/**
 * A file's outermost receiving statements outside every function, in source order, each statement charged as it is
 * pushed and as it is taken.
 */
function receiversIn(program: CoreProgram, file: number): Statement[] {
  program.work.charge(STEPS);
  const work = program.work;
  const found: Statement[] = [];
  // (an explicit stack, each list pushed in reverse, so the receivers come in source order)
  const stack: Statement[] = [];
  const pushed = (list: readonly Statement[]): void => {
    work.charge(STEPS);
    let left = list.length;
    for (const _ of steps(work, STEPS, () => left > 0)) {
      left -= 1;
      stack.push(list[left]!);
    }
  };
  pushed(program.identity.source.files[file]?.program.statements ?? []);
  for (const _ of steps(work, STEPS, () => stack.length > 0)) {
    const statement = stack.pop()!;
    if (statement.kind === "functionDeclaration") continue;
    if (RECEIVING.has(statement.kind)) found.push(statement);
    else pushed(nestedStatements(statement));
  }
  return found;
}

/** What a root statement's request takes of the function driver (`specialize.ts`): its closure rule, screen and run. */
export interface StatementDriver {
  readonly program: CoreProgram;
  readonly inventory: SourceInventory;
  /** The constraints outside every function in a file, by site. */
  readonly rootedIn: (file: number) => readonly Constraint[];
  /** The closure of the statement's calls (`specialize.ts`, `closureOf`), else why not. */
  readonly closureOf: (calls: readonly SourceCall[]) => Closure | string;
  /** The functions a request holds a declaration of: the members it copies and its stubs. */
  readonly copiedOf: (
    members: readonly FunctionSignature[],
    closure: Closure,
  ) => ReadonlySet<FunctionSignature["id"]>;
  /** Each member located and screened, all of them published parts; else why not. */
  readonly screened: (
    members: readonly FunctionSignature[],
    copied: ReadonlySet<FunctionSignature["id"]>,
    report?: ScreenReport,
  ) => Located[] | string;
  /**
   * The functions calls name, as the closure rule finds them: what a census's screen takes as copied where the closure
   * fails (none is copied there), so that a call of one is no reason of its own.
   */
  readonly calleesOf: (calls: readonly SourceCall[]) => ReadonlySet<FunctionSignature["id"]>;
  /** A closure's stubs for the statement's request (`specialize.ts`, `stubsOf`), else why not. */
  readonly stubsOf: (closure: Closure) => StubbedCallee[] | string;
  /** The one host value's name every request reads. */
  readonly hostOf: () => string;
  /** The host globals the parts read, which alone a request declares. */
  readonly globalsOf: (parts: readonly Statement[]) => string[];
  /** A charge of the compile's ledger, before a request's text is copied. */
  readonly debit: (units: number) => void;
  /** Whether this is the pass that builds the requests; the two before it build none (`specialize.ts`). */
  readonly building: () => boolean;
  /**
   * The functions a statement's request publishes, of which it claims, where it passes its screen in the first pass,
   * those no earlier owner claimed (`specialize.ts`, `ownerOf`).
   */
  readonly owns: (members: readonly FunctionSignature[], receiver: Receiver) => void;
  /** The request run, its units the compile's (`specialize.ts`, `RunRegion`). */
  readonly run: (request: RegionalRequest) => RegionalOutput | null;
}

/**
 * A root statement's one request (`README.md`, "The driver"): the statement, then the functions it calls and theirs by
 * the closure rule, the outer written `let`s it reads or stores declared again, all screened; else why not. With
 * `report`, every reason of each step goes to it, the steps going on past each, and no request is built.
 */
export function receive(
  driver: StatementDriver,
  receiver: Receiver,
  report?: ScreenReport,
): Specialized | string {
  driver.program.work.charge(STEPS);
  const { statement, file } = receiver;
  const { program } = driver;
  const work = program.work;
  const fail = failing(work, report);
  if (!RECEIVING.has(statement.kind) && fail.stop(`a ${statement.kind} that receives a result`, ""))
    return fail.first!;
  const start = statement.span.start.offset;
  const end = statement.span.end.offset;
  const calls = between(
    driver.inventory.rootCalls(file),
    (call) => {
      work.charge(STEPS);
      return call.call.span.start.offset;
    },
    (call) => {
      work.charge(STEPS);
      return call.call.span.end.offset;
    },
    start,
    end,
    work,
  );
  if (calls.length === 0 && fail.stop("no call in its statement", "")) return fail.first!;
  for (const call of each(work, STEPS, calls))
    if (call.within !== null && fail.stop(`a call in a ${call.within}`, "")) return fail.first!;
  const closure = driver.closureOf(calls);
  if (typeof closure === "string" && fail.stop(closure, "closure")) return fail.first!;
  const members = typeof closure === "string" ? [] : closure.published;
  const stubbed = typeof closure === "string" ? [] : closure.stubs;
  const copied =
    typeof closure === "string" ? driver.calleesOf(calls) : driver.copiedOf(members, closure);
  const located = driver.screened(members, copied, report);
  if (typeof located === "string" && fail.told(located)) return fail.first!;
  const theirs = new Set<PlaceId>();
  const named: FunctionSignature[] = [];
  for (const member of each(work, STEPS, members)) named.push(member);
  for (const stub of each(work, STEPS, stubbed)) named.push(stub.signature);
  for (const member of each(work, STEPS, named)) {
    for (const id of each(work, STEPS, member.parameters)) theirs.add(id);
    theirs.add(member.result);
  }
  const constraints = between(
    driver.rootedIn(file),
    (c) => {
      work.charge(STEPS);
      return c.site.start;
    },
    (c) => {
      work.charge(STEPS);
      return c.site.end;
    },
    start,
    end,
    work,
  );
  if (
    some(work, STEPS, constraints, (c) => c.region.kind !== "file") &&
    fail.stop("a block in its statement", "")
  )
    return fail.first!;
  const outer = screenStatement(
    {
      file,
      start,
      end,
      copied,
      theirs,
      constraints: passing(work, STEPS, constraints, (c) => c.region.kind === "file"),
      places: program.ownPlaces,
      work,
    },
    report,
  );
  if (typeof outer === "string") return fail.first ?? outer;
  if (fail.first !== null || typeof closure === "string" || typeof located === "string")
    return fail.first!;
  const stubs = driver.stubsOf(closure);
  if (typeof stubs === "string") {
    fail.stop(stubs, "closure");
    return fail.first!;
  }
  driver.owns(members, receiver);
  if (!driver.building()) return { parts: [], outputs: [] };
  const parts: Statement[] = [statement];
  for (const one of each(work, STEPS, located)) parts.push(one.declaration);
  // (the copied text, each part and a separator, debited before it is copied)
  let text = 0;
  for (const part of each(work, STEPS, parts))
    text += part.span.end.offset - part.span.start.offset + 1;
  driver.debit(text);
  const request = receivingRequest(
    program.work,
    program.files[file]!.path,
    program.files[file]!.source,
    statement,
    driver.globalsOf(parts),
    mapped(work, STEPS, located, (one) => ({
      declaration: one.declaration,
      text: program.files[one.file]!.source,
    })),
    driver.debit,
    outer,
    driver.hostOf(),
    stubs,
  );
  const output = driver.run(request);
  if (output === null) return "a region that ends";
  const answered: Specialized["parts"][number][] = [{ declaration: statement, file, at: 0 }];
  for (const [i] of each(work, STEPS, closure.published.entries()))
    answered.push({
      declaration: located[i]!.declaration,
      file: located[i]!.file,
      at: request.copies[i]!,
    });
  return { parts: answered, outputs: [output] };
}

/** The members of `sorted` (by `start`) that lie within [from, to], by a search for the first. */
function between<T>(
  sorted: readonly T[],
  start: (member: T) => number,
  end: (member: T) => number,
  from: number,
  to: number,
  work: CoreProgram["work"],
): T[] {
  work.charge(STEPS);
  let low = 0;
  let high = sorted.length;
  for (const _ of steps(work, STEPS, () => low < high)) {
    const middle = (low + high) >> 1;
    if (start(sorted[middle]!) < from) low = middle + 1;
    else high = middle;
  }
  const found: T[] = [];
  let at = low;
  for (const _ of steps(work, STEPS, () => at < sorted.length && start(sorted[at]!) <= to)) {
    if (end(sorted[at]!) <= to) found.push(sorted[at]!);
    at += 1;
  }
  return found;
}
