import type { PlaceId, SourceSite } from "../../../graph.js";
import { concrete, isExternal, isOpaque } from "../../admission.js";
import { joinParts, joinSteps, keepText } from "../../budget.js";
import type { Consumers } from "../../consumers.js";
import { MEMBER_KINDS, presenceSteps, REFERENCE, type PresenceStep } from "../../contract.js";
import { labelBelow, labelRoot } from "../../contract/labels.js";
import { keyOf, keyPath, keyPlace, type Key } from "../../definitions.js";
import type { FlowNode } from "../../flow-graph.js";
import {
  firstWriter,
  makeItem,
  REASON,
  type Item,
  type ItemTag,
  type Writer,
} from "../../items.js";
import { handleStoreOf, pathKinds, storeReceiver } from "../../admission/message-text.js";
import { described } from "../../messages.js";
import { handlesWithout } from "../../slice-syntax/handle-positions.js";
import { propertyName } from "../../program.js";
import {
  isAnyHandleMethod,
  type HandleKind,
  isAssignableHandleProperty,
  isHandleKind,
  kindsWithProperty,
  handleMethod,
  propertyTypeOn,
} from "../../../../handle-members.js";
import { VALUE_KINDS } from "../../../../values/value-kinds.js";
import { argumentShapeProblem } from "../../../../argument-rules.js";
import { dictMethod } from "../../../../dict-operations.js";
import { listMethod } from "../../../../list-methods.js";
import { methodArgumentCountMessage, takesArgumentCount } from "../../../../text-operations.js";
import { offendingKinds, type ContextDetail, type DiagnosticRule } from "../../result.js";
import { error, nullSource } from "../reports/diagnostics.js";
import { defaultNull } from "./fallbacks.js";
import { hasMethod } from "../kinds.js";
import type { Offending } from "../model.js";
import {
  keyLabel,
  ownSpan,
  quietKinds,
  receiverKinds,
  shownLabel,
  unlistedObject,
} from "../names.js";
import { nullWarning, obligation, propertiesOf } from "../reports/warnings.js";
import { addedList } from "./signatures.js";

// A method's or a member's receiver, and the receiver of every store through a member and every add: not null, has the
// member, a property present; a reference's member (`REFERENCE`) is the runtime's, but a handle's property of one type
// at a read (docs/specifications/type-inference-accepted-record/contract.md#r4-529), one a script can assign at a store
// (admission.md#r4-549), and a call on a handle, which its kind's methods judge (contract.md#r4-489).

/** A method call's arguments as its receiver's kinds take them: how many without a name, and the names of the others. */
interface CallArguments {
  readonly positional: number;
  readonly named: readonly string[];
}

/**
 * A method call's receiver, `get` and `clear` as any other; ADR 1.5's null default first. A handle's method is judged by
 * its arguments too, and so is a list's, a set's or a dict's at a call with no argument of a handle method's name
 * (`argumentsProblem`, r4-489).
 */
export function methodReceiver(
  walk: Consumers,
  site: SourceSite,
  node: FlowNode,
  receiver: PlaceId,
  name: string,
  call?: CallArguments,
): void {
  const shaped =
    call !== undefined &&
    call.positional === 0 &&
    call.named.length === 0 &&
    isAnyHandleMethod(name);
  const problem = (tag: ItemTag): string | undefined =>
    call !== undefined && (shaped || isHandleKind(tag))
      ? argumentsProblem(tag, name, call)
      : undefined;
  const takes = (tag: ItemTag): boolean => hasMethod(tag, name) && problem(tag) === undefined;
  const quiet = quietKinds(walk, receiver);
  if (
    quiet !== null &&
    quiet.every((tag) => tag !== "null" && (!REFERENCE.has(tag) || isHandleKind(tag)) && takes(tag))
  ) {
    walk.skip(receiver);
    return;
  }
  const kinds = receiverKinds(walk, receiver, node);
  const label = shownLabel(walk, keyLabel(walk, receiver));
  walk.boundariesAt(kinds, () => {
    const text = label();
    return obligation(
      "null-check",
      ownSpan(walk, receiver, site),
      text,
      ["non-null"],
      `check that ${text} is a value with .${name} before the call`,
    );
  });
  defaultNull(walk, receiver, node, site, `.${name}()`, "call");
  memberChecks(
    walk,
    site,
    label,
    kinds,
    takes,
    `.${name}()`,
    "call",
    () => walk.pass.program.textAt(ownSpan(walk, receiver, site)),
    `.${name}()`,
    [],
    receiver,
    undefined,
    problem,
  );
}

