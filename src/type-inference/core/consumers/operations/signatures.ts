import { dictMethod } from "../../../../dict-operations.js";
import { LIST_METHODS, listMethod, type ListParameterKind } from "../../../../list-methods.js";
import { isTextMethod, TEXT_METHODS, type TextParameterKind } from "../../../../text-operations.js";
import {
  orderedFamily,
  VALUE_KIND_NAMES,
  VALUE_KINDS,
  type ValueKind,
} from "../../../../values/value-kinds.js";
import type { PlaceId, SourceSite } from "../../../graph.js";
import { isExternal, isOpaque, requiredKind } from "../../admission.js";
import type { Consumers } from "../../consumers.js";
import { REFERENCE } from "../../contract.js";
import { labelBelow } from "../../contract/labels.js";
import { keptParts, keptSteps, READ_DEPTH_LIMIT } from "../../budget.js";
import type { FlowNode } from "../../flow-graph.js";
import { type Item, type ItemTag } from "../../items.js";
import { listCall } from "../../slice-syntax/list-call.js";
import { propertyStep, type ValueConstraint } from "../../program.js";
import { partsChange } from "../../program-syntax.js";
import { propertyNames } from "../../property-names.js";
import { offendingKinds, type DiagnosticRule, type SortedField } from "../../result.js";
import { error } from "../reports/diagnostics.js";
import { hasMethod } from "../kinds.js";
import {
  domainItems,
  keyLabel,
  kindsOf,
  namedPropertyStep,
  ownSpan,
  quietKinds,
  receiverKinds,
  shownLabel,
} from "../names.js";
import { lacksProperty } from "./absences.js";
import { consume } from "./operands.js";
import { obligation, warning } from "../reports/warnings.js";

// A built-in method's arguments and the elements it reads, against what its signature takes.

type Takes = Extract<DiagnosticRule, { rule: "argument" }>["takes"];

/** What a text method's parameter takes, by its kind (`TextParameter`): a position or a count is a whole number. */
const TEXT_TAKES: Readonly<Record<TextParameterKind, Takes | null>> = {
  text: "text",
  regex: "regex",
  textOrRegex: "textOrRegex",
  position: "integer",
  count: "integer",
};

/**
 * What a list's or set's method's parameter takes, by its kind (`ListParameter`), `null` for no check here: a `value`
 * takes anything; an `index` and a `count` are checked in `operations.ts`, by the method's name (`removeAt`, `take`,
 * `takeLast`; `get` by its constraint), so a new method with one is added there, or its argument goes unchecked.
 */
const LIST_TAKES: Readonly<Record<ListParameterKind, Takes | null>> = {
  value: null,
  list: "list",
  collection: "collection",
  index: null,
  count: null,
  text: "text",
};

/** The kinds each `Takes` is. */
const KINDS: Readonly<Record<Takes, readonly ValueKind[]>> = {
  text: ["string"],
  regex: ["regex"],
  textOrRegex: ["string", "regex"],
  integer: ["integer"],
  boolean: ["boolean"],
  list: ["list"],
  collection: ["list", "set"],
};

/** The kinds whose methods' contracts type their arguments: text, lists, sets and dicts. */
const RECEIVERS: readonly ValueKind[] = ["string", "list", "set", "dict"];

/**
 * What argument `position` of the method `name` takes on a receiver of `kind`, from the method's contract: a `Takes`,
 * `null` for any value (or one another check owns: a whole number, a dict key), or `undefined` where a receiver of the
 * kind has no such method or parameter.
 */
function takes(kind: ValueKind, name: string, position: number): Takes | null | undefined {
  if (kind === "string") {
    if (!isTextMethod(name)) return undefined;
    const parameter = TEXT_METHODS[name].parameters[position];
    return parameter === undefined ? undefined : TEXT_TAKES[parameter.kind];
  }
  if (kind === "list" || kind === "set") {
    const method = listMethod(name);
    if (method === undefined || !method.receivers.includes(kind)) return undefined;
    const parameter = method.parameters[position];
    return parameter === undefined ? undefined : LIST_TAKES[parameter.kind];
  }
  if (kind === "dict")
    return dictMethod(name)?.parameters[position] === undefined ? undefined : null;
  return undefined;
}

/** The name of argument `position` of `name` on a receiver of `kind`, as its contract calls it. */
function parameterName(kind: ValueKind, name: string, position: number): string {
  if (kind === "string" && isTextMethod(name))
    return TEXT_METHODS[name].parameters[position]?.name ?? "";
  return listMethod(name)?.parameters[position]?.name ?? "";
}

