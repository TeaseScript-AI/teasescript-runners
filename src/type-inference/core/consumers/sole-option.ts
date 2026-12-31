import type { ContractFamily, PlaceId } from "../../graph.js";
import { each, steps } from "../charged-iteration.js";
import type { Consumers } from "../consumers.js";
import { writtenOf } from "../contract/terms.js";
import { keyOf, type Definition } from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import type { FlowNode } from "../flow-graph.js";
import type { Item, ItemTag } from "../items.js";
import { leaves } from "../narrowing/kind-bits.js";
import { provedAllowed, provedThrough } from "../narrowing/proof-query.js";
import { OPERAND_POSITIONS } from "../slice-syntax/operand-rules.js";
import { domainItems, quietKinds } from "./names.js";

// The only option of an `askChoice` (V30 §20): one answer where it is read, for its check (`choiceValues`), the operand's
// gates and the refusal at a `return`. It says what the option may hold there, and whether the script's own code shows a
// value without buttons to come there untested (`shown`). What a test or a lost value leaves over proves no fault: where
// the script plans, the ask then checks its option as it opens (V30 §13).

/** The kinds whose elements give the buttons: the operand row's, its one home. */
const TAKES: readonly ItemTag[] = OPERAND_POSITIONS.interactionExpression["askChoice.only"].takes;

/** The operations that never give a list or set (`+` may join two). */
const SCALARS: ReadonlySet<ContractFamily> = new Set([
  "comparison",
  "logic",
  "typeTest",
  "interpolation",
  "unit",
  "angle",
  "unary",
  "range",
]);

/** What the only option of an `askChoice` may be where it is read. */
export interface SoleOption {
  /** What it is known to hold there: its domain's kinds that the tests at the read leave, `null` among them. */
  readonly items: readonly Item[];
  /**
   * `fits`: nothing else than a list or set is known there, but a `null` beside it, which is the null rule's to say.
   * `wrong`: its error: a value without buttons, or outside data of no known type, comes there untested (`shown`).
   * `unsure`: another kind is known there but nothing shows such a value, or no kind is left: a warning, and the ask
   * checks it as it opens.
   */
  readonly answer: "fits" | "wrong" | "unsure";
  /** Whether it reads a variable with a written type. */
  readonly written: boolean;
  /** The kinds of that written type which the tests leave, where the value itself is not known; else `null`. */
  readonly bounds: readonly ItemTag[] | null;
}

/** Each walk's answers, by the value read, kept as long as the walk. */
const answers = new WeakMap<Consumers, Map<PlaceId, SoleOption>>();

/** The answer the walk made at `value` (`soleOption`), or `null` where it is no only option the walk came to. */
export function soleOptionAt(walk: Consumers, value: PlaceId): SoleOption | null {
  return answers.get(walk)?.get(value) ?? null;
}

/** The answer at `value`, the only option an `askChoice` at `node` reads, made once for a walk. */
export function soleOption(walk: Consumers, value: PlaceId, node: FlowNode): SoleOption {
  const known = soleOptionAt(walk, value);
  if (known !== null) return known;
  const { pass } = walk;
  const { program } = pass;
  const quiet = quietKinds(walk, value);
  if (quiet !== null && quiet.every((tag) => TAKES.includes(tag))) walk.skip(value);
  else program.work.charge("checks");
  const read = pass.values.provedRead(value);
  const allowed =
    read === null
      ? null
      : (walk.solve(provedAllowed(pass, read, [])) ??
        walk.solve(provedThrough(pass, read, [], false)));
  const items = domainItems(walk, value, node, []).filter(({ tag }) => leaves(allowed, tag));
  const raw = withoutEmpty(walk.valueItems(value, node, []));
  const root = program.occurrenceOf.get(value);
  const written = root !== undefined && writtenOf(program.place(root).kind) !== null;
  const made: SoleOption = {
    items,
    answer: answered(walk, value, node, items),
    written,
    bounds:
      written && raw.some(({ tag }) => tag === "unknown") ? items.map(({ tag }) => tag) : null,
  };
  const kept = answers.get(walk) ?? new Map<PlaceId, SoleOption>();
  answers.set(walk, kept.set(value, made));
  return made;
}

function answered(
  walk: Consumers,
  value: PlaceId,
  node: FlowNode,
  items: readonly Item[],
): SoleOption["answer"] {
  const others = items.filter(({ tag }) => !TAKES.includes(tag));
  if (others.length === 0) return items.length === 0 ? "unsure" : "fits";
  // (`null` beside a list or set is the null rule's to say; alone it gives no buttons either)
  if (others.length < items.length && others.every(({ tag }) => tag === "null")) return "fits";
  const op = walk.pass.program.opOf.get(value);
  const fallback = op?.kind === "fallback";
  const kind = shown(walk, fallback ? op.left : value, node);
  // (of `x otherwise y`, what `x` brings, but `null`, which `y` replaces: what `y` brings is not told)
  return kind === null || (fallback && kind === "null") ? "unsure" : "wrong";
}

