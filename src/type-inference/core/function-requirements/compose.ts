// The uses of a parameter without a written type, directly or through calls, that every call's actual fits or leaves
// unknown and its default fits (#2686, accepted record r4-466); every other use keeps its refusal by name, and a
// violating call publishes no error here (#4367). An actual reading another such parameter outside a test's guard region
// of it (a relay) stands for its values; a formal stored into, or whose read is stored into a parameter, is not admitted.
import { VALUE_KIND_NAMES } from "../../../values/value-kinds.js";
import type { FunctionId, PlaceId, SourceSite } from "../../graph.js";
import { fits } from "../admission/kinds.js";
import type { ItemTag } from "../items.js";
import { operatorRow, type Operator } from "../operator-table.js";
import { components, type Edge } from "../indexes/nesting/components.js";
import type { CoreProgram } from "../program.js";
import { directRequirements } from "./derive.js";
import type { BodyRequirement } from "./model.js";

/** What the analysis says of one actual or default at its own place. */
export type Judged =
  | { readonly kind: "known"; readonly tags: readonly ItemTag[] }
  | { readonly kind: "unknown" }
  | { readonly kind: "unjudged" };

export type Row =
  "condition" | "count" | "operator" | "written-store" | "written-return" | "written-argument";

const OPERATORS: ReadonlySet<string> = new Set(["+", "-", "*", "/", "%", "<", "<=", ">", ">="]);

export interface Verdict {
  readonly fn: FunctionId;
  readonly formal: PlaceId;
  readonly record: BodyRequirement;
  readonly row: Row;
  /** The read's site, where the use's diagnostic stands. */
  readonly read: SourceSite;
  /** The sites of the calls whose actual is unknown: their check stays at the use. */
  readonly unknown: readonly SourceSite[];
  /** Their actuals, in their own source order: a relayed one may stand before the call that carries it. */
  readonly unknownValues: readonly PlaceId[];
  /** A written store's or result's whole stored value (`storedSite`), where its diagnostic stands. */
  readonly whole?: SourceSite | null;
}

export interface Composition {
  readonly verdicts: readonly Verdict[];
  /** The formals every use of which is `none` or an admitted verdict, every actual and the default judged. */
  readonly covered: ReadonlySet<PlaceId>;
}

/** The calls of unknown actuals of a formal whose every other actual and default fit a use's domain. */
interface Fitted {
  readonly unknown: readonly SourceSite[];
  readonly unknownValues: readonly PlaceId[];
}

/**
 * A formal's calls, judged once: whether a known actual without kinds blocks every domain, the union of its known
 * actuals' kinds, and its calls of unknown actuals, one list every domain of the formal shares.
 */
interface Called {
  readonly blocked: boolean;
  readonly tags: ReadonlySet<ItemTag>;
  readonly fitted: Fitted;
}

/** A formal's own calls, judged once: their known kinds, their unknown and relayed calls, and its default's kinds. */
interface Local {
  readonly blocked: boolean;
  readonly tags: ReadonlySet<ItemTag>;
  /** Its calls of unknown actuals (`value`) and its calls relaying another formal's read (`producer`), as collected. */
  readonly calls: readonly LocalCall[];
  /** Its default's kinds, none without one; `null` where the default is not known, so it is relayed nowhere. */
  readonly gives: ReadonlySet<ItemTag> | null;
}

interface LocalCall {
  readonly site: SourceSite;
  readonly value: PlaceId | null;
  readonly producer: PlaceId | null;
}

/** What a formal's values give where it is relayed: their kinds, and the first unknown actual among them. */
interface Composed {
  readonly blocked: boolean;
  readonly tags: ReadonlySet<ItemTag>;
  readonly unknown: PlaceId | null;
}

interface Actual {
  readonly value: PlaceId;
  /** Its call's site, or its own where the call has none. */
  readonly site: SourceSite;
}

/**
 * The verdicts of every direct use of a parameter without a written type, with each call's actuals judged through
 * `judge` alone: every actual (but a relayed read, which stands for its formal's), default and fixed operand the
 * composition reads reaches the analysis only through it. A read in a test's guard region of it (`guarded`) is no
 * relay: it reaches `judge`, which leaves it unjudged (#2768).
 */
