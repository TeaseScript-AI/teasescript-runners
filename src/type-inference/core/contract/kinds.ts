import { isScalarKind } from "../../../static-types.js";
import type { PlaceId } from "../../graph.js";
import { hasIdentity, VALUE_KIND_NAMES, type ValueKind } from "../../../values/value-kinds.js";
import { SELECTED_TEXT, SELECTED_VALUE } from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import {
  DECLARED_EMPTY,
  EMPTY,
  makeItem,
  computedMarks,
  eligibleNull,
  ordinaryNull,
  REASON,
  type Item,
  type ItemTag,
  unknownNull,
  type Writer,
} from "../items.js";
import {
  dictList,
  memberStep,
  measuresLength,
  selectsElement,
  toggleKinds,
  type ConversionCategory,
} from "../method-categories.js";
import type { Gives } from "../operation-rows/gives.js";
import { propertyTypeOn, type HandleKind } from "../../../handle-members.js";
import { propertyName } from "../program.js";
import type { ResolvedStep } from "../projection-steps.js";
import type { AnalysisInput } from "../region/input.js";
import type { Decision, Work } from "../solver.js";
import { conversionKind } from "./terms.js";

// The items and kinds the contract side builds: an unknown, a reference, a typed default's, a host's or an empty collection's.

/**
 * The reference kinds (V30 §12, §37), the kinds whose values have an identity: a speaker and every handle; an
 * access through one has no modelled member.
 */
export const REFERENCE: ReadonlySet<ItemTag> = new Set(VALUE_KIND_NAMES.filter(hasIdentity));

export const COLLECTIONS: ReadonlySet<ItemTag> = new Set(["list", "set", "dict", "object"]);

/** An unknown with `reasons`, a set of `REASON` bits. */
export function unknownItem(reasons: number, writer: Writer | null = null): Item {
  return makeItem("unknown", writer, { reasons });
}

/**
 * The mark travels with the value through every transfer: an item a transfer makes from others (a method's or a
 * member's declared result, a copy, a length, a loop's visit) is guarded, and possible, where one of them is.
 */
export function carried(item: Item, from: readonly Item[]): Item {
  // (a transfer's result is computed: never external data a test refined, `computedMarks`, #1073)
  const marks = computedMarks(from);
  const guard = from.find((each) => each.guarded === true);
  return guard === undefined
    ? { ...item, ...marks }
    : { ...item, ...marks, cert: "pos", context: item.context ?? guard.context };
}

/**
 * A typeless load's or parse's `default:` `null` beside its external data: the literal `null` (`literal`,
 * `literalNull`) carries the ingress's word, the unknown result's own (V30 §13, #5910); a default that holds only `null`
 * otherwise, as a read of a written `T?`, gives a `null` of its own.
 */
export function ingressNull(writer: Writer | null = null, literal = true): Item {
  return makeItem("null", writer, { cert: "pos", ...(literal ? { word: "unknown" } : {}) });
}

/** The `REASON` bits of an unknown that is no completed answer (`undecided`). */
const INCOMPLETE = REASON.budget | REASON.opaque | REASON.missing | REASON.deferred;

/**
 * Whether a completed answer decides no type: its items hold no kind but `unknown`, `null` or `empty` (ADR 0021 rules
 * 1.7, 7.4), and no unknown is a stopped, opaque, missing or deferred answer, which decides nothing either way.
 */
export function undecided(items: readonly Item[]): boolean {
  return items.every(
    (item) =>
      (item.tag === "unknown" && (item.reasons & INCOMPLETE) === 0) ||
      item.tag === "null" ||
      item.tag === "empty",
  );
}

/**
 * Whether a fallback's items hold, at the value a `get` or `otherwise` selects, an unknown value's own or eligible
 * `null` (`unknownNull`).
 */
export function carriesUnknownNull(items: readonly Item[], rest: readonly string[]): boolean {
  return rest.length === 0 && items.some(unknownNull);
}

/**
 * A typeless load's or parse's default items at `rest` (`typedDefault`), its eligible `null` ordinary where the
 * default's settled type (`settled`, its contract) there, or below the value its root's, is not `undecided`: a later
 * store or a known aggregate decides it (ADR 0021 rules 1.1, 7.4; V30 §12). Read only where such a `null` is there.
 */
