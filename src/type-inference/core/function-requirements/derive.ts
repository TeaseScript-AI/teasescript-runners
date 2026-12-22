// The derivation of a parameter's requirements from the graph: the values that depend on it inside the program, and
// one record for every use of each, by a closed table of uses; a use the table does not name is `unsupported`.
//
// A written type a dependent value is stored into is a requirement at that store, and never the end of the value's
// dependence: where the index follows the value on (a local variable's reads, a call's result, a parameter's own
// records), the later uses are recorded too; where it does not (a global, a part written through an owner, a speaker's
// field), the store is a fixed requirement only where the written type is one scalar kind (`decides`), which leaves
// nothing for the value to decide in later reads, and `unsupported` otherwise.
import type { Expression, Statement } from "../../../ast.js";
import type { Constraint, FunctionId, PlaceId, SourceSite, TypeTerm } from "../../graph.js";
import { writtenOf } from "../contract/terms.js";
import { type Consumption, type CoreProgram, siteKey } from "../program.js";
import { type OperandRule, operandRules, positionsOf } from "../slice-syntax/operand-rules.js";
import type { BodyRequirement, DirectRequirements, FormalRequirements } from "./model.js";

type Operation = Extract<Constraint, { readonly kind: "operation" }>;
type Call = Extract<Constraint, { readonly kind: "call" }>;

/**
 * The families whose instruction refuses, where it runs, an operand it does not take: the arithmetic and unary operators
 * (the runtime's rows, `operator-table.ts`), `and`, `or` and `not`, and `${...}`.
 */
const CHECKED_FAMILIES: ReadonlySet<string> = new Set([
  "operator",
  "unary",
  "logic",
  "interpolation",
]);
/** The comparisons that take any two values. */
const EQUALITIES: ReadonlySet<string> = new Set(["==", "!=", "case"]);
/** The ordering comparisons, whose instruction refuses an operand pair it has no row for (`operator-table.ts`). */
const ORDERINGS: ReadonlySet<string> = new Set(["<", "<=", ">", ">="]);
/** The families whose result is made from their operands' values: a dependent operand makes it dependent. */
const PASSING_FAMILIES: ReadonlySet<string> = new Set(["operator", "unary", "method"]);
/** A projection's steps as a written type names them: one collection step for an index, an iteration and an entry. */
const COLLECTION_STEPS: ReadonlySet<string> = new Set(["element", "entry", "index", "iteration"]);

/**
 * What the derivation reads besides the program's own indexes, made in one pass over the constraints for one analysis's
 * program (indexed: `CoreProgram.index`). Each parameter's closure then visits each dependent place once and each of
 * its consumptions once; every step is charged to `indexSteps`, so its work is the program's size plus, per
 * parameter, what depends on it.
 */
interface Derivation {
  readonly program: CoreProgram;
  /** How many stores write each place: a place with one is a copy of its one value. */
  readonly stores: ReadonlyMap<PlaceId, number>;
  /** The call each author function's argument is passed to. */
  readonly calls: ReadonlyMap<PlaceId, Call>;
  /** The values a store through a speaker's name puts into a built-in field with a domain (#2848). */
  readonly fields: ReadonlySet<PlaceId>;
  /** The assignments to each parameter (a default is no assignment: it runs only where a call leaves it out). */
  readonly assigned: ReadonlyMap<
    PlaceId,
    readonly Extract<Constraint, { readonly kind: "store" }>[]
  >;
  /** An operation's named argument's name, by its value. */
  readonly named: ReadonlyMap<PlaceId, string>;
  /** The targets each value is stored into as a list of elements (`addAll`), not as one element. */
  readonly elements: ReadonlyMap<PlaceId, ReadonlySet<PlaceId>>;
  /** Each command's operands by their expression, made on the first value read there. */
  readonly commands: Map<Statement, ReadonlyMap<Expression, readonly [string, OperandRule]>>;
}