export function composeDirect(
  program: CoreProgram,
  judge: (value: PlaceId) => Judged,
  guarded: (value: PlaceId) => boolean,
): Composition {
  const verdicts: Verdict[] = [];
  const covered = new Set<PlaceId>();
  if (program.functions.length === 0) return { verdicts, covered };
  const actuals = new Map<PlaceId, Actual[]>();
  const calls = new Map<FunctionId, number>();
  for (const site of program.callSites.values()) {
    if (site.signature === undefined) continue;
    calls.set(site.call.fn, (calls.get(site.call.fn) ?? 0) + 1);
    const bound = site.actuals();
    program.work.charge("indexSteps", 1 + bound.size);
    // (the call's own site, which a warning names; the actual's where the call has none)
    const called = program.place(site.call.result).site;
    for (const [formal, value] of bound) {
      const place = program.place(value).site;
      if (place === null) continue;
      const list = actuals.get(formal) ?? [];
      list.push({ value, site: called ?? place });
      actuals.set(formal, list);
    }
  }
  const defaults = new Map<PlaceId, PlaceId>();
  for (const constraint of program.constraints) {
    program.work.charge("indexSteps");
    if (constraint.kind === "store" && constraint.how === "parameter default")
      defaults.set(constraint.into, constraint.value);
  }
  const judged = new Map<PlaceId, Judged>();
  const judgeOnce = (value: PlaceId): Judged => {
    let found = judged.get(value);
    if (found === undefined) judged.set(value, (found = judge(value)));
    return found;
  };
  // (whether an operator, in one operand order, takes some operand kind beside a peer kind by a row that does not
  // decide by value: by operator, order and peer kind, at most 9 × 2 × the value kinds, for this composition only)
  const taken = new Map<string, boolean>();
  const takesSome = (name: Operator, index: number, peer: ItemTag): boolean => {
    const key = `${name} ${index} ${peer}`;
    let found = taken.get(key);
    if (found === undefined) {
      program.work.charge("indexSteps", VALUE_KIND_NAMES.length);
      found = VALUE_KIND_NAMES.some((tag) => {
        const row = operatorRow(name, index === 0 ? [tag, peer] : [peer, tag]);
        return row !== undefined && !row.byValue;
      });
      taken.set(key, found);
    }
    return found;
  };
  // (a formal's domain, judged once: its uses of one row and peer kinds share the answer; a domain reads only the
  // formal's kind union, at most the value kinds, and the calls are walked once per formal; at most one entry a record)
  const fitted = new Map<string, Fitted | null>();
  // (a formal's kinds over all its calls, where every call binds it and the judge knows every actual: a joint pair is
  // judged on these alone, with no walk over the calls per pair)
  const kindSets = new Map<PlaceId, ReadonlySet<ItemTag> | null>();
  const kindsOf = (fn: FunctionId, formal: PlaceId): ReadonlySet<ItemTag> | null => {
    let found = kindSets.get(formal);
    if (found === undefined) {
      const own = actuals.get(formal) ?? [];
      program.work.charge("indexSteps", own.length);
      let tags: Set<ItemTag> | null = own.length === calls.get(fn) ? new Set() : null;
      for (const actual of own) {
        const j = judgeOnce(actual.value);
        if (tags === null || j.kind !== "known") {
          tags = null;
          break;
        }
        for (const tag of j.tags) tags.add(tag);
      }
      kindSets.set(formal, (found = tags));
    }
    return found;
  };
  const requirements = directRequirements(program);
  // (each function's formals as a set, made once: a joint operand's peer is found by membership, not a scan)
  const formalSets = new Map<FunctionId, ReadonlySet<PlaceId>>();
  const formalsOf = (fn: FunctionId): ReadonlySet<PlaceId> => {
    let found = formalSets.get(fn);
    if (found === undefined) {
      const parameters = program.functionOf(fn).parameters;
      program.work.charge("indexSteps", parameters.length);
      formalSets.set(fn, (found = new Set(parameters)));
    }
    return found;
  };
  // (first each formal's own calls, judged once and unassigned; a relayed read stands for its formal's values)
  const locals = new Map<PlaceId, Local>();
  const into = new Map<PlaceId, Edge<PlaceId>[]>();
  for (const { formal, records, storesParameter } of requirements) {
    const kind = program.place(formal).kind;
    if (kind.kind !== "parameter" || kind.written !== null) continue;
    // (a store into the formal: a use may hold a value no call passed)
    program.work.charge("indexSteps", records.length);
    if (storesParameter || records.some((r) => r.form === "parameter-store")) continue;
    const own = actuals.get(formal) ?? [];
    const defaultValue = defaults.get(formal);
    program.work.charge("indexSteps", own.length);
    // (the formal's calls once, in their order: a domain then reads only the union of their kinds)
    let judged = true;
    let blocked = false;
    const tags = new Set<ItemTag>();
    const calls: LocalCall[] = [];
    const relays: Edge<PlaceId>[] = [];
    for (const actual of own) {
      const producer = relayed(program, actual.value, guarded);
      if (producer !== null) {
        calls.push({ site: actual.site, value: null, producer });
        relays.push({ producer, weight: 0 });
        continue;
      }
      const j = judgeOnce(actual.value);
      if (j.kind === "unjudged") judged = false;
      else if (j.kind === "unknown")
        calls.push({ site: actual.site, value: actual.value, producer: null });
      else if (j.tags.length === 0) blocked = true;
      else for (const tag of j.tags) tags.add(tag);
    }
    let gives: ReadonlySet<ItemTag> | null = new Set();
    if (defaultValue !== undefined) {
      const j = judgeOnce(defaultValue);
      if (j.kind === "unjudged") judged = false;
      gives = j.kind === "known" && j.tags.length > 0 ? new Set(j.tags) : null;
    }
    if (!judged) continue;
    locals.set(formal, { blocked, tags, calls, gives });
    if (relays.length > 0) into.set(formal, relays);
  }
  const called = relay(program, locals, into);
  const eligible = new Set(called.keys());
  // (a formal whose every record is `none`, admitted, or a relay of its read: a relay's target decides it below)
  const complete = new Set<PlaceId>();
  const relaysTo = new Map<PlaceId, PlaceId[]>();
  for (const { fn, formal, records, open } of requirements) {
    if (!eligible.has(formal)) continue;
    const own = called.get(formal)!;
    const defaultValue = defaults.get(formal);
    // (a use beyond the formal's reads is no direct use: one that is not `none` leaves the formal uncovered)
    let whole = !open;
    for (const record of records) {
      program.work.charge("indexSteps");
      if (record.form === "none") continue;
      if (record.form === "forwarded" && relayed(program, record.value, guarded) === formal) {
        const from = relaysTo.get(record.parameter);
        if (from === undefined) relaysTo.set(record.parameter, [formal]);
        else from.push(formal);
        continue;
      }
      const verdict = direct(
        program,
        fn,
        formal,
        record,
        own,
        defaultValue,
        judgeOnce,
        eligible,
        defaults,
        formalsOf,
        takesSome,
        fitted,
        kindsOf,
      );
      if (verdict === null) whole = false;
      else verdicts.push({ ...verdict, whole: storedSite(program, record) });
    }
    if (whole) complete.add(formal);
  }
  // (covered: complete, and every formal it relays to covered; a relay into a formal not covered uncovers its
  // relayers, each once, back along the relays: the largest such set, so a cycle of complete formals stays covered)
  for (const formal of complete) {
    program.work.charge("indexSteps");
    covered.add(formal);
  }
  const lost: PlaceId[] = [];
  for (const target of relaysTo.keys()) {
    program.work.charge("indexSteps");
    if (!covered.has(target)) lost.push(target);
  }
  for (let target = lost.pop(); target !== undefined; target = lost.pop())
    for (const from of relaysTo.get(target) ?? []) {
      program.work.charge("indexSteps");
      if (covered.delete(from)) lost.push(from);
    }
  return { verdicts, covered };
}