/**
 * Why a kind with the method `name` does not take these arguments, in the runtime's words (`TSR028`, compile error
 * `TSV020`): a handle's by `HANDLE_MEMBERS`, a list's, a set's or a dict's by its contract; `undefined` where it takes
 * them, and for any other kind, whose methods' arguments the syntax screen checks.
 */
function argumentsProblem(tag: ItemTag, name: string, call: CallArguments): string | undefined {
  if (isHandleKind(tag)) {
    const method = handleMethod(tag, name);
    return method === undefined
      ? undefined
      : argumentShapeProblem(name, method.shape, call.positional, call.named)?.message;
  }
  const method =
    tag === "list" || tag === "set"
      ? listMethod(name)
      : tag === "dict"
        ? dictMethod(name)
        : undefined;
  if (method === undefined || method.named !== undefined) return undefined;
  return call.named.length === 0 && takesArgumentCount(method, call.positional)
    ? undefined
    : methodArgumentCountMessage(method, call.positional);
}

/**
 * A member access's receiver kinds at the whole access's span; `absences` are its further offending items (an object
 * without the property, an object's own selection), the property's own answer there: with one, an unknown receiver owes
 * no second warning, and its own absence is its own access's (#1469); a step on a tested path owes none, which its test
 * answers. `lacksField`: the receiver's speakers without the field, where the analysis names them all.
 */
