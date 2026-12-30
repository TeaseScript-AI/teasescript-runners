import type { PlaceId, SourceSite, TypeTerm } from "../../../graph.js";
import { concrete, isExternal, requiredKind } from "../../admission.js";
import { keptSteps } from "../../budget.js";
import { steps } from "../../charged-iteration.js";
import type { Consumers } from "../../consumers.js";
import { REFERENCE, termAt, typeTags, undecided, writtenOf } from "../../contract.js";
import { keptKey, keyOf, keyPlace, type Key } from "../../definitions.js";
import { withoutEmpty } from "../../exact-path.js";
import type { FlowNode } from "../../flow-graph.js";
import {
  kindsInOrder,
  makeItem,
  REASON,
  type ContextWord,
  type Item,
  type ItemTag,
} from "../../items.js";
import { codeOf, pathPhrase } from "../../messages.js";
import { methodCategory } from "../../method-categories.js";
import { stablePath } from "../../narrowing/narrowings.js";
import { propertyName, siteKey } from "../../program.js";
import { type StepOp, writtenName } from "../../projection-steps.js";
import { propertyNames, type PropertyNamesTask } from "../../property-names.js";
import {
  contextOf,
  offendingKinds,
  elementStep,
  keySteps,
  provenanceOf,
  type ContextDetail,
  type CoreDiagnostic,
  type DiagnosticKind,
  type DiagnosticRule,
  type NullWarned,
  type Obligation,
  type ObligationKind,
  type RequiredKind,
  type StoreRoot,
  type StoreStep,
  wordedPath,
} from "../../result.js";
import { admittedLevel } from "../../admission/admitted.js";
import { siteOf } from "./diagnostics.js";
import { SHOWN } from "../kinds.js";
import { EMPTY_DEFAULT, proveOrigin, type StoreOrigin } from "./origins.js";
import { kindsOf } from "../names.js";
import { keyStepsIn, stepsArray, type CanonicalKey } from "../../contract/key-ids.js";
import { typedDefaultPlace } from "../../contract/value-kinds.js";

// The consumers' warnings and their sentences: a context word's detail, a store's root and steps.

/**
 * A warning of `rule` explained by `item`, made where `required` makes no error; `fits`, the value's items that the
 * rule takes (its fixes' types); `receiver`, a member's receiver as its context sentence names it, `read` the value
 * whose read the word is (a member's receiver; else the value at `site`). Whether it was made.
 */
export function warning(
  walk: Consumers,
  kind: DiagnosticKind,
  site: SourceSite,
  item: Item,
  obligation: Obligation,
  rule: DiagnosticRule,
  fits: readonly Item[],
  receiver: ContextDetail["receiver"] = null,
  read?: PlaceId,
): boolean {
  return made(
    walk,
    required(walk, kind, site, item, obligation, rule, fits, receiver, read) ??
      owed(walk, kind, site, item, obligation, rule, fits, receiver, read),
  );
}

/**
 * What a possible `null` (`item`) owes at an operand the run checks itself: `warning`'s error or warning, not kept, as
 * it is asked once the analysis ended; the warning also where the error is not certain (`losesCheck`). `arriving`, the
 * read's own item the route rule asks of: external data's where only its written type holds the `null`.
 */
export function nullAtOperand(
  walk: Consumers,
  site: SourceSite,
  item: Item,
  arriving: Item | undefined,
  domain: readonly ItemTag[],
  fits: readonly Item[],
): CoreDiagnostic {
  const owes = nullCheck(walk, site, domain);
  const rule = { rule: "run-checked", domain } as const;
  const error =
    arriving === undefined
      ? null
      : required(walk, "operator", site, arriving, owes, rule, fits, null, undefined);
  return error === null || losesCheck(walk, site, error)
    ? owed(walk, "operator", site, item, owes, rule, fits)
    : error;
}

/**
 * The warning of a possible `null` (`item`) at a place that only warns (`NullWarned`): no route is asked, and no fact
 * for a fix, as it names none.
 */
export function warnedNull(
  walk: Consumers,
  site: SourceSite,
  item: Item,
  domain: readonly ItemTag[],
  warned: NullWarned,
): CoreDiagnostic {
  const rule = { rule: "run-checked", domain, warned } as const;
  return owed(walk, "operator", site, item, nullCheck(walk, site, domain), rule, []);
}

/** The check for `null` the run owes at `site`, an operand that takes `domain`. */
function nullCheck(walk: Consumers, site: SourceSite, domain: readonly ItemTag[]): Obligation {
  const target = walk.pass.program.textAt(site);
  return obligation(
    "null-check",
    site,
    target,
    domain.map((tag) => requiredKind(tag)),
    `check that ${target} is not null`,
  );
}

/** The steps that read an element of a collection. */
const READS_ELEMENT: ReadonlySet<StepOp> = new Set(["index", "entry", "element", "selection"]);

/**
 * Whether the value that brings an error's `null` to `site` may hold one a check or a store had already kept out, which
 * its items no longer tell (#8356): a selection or an element, read whole or below; an author function's result; an
 * `otherwise`; a collection's `get` or what a method removed; a choice's value; or a copied object's property that has
 * no proved `null` where it was copied. A closed list (r4-558).
 */