export function* passedDefault(
  items: readonly Item[],
  rest: readonly string[],
  settled: (at: readonly string[]) => Work<readonly Item[]>,
): Work<readonly Item[]> {
  if (!items.some(unknownNull)) return items;
  // #1668: a predicate on the default's settled type: it decides a `null`'s eligibility, never the answer's items
  if (!undecided(yield* settled(rest))) return items.map(ordinaryNull);
  // #1668: a predicate on the default's settled root: a known aggregate keeps its parts' `null`s ordinary
  return rest.length === 0 || undecided(yield* settled([])) ? items : items.map(ordinaryNull);
}

/** An item without its eligibility (`Item.eligible`): the base's ordinary `null`. */
export function ineligible(item: Item): Item {
  return item.eligible === true ? ordinaryNull(item) : item;
}

/**
 * Whether a parse's text is of known type, not outside data: its settled type (`settled`, its contract) is not
 * `undecided`, as a literal's, a copy's of one or an ask's answer. Only a parse of outside data (a host value, a load,
 * another parse) passes on eligibility (`ineligible`, rulings 88294 and 88456 on #6001; #6024).
 */
export function* knownText(
  text: PlaceId | undefined,
  settled: (value: PlaceId) => Work<readonly Item[]>,
): Work<boolean> {
  // #1668: a predicate on the text's settled type: it decides eligibility, never the answer's items
  return text === undefined || !undecided(yield* settled(text));
}

/**
 * A fallback's items at `rest` as the `get` or `otherwise` that selects it holds them: at the value itself, its `null`s
 * ordinary (`ordinaryNull`, r4-496), eligible where nothing decides the type beside it nor the fallback's (`passedOn`:
 * a receiver's element, a left side, the fallback's settled type, `undecided`; `eligibleNull`, ADR 0021 rule 7.4);
 * below it, a copy's (V30 §18).
 */
export function selectedFallback(
  items: readonly Item[],
  rest: readonly string[],
  passedOn = false,
): Item[] {
  if (rest.length > 0) return [...items];
  return items.map(passedOn ? eligibleNull : ordinaryNull);
}

/**
 * A `get`'s `default:` items at `rest` (`selectedFallback`); the literal `null` on a receiver of no known kind (a
 * typeless parse's value, outside data; `receiver`, read only for a literal `null`, else `null`) is the unknown
 * result's own (`ingressNull`): V30 §18's optional of an unknown value is unknown (V30 §13), the use's check takes it,
 * never the route rule (r4-496). A known list or dict keeps it ordinary, empty or open.
 */
export function defaultBeside(
  receiver: readonly Item[] | null,
  fallback: readonly Item[],
  rest: readonly string[],
  passedOn = false,
): Item[] {
  const unknown =
    receiver !== null &&
    receiver.some((item) => item.tag === "unknown") &&
    receiver.every((item) => item.tag === "unknown" || item.tag === "null" || item.tag === "empty");
  return selectedFallback(fallback, rest, passedOn).map((item) =>
    unknown && item.tag === "null" ? { ...item, word: "unknown" } : item,
  );
}

/**
 * A conversion's `default:` items as its result holds them (V30 §12, §13): a value the analysis cannot know is what the
 * runtime's conversion check admits as a default (`acceptedDefault`, `fitsDefault`): the result kind, and `null` where
 * the default may be `null`, whatever the analysis read or left unread, the run's check deciding it.
 */
export function convertedDefault(
  conversion: Extract<ConversionCategory, { readonly kind: "converts" }>,
  items: readonly Item[],
): Item[] {
  if (!conversion.checksDefault) return [...items];
  return items.flatMap((item) =>
    item.tag !== "unknown"
      ? [item]
      : [
          makeItem(conversionKind(conversion.result), item.writer),
          ...(conversion.optional ? [makeItem("null", item.writer, { cert: "pos" })] : []),
        ],
  );
}

/**
 * Whether a default's kinds say only "not known yet" (V30 §15) without agreeing on it: a field that is `null` in some
 * objects it can give and absent from the others.
 */
