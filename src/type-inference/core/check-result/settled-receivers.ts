// The receivers whose items settle their element when the script runs (#3706 design round 2, clauses 2 and 3): whether
// a receiver's adds publish an `AddCheckPlan` together, or keep the answer they had, and the warning of each add that
// runs, but a receiver's only add in its `let`'s run, naming where its runs come from (V30 §11; #6090).
import type { CallExpression } from "../../../ast.js";
import type { AddCheckPlan, TypeCheckPlan, TypePlan } from "../../../plan/model.js";
import type { CoreAnalysisRequest } from "../program.js";
import type { Answers } from "../answers.js";
import type { FlowNode, FlowRegion } from "../flow-graph/model.js";
import type { PlaceId } from "../../graph.js";
import { REASON, type Item } from "../items.js";
import { runChecked, type RunChecked } from "../slice-syntax.js";
import type { AddCall } from "../slice-syntax/operand-rules.js";
import { runCheckedWarning } from "../messages/run-checked.js";
import type { SliceIndex } from "./slice-index.js";

/**
 * One add of a receiver: its published check where its contract is complete, else its place's words where that contract
 * is open on an element no kind decides (`noKindDecides`), and its gate's words (`null`: none).
 */
export interface ReceiverAdd {
  readonly add: AddCall;
  readonly published: TypeCheckPlan | undefined;
  readonly openPlace: string | undefined;
  readonly what: string | null;
}

/**
 * Whether an element's items are `null`, `empty` and a parameter's own value at each of its several calls (`deferred`
 * alone), and nothing else, one `null` at least: the calls, an add's or a batch's, pass `null` alone, which decides no
 * type (V30 §12), so the contract is open; the items' fold still compares what a run adds (#3706). The strictest of the
 * per-call unknown's readings, beside `liveUnsettled`'s and `openForm`'s.
 */
export function noKindDecides(kinds: readonly Item[]): boolean {
  return (
    kinds.some((item) => item.tag === "null") &&
    kinds.every(
      (item) =>
        item.tag === "null" ||
        item.tag === "empty" ||
        (item.tag === "unknown" &&
          item.reasons === REASON.deferred &&
          item.untypedParameter === true),
    )
  );
}

export class SettledReceivers {
  /** Where the runs of each region's code come from, in words, by the region and the warning's file: made once. */
  readonly #sources = new Map<number, Map<number, string>>();

  constructor(
    private readonly answers: Answers,
    private readonly index: SliceIndex,
    private readonly request: CoreAnalysisRequest,
    private readonly warn: (outside: RunChecked) => void,
  ) {}

  /**
   * Why a receiver's adds keep their answers, or `null` where they publish together: each add has a complete check
   * holding no collection, or an open one on an element no kind decides; its element holds only items a run's values
   * settle; and each add's own check is one type where it owes one and carries the outside data its value holds, but a
   * value a type test proved of a kind its items fix, asked once the live reading has run.
   */
  decline(
    adds: readonly ReceiverAdd[],
    whenRun: () => string | null,
    collectionless: (type: TypePlan) => boolean,
    ownOf: (add: AddCall) => TypePlan | null | undefined,
  ): string | null {
    for (const { published, openPlace } of adds) {
      if (published === undefined) {
        if (openPlace === undefined) return "settled when it runs: an add with no complete check";
      } else if (!collectionless(published.type))
        return "settled when it runs: an element holding a collection";
    }
    const open = whenRun();
    if (open !== null) return `settled when it runs: ${open}`;
    for (const { add } of adds)
      if (ownOf(add) === null)
        return "settled when it runs: an add that owes a check no one type carries";
    return null;
  }