function losesCheck(walk: Consumers, site: SourceSite, error: CoreDiagnostic): boolean {
  const { program } = walk.pass;
  const value = program.placeBySite.get(siteKey(site));
  const writer = "requiredCheck" in error ? error.requiredCheck?.writer : undefined;
  if (value === undefined || writer === null || writer === undefined) return false;
  return walk.solve(
    walk.pass.guards
      .narrowings(walk.pass)
      .routes.reaches(value, writer, (stored) => listed(walk, stored)),
  );
}

/** Whether `value` is on `losesCheck`'s list. */
function listed(walk: Consumers, value: PlaceId): boolean {
  const { program } = walk.pass;
  let at = value;
  for (const _ of steps(program.work, "checks", () => true)) {
    const c = program.opOf.get(at);
    if (c !== undefined)
      return (
        c.kind === "call" ||
        c.kind === "fallback" ||
        c.kind === "get" ||
        (c.kind === "operation" &&
          (c.evidence?.kind === "choice" ||
            (c.receiver !== null && methodCategory(c.contract.name)?.gives.kind === "removed")))
      );
    const read = program.projOf.get(at);
    if (read === undefined) return false;
    if (read.step.op !== "property") return READS_ELEMENT.has(read.step.op);
    at = read.owner;
  }
  return false;
}

/**
 * A store the route refuses by its rule's reason: into a speaker's field that no route publishes (#2819), or a conflict
 * below a possible `null` not proved certain (#1749). A warning that owes the store a check whatever its value, `item`
 * or none, which result conversion refuses there by that reason (`Contracts.stored`, the store rule's `refused`). No
 * route rule makes it an error (`required`): a refusal is no finding about the value.
 */
export function refusedStore(
  walk: Consumers,
  site: SourceSite,
  label: string,
  item: Item | undefined,
  rule: DiagnosticRule,
): boolean {
  return made(
    walk,
    owed(
      walk,
      "written-target",
      site,
      item ?? makeItem("unknown", null, { reasons: REASON.opaque, context: "unmodelled" }),
      obligation("copy-type", site, label, [], `refuse the store into ${label}`),
      rule,
      [],
    ),
  );
}

/** Keeps a diagnostic the walk made, by the rule it runs; always true, as a report's callers read whether one was made. */
function made(walk: Consumers, diagnostic: CoreDiagnostic): true {
  walk.diagnostics.push(diagnostic);
  walk.rules.set(diagnostic, walk.rule);
  return true;
}

/** `warning`'s warning (see there). */
function owed(
  walk: Consumers,
  kind: DiagnosticKind,
  site: SourceSite,
  item: Item,
  obligation: Obligation,
  rule: DiagnosticRule,
  fits: readonly Item[],
  receiver: ContextDetail["receiver"] = null,
  read?: PlaceId,
): Extract<CoreDiagnostic, { obligation: unknown }> {
  return {
    class: "warning-runtime-check",
    kind,
    code: codeOf(rule),
    site: siteOf(site),
    rule,
    kinds: [item.tag],
    provenance: provenanceOf(item, detail(walk, item, site, rule, receiver, read)),
    obligation,
    // (a fixed table of what fits, not a value's kinds: the table's order, the one list `inItsOrder` does not order,
    // #1398)
    fits: kindsInOrder(new Set(fits.filter(concrete).map((found) => found.tag))),
    // (the published answers give it, from the site's other diagnostics, `withBesides`)
    besides: [],
  };
}

/**
 * The route rule's one required-check decision (#1073, V30 §13): a possible `null`, or a written union's member the use
 * does not take, brought by a route without a check (`NarrowingRoutes.required`), is a compile error naming the writer
 * or block and the missing tests (`requiredCheck`) in place of its warning and obligation; the site's other warnings and
 * checks stay, and with no route proved (`null`) the warning stays.
 */