function nullOrAbsent(items: readonly Item[]): boolean {
  return (
    items.some((item) => item.tag === "null") &&
    items.some((item) => item.tag !== "null") &&
    items.every((item) => item.tag === "null" || item.reasons === REASON.missing)
  );
}

/**
 * The kinds a `load` or `fromJson` takes from its default's completed kinds (the input): its own, `null`s ordinary
 * (r4-496); `unknown` where it has none or only `null`, then with the ingress `null` at the value itself, the default's
 * writer where `writer` asks, unless it is a `rejected` literal `null` (`rejectedNullDefault`); `unknown` beside its own
 * `null` where it is `nullOrAbsent` (r4-565). `parsed` is a `fromJson`'s default (`parsesDefault`).
 */
export function typedDefault(
  { nullParts }: Pick<AnalysisInput, "nullParts">,
  rest: readonly string[],
  writer: boolean,
  rejected = false,
  literal = true,
  parsed = false,
): Decision {
  return {
    choose: (input) => {
      if (withoutEmpty(input).length === 0) return "none";
      if (input.every((item) => item.tag === "null")) return "null";
      if (!nullOrAbsent(withoutEmpty(input))) return "own";
      // (typed `null` below an element of a parse, it would play a script the base refuses with the value lost; one
      // from a collection that may be empty the base plays so)
      if (parsed && rest.includes("element") && withoutEmpty(input).length === input.length)
        return "nullOrAbsent";
      if (!nullParts.open) return "own";
      nullParts.met();
      return "nullOrAbsent";
    },
    // (#1668: the default's own kinds (`own`, or open) keep its input's items, so its inclusions, qualified; `none`
    // (no kinds) and `null` (only nulls, which it replaces) keep none of them)
    flow: (choice, inclusions) =>
      choice === "none" || choice === "null"
        ? []
        : inclusions.map((inclusion) => ({
            ...inclusion,
            qualifiers: ["defaultChoice", ...inclusion.qualifiers],
          })),
    answer: (choice, input) => {
      if (choice === "none") return [unknownItem(REASON.external), ...withoutEmpty(input)];
      if (choice === "nullOrAbsent")
        return [unknownItem(REASON.external), ...input.map(ordinaryNull)];
      // (an unknown or eligible `null` passed on is eligible, rule 7.4; `passedDefault` asks the settled types, a parse
      // of a text of known type none, `knownText`)
      if (choice !== "null") return input.map(eligibleNull);
      const first = input.find((item) => item.tag === "null");
      return [
        unknownItem(REASON.external),
        ...(rest.length === 0 && !rejected
          ? [ingressNull(writer ? (first?.writer ?? null) : null, literal)]
          : []),
        ...input.filter((item) => item.tag !== "null"),
      ];
    },
  };
}

/** A default holds only `null`, or nothing (`[ingressNull()]`, or none), on its completed kinds. */
export const ONLY_NULL: Decision = {
  choose: (input) => (input.every((item) => item.tag === "null") ? "null" : "other"),
  answer: (choice) => (choice === "null" ? [ingressNull()] : []),
  // (#1668: its answer is made anew, its input's items in neither choice's)
  flow: () => [],
};

/** A collection holds an element, on its completed elements: one at least, and no mark that it may be empty. */
export const HELD: Decision = {
  choose: (input) =>
    input.length > 0 && !input.some((item) => item.tag === "empty") ? "held" : "other",
  answer: (choice) => (choice === "held" ? [makeItem("boolean")] : []),
  // (#1668: its answer is made anew, its input's items in neither choice's)
  flow: () => [],
};

/** An object's own `first`, `last` or `random`, which the core does not read. */
export const OWN_SELECTION: Item = Object.freeze(
  makeItem("unknown", null, { reasons: REASON.opaque, context: "unmodelled", cert: "pos" }),
);

/** A reference's member, the runtime's. */
export const OPAQUE_MEMBER: Item = OWN_SELECTION;

/** What a receiver's kinds hold beside them where its component decided it a reference (`RECEIVER`). */
export const HELD_REFERENCE: Item = Object.freeze(
  makeItem("unknown", null, { reasons: REASON.opaque }),
);