export function memberChecks(
  walk: Consumers,
  site: SourceSite,
  label: () => string,
  kinds: readonly Item[],
  takes: (tag: ItemTag) => boolean,
  what: string,
  use: "read" | "call" | "store",
  receiver: () => string,
  member: string,
  absences: readonly Offending[] = [],
  receiverPlace?: PlaceId,
  elements?: readonly ItemTag[],
  argumentsOf: (tag: ItemTag) => string | undefined = () => undefined,
  handlesAlone = false,
  lacksField: readonly string[] | null = null,
): void {
  const tested = use === "read" && walk.pass.program.onTestedPath(site);
  const extra = tested ? [] : absences;
  // (the rule names the receiver's text, a label's where it is one: made where the error or a warning first names it)
  let named:
    { readonly rule: DiagnosticRule; readonly detail: ContextDetail["receiver"] } | undefined;
  const ruled = (): NonNullable<typeof named> => {
    if (named !== undefined) return named;
    const text = receiver();
    // (a call's receiver kinds without it, where they are one kind: a kind with the method that does not take its
    // arguments, by its contract's sentence; a handle without the method, by its own code and methods)
    const [one, ...more] = new Set(lacking.map((item) => item.tag));
    const sole = more.length === 0 ? one : undefined;
    const shape = sole === undefined ? undefined : argumentsOf(sole);
    return (named = {
      rule: {
        rule: "member",
        receiver: text,
        member,
        use,
        ...(tested ? { tested } : {}),
        ...(elements === undefined ? {} : { elements }),
        ...(lacksField === null || lacksField.length === 0 ? {} : { lacking: lacksField }),
        ...(shape !== undefined
          ? { arguments: shape }
          : use === "call" && sole !== undefined && isHandleKind(sole)
            ? { handle: sole }
            : {}),
      },
      detail: {
        text,
        kinds: kinds.map((item) => item.tag),
        member: member.replace(/^\.|\(\)$/g, ""),
      },
    });
  };
  const nulls = kinds.filter((item) => item.tag === "null");
  const others = kinds.filter((item) => item.tag !== "null");
  // (a call on a handle is judged by its kind's methods; a handle's properties, but its own `ownMember` and those it
  // surely lacks (`handlesWithout`) below, and a speaker's members are the runtime's, but for speakers the analysis names)
  const unmodelled = (tag: ItemTag): boolean =>
    REFERENCE.has(tag) &&
    !(use === "call" && isHandleKind(tag)) &&
    !(tag === "speaker" && lacksField !== null);
  // (a handle's own member, `HANDLE_MEMBERS`: a read of its property of one type that is never `null`, a store into a
  // message's `text`, and a store that reaches handles alone, whose value is judged by the property's type, r4-549)
  const name = member.slice(1);
  const ownMember = (tag: ItemTag): boolean =>
    use !== "call" &&
    member.startsWith(".") &&
    isHandleKind(tag) &&
    (use === "read"
      ? propertyTypeOn([tag], name) !== undefined
      : handlesAlone ||
        (tag === "messageHandle" && isAssignableHandleProperty("messageHandle", name)));
  const lacking = others.filter(
    (item) => concrete(item) && !unmodelled(item.tag) && !takes(item.tag),
  );
  const definite = (items: readonly Item[]): boolean =>
    items.length > 0 && items.length === kinds.length && items.every((item) => item.cert === "def");
  const without = use === "read" ? surelyWithout(walk, kinds, member, "read") : null;
  if (without !== null) {
    handlesLack(walk, site, receiver(), receiverPlace, without, member, "read");
    return;
  }
  if (definite(nulls) || definite(lacking)) {
    const { rule } = ruled();
    error(
      walk,
      "member-read",
      site,
      rule.rule === "member" && definite(nulls)
        ? { ...rule, ...nullSource(walk, nulls[0], receiverPlace) }
        : rule,
      (definite(nulls) ? nulls : lacking).map((item) => item.tag),
    );
    return;
  }
  const has = `has ${what} before the ${use}`;
  const offending: Offending[] = [
    ...nulls.slice(0, 1).map((item): Offending => [item, `is not null before the ${use}`]),
    ...offendingKinds(lacking).map(({ item }): Offending => [item, has]),
    // (all that a speaker may do at a tested read is lack the property)
    ...offendingKinds(
      others.filter(
        (item) =>
          unmodelled(item.tag) && !ownMember(item.tag) && !(tested && item.tag === "speaker"),
      ),
    ).map(({ item }): Offending => [{ ...item, context: "unmodelled" }, has]),
  ];
  const unknown = others.filter((item) => isOpaque(item) || isExternal(item));
  const unknownEntry = (extra.length === 0 ? unknown.slice(0, 1) : []).map((item): Offending => {
    // the kinds that have the member in words: `an object`, `text (string) or a list`
    const takers = MEMBER_KINDS.filter((kind) => takes(kind));
    return [
      item,
      `is ${takers.length === 0 ? "a value" : described(takers)} with ${what} before the ${use}`,
    ];
  });
  offending.push(...unknownEntry);
  // (an unmodelled member is the runtime's: a speaker or handle is a kind a test narrows to, with no fallback)
  const having = others.filter((item) => unmodelled(item.tag) || takes(item.tag));
  for (const [item, on] of [...offending, ...extra]) {
    const text = label();
    nullWarning(
      walk,
      "member-read",
      site,
      item,
      `check that ${text} ${on}`,
      text,
      ruled().rule,
      having,
      ["non-null"],
      ruled().detail,
      receiverPlace,
    );
  }
}

/**
 * The handle kinds that surely lack `member` (`handlesWithout`), but none in a script that holds a type test
 * (`holdsTypeTest`): which reads and stores a test covers is not known (#4479).
 */
function surelyWithout(
  walk: Consumers,
  receiver: readonly Item[],
  member: string,
  use: "read" | "store",
): readonly HandleKind[] | null {
  return walk.pass.program.holdsTypeTest ? null : handlesWithout(receiver, member, use);
}

/**
 * The error of a member that the handles `kinds` surely lack (`handlesWithout`): a property's in its one kind's words.
 * Behind a parameter without a type it names the kinds with the property that a type test can find there (V30 §13).
 */
function handlesLack(
  walk: Consumers,
  site: SourceSite,
  receiver: string,
  receiverPlace: PlaceId | undefined,
  kinds: readonly HandleKind[],
  member: string,
  use: "read" | "store",
): void {
  if (!member.startsWith(".")) {
    error(walk, "member-read", site, { rule: "member", receiver, member, use }, kinds);
    return;
  }
  const { program } = walk.pass;
  const root =
    receiverPlace === undefined
      ? undefined
      : program.place(
          program.targetRoot(program.occurrenceOf.get(receiverPlace) ?? receiverPlace).root,
        ).kind;
  const tests =
    root?.kind === "parameter" && root.written === null
      ? kindsWithProperty(
          member.slice(1),
          ({ assign }) => use === "read" || assign !== undefined,
        ).filter((kind) => VALUE_KINDS[kind].written)
      : [];
  const rule = {
    rule: "member",
    receiver,
    member,
    use,
    handle: kinds[0]!,
    ...(tests.length === 0 ? {} : { tests }),
  } as const;
  error(walk, "member-read", site, rule, kinds);
}