function required(
  walk: Consumers,
  kind: DiagnosticKind,
  site: SourceSite,
  item: Item,
  obligation: Obligation,
  rule: DiagnosticRule,
  fits: readonly Item[],
  receiver: ContextDetail["receiver"],
  read: PlaceId | undefined,
): CoreDiagnostic | null {
  // (a test's mark keeps the forward route query away; a `null`'s ways into the use are still asked, r4-451)
  const flagged = item.guarded === true || item.tested === true;
  // (#2888: external data at a use that takes no `null`, read from a variable whose written type let it in with its
  // `null`, ADR 0021 rule 1.7: the route rule asks for that `null`, rule 1.9, and the route proves the store)
  const external =
    !flagged && isExternal(item) && takesNoNull(rule, kind, obligation) ? "null" : null;
  if (
    (flagged && item.tag !== "null") ||
    (item.reasons & REASON.budget) !== 0 ||
    (item.tag === "unknown" && external === null) ||
    item.tag === "empty"
  )
    return null;
  const tag = external ?? item.tag;
  const { program } = walk.pass;
  const value = read ?? program.placeBySite.get(siteKey(site));
  const at = value === undefined ? null : (program.ownPlaces[value]?.site ?? null);
  if (value === undefined || at === null) return null;
  // (r4-496: a literal `default: null` beside no known kind (`Item.word`) is the unknown value's own, V30 §13, §25: the
  // use's check takes it, unless a known kind beside it makes the place optional, V30 §12)
  if (item.tag === "null" && item.word !== undefined && !knownBeside(walk, value, at)) return null;
  const text = program.textAt(at);
  // (only a written type that holds `null` certifies external data's `null`, at the read's own variable: the route's
  // `#writtenCertificate`; any other read is not asked, which keeps the query off every other external use)
  const declared = external === null ? null : declaredKinds(walk, value);
  if (external !== null && declared?.includes("null") !== true) return null;
  // (a store's check of a place below where the value lands, its elements' or properties', is no question of the
  // stored value's own `null`: only the check of the place it lands in is asked, #2888)
  if (external !== null && rule.rule === "store" && !landsAt(walk, value, rule.steps.length))
    return null;
  let tests: readonly string[];
  // (a written union's other kinds the use does not take, null among them: each certifies the route, #1073)
  let others: readonly ItemTag[] = [];
  if (external !== null) tests = [`if ${text} != null`, "otherwise"];
  else if (item.tag === "null") {
    if (
      obligation.kind !== "null-check" &&
      !(kind === "written-target" && obligation.kind === "copy-type")
    )
      return null;
    tests = [`if ${text} != null`, "otherwise"];
  } else {
    // (a union holding a reference: its members are the runtime's, never the route rule's)
    const members = writtenMembers(walk, value, kind !== "written-target");
    if (
      members === null ||
      !members.includes(item.tag) ||
      members.some((tag) => REFERENCE.has(tag))
    )
      return null;
    const taken = members.filter((tag) => fits.some((fit) => fit.tag === tag));
    if (taken.length === 0) return null;
    tests = [`if ${text} is ${taken.join(" | ")}`];
    others = members.filter((tag) => tag !== item.tag && !taken.includes(tag));
  }
  // (external data's `null` where a `null` item's route error stands is that one problem, #2888: its warning stays)
  const sites = nullErrors.get(walk) ?? new Set<string>();
  nullErrors.set(walk, sites);
  if (external !== null && sites.has(siteKey(site))) return null;
  program.work.charge("checks");
  const route = walk.solve(
    walk.pass.guards.narrowings(walk.pass).routes.required(value, tag, others, flagged),
  );
  if (route === null) return null;
  if (tag === "null") sites.add(siteKey(site));
  // (#6001, ADR 0021 rule 7.4: a `null` its producers qualified as eligible defers the proved error to the use's
  // warning and check when the script runs where nothing decides the read's type, its snapshot and its settled type
  // alike, r4-496; the error otherwise)
  if (tag === "null" && item.eligible === true && deferred(walk, value, at)) return null;
  const { writer, block, written } = route;
  return {
    class: "compile-error",
    kind,
    code: codeOf(rule),
    site: siteOf(site),
    rule,
    kinds: [tag],
    requiredCheck: {
      rule: "N3",
      writer,
      writerFile: writer === null || writer.file === site.file ? null : program.pathOf(writer.file),
      block,
      written:
        written === null
          ? null
          : {
              site: written,
              file: written.file === site.file ? null : program.pathOf(written.file),
            },
      missingTests: tests,
      subject: text,
      // (external data's fix takes the read's written type's other kinds, which its store's check leaves it)
      fits: kindsInOrder(
        external === null
          ? new Set(fits.filter(concrete).map((found) => found.tag))
          : new Set((declared ?? []).filter((taken) => taken !== "null")),
      ),
      provenance: provenanceOf(item, detail(walk, item, site, rule, receiver, read)),
    },
  };
}

/** Each walk's sites whose route proved a `null`'s error (`required`), deferred or not, kept as long as the walk. */
const nullErrors = new WeakMap<Consumers, Set<string>>();

/**
 * Whether a known kind stands beside a read's `null`s and unknowns in its items at its own node, which makes the place
 * optional (V30 §12); a written `T?` gives its `null` no mark (r4-496).
 */
function knownBeside(walk: Consumers, value: PlaceId, at: SourceSite): boolean {
  return walk
    .valueItems(value, walk.pass.program.exprAt(at), [])
    .some((item) => item.tag !== "null" && item.tag !== "unknown" && item.tag !== "empty");
}

/**
 * Whether nothing decides the type of the read an eligible `null` reaches (`undecided`): its items at its own node and
 * its settled type, a later store's kind included, at any depth of a property and through a call's result (ADR 0021
 * rules 1.1, 1.4; V30 §12): a known kind there, or an answer that stopped, keeps the route rule's error (#6001).
 */
function deferred(walk: Consumers, value: PlaceId, at: SourceSite): boolean {
  if (!undecided(walk.valueItems(value, walk.pass.program.exprAt(at), []))) return false;
  return undecided(walk.solve(walk.pass.contract.contractOfValue(value)));
}

/** Each walk's written kinds by declared place (`declaredKinds`), kept as long as the walk. */
const declaredByPlace = new WeakMap<Consumers, Map<PlaceId, readonly ItemTag[] | null>>();

