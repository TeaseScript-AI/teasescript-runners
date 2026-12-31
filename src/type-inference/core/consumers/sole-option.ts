import type { PlaceId } from "../../graph.js";
import { isExternal } from "../admission.js";
import type { Consumers } from "../consumers.js";
import { writtenOf } from "../contract/terms.js";
import { withoutEmpty } from "../exact-path.js";
import type { FlowNode, NamingNode } from "../flow-graph.js";
import type { Item, ItemTag } from "../items.js";
import { leaves, NULL, tagBits, type Allowed } from "../narrowing/kind-bits.js";
import { provedAllowed, provedThrough } from "../narrowing/proof-query.js";
import { siteKey } from "../program.js";
import { OPERAND_POSITIONS } from "../slice-syntax/operand-rules.js";
import { domainItems, quietKinds } from "./names.js";

// The only option of an `askChoice` (V30 §20): one answer where it is read, for its check (`choiceValues`), the operand's
// gates and the refusal at a `return`. It says what the option may hold there, and whether a kind that gives no buttons
// is shown to come there: a restriction the analysis lost proves no fault (V30 §13).

/** The kinds whose elements give the buttons: the operand row's, its one home. */
const TAKES: readonly ItemTag[] = OPERAND_POSITIONS.interactionExpression["askChoice.only"].takes;

/** What the only option of an `askChoice` may be where it is read. */
export interface SoleOption {
  /** What it may hold there: its domain's kinds that the tests at the read leave, `null` among them. */
  readonly items: readonly Item[];
  /**
   * `fits`: a list or set, or what the analysis lost, with at most a `null` beside it, which is the null rule's to say.
   * `wrong`: its error, a kind that gives no buttons, or outside data of no known type, is shown to come there.
   * `unsure`: one is possible and not shown, so the ask's own check decides it as the script runs.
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

/** Whether an item says that no buttons may come: a kind of another value, or outside data of no known type. */
export function givesNoButtons(item: Item): boolean {
  return item.tag === "unknown" ? isExternal(item) : !TAKES.includes(item.tag);
}

function answered(
  walk: Consumers,
  value: PlaceId,
  node: FlowNode,
  items: readonly Item[],
): SoleOption["answer"] {
  const others = items.filter(givesNoButtons);
  if (others.length === 0) return "fits";
  const wrong = others.filter(({ tag }) => tag !== "null");
  // (`null` alone gives no buttons either)
  if (wrong.length === 0) return others.length < items.length ? "fits" : "wrong";
  const open = items.some(({ tag }) => tag === "unknown" || TAKES.includes(tag));
  return !open || comes(walk, value, node, wrong) ? "wrong" : "unsure";
}

/**
 * Whether a kind of `wrong` is shown to come to the read at `value`: by a writer that brings it on some route
 * (`NarrowingRoutes.required`), or as outside data that the script's own code reads (`fromHost`), here or as a call's
 * argument, and the tests on its way leave open (`openKinds`).
 */
function comes(walk: Consumers, value: PlaceId, node: FlowNode, wrong: readonly Item[]): boolean {
  const { program, guards } = walk.pass;
  const { routes, transport } = guards.narrowings(walk.pass);
  for (const { tag } of wrong)
    if (tag !== "unknown" && walk.solve(routes.required(value, tag)) !== null) return true;
  // (of `x otherwise y`, what `x` brings by its own type: whether `y` is ever read is not shown)
  const op = program.opOf.get(value);
  const read = op?.kind === "fallback" ? op.left : value;
  const own = read === value ? wrong : domainItems(walk, read, node, []).filter(givesNoButtons);
  const at = transport.readNode(read);
  const root = at === null ? null : wholeRead(walk, at);
  if (at === null || root === null) return false;
  const takes = TAKES.reduce((bits, tag) => bits | tagBits(tag), NULL);
  const bad = own.reduce((bits, { tag }) => bits | tagBits(tag), 0) & ~takes;
  const left = bad & routes.openKinds(at, root);
  if (left === 0) return false;
  if (program.place(root).kind.kind === "parameter")
    return walk.valueItems(read, node, []).some((item) => argumentBrings(walk, item, left));
  return fromHost(walk, at, root);
}

/** Whether a parameter's `item` comes from an argument that brings a kind of `left` to the call. */
function argumentBrings(walk: Consumers, item: Item, left: Allowed): boolean {
  if (item.writer?.kind !== "argument") return false;
  const { program, guards } = walk.pass;
  const { routes, transport } = guards.narrowings(walk.pass);
  const argument = program.placeBySite.get(siteKey(item.writer));
  if (argument === undefined) return false;
  const at = transport.readNode(argument);
  const root = at === null ? null : wholeRead(walk, at);
  // (an argument that reads no variable: what it is itself, no mark of a test on it)
  if (at === null || root === null)
    return (
      item.tag !== "unknown" &&
      (tagBits(item.tag) & left) !== 0 &&
      item.guarded !== true &&
      item.tested !== true
    );
  return (routes.openKinds(at, root) & left) !== 0 && fromHost(walk, at, root);
}

/** The variable a read takes whole, else `null`. */
function wholeRead(walk: Consumers, at: NamingNode): PlaceId | null {
  const path = walk.pass.guards.narrowings(walk.pass).transport.carry(at, []);
  return path === null || path.steps.length > 0 ? null : path.root;
}

/**
 * Whether the variable `root` read at `at` is a host value, or an untouched copy of one. Never in a function: its caller
 * may have tested the variable.
 */
function fromHost(walk: Consumers, at: NamingNode, root: PlaceId): boolean {
  const { program, guards } = walk.pass;
  if (program.flow.regions[at.region]?.kind === "function") return false;
  if (program.isHost(root)) return true;
  const { transport } = guards.narrowings(walk.pass);
  const path = transport.carry(at, []);
  const source = path === null ? null : walk.solve(transport.supply(path, at, true));
  return source?.kind === "read" && program.isHost(source.carried.root);
}