/**
 * What a receiver's kinds hold beside `HELD_REFERENCE` where its decision found handles and no other kind but `null`
 * (`RECEIVER`), told apart by its identity: a property of one type on each is read as that type (`handleMember`).
 */
export const HELD_HANDLES: Item = Object.freeze(
  makeItem("unknown", null, { reasons: REASON.opaque }),
);

/**
 * What a receiver's kinds hold beside `HELD_REFERENCE` where its decision found message handles and no other reference
 * kind (`RECEIVER`), told apart by its identity: its `text` is read as text (`handleMember`, r4-467).
 */
export const HELD_MESSAGE: Item = Object.freeze(
  makeItem("unknown", null, { reasons: REASON.opaque }),
);

/**
 * Whether a receiver's item has a structure a step below is read from, through the stores into it: a record or a
 * collection. A scalar or `null` has none; a reference's members are the runtime's; an unknown's members are
 * unknown for its own reasons, from its own ingress (`belowUnknown`), whatever those reasons are.
 */
export function holdsBelow(item: Item): boolean {
  return (
    item.tag !== "unknown" &&
    item.tag !== "empty" &&
    item.tag !== "null" &&
    !isScalarKind(item.tag) &&
    !REFERENCE.has(item.tag)
  );
}

/** Whether a receiver's kinds, as a `RECEIVER` demand answers them, are a reference's. */
export function heldReference(items: readonly Item[]): boolean {
  return items.includes(HELD_REFERENCE);
}

/** Whether a receiver's kinds, as a `RECEIVER` demand answers them, are only handles' but for `null`. */
export function heldHandles(items: readonly Item[]): boolean {
  return items.includes(HELD_HANDLES);
}

/**
 * Whether a receiver's kinds, as a `RECEIVER` demand answers them, take r4-467's exception for a message's `text`: its
 * references are messages alone, beside another kind, so that the handles-only choice did not apply.
 */
export function heldMessage(items: readonly Item[]): boolean {
  return items.includes(HELD_MESSAGE);
}

/**
 * The type the property at a key's step has on every handle kind of `kinds` (`HANDLE_MEMBERS`, V30 §22, §27, §37),
 * `undefined` where a kind lacks it, gives `null` or another type (`propertyTypeOn`): such a read stays opaque by F19a
 * (docs/specifications/type-inference-accepted-record/contract.md#r4-529).
 */
export function handlePropertyKind(
  kinds: Iterable<HandleKind>,
  step: string,
): ValueKind | undefined {
  return propertyTypeOn(kinds, propertyName(step));
}

/**
 * A handle's items at `rest` below it: its own property of one type (`handlePropertyKind`), `opaque` for any other read
 * (a read below a property is that value's own member read).
 */
function handleItems(handle: HandleKind, rest: readonly string[], opaque: Item): Item[] {
  if (rest.length === 0) return [makeItem(handle)];
  const kind = rest.length === 1 ? handlePropertyKind([handle], rest[0]!) : undefined;
  return [kind === undefined ? opaque : makeItem(kind)];
}

/**
 * A property no source holds (`selectionOf`): a quoted step that is no internal step's, so no identifier's
 * (`propertyStep`).
 */
export const ABSENT = "'absent";

/** The kinds that may have a member an unknown receiver is asked for. */
export const MEMBER_KINDS: readonly ValueKind[] = [
  "string",
  "list",
  "set",
  "dict",
  "object",
  "range",
  "duration",
  "calendarDuration",
  "angle",
  "date",
  "time",
  "datetime",
  "absoluteDateTime",
];

/**
 * Whether a projection's step selects what its owner holds at the step's path, so the projection's contract below it is
 * its owner's there (a level member's normalization, `levelMember`): a property or an index; never an iteration, a
 * list's selection, a length, a dict's lists or a temporal member, which answer by themselves.
 */
function plainStep(step: string): boolean {
  if (step === "index") return true;
  return (
    step !== "iteration" &&
    step !== "entry" &&
    !selectsElement(step) &&
    !measuresLength(step) &&
    dictList(step) === undefined &&
    memberStep([step], 0) < 0
  );
}