/**
 * The kinds of the written union a read's own variable declares, where the read is the variable itself (`writtenMembers`
 * without a call's result), each declaration's once per walk: a union's width is paid once, not at every use (#2888).
 */
function declaredKinds(walk: Consumers, value: PlaceId): readonly ItemTag[] | null {
  const { program } = walk.pass;
  const at = program.ownPlaces[value]?.site ?? null;
  const node = at === null ? null : program.exprAt(at);
  const expression = node?.expression;
  const path =
    node === null || expression === undefined ? null : stablePath(program, node.file, expression);
  if (path === null || path.steps.length > 0) return null;
  const known = declaredByPlace.get(walk) ?? new Map<PlaceId, readonly ItemTag[] | null>();
  declaredByPlace.set(walk, known);
  if (known.has(path.root)) return known.get(path.root)!;
  const written = writtenOf(program.place(path.root).kind);
  const kinds = written?.kind === "union" ? typeTags(written) : null;
  known.set(path.root, kinds);
  return kinds;
}

/**
 * Whether every store of `value` lands `depth` steps below its place's root, where the store's checked place is: an
 * add's or an `addAll`'s one step below its receiver, whose path its definition keeps (`DefinitionIndex.#store`). A
 * value has one store, the constraint that consumes it, so this walks one definition.
 */
function landsAt(walk: Consumers, value: PlaceId, depth: number): boolean {
  const stores = walk.pass.definitions.byValue.get(value) ?? [];
  return (
    stores.length > 0 && stores.every((d) => d.path.length + (d.kind === "add" ? 1 : 0) === depth)
  );
}

/**
 * The uses `required` asks external data's `null` of (#2888), each where what it takes holds no `null`: a store, an
 * argument or a return into a place of a written type where the value lands (not one a store decided, nor a nullable
 * container whose elements' check is owed), and the rules whose consumers owe a `null` its null-check. Every other use
 * keeps its warning, as a fallback's value, whose `null` a later link may take.
 */
function takesNoNull(rule: DiagnosticRule, kind: DiagnosticKind, obligation: Obligation): boolean {
  const admitted =
    kind === "written-target"
      ? rule.rule === "store" &&
        rule.written &&
        rule.decider === null &&
        !rule.type.includes("null") &&
        obligation.kind === "copy-type"
      : rule.rule === "count" ||
        rule.rule === "operator" ||
        rule.rule === "boolean" ||
        rule.rule === "key" ||
        rule.rule === "argument" ||
        rule.rule === "iterable" ||
        rule.rule === "member" ||
        rule.rule === "selection" ||
        rule.rule === "run-checked";
  return (
    admitted &&
    obligation.against.length > 0 &&
    obligation.against.every((taken) => taken !== "null" && taken !== "unknown")
  );
}

/**
 * The members of the written union a read's variable declares, at the variable itself, or, where `results`, a called
 * function's written result used where it stands (#1073: the written domain proves itself; a store's is the store
 * check's copy rule), or `null`.
 */
function writtenMembers(
  walk: Consumers,
  value: PlaceId,
  results: boolean,
): readonly ItemTag[] | null {
  const { program } = walk.pass;
  const at = program.ownPlaces[value]?.site ?? null;
  const node = at === null ? null : program.exprAt(at);
  const expression = node?.expression;
  const path =
    node === null || expression === undefined ? null : stablePath(program, node.file, expression);
  const c = program.opOf.get(value);
  const written =
    path !== null
      ? path.steps.length > 0
        ? null
        : writtenOf(program.place(path.root).kind)
      : results && c?.kind === "call" && "fn" in c
        ? writtenOf(program.place(program.functionOf(c.fn).result).kind)
        : null;
  if (written?.kind !== "union") return null;
  return typeTags(written);
}

/**
 * What a warning's context word's sentence names (`ContextDetail`), where the word is the warned read's own
 * (`direct`, `directWord`), from that read's node: the function it is in where the value comes from outside it
 * (`call`) or is a parameter of it (`deferred-parameter`), the label its line is entered at (`label`), the block it
 * is in (`handler`), the receiver it reads a member of (`member`, `missing`, `unmodelled`); and the place a later
 * store decides (`later`, at the store). Only the warning's word asks.
 */
