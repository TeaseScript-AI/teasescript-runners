import type { PlaceId } from "../../graph.js";
import type { CorePass } from "../answers.js";
import type { FlowNode } from "../flow-graph.js";
import type { Work } from "../solver.js";
import type { Allowed } from "./kind-bits.js";
import { testMentions } from "./mentions.js";
import { provedParts } from "./proof-query.js";

/**
 * #7239: what narrowing says of a read's kinds at a point. `held`: the kinds the type tests' proofs that hold there
 * leave it, their intersection, never empty; `clear`: no test names the read's root at any path, anywhere in the
 * program, so no proof can narrow it; `undecided`: neither is known.
 */
export type Validity =
  | { readonly kind: "held"; readonly allowed: Allowed }
  | { readonly kind: "clear" }
  | { readonly kind: "undecided" };

const CLEAR: Validity = { kind: "clear" };
const UNDECIDED: Validity = { kind: "undecided" };

/**
 * The validity of the read occurrence `read` at the path `rest` below it, at `point`: by default the node whose state
 * it reads (`occNode`), its typed call's snapshot for a default (F18). The proof's parts are those at the read's own
 * expression (`provedParts`), each checked at `point`. A read the analysis placed nowhere, or of a root a test
 * may name with no part holding, is undecided.
 */
export function* validity(
  pass: CorePass,
  read: PlaceId,
  rest: readonly string[],
  point: FlowNode | null = pass.program.occNode.get(read) ?? null,
): Work<Validity> {
  pass.program.work.charge("eventSteps");
  const { program, guards } = pass;
  const root = program.occurrenceOf.get(read);
  if (root === undefined) return UNDECIDED;
  if (!testMentions(guards.narrowing).has(root)) return CLEAR;
  const site = program.place(read).site;
  const node = site === null ? null : program.exprAt(site);
  if (node === null || point === null) return UNDECIDED;
  const parts = yield* provedParts(pass, node, rest, point);
  return parts.kind === "held" && parts.allowed !== 0
    ? { kind: "held", allowed: parts.allowed }
    : UNDECIDED;
}