/**
 * Each argument of a method against what its contract takes on every kind its receiver may be, an unknown receiver
 * any kind that has the method (only text has `startsWith`): an argument is checked where every such kind takes only
 * some kinds; one that a kind takes whatever it is, or that a reference's runtime members take, is quiet.
 */
export function methodArguments(
  walk: Consumers,
  c: Extract<ValueConstraint, { kind: "operation" }>,
  node: FlowNode,
): void {
  if (c.receiver === null || c.arguments.length === 0) return;
  const { name } = c.contract;
  const items = receiverKinds(walk, c.receiver, node);
  if (items.some((item) => REFERENCE.has(item.tag))) return;
  const kinds = new Set<ValueKind>();
  for (const item of items)
    if (item.tag === "unknown") for (const kind of RECEIVERS) kinds.add(kind);
    else if (item.tag !== "null" && item.tag !== "empty") kinds.add(item.tag);
  const having = [...kinds].filter((kind) => hasMethod(kind, name));
  c.arguments.forEach((argument, position) => {
    const taking = having.flatMap((kind) => {
      const taken = takes(kind, name, position);
      return taken === undefined ? [] : [[kind, taken] as const];
    });
    if (taking.length === 0 || taking.some(([, taken]) => taken === null)) return;
    const domain = [...new Set(taking.flatMap(([, taken]) => KINDS[taken!]))];
    // (the first contract's word for what it takes, which a fix converts to)
    const [kind, taken] = taking[0]!;
    const parameter = parameterName(kind, name, position);
    const rule: DiagnosticRule = {
      rule: "argument",
      callee: name,
      parameter,
      domain,
      takes: taken!,
    };
    consume(walk, argument, node, c.site, {
      need: new Set(domain),
      against: domain,
      what: `the ${parameter} of ${name}`,
      rule,
      whole: taking.every(([, each]) => each === "integer"),
    });
  });
}

/** The true or false options of a list's method (`ListOption`); a `property` is the elements' (`methodElements`). */
export function methodOptions(
  walk: Consumers,
  c: Extract<ValueConstraint, { kind: "operation" }>,
  node: FlowNode,
): void {
  const { name } = c.contract;
  for (const argument of c.named) {
    const option = listMethod(name)?.options?.find((each) => each.name === argument.name);
    if (option?.kind !== "boolean") continue;
    consume(walk, argument.value, node, c.site, {
      need: new Set(KINDS.boolean),
      against: KINDS.boolean,
      what: `the ${option.name} of ${name}`,
      rule: {
        rule: "argument",
        callee: name,
        parameter: option.name,
        domain: KINDS.boolean,
        takes: "boolean",
      },
    });
  }
}

const NOT_NULL: ReadonlySet<ItemTag> = new Set(VALUE_KIND_NAMES.filter((kind) => kind !== "null"));

/**
 * The list an `addAll` takes, where it may be `null`: V30 §13's null error, at the argument. What its elements are, and
 * an unknown beside the `null`, is the store's to judge (`stores`); a known value that is no list, the route's
 * (`NOT_A_LIST`).
 */
export function addedList(walk: Consumers, value: PlaceId, node: FlowNode, site: SourceSite): void {
  if (!walk.valueItems(value, node, []).some((item) => item.tag === "null")) return;
  const { name, parameters } = LIST_METHODS.addAll;
  consume(walk, value, node, site, {
    need: NOT_NULL,
    against: KINDS.list,
    what: `the ${parameters[0].name} of ${name}`,
    rule: {
      rule: "argument",
      callee: name,
      parameter: parameters[0].name,
      domain: KINDS.list,
      takes: "list",
    },
    known: true,
  });
}

/** Whether `join` shows an element of this kind (V30 §16): one `${...}` shows on its own. */
function shows(tag: ItemTag): boolean {
  return tag !== "empty" && tag !== "unknown" && VALUE_KINDS[tag].shown !== null;
}

/** Whether `sort` orders an element of this kind: one of an ordered type (`orderedFamily`). */
function orders(tag: ItemTag): boolean {
  return tag !== "empty" && tag !== "unknown" && orderedFamily(tag) !== undefined;
}

/** The ordered types of these kinds, each kind's family (a whole number is a number), each once. */
function families(tags: readonly ItemTag[]): ItemTag[] {
  const found = new Set<ItemTag>();
  for (const tag of tags) {
    const family = tag === "empty" || tag === "unknown" ? undefined : orderedFamily(tag);
    if (family !== undefined) found.add(family);
  }
  return [...found];
}