function detail(
  walk: Consumers,
  item: Item,
  site: SourceSite,
  rule: DiagnosticRule,
  receiver: ContextDetail["receiver"],
  read: PlaceId | undefined,
): ContextDetail {
  const { program } = walk.pass;
  const word = contextOf(item);
  const node = program.exprAt(site);
  const value = read ?? program.placeBySite.get(siteKey(site));
  // (`later` is the store's own; `budget` the whole analysis's stop)
  const direct =
    word === "later" ||
    word === "budget" ||
    // a reference's member the check itself names (a speaker's field by its name has no receiver place)
    (word === "unmodelled" && receiver?.kinds.some((kind) => REFERENCE.has(kind)) === true) ||
    (value !== undefined && directWord(walk, word, item, value, node, read !== undefined));
  const detail = {
    direct,
    outside: false,
    callable: null,
    label: null,
    handler: null,
    later: null,
    receiver: null,
  } satisfies ContextDetail;
  if (!direct && word !== "unknown") return detail;
  switch (word) {
    case "unknown":
      return { ...detail, outside: isExternal(item) };
    case "later":
      return rule.rule === "store" && rule.decider !== null
        ? { ...detail, later: { place: rule.into, kinds: rule.type, decider: rule.decider } }
        : detail;
    case "label": {
      const boundary = node === null ? null : program.dom.edom(node);
      return boundary?.statement?.kind === "labelStatement"
        ? { ...detail, label: boundary.statement.name.name }
        : detail;
    }
    case "handler":
      return {
        ...detail,
        handler: node === null ? null : (program.handlerOf(node)?.handler ?? null),
      };
    case "call":
    case "deferred-parameter": {
      const callable = node === null ? null : program.callableAt(node);
      if (callable?.kind !== "function") return detail;
      // `call`: a value set outside the function the read is in; a variable of the function changed by a call
      // between its store and the read has no function to name
      const root =
        value === undefined
          ? null
          : program.targetRoot(program.occurrenceOf.get(value) ?? value).root;
      const declared = root === null ? null : program.place(root).site;
      const inside =
        declared !== null &&
        declared.file === site.file &&
        declared.start >= callable.declaration.span.start.offset &&
        declared.end <= callable.declaration.span.end.offset;
      return word === "call" && inside
        ? detail
        : { ...detail, callable: callable.declaration.name.name };
    }
    case "member":
    case "missing":
    case "unmodelled": {
      if (receiver !== null) return { ...detail, receiver };
      const speaker = value === undefined ? undefined : program.ownPlaces[value]?.kind;
      if (speaker?.kind === "speakerProperty")
        return {
          ...detail,
          receiver: { text: speaker.speaker, kinds: ["speaker"], member: speaker.name },
        };
      const projection = value === undefined ? undefined : program.projOf.get(value);
      const owner =
        projection === undefined ? undefined : program.ownPlaces[projection.owner]?.site;
      if (projection === undefined || owner === null || owner === undefined || node === null)
        return detail;
      return {
        ...detail,
        receiver: {
          text: program.textAt(owner),
          kinds: kindsOf(walk, projection.owner, node).map((found) => found.tag),
          member: writtenName(projection.step).text,
        },
      };
    }
    default:
      return detail;
  }
}

/**
 * Whether `item`'s word arose at the read of `value` at `node` itself, not in a copied, projected or computed value:
 * an event word where the read's exact path fails (`exactPath`), `member` there or at an element read,
 * `deferred-parameter` at a parameter, `missing` where the receiver's own store lacks the property, `unmodelled` at a
 * reference or a speaker's field. The receiver is `value` where `receiver` says so, else the owner the read projects.
 */
function directWord(
  walk: Consumers,
  word: ContextWord,
  item: Item,
  value: PlaceId,
  node: FlowNode | null,
  receiver: boolean,
): boolean {
  const { program, exact, definitions } = walk.pass;
  // the read's own key, as `Values.valueRoute` walks it: a projection passes its step to its owner (its steps
  // gathered from the read outwards, then reversed once)
  const steps: string[] = [];
  let at = node;
  let element = false;
  let owner: PlaceId | undefined;
  let place = value;
  for (let projection = program.projOf.get(place); projection !== undefined;) {
    if (projection.step.op === "iteration") return false;
    const step = projection.step.key;
    element ||= step === "element";
    owner ??= projection.owner;
    steps.push(step);
    at = projection.node ?? at;
    place = projection.owner;
    projection = program.projOf.get(place);
  }
  const path = steps.reverse();
  const binding = program.occurrenceOf.get(place);
  const site = walk.pass.invocations.site(place);
  const key =
    binding !== undefined
      ? keyOf(binding, path)
      : site !== undefined
        ? keyOf(walk.pass.invocations.resultPlace(site), path)
        : null;
  const reached =
    key === null || at === null ? null : exact.exactPath(key, program.occNode.get(place) ?? at);
  const own = reached !== null && "fail" in reached ? reached.fail : null;
  switch (word) {
    case "deferred-parameter": {
      if (own === null || binding === undefined || node === null) return false;
      const root = program.targetRoot(binding).root;
      const callable = program.callableAt(node);
      const declared = program.place(root).site;
      return (
        program.ownPlaces[root]?.kind.kind === "parameter" &&
        callable?.kind === "function" &&
        declared !== null &&
        declared.start >= callable.declaration.span.start.offset &&
        declared.end <= callable.declaration.span.end.offset
      );
    }
    case "missing": {
      // the object lacking the property is one the receiver's own stores hold (not one a copy brings)
      const lacking = item.writer;
      if (binding === undefined || lacking === null) return false;
      return definitions.hasWriter(keyOf(binding, receiver ? path : path.slice(0, -1)), lacking);
    }
    case "unmodelled": {
      const holder = receiver ? value : owner;
      return (
        REFERENCE.has(item.tag) ||
        program.speakerPlaces.has(value) ||
        (holder !== undefined &&
          node !== null &&
          kindsOf(walk, holder, node).some((found) => REFERENCE.has(found.tag)))
      );
    }
    case "member":
      return own === "member" || element;
    default:
      return own === word;
  }
}