/**
 * The kind of a value without buttons that the script's own code shows to come to the read of `value` with no test of it
 * on the way (V30 §20), `unknown` for outside data: one written there, or one that a variable brings on a straight run
 * (`NarrowingRoutes.straightTo`), stored there or given by a call. `null` where none is: kinds that are only left over,
 * after a test or where a call's value was lost, show nothing.
 */
function shown(walk: Consumers, value: PlaceId, node: FlowNode): ItemTag | null {
  const written = writtenThere(walk, value, node);
  if (written !== null) return written;
  const read = straightRead(walk, value, node);
  if (read === null) return null;
  if (walk.pass.program.place(read.root).kind.kind !== "parameter") return brought(walk, read);
  const how = stored(walk, read)?.how;
  return how === "argument" || how === "parameter default" ? argumentBrings(walk, read.root) : null;
}

/** Where a value read on a straight run comes from: the variable `root` read at `at`, through whole copies. */
interface StraightRead {
  readonly at: FlowNode;
  readonly root: PlaceId;
  /** Whether it may hold a kind that gives no buttons, `null` aside. */
  readonly misfits: boolean;
}

function straightRead(walk: Consumers, value: PlaceId, node: FlowNode): StraightRead | null {
  const { routes, transport } = walk.pass.guards.narrowings(walk.pass);
  const read = transport.readNode(value);
  const path = read === null ? null : transport.carry(read, []);
  if (read === null || path === null || path.steps.length > 0 || !routes.straightTo(read))
    return null;
  const misfits = domainItems(walk, value, node, []).some(
    ({ tag }) => tag !== "null" && !TAKES.includes(tag),
  );
  const copied = walk.solve(transport.supply(path, read, true));
  return copied?.kind === "read" &&
    copied.carried.steps.length === 0 &&
    routes.straightTo(copied.read)
    ? { at: copied.read, root: copied.carried.root, misfits }
    : { at: read, root: path.root, misfits };
}

/** The store or argument that gives the variable read its value, else `null`. */
function stored(walk: Consumers, { at, root }: StraightRead): Definition | null {
  return walk.pass.lists.reachingDef(keyOf(root, []), at, true)?.def ?? null;
}

/** The kind without buttons that the variable read, no parameter, holds: what its store writes, or a host value. */
function brought(walk: Consumers, read: StraightRead): ItemTag | null {
  const { program, lists } = walk.pass;
  const store = stored(walk, read);
  const region = program.flow.regions[read.at.region];
  if (store === null)
    // (a function's caller may have tested the host value)
    return region?.kind !== "function" && read.misfits && program.isHost(read.root)
      ? "unknown"
      : null;
  return store.kind === "whole" &&
    store.value !== undefined &&
    store.node.region === read.at.region &&
    lists.kept(store)
    ? writtenThere(walk, store.value, store.node)
    : null;
}

/** Per walk, the answer of `argumentBrings` for a parameter. */
const given = new WeakMap<Consumers, Map<PlaceId, ItemTag | null>>();

/**
 * The kind without buttons that some call gives the parameter, `null` only where no other is: one written at the call,
 * or that a variable brings to it on the program's own straight run.
 */
function argumentBrings(walk: Consumers, parameter: PlaceId): ItemTag | null {
  const { program, lists } = walk.pass;
  const known = given.get(walk) ?? new Map<PlaceId, ItemTag | null>();
  given.set(walk, known);
  let brings = known.get(parameter);
  if (brings !== undefined) return brings;
  brings = null;
  const { list } = lists.definitionsOf(keyOf(parameter, []));
  for (const argument of each(program.work, "checks", list)) {
    const { how, value, node } = argument;
    if (how !== "argument" || value === undefined || !lists.kept(argument)) continue;
    const read = straightRead(walk, value, node);
    const kind =
      writtenThere(walk, value, node) ??
      (read === null || program.place(read.root).kind.kind === "parameter"
        ? null
        : brought(walk, read));
    brings = kind ?? brings;
    if (brings !== null && brings !== "null") break;
  }
  known.set(parameter, brings);
  return brings;
}

/** The kind that the source writes at `value` where it gives no buttons: a literal's, or a scalar operation's. */
function writtenThere(walk: Consumers, value: PlaceId, node: FlowNode): ItemTag | null {
  const { program } = walk.pass;
  let part: PlaceId | null = value;
  for (const _ of steps(program.work, "checks", () => part !== null)) {
    const at: PlaceId = part!;
    if (program.hasOf.has(at)) break;
    const op = program.opOf.get(at);
    if (op?.kind !== "operation") return null;
    if (SCALARS.has(op.contract.family)) break;
    if (op.contract.family !== "operator") return null;
    // (`+` joins two lists too, but none to a literal beside it)
    const [left, right] = op.arguments;
    part = right !== undefined && program.hasOf.has(right) ? right : (left ?? null);
  }
  const items = part === null ? [] : walk.valueItems(part, node, []);
  const fits = items.some(({ tag }) => tag === "unknown" || tag === "empty" || TAKES.includes(tag));
  return fits ? null : (items[0]?.tag ?? null);
}