function derivation(program: CoreProgram): Derivation {
  program.index();
  const stores = new Map<PlaceId, number>();
  const calls = new Map<PlaceId, Call>();
  const fields = new Set<PlaceId>();
  const assigned = new Map<PlaceId, Extract<Constraint, { readonly kind: "store" }>[]>();
  const named = new Map<PlaceId, string>();
  const elements = new Map<PlaceId, Set<PlaceId>>();
  for (const constraint of program.constraints) {
    program.work.charge("indexSteps");
    if (constraint.kind === "store") {
      if (constraint.how === "elements") {
        const into = elements.get(constraint.value);
        if (into === undefined) elements.set(constraint.value, new Set([constraint.into]));
        else into.add(constraint.into);
      }
      stores.set(constraint.into, (stores.get(constraint.into) ?? 0) + 1);
      const into = program.places[constraint.into]?.kind;
      if (into?.kind === "speakerProperty" && into.written !== null) fields.add(constraint.value);
      if (into?.kind === "parameter" && constraint.how !== "parameter default") {
        const list = assigned.get(constraint.into);
        if (list === undefined) assigned.set(constraint.into, [constraint]);
        else list.push(constraint);
      }
    } else if (constraint.kind === "call") {
      for (const argument of constraint.arguments) calls.set(argument, constraint);
      for (const named of constraint.named) calls.set(named.value, constraint);
    } else if (constraint.kind === "operation")
      for (const argument of constraint.named) {
        program.work.charge("indexSteps");
        named.set(argument.value, argument.name);
      }
  }
  return { program, stores, calls, fields, assigned, named, elements, commands: new Map() };
}

/** The requirements of one parameter of `fn`: its reads, then what depends on them, each place once. */
function formalOf(d: Derivation, fn: FunctionId, formal: PlaceId): FormalRequirements {
  const { program } = d;
  const records: BodyRequirement[] = [];
  const reached = new Set<PlaceId>([formal]);
  const pending: PlaceId[] = [formal];
  const depend = (place: PlaceId): void => {
    if (reached.has(place)) return;
    reached.add(place);
    pending.push(place);
  };
  const record = (value: PlaceId, site: SourceSite, requirement: Requirement): void => {
    program.work.charge("indexSteps");
    records.push({ formal, value, site, ...requirement });
  };
  // (an assignment makes the parameter's later reads another value's, which this index does not follow)
  for (const assignment of d.assigned.get(formal) ?? [])
    record(assignment.value, assignment.site, { form: "parameter-store", into: formal });
  for (let place = pending.pop(); place !== undefined; place = pending.pop())
    expand(d, place, place === formal, depend, record);
  return { fn, formal, records };
}

/**
 * One reached place's records (`record`) and the values that depend on it (`depend`). The parameter itself
 * (`parameter`) and a local variable are consumed by their reads alone.
 */
function expand(
  d: Derivation,
  place: PlaceId,
  parameter: boolean,
  depend: (place: PlaceId) => void,
  record: (value: PlaceId, site: SourceSite, requirement: Requirement) => void,
): void {
  const { program } = d;
  program.work.charge("indexSteps");
  const consumptions = program.consumersOf.get(place) ?? [];
  const kind = program.places[place]?.kind.kind;
  if (parameter || kind === "binding") {
    // a variable is consumed by its reads alone: each read is its value at that point
    for (const consumption of consumptions) {
      program.work.charge("indexSteps");
      const site =
        consumption.kind === "read" ? (program.places[consumption.occurrence]?.site ?? null) : null;
      if (consumption.kind !== "read" || site === null) {
        record(place, UNPLACED, unsupported(consumption));
        continue;
      }
      if (inHandler(d, site)) record(consumption.occurrence, site, { form: "captured" });
      else depend(consumption.occurrence);
    }
    return;
  }
  const site = program.places[place]?.site ?? null;
  // (an element or property written through a dependent owner, not read here: the owner's access is its record, and
  // what is stored there must agree with what the owner holds, a relation, unless a written type decides the place)
  if (consumptions.length === 0 && kind === "target" && d.stores.has(place)) {
    if (target(d, place).kind === "unwritten" && site !== null)
      record(place, site, { form: "relational", into: place });
    return;
  }
  if (consumptions.length === 0) {
    if (site !== null) record(place, site, unconsumed(d, site));
    return;
  }
  for (const consumption of consumptions) {
    program.work.charge("indexSteps");
    const found = use(d, place, site, consumption, depend);
    if (found !== null) record(place, found.site, found.requirement);
  }
}