/** A check owed when the script runs: its kind, site and target, the kinds it requires, its words; no boundary's. */
export function obligation(
  kind: ObligationKind,
  site: SourceSite,
  target: string,
  against: readonly RequiredKind[],
  on: string,
): Obligation {
  return { kind, target, against, on, site: siteOf(site), boundary: false };
}

export function copyMemberWarning(
  walk: Consumers,
  site: SourceSite,
  label: string,
  item: Item,
  against: readonly ItemTag[],
  rule: DiagnosticRule,
  fits: readonly Item[],
): void {
  made(
    walk,
    owed(
      walk,
      "written-target",
      site,
      item,
      obligation(
        "copy-type",
        site,
        label,
        against.map(requiredKind),
        `validate the copied value of ${label}`,
      ),
      rule,
      fits,
    ),
  );
}

/**
 * A store's `copy-type` warning against the destination's kinds (a store's or a fallback's `rule`); `fits` as
 * `warning`'s. Where `warning` makes it, as a runtime-check warning or as the compile error it is required to be, its
 * obligation is added to `made`; a waiver takes only the runtime-check warning (`check-result/waived-paths.ts`).
 */
export function storeWarning(
  walk: Consumers,
  site: SourceSite,
  label: string,
  item: Item,
  against: readonly ItemTag[],
  rule: DiagnosticRule,
  fits: readonly Item[],
  made?: Obligation[],
): boolean {
  const origin = rule.rule === "store" ? loadOrigin(walk, site, rule) : undefined;
  // (the proof beside the published rule, never in it: this warning's own rule, of the same fields, keys it)
  const proved = origin === undefined ? rule : { ...rule };
  if (origin !== undefined) proveOrigin(proved, origin);
  const owes = obligation(
    "copy-type",
    site,
    label,
    against.map((tag) => requiredKind(tag)),
    `validate the stored value of ${label} against ${against.join("|")}`,
  );
  const done = warning(walk, "written-target", site, item, owes, proved, fits);
  if (done) made?.push(owes);
  return done;
}

/**
 * Whether `value` is a typed load or parse whose default leaves a collection empty on the way `below`, or a copy of a
 * variable whose one whole store is its declaration with such a call, or of a part of it. After more than one copy
 * (`Contract.keyIdentity`) no store may stand on the way to that collection or in it; after one, none is looked for.
 */
function emptyDefault(walk: Consumers, value: PlaceId, below: readonly string[]): boolean {
  const { program, definitions, contract, values } = walk.pass;
  const work = program.work;
  let call: PlaceId | undefined = value;
  let path = below;
  const copied = contract.copiedKey(value);
  if (copied !== null) {
    const source = contract.keyIdentity(copied).key ?? copied;
    const holder = keyPlace(source);
    const declared = definitions.declOf.get(holder);
    const stored = definitions.byKey.get(keptKey(work, holder, [])) ?? [];
    if (declared === undefined || stored.length !== 1 || stored[0] !== declared) return false;
    call = declared.value;
    path = keptSteps(work, stepsArray(keyStepsIn(contract, source)), below);
    const collection = path.indexOf("element");
    if (collection >= 0 && holder !== keyPlace(copied)) {
      for (let length = 1; length <= collection; length += 1) {
        work.charge("checks");
        if (definitions.byKey.has(keptKey(work, holder, path.slice(0, length)))) return false;
      }
      if (definitions.keysBelow(keptKey(work, holder, path.slice(0, collection))).length > 0)
        return false;
    }
  }
  const fallback = call === undefined ? undefined : typedDefaultPlace(contract, call);
  if (fallback === undefined || fallback === null) return false;
  const site = program.ownPlaces[fallback]?.site ?? null;
  if (site === null) return false;
  const node = program.exprAt(site);
  return path.some((step, index) => {
    if (step !== "element") return false;
    work.charge("checks");
    const items = walk.run(values.valueItems(fallback, node, path.slice(0, index + 1)));
    return items.every((item) => item.tag === "empty");
  });
}

/**
 * #1468: the load with a default that a store's warned value at `site` is, itself or as a copy of a variable stored
 * once, with no store in any spelling on the way to the property; `EMPTY_DEFAULT` by `emptyDefault`; `undefined` where
 * unproved. Each step's receiver is what the analysis answers there, never a step's name.
 */