/** `plainStep` of a projection's resolved step: an index, the collector's element step or a property's read. */
export function plainProjection(step: ResolvedStep): boolean {
  return step.op === "index" || step.op === "element" || step.op === "property";
}

/**
 * #1278: whether a step is an author's property read as any property, which a closed object of a selection answers
 * by its names alone (`selectionPieces`): no element, index or selection step, nor a member a built-in value
 * answers by itself (`plainStep`).
 */
export function propertyOnly(step: string): boolean {
  return (
    step !== "index" &&
    step !== "element" &&
    step !== SELECTED_VALUE &&
    step !== SELECTED_TEXT &&
    plainStep(step)
  );
}

/**
 * #1605: whether a position (`positions.ts`) advances by a step: a property's, or an element's below a frontier that
 * passed a wrapper, so a key's element levels stand at its parent's position, never at its root and whole path again.
 * Any other step (a selection's value or text, a member a built-in value answers) is the key's own computation.
 */
export function positionStep(step: string): boolean {
  return step === "element" || propertyOnly(step);
}

/** A stored or parsed collection may hold none. */
export function emptyAt(rest: {
  readonly length: number;
  at(index: number): string | undefined;
}): Item[] {
  return rest.length > 0 && rest.at(rest.length - 1) === "element" ? [EMPTY] : [];
}

/**
 * Host data at a path (a computed key's load too): unknown, and a collection there may hold none, whatever a
 * written type or a test later says of its elements (V30 §16).
 */
export function hostAt(rest: {
  readonly length: number;
  at(index: number): string | undefined;
}): Item[] {
  return [unknownItem(REASON.external), ...emptyAt(rest)];
}

/** `askBooleans`' answer at a path (`toggleKinds`): certain without `cancel:`, the list or `null` with it. */
export function toggleItems(
  ask: { readonly named: readonly { readonly name: string }[] },
  rest: { readonly length: number; at(index: number): string | undefined },
): Item[] {
  const cancellable = ask.named.some((argument) => argument.name === "cancel");
  return toggleKinds(rest, cancellable).map((kind) =>
    makeItem(kind, null, cancellable && rest.length === 0 ? { cert: "pos" } : {}),
  );
}

/** The rows that alone answer their operation (`givesOf`), with no operand read. */
type PlainGives = Extract<Gives, { kind: "value" | "handle" | "list" | "outside" | "open" }>;

const PLAIN: Readonly<Record<PlainGives["kind"], true>> = {
  value: true,
  handle: true,
  list: true,
  outside: true,
  open: true,
};

export function isPlain(gives: Gives): gives is PlainGives {
  return Object.hasOwn(PLAIN, gives.kind);
}

/**
 * The items at `rest` below the result of an operation with such a row, on the contract side or at its own node: they
 * differ in the marks of a member nobody models and of an empty list, and below a row that is `open`.
 */
export function plainItems(
  gives: PlainGives,
  rest: readonly string[],
  side: "contract" | "value",
): Item[] {
  const opaque = side === "contract" ? unknownItem(REASON.opaque) : OPAQUE_MEMBER;
  switch (gives.kind) {
    case "value":
      // (`null` beside another kind is a possibility: it never decides a place, A8 in `items.ts`'s `alternatives`)
      return rest.length > 0
        ? []
        : gives.kinds.map((kind) =>
            makeItem(kind, null, kind === "null" && gives.kinds.length > 1 ? { cert: "pos" } : {}),
          );
    case "handle":
      return handleItems(gives.handle, rest, opaque);
    case "list":
      if (rest.length === 0)
        return [makeItem("list", null, gives.mayBeEmpty ? { declaredList: gives.element } : {})];
      if (rest.length > 1 || rest[0] !== "element") return [];
      return gives.mayBeEmpty
        ? [makeItem(gives.element), side === "contract" ? DECLARED_EMPTY : EMPTY]
        : [makeItem(gives.element)];
    case "outside":
      return [unknownItem(REASON.external)];
    case "open":
      return [side === "contract" && rest.length > 0 ? opaque : unknownItem(REASON.external)];
    default:
      return gives satisfies never;
  }
}