/**
 * The record of one consumption of a dependent value (`site`: the value's own), or `null` where it only passes the
 * dependence on: to a copy, a literal holding it, a value made from it, a call's result.
 */
function use(
  d: Derivation,
  value: PlaceId,
  site: SourceSite | null,
  consumption: Consumption,
  depend: (place: PlaceId) => void,
): { readonly site: SourceSite; readonly requirement: Requirement } | null {
  const { program } = d;
  const at = (requirement: Requirement, where: SourceSite | null = site) =>
    where === null
      ? { site: UNPLACED, requirement: unsupported(consumption) }
      : { site: where, requirement };
  switch (consumption.kind) {
    case "store":
      return store(d, value, consumption, site, depend, at);
    case "operand":
      return at(
        operand(program, consumption.operation, consumption.index, consumption, depend),
        consumption.operation.site,
      );
    case "method": {
      const result = program.placeBySite.get(siteKey(consumption.site));
      const operation = result === undefined ? undefined : program.opOf.get(result);
      if (
        operation?.kind !== "operation" ||
        operation.receiver !== value ||
        operation.contract.family !== "method"
      )
        return at(unsupported(consumption), consumption.site);
      depend(operation.result);
      return at({ form: "operation", operation, operand: "receiver" }, consumption.site);
    }
    case "access":
      depend(consumption.step.into);
      return at(
        {
          form: "access",
          access: consumption.step,
          step: program.projOf.get(consumption.step.into)!.step,
        },
        consumption.step.site,
      );
    case "argument": {
      const parameter = program.callSites.get(consumption.call)!.formalOf(consumption.parameter);
      if (parameter === undefined) return at(unsupported(consumption));
      // (a call's result is the callee's, written or not: what the call gives may come from here)
      const call = d.calls.get(value);
      if (call !== undefined) depend(call.result);
      const type = writtenOf(program.place(parameter).kind);
      return at(
        type === null
          ? { form: "forwarded", parameter }
          : { form: "fixed-argument", parameter, type },
      );
    }
    case "return": {
      const type = writtenOf(program.place(program.functionOf(consumption.fn).result).kind);
      return at(
        type === null
          ? { form: "result", fn: consumption.fn }
          : { form: "fixed-return", fn: consumption.fn, type },
      );
    }
    case "part": {
      const made = program.opOf.get(consumption.result);
      if (made?.kind === "operation") {
        const name = d.named.get(value);
        if (name === undefined) return at(unsupported(consumption), made.site);
        return at(operand(program, made, name, consumption, depend), made.site);
      }
      // (`otherwise`'s sides and a default give the result; a `get`'s receiver and key are read by it)
      if (made?.kind === "get" && made.fallback !== value)
        return at(unsupported(consumption), made.site);
      if (made === undefined) return at(unsupported(consumption));
      depend(consumption.result);
      return null;
    }
    case "use":
      // (at the value itself, where the instruction that uses it refuses it, as the consumers' `ownSpan`)
      return at({ form: "use", what: consumption.what });
    case "other":
      // (a store through a speaker's name into a field with a domain: its store's record stands for it)
      if (d.fields.has(value)) return null;
      // (a saved value too: its save checks it against its key's type across the program, which this index does not hold)
      return at(unsupported(consumption));
    case "read":
      return at(unsupported(consumption));
    default:
      return unreachable(consumption);
  }
}