/** Whether a receiver's sources have a property (`propertyPresence`). */
interface Presence {
  readonly state: "none" | "some" | "all";
  readonly literal: Writer | null;
  readonly unknown: boolean;
}

/** Each walk's presences by receiver key and property, kept as long as the walk. */
const presences = new WeakMap<Consumers, Map<string, Presence>>();

/**
 * For a store: whether the receiver's sources have the property, once per receiver key and property: `none` (every
 * known source lacks it), `some`, `all`; the sources are those the contract reads at the property's path, and the
 * earliest literal that lacks it, where the store's error points (ADR 1.4); and whether one gives an unknown there, which
 * an object the analysis cannot list gives at every property (#1436).
 */
function propertyPresence(walk: Consumers, receiver: Key, property: string): Presence {
  const { program, contract } = walk.pass;
  const memoKey = joinParts(receiver, property);
  let memo = presences.get(walk);
  if (memo === undefined) presences.set(walk, (memo = new Map()));
  const known = memo.get(memoKey);
  if (known !== undefined) return known;
  const path = keyPath(receiver);
  let lacks = false;
  let has = false;
  let unknown = false;
  let literal: Writer | null = null;
  // the state after a source, or after a run of them read in order (`presenceSteps`)
  const take = (step: PresenceStep): void => {
    lacks = (step.mask & 1) !== 0;
    has = (step.mask & 2) !== 0;
    unknown ||= step.unknown;
    literal = firstWriter(literal, step.literal);
  };
  const see = (items: readonly Item[]): void =>
    take(presenceSteps(items)[(lacks ? 1 : 0) | (has ? 2 : 0)]!);
  for (let length = path.length; length >= 0 && !(lacks && has); length -= 1) {
    program.work.charge("checks");
    const stored = contract.prefixStores(keyOf(keyPlace(receiver), path.slice(0, length)));
    const below = joinSteps(path.slice(length), [property]);
    for (const entry of stored.list)
      if (!(lacks && has)) see(walk.run(contract.entryAt(entry, below)));
    if (lacks && has) break;
    // (the prefix's layers' sources in order, as their summary's steps, #1466; each by itself where it declines)
    const state = (lacks ? 1 : 0) | (has ? 2 : 0);
    const after = contract.summaryPresence(stored, below, state, (work) => walk.run(work));
    if (after !== null) take(after);
    else
      for (const sub of contract.relevantSubs(stored, below))
        if (!(lacks && has)) see(walk.run(contract.subAt(sub.key, below)));
  }
  const presence = { state: lacks ? (has ? "some" : "none") : "all", literal, unknown } as const;
  keepText(program.work, memoKey.length);
  memo.set(memoKey, presence);
  return presence;
}