/** A read of a parameter without a written type outside its tests' guard regions: the formal it relays, else `null`. */
function relayed(
  program: CoreProgram,
  value: PlaceId,
  guarded: (value: PlaceId) => boolean,
): PlaceId | null {
  const formal = program.occurrenceOf.get(value);
  if (formal === undefined) return null;
  const kind = program.place(formal).kind;
  return kind.kind === "parameter" && kind.written === null && !guarded(value) ? formal : null;
}

/**
 * Each formal's calls with its relays composed (`Called`), where its own calls, its default and every formal relayed
 * into it are judged, by the relays' components, producers first (`components`): a component's members share one union
 * of kinds, and a relayed formal's default must be known. A relaying call carrying an unknown is listed among the
 * formal's unknown calls, with the first unknown actual reaching it, whose provenance the use's warning gives.
 */
function relay(
  program: CoreProgram,
  locals: ReadonlyMap<PlaceId, Local>,
  into: ReadonlyMap<PlaceId, readonly Edge<PlaceId>[]>,
): Map<PlaceId, Called> {
  const called = new Map<PlaceId, Called>();
  // (what a formal gives the formals it is relayed to: its values and its default's kinds; `null` where not taken)
  const gives = new Map<PlaceId, Composed | null>();
  for (const [formal, local] of locals)
    if (!into.has(formal)) {
      program.work.charge("indexSteps");
      called.set(formal, {
        blocked: local.blocked,
        tags: local.tags,
        fitted: fittedOf(program, local.calls, () => null),
      });
    }
  for (const component of components(program.work, into)) {
    program.work.charge("indexSteps", component.length);
    const members = new Set(component);
    let taken = true;
    const value: { blocked: boolean; tags: Set<ItemTag>; unknown: PlaceId | null } = {
      blocked: false,
      tags: new Set(),
      unknown: null,
    };
    const join = (from: Composed): void => {
      program.work.charge("indexSteps", 1 + from.tags.size);
      value.blocked ||= from.blocked;
      for (const tag of from.tags) value.tags.add(tag);
      value.unknown = earlier(program, value.unknown, from.unknown);
    };
    for (const member of component) {
      const local = locals.get(member);
      if (local === undefined) {
        taken = false;
        break;
      }
      let unknown: PlaceId | null = null;
      program.work.charge("indexSteps", local.calls.length);
      for (const call of local.calls) unknown = earlier(program, unknown, call.value);
      join({ blocked: local.blocked, tags: local.tags, unknown });
      for (const edge of into.get(member) ?? []) {
        program.work.charge("indexSteps");
        const from = members.has(edge.producer)
          ? locals.get(edge.producer)!.gives === null
            ? null
            : { blocked: false, tags: locals.get(edge.producer)!.gives!, unknown: null }
          : (gives.get(edge.producer) ?? null);
        if (from === null) {
          taken = false;
          break;
        }
        join(from);
      }
      if (!taken) break;
    }
    // (a member's default reaches it again through the component only where the component is a cycle)
    for (const member of component) {
      program.work.charge("indexSteps");
      const local = locals.get(member);
      if (!taken || local === undefined) {
        gives.set(member, null);
        continue;
      }
      if (into.has(member)) {
        const composed: Composed = {
          blocked: value.blocked,
          tags: value.tags,
          unknown: value.unknown,
        };
        called.set(member, {
          blocked: value.blocked,
          tags: value.tags,
          fitted: fittedOf(program, local.calls, (producer) =>
            members.has(producer) ? composed.unknown : (gives.get(producer)?.unknown ?? null),
          ),
        });
      }
      const own = called.get(member);
      if (local.gives !== null && own !== undefined)
        program.work.charge("indexSteps", own.tags.size + local.gives.size);
      gives.set(
        member,
        local.gives === null || own === undefined
          ? null
          : {
              blocked: own.blocked,
              tags: new Set([...own.tags, ...local.gives]),
              unknown: own.fitted.unknownValues[0] ?? null,
            },
      );
    }
  }
  return called;
}