/** The record of a store of a dependent value, by the place it stores into. */
function store(
  d: Derivation,
  value: PlaceId,
  consumption: Extract<Consumption, { kind: "store" }>,
  site: SourceSite | null,
  depend: (place: PlaceId) => void,
  at: (
    requirement: Requirement,
    where?: SourceSite | null,
  ) => { readonly site: SourceSite; readonly requirement: Requirement },
): { readonly site: SourceSite; readonly requirement: Requirement } | null {
  const { program } = d;
  const { into } = consumption;
  const kind = program.place(into).kind;
  const alone = d.stores.get(into) === 1;
  switch (kind.kind) {
    case "binding":
      // (a written variable checks the value it takes and still holds it: a local's reads depend on it as a copy's do;
      // a global's are other code's, which this index does not follow)
      if (kind.written !== null) {
        if (kind.declared === "let" || kind.declared === "loop") depend(into);
        else if (!decides(kind.written)) return at(unsupported(consumption));
        return at({ form: "fixed-store", into, type: kind.written });
      }
      if (alone && (kind.declared === "let" || kind.declared === "loop")) {
        depend(into);
        return null;
      }
      return at({ form: "relational", into });
    case "speakerProperty":
      // (at the store's statement: the field's instruction checks the value where it sets the field)
      return kind.written === null || !decides(kind.written)
        ? at(unsupported(consumption))
        : at({ form: "fixed-store", into, type: kind.written }, statementSite(d, site));
    case "parameter":
      return at({ form: "parameter-store", into });
    case "cell":
    case "property":
      if (!alone) return at({ form: "relational", into });
      depend(kind.owner);
      return null;
    case "target": {
      // (`addAll` stores a list whose every element the target takes: two checks no one record holds)
      if (d.elements.get(value)?.has(into) === true) return at(unsupported(consumption));
      const found = target(d, into);
      // (later reads see the value stored, which this index does not follow through the owner)
      return at(
        found.kind === "unwritten"
          ? { form: "relational", into }
          : decides(found.type)
            ? { form: "fixed-store", into, type: found.type }
            : unsupported(consumption),
      );
    }
    default:
      return at(unsupported(consumption));
  }
}

/**
 * A store through a property or an element: the written type of the variable it reaches in place, at the path where
 * each step a collection's element (`stepOf`), `null` where a step reaches no one type (a union, an open part, a
 * property: a written type names no object's properties); `unwritten` where the variable has no written type, so the place's type is decided by stores
 * and this one relates to the others.
 */
function target(
  d: Derivation,
  into: PlaceId,
): { readonly kind: "unwritten" } | { readonly kind: "written"; readonly type: TypeTerm | null } {
  const { program } = d;
  const steps: string[] = [];
  let at = into;
  let projection = program.projOf.get(at);
  while (projection !== undefined) {
    program.work.charge("indexSteps");
    steps.push(COLLECTION_STEPS.has(projection.step.op) ? "element" : projection.step.stored);
    at = projection.owner;
    projection = program.projOf.get(at);
  }
  steps.reverse();
  const root = program.occurrenceOf.get(at);
  const written = root === undefined ? null : writtenOf(program.place(root).kind);
  if (written === null) return { kind: "unwritten" };
  let type: TypeTerm | null = written;
  for (const step of steps) {
    program.work.charge("indexSteps");
    if (type === null) break;
    type = stepOf(type, step);
  }
  return { kind: "written", type };
}

/** One step into a written type, read without a union: a collection's element; `null` for anything else. */
function stepOf(term: TypeTerm, step: string): TypeTerm | null {
  return (term.kind === "list" || term.kind === "set" || term.kind === "dict") && step === "element"
    ? term.element
    : null;
}

/** Whether a written type is one scalar kind: then every value it takes is that kind, whatever stored it. */
function decides(term: TypeTerm | null): term is TypeTerm {
  return term !== null && (term.kind === "atom" || term.kind === "restricted");
}

/** An operand's record by its operation's family; a family without a row is `unsupported`. */
function operand(
  program: CoreProgram,
  operation: Operation,
  operand: number | string,
  consumption: Consumption,
  depend: (place: PlaceId) => void,
): Requirement {
  const { family, name } = operation.contract;
  // (only the value a `say` shows takes every kind: its presentation's and pacing's instructions check them)
  if (family === "say")
    return operand === shownOf(program, operation)
      ? { form: "none", why: "said" }
      : unsupported(consumption);
  if (family === "typeTest") return { form: "none", why: "type test" };
  if (family === "comparison" && EQUALITIES.has(name)) return { form: "none", why: "equality" };
  if (!CHECKED_FAMILIES.has(family) && !(family === "comparison" && ORDERINGS.has(name)))
    return unsupported(consumption);
  if (PASSING_FAMILIES.has(family)) depend(operation.result);
  return { form: "operation", operation, operand };
}