/** What a method reads of each element: at which path, which kinds it takes there, and its rule's `field`. */
interface ElementRead {
  readonly path: readonly string[];
  readonly fits: (tag: ItemTag) => boolean;
  /** Whether what it reads must be of one ordered type (`families`). */
  readonly oneType: boolean;
  /** Its rule's `field`, made only for a diagnostic. */
  readonly field?: () => SortedField;
}

/**
 * The elements a list's `join` or `sort` reads, at the call: `join` shows each (TSV042), `sort` orders them, all of one
 * ordered type, or with `by:` the property it names of each, which must then be an object with that property (V30 §15,
 * §16).
 */
export function methodElements(
  walk: Consumers,
  c: Extract<ValueConstraint, { kind: "operation" }>,
  node: FlowNode,
): void {
  const { name } = c.contract;
  if (c.receiver === null || (name !== "join" && name !== "sort")) return;
  const receiver: PlaceId = c.receiver;
  // (the elements of a receiver the core cannot know are the runtime's, its member check owning the call, but where its
  // type admits a list: then the elements that admits, `domainItems`)
  const kinds = receiverKinds(walk, receiver, node);
  if (
    !kinds.some((item) => item.tag === "list") &&
    !domainItems(walk, receiver, node, []).some((item) => item.tag === "list")
  )
    return;
  const call = walk.pass.program.syntaxAt(c.site);
  const read = call?.kind === "callExpression" ? listCall(call) : null;
  const by = read?.problem === null ? read.by : null;
  if (by === null) {
    const fits = name === "join" ? shows : orders;
    elementKinds(walk, c, receiver, node, { path: ["element"], fits, oneType: name === "sort" });
    return;
  }
  const field = (lacks: SortedField["lacks"]) => (): SortedField => {
    if (lacks === null) return { name: by.name, lacks, properties: [] };
    const start = { value: receiver, path: ["element"] };
    const suggested = { suggested: true } as const;
    const found = propertyNames(walk.pass, (work) => walk.solve(work), start, suggested);
    return { name: by.name, lacks, properties: [...found] };
  };
  const objects = { path: ["element"], fits: isObject, oneType: false, field: field("object") };
  if (!elementKinds(walk, c, receiver, node, objects)) return;
  const path = ["element", namedPropertyStep(by.name)];
  const lacks = lacksProperty(
    walk,
    { value: receiver, rest: ["element"] },
    { value: receiver, rest: path },
    kindsOf(walk, receiver, node, ["element"]),
    node,
  );
  if (lacks === null) {
    elementKinds(walk, c, receiver, node, {
      path,
      fits: orders,
      oneType: true,
      field: field(null),
    });
    return;
  }
  const rule: DiagnosticRule = {
    rule: "elements",
    callee: "sort",
    receiver: walk.pass.program.textAt(ownSpan(walk, receiver, c.site)),
    families: [],
    field: field("property")(),
  };
  // (a list emptied in a way that keeps its element type still lacks the property, V30 §16)
  const lasting = lacks.every ? lastingItems(walk, c, receiver, ["element"]) : null;
  if (lasting?.every((item) => item.tag !== "empty" || item.keptType === true) === true) {
    const { start: from, end } = by.span;
    error(
      walk,
      "member-read",
      { file: c.site.file, start: from.offset, end: end.offset },
      rule,
      [],
    );
    return;
  }
  warning(
    walk,
    "member-read",
    c.site,
    lacks.item,
    obligation(
      "operand",
      c.site,
      shownLabel(walk, labelBelow(keyLabel(walk, receiver), "element"))(),
      ["non-null"],
      `check that each element has .${by.name} at .sort() when it runs`,
    ),
    rule,
    [],
  );
}

/**
 * All that may stand at `path` below the list as its `sort` with options runs, whichever of the script's stores ran
 * before it; `null` where the analysis does not know all, or the call itself may first change something (V30 §5). Only a
 * misfit of all of it is an error (V30 §13): any other is a warning, and the run's to check.
 */
function lastingItems(
  walk: Consumers,
  c: Extract<ValueConstraint, { kind: "operation" }>,
  receiver: PlaceId,
  path: readonly string[],
): readonly Item[] | null {
  const call = walk.pass.program.syntaxAt(c.site);
  if (call?.kind !== "callExpression" || partsChange(call)) return null;
  const items = walk.run(walk.pass.contract.contractOfValueAt(receiver, path));
  const open = (item: Item): boolean =>
    item.tag === "unknown" || item.guarded === true || item.fromExternal === true;
  return items.length === 0 || items.some(open) ? null : items;
}