function loadOrigin(
  walk: Consumers,
  site: SourceSite,
  rule: Extract<DiagnosticRule, { rule: "store" }>,
): StoreOrigin | typeof EMPTY_DEFAULT | undefined {
  const { program, definitions, contract, values } = walk.pass;
  const work = program.work;
  if (rule.root === null || rule.root.kind === "result") return undefined;
  const value = program.placeBySite.get(siteKey(site));
  const stored = value === undefined ? [] : (definitions.byValue.get(value) ?? []);
  const d = stored.length === 1 ? stored[0]! : undefined;
  const into = d === undefined ? undefined : program.place(d.place).kind;
  if (
    value === undefined ||
    d === undefined ||
    d.kind !== "whole" ||
    into?.kind !== "binding" ||
    into.name !== rule.root.name
  )
    return undefined;
  // (the place's steps below where the value lands)
  const steps = keySteps(rule.steps);
  if (d.path.length > steps.length || !d.path.every((step, index) => step === steps[index]))
    return undefined;
  const below = steps.slice(d.path.length);
  if (below.every((step) => step === "element")) return undefined;
  if (emptyDefault(walk, value, below)) return EMPTY_DEFAULT;
  const loadOf = (place: PlaceId | undefined): SourceSite | undefined => {
    const constraint = place === undefined ? undefined : program.opOf.get(place);
    return constraint?.kind === "load" && constraint.fallback !== null
      ? constraint.site
      : undefined;
  };
  // a key's step as a message words it, by the kinds the analysis answers above it (`receiver`); `null` where they do
  // not all have the step
  const worded = (receiver: readonly Item[], step: string): string | null => {
    const kinds = receiver.map((found) => found.tag);
    if (kinds.length === 0) return null;
    if (step !== "element") return kinds.every((kind) => kind === "object") ? step : null;
    const word = elementStep(kinds);
    return word === "entry" || kinds.every((kind) => kind === "list" || kind === "set")
      ? word
      : null;
  };
  const node = program.exprAt(site);
  const belowWords: string[] = [];
  for (let length = 0; length < below.length; length += 1) {
    work.charge("checks");
    const receiver = withoutEmpty(walk.run(values.valueItems(value, node, below.slice(0, length))));
    const word = worded(receiver, below[length]!);
    if (word === null) return undefined;
    belowWords.push(word);
  }
  // (the load itself, the declaration's value)
  const own = loadOf(value);
  if (own !== undefined)
    return definitions.declOf.get(d.place) === d
      ? { load: own, holder: into.name, path: belowWords }
      : undefined;
  // (a copy: the variable's one definition, its declaration of the load, and no definition below it on the way)
  const copied = contract.copiedKey(value);
  if (copied === null) return undefined;
  const holder = keyPlace(copied);
  const kind = program.place(holder).kind;
  const declared = definitions.declOf.get(holder);
  const load = loadOf(declared?.value);
  // (the copied key's steps through the charged boundary: a wrapper family's key is a cursor)
  const copiedSteps = keyStepsIn(contract, copied);
  const path = keptSteps(work, stepsArray(copiedSteps), below);
  const mine = definitions.byKey.get(keptKey(work, holder, [])) ?? [];
  if (
    kind.kind !== "binding" ||
    declared === undefined ||
    load === undefined ||
    mine.length !== 1 ||
    mine[0] !== declared
  )
    return undefined;
  const copiedWords: string[] = [];
  for (let length = 0; length <= path.length; length += 1) {
    work.charge("checks");
    const key = keptKey(work, holder, path.slice(0, length));
    if (definitions.loopAdds.has(key) || (length > 0 && definitions.byKey.has(key)))
      return undefined;
    if (length < copiedSteps.length) {
      const word = worded(withoutEmpty(walk.run(contract.contractOf(key))), path[length]!);
      if (word === null) return undefined;
      copiedWords.push(word);
    }
  }
  return { load, holder: kind.name, path: keptSteps(work, copiedWords, belowWords) };
}

/**
 * Warns for each offending group of `items` (`offendingKinds`, one warning per kind or fan) with `owe`; or, given a
 * soft owner, once for it, its warning standing for every item.
 */
export function warnGroups(
  items: readonly Item[],
  owe: (item: Item) => boolean,
  soft: Item | null = null,
): void {
  if (soft !== null) {
    owe(soft);
    return;
  }
  for (const { item } of offendingKinds(items)) owe(item);
}

/** A possible null owes a null-check at every consumer, against what the place needs; `fits` as `warning`'s. */
export function nullWarning(
  walk: Consumers,
  kind: DiagnosticKind,
  site: SourceSite,
  item: Item,
  on: string,
  target: string,
  rule: DiagnosticRule,
  fits: readonly Item[],
  against: readonly RequiredKind[] = ["non-null"],
  receiver: ContextDetail["receiver"] = null,
  read?: PlaceId,
): boolean {
  return warning(
    walk,
    kind,
    site,
    item,
    obligation("null-check", site, target, against, on),
    rule,
    fits,
    receiver,
    read,
  );
}

/**
 * A store's destination as its sentence names it: the source's own text for its variable, a parameter's name, a
 * function's result as `f()`, and its properties; an element or a dict value in words (`'n' of an element of 'xs'`),
 * never as code the source does not hold.
 */
export function placeText(walk: Consumers, root: PlaceId, path: readonly string[]): string {
  const { program } = walk.pass;
  const kind = program.place(root).kind;
  const name =
    kind.kind === "binding" || kind.kind === "parameter"
      ? kind.name
      : kind.kind === "result"
        ? `${program.functionOf(kind.fn).name}()`
        : program.place(root).label;
  const written = writtenOf(kind);
  // (each level by its admitted kinds, as the store's check words it, `Contracts.worded`)
  return pathPhrase(
    { code: name },
    wordedPath(path, (above) => {
      const level = admittedLevel(
        walk.admission,
        root,
        above,
        written === null ? null : termAt(written, above),
      );
      return level.by === "undecided" ? null : level.kinds;
    }),
  );
}