/** Of two unknown actuals, the one earlier in source order; either where the other is `null`. */
function earlier(program: CoreProgram, a: PlaceId | null, b: PlaceId | null): PlaceId | null {
  if (a === null || b === null) return a ?? b;
  return sourceOrder(program, a, b) <= 0 ? a : b;
}

function sourceOrder(program: CoreProgram, a: PlaceId, b: PlaceId): number {
  const x = program.place(a).site!;
  const y = program.place(b).site!;
  return x.file - y.file || x.start - y.start || a - b;
}

/**
 * A formal's calls of unknown actuals: a call whose actual is unknown, or that relays a formal some of whose calls are,
 * by the first such actual (`unknownOf`).
 */
function fittedOf(
  program: CoreProgram,
  calls: readonly LocalCall[],
  unknownOf: (producer: PlaceId) => PlaceId | null,
): Fitted {
  program.work.charge("indexSteps", calls.length);
  const found: [SourceSite, PlaceId][] = [];
  for (const call of calls) {
    const value = call.producer === null ? call.value : unknownOf(call.producer);
    if (value !== null) found.push([call.site, value]);
  }
  // (in source order: the program's calls are not, a function's body after the top level; each comparison charged)
  found.sort(([a], [b]) => {
    program.work.charge("indexSteps");
    return a.file - b.file || a.start - b.start;
  });
  program.work.charge("indexSteps", found.length);
  const unknown = found.map(([site]) => site);
  const unknownValues = found
    .map(([, value]) => value)
    .sort((a, b) => {
      program.work.charge("indexSteps");
      return sourceOrder(program, a, b);
    });
  return { unknown, unknownValues };
}