/** The index of the value a `say` expression shows among its operands (`sayOperands`), `null` where none is found. */
function shownOf(program: CoreProgram, operation: Operation): number | null {
  const expression = program.exprAt(operation.site)?.expression;
  return expression?.kind === "sayExpression" ? (expression.presentation === null ? 0 : 1) : null;
}

/**
 * A dependent value nothing in the graph consumes: an expression statement's (discarded), a `say`'s shown value, a
 * command's operand (its instruction's rule), or one this index has no row for. Each is matched as written: one in
 * parentheses is `unsupported`, as is a value inside an expression the graph does not model.
 */
function unconsumed(d: Derivation, site: SourceSite): Requirement {
  const node = d.program.exprAt(site);
  const expression = node?.expression;
  const statement = node?.enclosing?.statement;
  if (expression === undefined || statement === undefined) return unsupported(null);
  if (statement.kind === "expressionStatement" && statement.expression === expression)
    return { form: "none", why: "discarded" };
  if (statement.kind === "sayStatement" && statement.value === expression)
    return { form: "none", why: "said" };
  const found = operandsOf(d, statement).get(expression);
  return found === undefined
    ? unsupported(null)
    : { form: "command", statement, position: found[0], rule: found[1] };
}

/** A command's operands that its table has a rule for, by their expression as written, read once per command. */
function operandsOf(
  d: Derivation,
  statement: Statement,
): ReadonlyMap<Expression, readonly [string, OperandRule]> {
  const known = d.commands.get(statement);
  if (known !== undefined) return known;
  const operands = new Map<Expression, readonly [string, OperandRule]>();
  const rules = operandRules(statement.kind);
  if (rules !== undefined)
    for (const [position, operand] of positionsOf(statement)) {
      d.program.work.charge("indexSteps");
      const rule = rules[position];
      if (rule !== undefined) operands.set(operand, [position, rule]);
    }
  d.commands.set(statement, operands);
  return operands;
}

/** The site of the statement a value stands in, or `null`. */
function statementSite(d: Derivation, site: SourceSite | null): SourceSite | null {
  const statement = site === null ? undefined : d.program.exprAt(site)?.enclosing?.statement;
  return statement === undefined || site === null
    ? null
    : { file: site.file, start: statement.span.start.offset, end: statement.span.end.offset };
}

/** Whether a read stands in a block a function or file registers, which runs later (a timer's, a button's). */
function inHandler(d: Derivation, site: SourceSite): boolean {
  const node = d.program.exprAt(site);
  return node !== null && d.program.flow.regions[node.region]?.kind === "handler";
}

/** A record without its parameter, value and site. */
type Requirement = BodyRequirement extends infer R
  ? R extends BodyRequirement
    ? Omit<R, "formal" | "value" | "site">
    : never
  : never;

/** The site of a use whose value has no site of its own: none in the collector's graph, `unsupported` if one comes. */
const UNPLACED: SourceSite = { file: -1, start: -1, end: -1 };

const unsupported = (consumption: Consumption | null): Requirement => ({
  form: "unsupported",
  consumption,
});

function unreachable(consumption: never): never {
  throw new Error(
    `A consumption the requirement index has no case for: ${JSON.stringify(consumption)}`,
  );
}

/**
 * The requirement at one consumption, without following dependencies. A transparent transfer (a local copy,
 * for example) has no record here, so a client that cannot follow it must hold it.
 */
export function immediateRequirements(program: CoreProgram) {
  const d = derivation(program);
  return (value: PlaceId, consumption: Consumption): Requirement | null => {
    const site = program.place(value).site;
    if (site === null) return null;
    if (inHandler(d, site)) return { form: "captured" };
    return use(d, value, site, consumption, () => {})?.requirement ?? null;
  };
}