/** Every store through a member and every add: its receiver, and whether the list an `addAll` takes may be `null`. */
export function receivers(walk: Consumers): void {
  const { program, definitions } = walk.pass;
  walk.enter(2);
  for (const d of walk.order(
    [...definitions.storeDefs, ...definitions.ownHandleStores].filter(
      (found) => found.recv !== null && (found.kind === "whole" || found.kind === "add"),
    ),
  )) {
    walk.reading = d.prep ?? d.node;
    const store = handleStoreOf(walk.admission, d);
    const own = store !== null && store.kind !== "messageHandle" ? store.receiver : null;
    const receiver = own ?? storeReceiver(walk.admission, d);
    const owner = d.into === undefined ? undefined : program.projOf.get(d.into)?.owner;
    const at = d.into !== undefined ? ownSpan(walk, d.into, d.site) : d.site;
    const recvPath = keyPath(d.recv!);
    const label = shownLabel(
      walk,
      owner !== undefined
        ? keyLabel(walk, owner)
        : recvPath.reduce(
            (above, step) => labelBelow(above, propertyName(step)),
            labelRoot(walk.pass.contract, d.place),
          ),
    );
    for (const item of receiver)
      walk.admission.boundaryFor(item, () => {
        const text = label();
        return obligation(
          "null-check",
          at,
          text,
          ["non-null"],
          `check that ${text} accepts the store`,
        );
      });
    const property = d.kind === "whole" ? (d.path.at(-1) ?? null) : null;
    const method =
      d.kind === "add"
        ? d.how === "element"
          ? "add"
          : d.how === "elements"
            ? "addAll"
            : undefined
        : undefined;
    const takes = (tag: ItemTag): boolean =>
      d.kind === "add"
        ? method === undefined || hasMethod(tag, method)
        : property === "element"
          ? tag === "list" || tag === "dict"
          : tag === "object";
    const what =
      d.kind === "add"
        ? `.${method}()`
        : property === "element"
          ? "an element store"
          : `a store of .${property === null ? property : propertyName(property)}`;
    const receiverText =
      owner !== undefined ? () => program.textAt(ownSpan(walk, owner, d.site)) : label;
    const member =
      d.kind === "add"
        ? `.${method ?? "add"}()`
        : property === "element"
          ? "[i]"
          : `.${property === null ? "" : propertyName(property)}`;
    // (asked first of the kinds at the path's resolving, then of those it leads to after the right side too, V30 §5)
    const without =
      surelyWithout(walk, receiver, member, "store") &&
      surelyWithout(walk, pathKinds(walk.admission, d, receiver), member, "store");
    if (without !== null && d.kind === "whole") {
      handlesLack(walk, at, receiverText(), owner, without, member, "store");
      continue;
    }
    // ADR 1.4: a store of a property into objects: every known source lacks it, an error at the literal; some
    // lacks it, its member obligation; every source has it, nothing
    const extra: Offending[] = [];
    if (
      property !== null &&
      property !== "element" &&
      receiver.some((item) => item.tag === "object")
    ) {
      const presence = propertyPresence(walk, d.recv!, property);
      const alone = receiver.every((item) => item.tag === "object");
      if (presence.state === "none" && alone && !receiver.some((item) => item.guarded === true)) {
        error(
          walk,
          "member-read",
          presence.literal ?? d.site,
          {
            rule: "absent",
            receiver: receiverText(),
            property: propertyName(property),
            store: presence.literal === null ? null : at,
            properties: [...propertiesOf(walk, { key: d.recv! })],
          },
          [],
        );
        continue;
      }
      // (every source the contract reads has it, but an unknown there may be one an object the analysis cannot list
      // lacks, as the read's: ADR 1.8, #1436)
      const unlisted =
        presence.state === "all" && presence.unknown && owner !== undefined
          ? unlistedObject(walk, owner, { node: d.prep ?? d.node, kinds: receiver })
          : null;
      if (presence.state !== "all" || unlisted !== null)
        extra.push([
          unlisted ??
            makeItem("unknown", null, { reasons: REASON.missing, context: "missing", cert: "pos" }),
          `has .${propertyName(property)} before the store`,
        ]);
    }
    memberChecks(
      walk,
      at,
      label,
      receiver,
      takes,
      what,
      "store",
      receiverText,
      member,
      extra,
      owner,
      undefined,
      undefined,
      own !== null,
    );
    if (method === "addAll" && d.value !== undefined) addedList(walk, d.value, d.node, d.site);
  }
  // (an add on a value no name holds makes no definition, `Definitions.#store`: its receiver is judged here as a call's,
  // at the call as a named method's is, #4142; the change itself is lost, TSV067 at `changedCopies`; each projection to
  // the receiver's root is charged, as a chain below a literal is as long as its source)
  for (const c of program.addStores) {
    program.work.charge("checks");
    const projection = program.projOf.get(c.into);
    if (projection?.node === undefined || projection.node === null) continue;
    let root = c.into;
    for (
      let step: typeof projection | undefined = projection;
      step !== undefined;
      step = program.projOf.get(root)
    ) {
      program.work.charge("indexSteps");
      root = program.occurrenceOf.get(step.owner) ?? step.owner;
    }
    if (program.place(root).kind.kind === "binding") continue;
    const call = program.place(c.into).site ?? c.site;
    walk.reading = projection.node;
    methodReceiver(
      walk,
      call,
      projection.node,
      projection.owner,
      c.how === "element" ? "add" : "addAll",
    );
  }
}