/**
 * A store's root as a fix declares it (ADR 0021 rule 1.1): a variable by its `let` or `global`, a parameter, a
 * function's result, a field's speaker (`storeSteps`); `null` for any other place.
 */
export function storeRoot(walk: Consumers, root: PlaceId): StoreRoot | null {
  const { program } = walk.pass;
  const { kind, site } = program.place(root);
  if (kind.kind === "binding")
    return kind.declared === "let" || kind.declared === "global"
      ? { kind: kind.declared, name: kind.name, site }
      : null;
  if (kind.kind === "result")
    return { kind: "result", name: program.functionOf(kind.fn).name, site: null };
  if (kind.kind === "speakerProperty") return { kind: "speaker", name: kind.speaker, site: null };
  return kind.kind === "parameter" ? { kind: "parameter", name: kind.name, site } : null;
}

/**
 * The property searches' memos, by a key in its identity or a value: the names of the properties its objects have
 * (`propertiesOf`), and the property `${...}` shows of it instead (`shownProperty`).
 */
interface PropertyMemos {
  readonly names: Map<CanonicalKey | PlaceId, readonly string[]>;
  readonly shown: Map<CanonicalKey | PlaceId, string | null>;
}

/** Each walk's memos, kept as long as the walk. */
const memos = new WeakMap<Consumers, PropertyMemos>();

function propertyMemosOf(walk: Consumers): PropertyMemos {
  let known = memos.get(walk);
  if (known === undefined) memos.set(walk, (known = { names: new Map(), shown: new Map() }));
  return known;
}

/**
 * The names of the properties that a message may suggest for a value's or a key's objects, in the order the search finds
 * them.
 */
export function propertiesOf(
  walk: Consumers,
  of: { readonly key: Key } | { readonly value: PlaceId },
): readonly string[] {
  const { contract } = walk.pass;
  let place: CanonicalKey | PlaceId;
  let start: PropertyNamesTask;
  if ("key" in of) {
    // (a key in its identity, as the names are held and asked by it)
    const key = contract.canonicalKey(of.key);
    place = key;
    start = { key };
  } else {
    place = contract.copiedKey(of.value) ?? of.value;
    start = { value: of.value, path: [] };
  }
  const { names } = propertyMemosOf(walk);
  let found = names.get(place);
  if (found === undefined) {
    found = [...propertyNames(walk.pass, (work) => walk.solve(work), start, { suggested: true })];
    names.set(place, found);
  }
  return found;
}

/**
 * The property `${...}` shows of an object instead (#1195's decided text): the first, in its literal's order, whose
 * value it shows, of the earliest literal in source order the value may hold; `null` without one. Once per place.
 */
export function shownProperty(walk: Consumers, value: PlaceId): string | null {
  const { program, contract } = walk.pass;
  const place = contract.copiedKey(value) ?? value;
  const { shown } = propertyMemosOf(walk);
  const known = shown.get(place);
  if (known !== undefined) return known;
  const first: { site: SourceSite | null; names: Iterable<string> } = { site: null, names: [] };
  propertyNames(
    walk.pass,
    (work) => walk.solve(work),
    { value, path: [] },
    {
      objects: (literal, names) => {
        const site = program.place(literal).site;
        if (
          site !== null &&
          (first.site === null ||
            site.file < first.site.file ||
            (site.file === first.site.file && site.start < first.site.start))
        ) {
          first.site = site;
          first.names = names;
        }
      },
    },
  );
  let found: string | null = null;
  for (const step of first.names) {
    program.work.charge("checks");
    const kinds = withoutEmpty(walk.run(contract.contractOfValueAt(value, [step])));
    // (a plain value: a list's emptiness is known only when the script runs, so none is suggested)
    if (kinds.length > 0 && kinds.every((item) => SHOWN.some((kind) => kind === item.tag))) {
      found = propertyName(step);
      break;
    }
  }
  shown.set(place, found);
  return found;
}

/**
 * The steps of a store's path (`StoreStep`): an element step by the collection the contract holds above it, or, where
 * the root's written type reaches it, the collection written there,
 * final at every stop and asking no solver.
 */
export function storeSteps(
  walk: Consumers,
  root: PlaceId,
  path: readonly string[],
  written: TypeTerm | null = null,
): StoreStep[] {
  // (the written type at each prefix one step below the one before, never walked again from its root, #1194)
  let below = written;
  const steps = path.map((step, index): StoreStep => {
    const term = below;
    if (below !== null) below = termAt(below, [step]);
    if (step === "entry") return { collection: "dict" };
    if (step !== "element") return { property: propertyName(step) };
    const above =
      term !== null
        ? typeTags(term)
        : withoutEmpty(
            walk.run(walk.pass.contract.contractOf(keyOf(root, path.slice(0, index)))),
          ).map((item) => item.tag);
    return { collection: above.includes("dict") ? "dict" : above.includes("set") ? "set" : "list" };
  });
  const { kind } = walk.pass.program.place(root);
  if (kind.kind !== "speakerProperty") return steps;
  return keptSteps<StoreStep>(walk.pass.program.work, [{ property: kind.name }], steps);
}