/** A written store's or result's whole stored value: the `let`'s initializer, the assignment's or the `return`'s. */
function storedSite(program: CoreProgram, record: BodyRequirement): SourceSite | null {
  if (record.form !== "fixed-store" && record.form !== "fixed-return") return null;
  const site = program.place(record.value).site;
  const statement = site === null ? undefined : program.exprAt(site)?.enclosing?.statement;
  const value =
    statement?.kind === "letStatement"
      ? statement.initializer
      : statement?.kind === "assignmentStatement" || statement?.kind === "returnStatement"
        ? statement.value
        : null;
  if (site === null || value === null || value === undefined) return null;
  return { file: site.file, start: value.span.start.offset, end: value.span.end.offset };
}

/**
 * The verdict of one record of a direct read, or `null` where no row takes it: every actual fits its row or is unknown
 * (its check stays at the use), and the default fits. A call that violates it leaves the use refused by name.
 */
function direct(
  program: CoreProgram,
  fn: FunctionId,
  formal: PlaceId,
  record: BodyRequirement,
  own: Called,
  defaultValue: PlaceId | undefined,
  judge: (value: PlaceId) => Judged,
  eligible: ReadonlySet<PlaceId>,
  defaults: ReadonlyMap<PlaceId, PlaceId>,
  formalsOf: (fn: FunctionId) => ReadonlySet<PlaceId>,
  takesSome: (name: Operator, index: number, peer: ItemTag) => boolean,
  fitted: Map<string, Fitted | null>,
  kindsOf: (fn: FunctionId, formal: PlaceId) => ReadonlySet<ItemTag> | null,
): Verdict | null {
  if (program.occurrenceOf.get(record.value) !== formal) return null;
  const read = program.place(record.value).site;
  if (read === null) return null;
  let row: Row;
  // (the domain's name: the row, an operator's order and peer kinds, a written type)
  let shape: string;
  let domain: (tag: ItemTag) => boolean | null;
  if (record.form === "use" && record.what === "condition") {
    row = shape = "condition";
    domain = (tag) => tag === "boolean";
  } else if (record.form === "use" && record.what === "count") {
    row = shape = "count";
    domain = (tag) => tag === "integer";
  } else if (
    record.form === "operation" &&
    typeof record.operand === "number" &&
    record.operation.arguments.length === 2 &&
    OPERATORS.has(record.operation.contract.name) &&
    (record.operation.contract.family === "operator" ||
      record.operation.contract.family === "comparison")
  ) {
    row = "operator";
    const index = record.operand;
    const peer = record.operation.arguments[1 - index]!;
    // EVIDENCE: the row above restricts the contract name to OPERATORS.
    const name = record.operation.contract.name as Operator;
    const peerFormal = program.occurrenceOf.get(peer);
    const joint = peerFormal !== undefined && formalsOf(fn).has(peerFormal) ? peerFormal : null;
    if (joint === formal) return null;
    if (joint !== null)
      return jointVerdict(
        program,
        fn,
        formal,
        record,
        index,
        joint,
        name,
        eligible,
        defaults,
        read,
        fitted,
        kindsOf,
      );
    const j = judge(peer);
    if (j.kind !== "known") return null;
    const peers = j.tags;
    // (every peer kind takes some operand kind by a row that does not decide by value: else no actual fits, and an
    // unknown one's check at the use could pass none)
    program.work.charge("indexSteps", peers.length);
    if (!peers.every((other) => takesSome(name, index, other))) return null;
    shape = `${name} ${index} ${[...peers].sort().join(" ")}`;
    domain = (tag) => {
      let any = false;
      let every = true;
      for (const other of peers) {
        const found = operatorRow(name, index === 0 ? [tag, other] : [other, tag]);
        if (found === undefined) every = false;
        else if (found.byValue) return null;
        else any = true;
      }
      return every ? true : any ? null : false;
    };
  } else if (
    (record.form === "fixed-store" || record.form === "fixed-return") &&
    record.type.kind === "atom" &&
    (record.form === "fixed-return" || program.place(record.into).kind.kind === "binding")
  ) {
    const ref = record.type.name;
    row = record.form === "fixed-store" ? "written-store" : "written-return";
    shape = `fixed ${ref}`;
    domain = (tag) => fits(tag, ref, true);
  } else if (record.form === "fixed-argument" && record.type.kind === "atom") {
    const ref = record.type.name;
    row = "written-argument";
    shape = `fixed ${ref}`;
    domain = (tag) => fits(tag, ref, true);
  } else return null;
  const entry = `${formal} ${shape}`;
  let fit = fitted.get(entry);
  if (fit === undefined)
    fitted.set(entry, (fit = fitCalls(program, own, defaultValue, judge, domain)));
  return fit === null ? null : { fn, formal, record, row, read, ...fit };
}