/** Every parameter's requirements (ADR 0021 rule 1.5), in the order of the program's functions and their parameters. */
export function functionRequirements(program: CoreProgram): FormalRequirements[] {
  const d = derivation(program);
  const found: FormalRequirements[] = [];
  for (const signature of program.functions)
    for (const parameter of signature.parameters) {
      program.work.charge("indexSteps");
      found.push(formalOf(d, signature.id, parameter));
    }
  return found;
}

/** A record beyond a parameter's reads whose form is not `none`; one that stores into a parameter. */
const OPEN = 1;
const STORES = 2;

/**
 * Every parameter's own records, and what the records beyond its reads hold (`DirectRequirements`). A place beyond the
 * reads is expanded once for the program, however many parameters reach it, and its flags pass back to every place it
 * depends on in one walk, so the work is the program's size and each parameter's reads, not each parameter's reach.
 * Its records are those of `functionRequirements` (the same `expand`), its own in the same order.
 */
export function directRequirements(program: CoreProgram): DirectRequirements[] {
  const d = derivation(program);
  const flags = new Map<PlaceId, number>();
  const before = new Map<PlaceId, PlaceId[]>();
  const pending: PlaceId[] = [];
  const reach = (place: PlaceId): void => {
    if (flags.has(place)) return;
    flags.set(place, 0);
    pending.push(place);
  };
  const own: { fn: FunctionId; formal: PlaceId; records: BodyRequirement[]; beyond: PlaceId[] }[] =
    [];
  for (const signature of program.functions)
    for (const formal of signature.parameters) {
      program.work.charge("indexSteps");
      const records: BodyRequirement[] = [];
      const record = (value: PlaceId, site: SourceSite, requirement: Requirement): void => {
        program.work.charge("indexSteps");
        records.push({ formal, value, site, ...requirement });
      };
      for (const assignment of d.assigned.get(formal) ?? [])
        record(assignment.value, assignment.site, { form: "parameter-store", into: formal });
      const reads: PlaceId[] = [];
      expand(d, formal, true, (read) => reads.push(read), record);
      // (the last read first, as `formalOf`'s stack takes them)
      const beyond: PlaceId[] = [];
      for (const read of reads.reverse())
        expand(
          d,
          read,
          false,
          (place) => {
            beyond.push(place);
            reach(place);
          },
          record,
        );
      own.push({ fn: signature.id, formal, records, beyond });
    }
  for (let place = pending.pop(); place !== undefined; place = pending.pop()) {
    const from = place;
    expand(
      d,
      from,
      false,
      (next) => {
        const list = before.get(next);
        if (list === undefined) before.set(next, [from]);
        else list.push(from);
        reach(next);
      },
      (_value, _site, requirement) => {
        program.work.charge("indexSteps");
        const flag =
          (requirement.form === "none" ? 0 : OPEN) |
          (requirement.form === "parameter-store" ? STORES : 0);
        flags.set(from, flags.get(from)! | flag);
      },
    );
  }
  // (a flag passes back along each dependence once: a place is taken again only when it gains a flag, at most twice)
  const back: PlaceId[] = [];
  for (const [place, flag] of flags) {
    program.work.charge("indexSteps");
    if (flag !== 0) back.push(place);
  }
  for (let place = back.pop(); place !== undefined; place = back.pop()) {
    const flag = flags.get(place)!;
    for (const earlier of before.get(place) ?? []) {
      program.work.charge("indexSteps");
      const held = flags.get(earlier)!;
      if ((held | flag) === held) continue;
      flags.set(earlier, held | flag);
      back.push(earlier);
    }
  }
  return own.map(({ fn, formal, records, beyond }) => {
    let held = 0;
    for (const place of beyond) {
      program.work.charge("indexSteps");
      held |= flags.get(place)!;
    }
    return {
      fn,
      formal,
      records,
      open: (held & OPEN) !== 0,
      storesParameter: (held & STORES) !== 0,
    };
  });
}