  /**
   * Each add's `AddCheckPlan`, its place the receiver's, its own type `owned`'s; and for each that runs, one warning at
   * its argument naming where its code's runs come from (`warn`, V30 §11), in place of the displaced check's, but for
   * the receiver's only add, an `add` in its `let`'s code and no loop the `let` is not in. One that cannot fail its
   * comparison warns too (#6090).
   */
  publish(
    binding: PlaceId,
    adds: readonly ReceiverAdd[],
    owned: ReadonlyMap<AddCall, TypePlan | null | undefined>,
  ): Map<AddCall, AddCheckPlan> {
    const place =
      adds.find((one) => one.published !== undefined)?.published!.place ??
      adds.find((one) => one.openPlace !== undefined)!.openPlace!;
    const checks = new Map<AddCall, AddCheckPlan>();
    for (const { add } of adds) {
      const type = owned.get(add);
      checks.set(
        add,
        type === undefined || type === null ? { place, first: true } : { place, first: true, type },
      );
    }
    const graph = this.answers.graph;
    const nodes = adds.map(({ add }) => graph.expressionAt(this.index.site(add)));
    const declared = this.answers.program().place(binding);
    const start = declared.site === null ? undefined : graph.statementAt(declared.site);
    const only = adds.length === 1 && adds[0]!.add.callee.property.name === "add";
    adds.forEach(({ add, what }, at) => {
      const node = nodes[at];
      if (node?.dead === true) return;
      if (only && node !== undefined && start !== undefined && sameRun(node, start)) return;
      const file = this.index.fileOf(add);
      const value = add.arguments[0].value;
      const list = declared.kind.kind === "binding" ? declared.kind.name : null;
      const from = node === undefined ? "" : this.#from(node.region, file);
      this.warn({
        ...runChecked(
          { file, span: value.span, what: what ?? "an add on a list its items settle" },
          runCheckedWarning({ check: "settled", value, list, from }),
        ),
        displacesFixed: true,
      });
    });
    return checks;
  }

  /**
   * Where the runs of `region`'s code come from: each block's registration up to the function or file that creates
   * it, then that function's calls in code that may run, each by its line; empty for a file's code.
   */
  #from(region: number, file: number): string {
    let byFile = this.#sources.get(region);
    if (byFile === undefined) this.#sources.set(region, (byFile = new Map()));
    const known = byFile.get(file);
    if (known !== undefined) return known;
    const graph = this.answers.graph;
    const line = (at: number, span: { readonly start: { readonly line: number } }): string =>
      `line ${span.start.line + 1}${at === file ? "" : ` of ${this.request.files[at]!.path}`}`;
    const parts: string[] = [];
    let calls: CallExpression[] = [];
    for (let at: number | null = region; at !== null;) {
      this.answers.messageWork(1);
      const current: FlowRegion = graph.regions[at]!;
      if (current.kind !== "handler") {
        if (current.kind === "function")
          calls = graph
            .sitesOf(current)
            .flatMap((site) => (site.call === null || site.callIn.dead ? [] : [site.call]));
        break;
      }
      const { creation } = current;
      if (creation.span !== null)
        parts.push(`the ${current.handler} on ${line(creation.file, creation.span)}`);
      at = current.parent;
    }
    this.answers.messageWork(calls.length);
    const order = (call: CallExpression): [number, number] => [
      this.index.fileOf(call),
      call.span.start.offset,
    ];
    calls.sort((a, b) => order(a)[0] - order(b)[0] || order(a)[1] - order(b)[1]);
    const named = [...new Set(calls.map((call) => line(this.index.fileOf(call), call.span)))];
    if (named.length > 0)
      parts.push(`${named.length === 1 ? "the call on" : "the calls on"} ${named.join(", ")}`);
    const from =
      parts.length <= 1
        ? (parts[0] ?? "")
        : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)!}`;
    byFile.set(file, from);
    return from;
  }
}

/** Whether a node runs once in each run of the code a `let` stands in: the same region, inside the same loops. */
function sameRun(node: FlowNode, start: FlowNode): boolean {
  return (
    node.region === start.region &&
    node.loops.length === start.loops.length &&
    node.loops.every((head, at) => head === start.loops[at])
  );
}