/**
 * A formal's calls against a domain: every known actual's kinds a fit, and the default a fit; then its calls of unknown
 * actuals, listed once for every domain; else `null`. Each call's kinds lie within the union, so each known call fits
 * exactly where every kind of the union does.
 */
function fitCalls(
  program: CoreProgram,
  own: Called,
  defaultValue: PlaceId | undefined,
  judge: (value: PlaceId) => Judged,
  domain: (tag: ItemTag) => boolean | null,
): Fitted | null {
  if (own.blocked) return null;
  // (one step a kind, at most the value kinds; a violation, or kinds of which some fit and some not, is `null`)
  program.work.charge("indexSteps", own.tags.size);
  for (const tag of own.tags) if (domain(tag) !== true) return null;
  if (defaultValue !== undefined) {
    const j = judge(defaultValue);
    // (the default once, at the function, live or not; an unknown default is not taken)
    if (
      j.kind !== "known" ||
      j.tags.length === 0 ||
      j.tags.some((tag) => domain(tag) !== true) ||
      program.place(defaultValue).site === null
    )
      return null;
  }
  return own.fitted;
}

/**
 * A joint operator's verdict, on the two formals' kinds over all their calls, with no walk over the calls per pair:
 * every call binds both to known actuals, neither has a default, and every kind of the one beside every kind of the
 * other has a row that does not decide by value. Each call's own pair lies within that product, so it fits too.
 */
function jointVerdict(
  program: CoreProgram,
  fn: FunctionId,
  formal: PlaceId,
  record: BodyRequirement,
  index: number,
  joint: PlaceId,
  name: Operator,
  eligible: ReadonlySet<PlaceId>,
  defaults: ReadonlyMap<PlaceId, PlaceId>,
  read: SourceSite,
  fitted: Map<string, Fitted | null>,
  kindsOf: (fn: FunctionId, formal: PlaceId) => ReadonlySet<ItemTag> | null,
): Verdict | null {
  if (!eligible.has(joint) || defaults.has(formal) || defaults.has(joint)) return null;
  const entry = `${formal} ${joint} ${name} ${index}`;
  let fit = fitted.get(entry);
  if (fit === undefined) {
    const mine = kindsOf(fn, formal);
    const theirs = kindsOf(fn, joint);
    fit = mine === null || theirs === null ? null : jointFit(program, mine, theirs, index, name);
    fitted.set(entry, fit);
  }
  return fit === null ? null : { fn, formal, record, row: "operator", read, ...fit };
}

/** Whether every kind of the one formal beside every kind of the other has a row that does not decide by value. */
function jointFit(
  program: CoreProgram,
  mine: ReadonlySet<ItemTag>,
  theirs: ReadonlySet<ItemTag>,
  index: number,
  name: Operator,
): Fitted | null {
  program.work.charge("indexSteps", mine.size * theirs.size);
  for (const a of mine)
    for (const b of theirs) {
      const row = operatorRow(name, index === 0 ? [a, b] : [b, a]);
      if (row === undefined || row.byValue) return null;
    }
  return { unknown: [], unknownValues: [] };
}