/** Whether a `sort` with options surely meets an element, and none that fits at `path`. */
function neverFits(
  walk: Consumers,
  c: Extract<ValueConstraint, { kind: "operation" }>,
  receiver: PlaceId,
  { path, fits }: ElementRead,
): boolean {
  const elements = lastingItems(walk, c, receiver, ["element"]);
  if (elements === null || elements.some((item) => item.tag === "empty")) return false;
  const read = path.length === 1 ? elements : lastingItems(walk, c, receiver, path);
  return read !== null && !read.some((item) => fits(item.tag));
}

function isObject(tag: ItemTag): boolean {
  return tag === "object";
}

/** What a method reads of a list's elements against the kinds it takes there; whether all are known to fit. */
function elementKinds(
  walk: Consumers,
  c: Extract<ValueConstraint, { kind: "operation" }>,
  receiver: PlaceId,
  node: FlowNode,
  read: ElementRead,
): boolean {
  const { name } = c.contract;
  const { path, fits, oneType, field } = read;
  const quiet = quietKinds(walk, receiver, path);
  if (quiet !== null && quiet.every(fits) && (!oneType || families(quiet).length <= 1)) {
    walk.skip(receiver);
    return true;
  }
  walk.pass.program.work.charge("checks");
  const items = domainItems(walk, receiver, node, path);
  const unfit = items.filter((item) =>
    item.tag === "unknown" ? isOpaque(item) || isExternal(item) : !fits(item.tag),
  );
  // (`sort`: elements of two ordered types, which no run compares)
  const mixed = oneType && unfit.length === 0 ? families(items.map((item) => item.tag)) : [];
  if (unfit.length === 0 && mixed.length <= 1) return true;
  const text = walk.pass.program.textAt(ownSpan(walk, receiver, c.site));
  const rule: DiagnosticRule = {
    rule: "elements",
    callee: name === "join" ? "join" : "sort",
    receiver: text,
    // (in the elements' one order, #1398, which the earliest family below is read from too)
    families: mixed.length > 1 ? mixed : [],
    ...(field === undefined ? {} : { field: field() }),
  };
  // (a `join` and a plain `sort()` are judged as if nothing changed the list on the way to them, #8091)
  const plain = name === "join" || c.arguments.length + c.named.length === 0;
  if (
    items.every((item) => item.cert === "def" && item.tag !== "unknown") &&
    (unfit.length === items.length || (plain && mixed.length > 1)) &&
    (plain || neverFits(walk, c, receiver, read))
  ) {
    error(
      walk,
      "member-read",
      c.site,
      rule,
      items.map((item) => item.tag),
    );
    return false;
  }
  const label = shownLabel(walk, path.reduce(labelBelow, keyLabel(walk, receiver)));
  const against = VALUE_KIND_NAMES.filter(fits).map(requiredKind);
  // (two ordered types: the elements of a type other than the earliest element's, each the type a sort cannot compare
  // with it)
  const earliest = families(items.map((item) => item.tag))[0];
  const offending: readonly Item[] =
    unfit.length > 0 ? unfit : items.filter((item) => families([item.tag])[0] !== earliest);
  // (of ordered types alone, one warning: its sentence names them all)
  const warned = offendingKinds(offending.length > 0 ? offending : items);
  for (const { item } of unfit.length === 0 ? warned.slice(0, 1) : warned)
    warning(
      walk,
      "member-read",
      c.site,
      item,
      obligation(
        "operand",
        c.site,
        label(),
        against,
        `check the elements of ${text} at .${name}() when it runs`,
      ),
      rule,
      items.filter((found) => fits(found.tag)),
    );
  return false;
}

/** Whether `toJson` writes a value of this kind itself (`VALUE_KINDS`' `json`); a collection's or an object's content is
 * written too, each of its values checked below it. */
function writable(tag: ItemTag): boolean {
  return tag === "empty" || tag === "unknown" || VALUE_KINDS[tag].json !== null;
}

/**
 * The proofs of each walk: one per read class (`Contract.readClass`, on the value side and the
 * contract's: reads of one class answer alike at every path below them, by their binding, its written type among its
 * facts, their snapshot, their guards there and below and their narrowing; k whole copies of an unwritten binding of
 * one source one class, a chain of them resolved once), so `toJson` of one unchanged value at k calls walks its content
 * once and looks it up k times; a store, a guard, a narrowing or a call between them is another class, proved again.
 */
const JSON_PROOFS = new WeakMap<Consumers, Map<string, readonly string[] | null>>();

/**
 * What `toJson` writes, each value its argument holds at every depth, a list's and a set's elements, a
 * dict's values and an object's properties (V30 §13): the ordered predicate over the known kinds at each path, the first
 * path in the walk that offends, at the argument. An unknown is external data, which JSON held, or the runtime's to check
 * where it writes it, so it owes nothing here; a path past the read-depth limit is the runtime's too.
 */
export function jsonArgument(
  walk: Consumers,
  c: Extract<ValueConstraint, { kind: "operation" }>,
  node: FlowNode,
): void {
  const value = c.arguments[0];
  if (c.contract.family !== "conversion" || c.contract.name !== "toJson" || value === undefined)
    return;
  const { program } = walk.pass;
  const quiet = quietKinds(walk, value);
  if (quiet !== null && quiet.every((tag) => writable(tag) && !STRUCTURED.has(tag))) {
    walk.skip(value);
    return;
  }
  // (a read of a class proved before is looked up, its class on both sides: its answer's and its contract's, which
  // `domainItems` reads; any other value is proved where it stands)
  const { contract } = walk.pass;
  const exact = contract.readClass(value, true);
  const kinds = contract.readClass(value, false);
  const key = exact === null || kinds === null ? null : keptParts(program.work, exact, kinds);
  let proofs = JSON_PROOFS.get(walk);
  if (proofs === undefined) JSON_PROOFS.set(walk, (proofs = new Map()));
  program.work.charge("checks");
  let path = key === null ? undefined : proofs.get(key);
  if (path === undefined) {
    path = jsonProof(walk, value, node);
    if (key !== null) proofs.set(key, path);
  }
  if (path === null) return;
  // (the path is the class's; the items there and the root's, with their writers, are this read's own)
  const root = domainItems(walk, value, node, []);
  const items = path.length === 0 ? root : domainItems(walk, value, node, path);
  const at = ownSpan(walk, value, c.site);
  const bad = items.filter((item) => !writable(item.tag));
  if (bad.length === 0) return;
  // (the value that holds it, where one kind holds it: the runtime's own sentence names it)
  const holders = path.length === 0 ? [] : [...new Set(root.map((item) => item.tag))];
  const rule: DiagnosticRule = {
    rule: "json",
    holder: holders.length === 1 && holders[0] !== "unknown" ? holders[0]! : null,
    nested: path.length > 0,
  };
  if (bad.length === items.length && items.every((item) => item.cert === "def")) {
    error(
      walk,
      "operator",
      at,
      rule,
      items.map((item) => item.tag),
    );
    return;
  }
  const text = program.textAt(at);
  for (const { item } of offendingKinds(bad))
    warning(
      walk,
      "operator",
      at,
      item,
      obligation(
        "operand",
        at,
        text,
        VALUE_KIND_NAMES.filter(writable).map(requiredKind),
        `check that toJson can write ${text} when it runs`,
      ),
      rule,
      items.filter((found) => writable(found.tag)),
    );
}

/** `toJson`'s walk of a value at `node` (`jsonArgument`): its first offending path, or `null` where it writes all. */
function jsonProof(walk: Consumers, value: PlaceId, node: FlowNode): readonly string[] | null {
  const { program } = walk.pass;
  const root = domainItems(walk, value, node, []);
  const pending: (readonly string[])[] = [[]];
  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    if (path.length > READ_DEPTH_LIMIT) continue;
    program.work.charge("checks");
    const items = path.length === 0 ? root : domainItems(walk, value, node, path);
    if (items.some((item) => !writable(item.tag))) return path;
    // (deeper: a collection's values, an object's properties, last to first so the walk visits them in order; each path
    // charged as it is made, one step longer than its owner's)
    const below: (readonly string[])[] = [];
    // (a dict's values are its `element`, as a list's)
    if (items.some((item) => item.tag === "list" || item.tag === "set" || item.tag === "dict"))
      below.push(keptSteps(program.work, path, ["element"]));
    if (items.some((item) => item.tag === "object")) {
      for (const name of propertyNames(walk.pass, (work) => walk.solve(work), { value, path }))
        below.push(keptSteps(program.work, path, [propertyStep(name)]));
    }
    for (let index = below.length - 1; index >= 0; index -= 1) pending.push(below[index]!);
  }
  return null;
}

/** The kinds whose content `toJson` writes below them. */
const STRUCTURED: ReadonlySet<ItemTag> = new Set(["list", "set", "dict", "object"]);
