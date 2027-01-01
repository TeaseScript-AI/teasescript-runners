/**
 * Which kinds of call share a body in the plan, and what each line of a body asks there.
 *
 * Two kinds share one only where every check, every possible stop and every body that their lines run agree (ADR 0033,
 * decision 11). So a running function, a block and a save hold nothing about the kind of call that they came from.
 */
import type { Block, CallExpression } from "../../ast.js";
import type { TypeCheckPlan, TypePlan } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import type {
  BranchSide,
  CheckedPlace,
  ForkStatement,
  PlannedBodies,
  PlannedBody,
  PlannedCheck,
} from "../backend.js";
import { addTo } from "./circles.js";
import type { Facts } from "./facts.js";
import type { Findings, View } from "./findings.js";
import type { Body, Parameter, Step } from "./graph.js";
import type { Check, Judge, Judged } from "./judge.js";
import type { Kind } from "./kinds.js";
import type { Tools } from "./tools.js";
import { type Asked, type CheckedBody, holdAgainstPlan } from "./plan-check.js";
import { placeOf, type Taken, type What } from "./plan-reading.js";
import { resultOf, type Taking } from "./takers.js";
import type { Value } from "./values.js";

/** One line in one kind of call. */
interface Line {
  readonly asks: readonly Omit<Asked, "runs">[];
  readonly checks: readonly PlannedCheck[];
  /** The call or the shown block, with the kind that it runs, or null where no kind of call comes to it. */
  readonly runs: {
    readonly body: Body;
    readonly node: CallExpression | Block;
    readonly kind: Kind | null;
  } | null;
}
interface Making extends CheckedBody {
  readonly checks: PlannedCheck[];
  readonly runs: Map<CallExpression | Block, PlannedBody>;
  readonly asks: Asked[];
}

export function bodiesOf(findings: Findings, judge: Judge): PlannedBodies {
  const { script } = findings;
  const { facts } = findings.answer.tools;
  const planned = new Planned(findings, judge);
  const linesOf = new Map<Kind, readonly Line[]>();
  for (const [body, views] of plannedViews(findings)) {
    const defaultAt = defaultsAt(body);
    const branches = branchesOf(body);
    // The plan holds a default in every body. In that of a call that never uses it, it asks what it asks in another, and
    // where none uses it, what the look at dead code found there.
    const [any] = views;
    const leavesOut = body.parameters.map(
      ({ index }) =>
        views.find(({ kind }) => kind.args[index] === null) ??
        (any === undefined ? undefined : (findings.deadIn(any) ?? any)),
    );
    for (const view of views) {
      const asIn = (index: number | undefined): View =>
        index === undefined || view.kind.args[index] === null ? view : leavesOut[index]!;
      const closed = new Map(
        branches.map((branch) => [branch.by, closedSides(facts, branch, view)]),
      );
      linesOf.set(view.kind, [
        ...body.steps.map((step) => planned.lineOf(step, asIn(defaultAt.get(step)), closed)),
        ...body.parameters.flatMap((own) =>
          own.fallback === null ? [] : [planned.defaultOf(own, asIn(own.index))],
        ),
        ...branches.map((branch) => sidesLine(branch, closed.get(branch.by)!)),
        ...planned.endOf(body),
      ]);
    }
  }
  const groupOf = groupsOf(linesOf, findings.answer.tools);

  const made = new Map<number, Making>();
  const madeOf = new Map<Body, Making[]>();
  for (const [kind] of linesOf) {
    const group = groupOf.get(kind)!;
    if (made.has(group)) continue;
    const own: Making = { name: kind.body.name, checks: [], runs: new Map(), asks: [] };
    made.set(group, own);
    addTo(madeOf, kind.body, own);
  }
  const filled = new Set<Making>();
  for (const [kind, lines] of linesOf) {
    const own = made.get(groupOf.get(kind)!)!;
    if (filled.has(own)) continue;
    filled.add(own);
    for (const { asks, checks, runs } of lines) {
      own.checks.push(...checks);
      // (a call that no kind makes, or only one that the plan has no body for, never runs: any body will do)
      const group = runs === null || runs.kind === null ? undefined : groupOf.get(runs.kind);
      const ran =
        runs === null
          ? null
          : ((group === undefined ? undefined : made.get(group)) ?? madeOf.get(runs.body)![0]!);
      if (runs !== null) own.runs.set(runs.node, ran!);
      for (const asked of asks)
        own.asks.push({
          ...asked,
          runs: asked.what === "call" || asked.what === "show" ? ran : null,
        });
    }
  }
  const files = script.files.map((file) => madeOf.get(file)![0]!);
  const functions = script.bodies.flatMap((body) =>
    body.node?.kind === "functionDeclaration" ? [{ node: body.node, own: madeOf.get(body)! }] : [],
  );
  return {
    files,
    functions: new Map(functions.map(({ node, own }) => [node, own])),
    holdAgainst: (plan) =>
      holdAgainstPlan(
        plan,
        files,
        functions.flatMap(({ own }) => own),
      ),
  };
}
/** The steps that work out a default, each with the number of its parameter. */
const defaultsAt = ({ parameters }: Body): ReadonlyMap<Step, number> =>
  new Map(
    parameters.flatMap(({ index, fallback }) =>
      (fallback?.way ?? []).flatMap((turn) =>
        turn.kind === "step" ? [[turn.step, index] as const] : [],
      ),
    ),
  );

/** The kinds that the plan is made for: those of code that may run, and one of each function that no such code calls. */
function plannedViews(findings: Findings): ReadonlyMap<Body, readonly View[]> {
  const planned = new Map<Body, readonly View[]>();
  // (a body comes before the blocks that it shows)
  for (const body of findings.script.bodies) {
    if (body.kind !== "block") {
      planned.set(body, findings.isLive(body) ? findings.viewsOf(body) : [findings.uncalled(body)]);
      continue;
    }
    const [show] = body.runBy;
    const own = planned.get(body.shownIn!)!.flatMap((frame) => {
      const shown = findings.runBy(show!, frame);
      return shown === null ? [] : [shown];
    });
    // (two kinds of a frame never show one block, but the dead lines of several may lead to the same one)
    planned.set(body, [...new Set(own)]);
  }
  return planned;
}

type Asking = (
  what: What,
  span: SourceSpan,
  takes?: readonly Taken[],
  node?: unknown,
) => Omit<Asked, "runs">;
/** What the plan has for each line, with one object for each check that is the same. */
class Planned {
  readonly #findings: Findings;
  readonly #judge: Judge;
  readonly #checks = new Map<
    Value,
    Map<string, { owed?: TypeCheckPlan; proved?: TypeCheckPlan }>
  >();

  constructor(findings: Findings, judge: Judge) {
    this.#findings = findings;
    this.#judge = judge;
  }
  lineOf(step: Step, view: View, closed: ReadonlyMap<Step, readonly BranchSide[]>): Line {
    const { asked, line } = this.#asking(
      this.#judge.of(step, view),
      this.#judge.takings(step, view),
    );
    const kindOf = (run: Body["runBy"][number]): Kind | null =>
      this.#findings.runBy(run, view)?.kind ?? null;
    const runs =
      step.kind === "call"
        ? { body: step.callee, node: step.node, kind: kindOf(step) }
        : step.kind === "show"
          ? { body: step.block, node: step.node, kind: kindOf(step) }
          : null;
    const by = step.kind === "condition" ? step.value : step;
    return { ...line, asks: asksOf(step, asked, closed.get(by) ?? []), runs };
  }
  defaultOf(own: Parameter, view: View): Line {
    const { asked, line } = this.#asking(this.#judge.of(own, view), this.#judge.takings(own, view));
    const takes = [`${own.index}`, placeOf(own.fallback!.value.span)];
    return { ...line, asks: [asked("default", own.node.span, takes, own.node)], runs: null };
  }
  /** The end of a function that can come there without the value that it promises: no `null` passes it. */
  endOf(body: Body): readonly Line[] {
    const { answer, endings } = this.#findings;
    const { node } = body;
    if (node?.kind !== "functionDeclaration" || !endings.missesValue(body)) return [];
    const type = answer.tools.showing.ofPlan(body.writtenResult!);
    const check = this.#checkOf({ type, name: resultOf(body), isProved: false })!;
    const asked = { takes: [], span: node.body.span, check: null, owes: null };
    return [
      {
        asks: [
          { ...asked, what: "literal", takes: ["null"] },
          { ...asked, what: "cell", check, owes: body.writtenResult },
        ],
        checks: [{ place: { kind: "end", node }, check }],
        runs: null,
      },
    ];
  }
  /** The checks as the judge has them, and beside them the types that the places have, which hang on nothing it said. */
  #asking(
    { checks }: Judged,
    takings: readonly Taking[],
  ): { readonly asked: Asking; readonly line: Pick<Line, "checks"> } {
    const { showing } = this.#findings.answer.tools;
    const made = checks.flatMap((own): PlannedCheck[] => {
      const check = this.#checkOf(own);
      return check === null ? [] : [{ place: own.place, check }];
    });
    const byNode = new Map<unknown, TypeCheckPlan>(
      made.map(({ place, check }) => [place.node, check]),
    );
    const owed = new Map<unknown, TypePlan | null>(
      takings.map(({ taker, type }) => [taker.place?.node, showing.planOf(type)]),
    );
    const asked: Asking = (what, span, takes = [], node = null) => ({
      what,
      span,
      takes,
      check: byNode.get(node) ?? null,
      owes: owed.get(node) ?? null,
    });
    return { asked, line: { checks: made } };
  }
  /** One object for the same type and place. A proof has its mark: the run keeps checking it. */
  #checkOf({ type, name: place, isProved }: Omit<Check, "place">): TypeCheckPlan | null {
    const plan = this.#findings.answer.tools.showing.planOf(type);
    if (plan === null) return null;
    const places =
      this.#checks.get(type) ?? new Map<string, { owed?: TypeCheckPlan; proved?: TypeCheckPlan }>();
    this.#checks.set(type, places);
    const both = places.get(place) ?? {};
    places.set(place, both);
    return isProved
      ? (both.proved ??= { type: plan, place, proved: true })
      : (both.owed ??= { type: plan, place });
  }
}

/** What a step asks of the plan: the values that it takes, and where it needs a check. A kind without a row does not compile. */
function asksOf(
  step: Step,
  asked: Asking,
  closed: readonly BranchSide[],
): readonly Omit<Asked, "runs">[] {
  const { span } = step;
  const from = (operand: Step): number => placeOf(operand.span);
  switch (step.kind) {
    case "store":
      return [asked("store", span, [step.variable.name, from(step.value)], step.node)];
    case "each":
      return [asked("round", step.of.span, [step.variable.name, ...closed])];
    case "part":
      return [asked("part", span, [from(step.of), from(step.index)])];
    case "sum":
    case "compare":
      return [asked("pair", span, [step.operator, from(step.left), from(step.right)])];
    case "nullTest": {
      const sides = step.isTurned ? ["null", from(step.of)] : [from(step.of), "null"];
      return [asked("null test", span, [step.operator, ...sides])];
    }
    case "condition":
      return [asked("condition", step.value.span, closed)];
    case "count":
      return [asked("count", step.value.span)];
    case "wait":
      return step.length === null ? [] : [asked("length", step.length.span)];
    case "list":
      return [
        asked("list", span, step.cells.map(from)),
        ...step.cells.map((cell, i) => asked("cell", cell.span, [], step.nodes[i])),
      ];
    case "call":
      return [
        asked(
          "call",
          span,
          step.args.flatMap((arg, i) => [step.callee.parameters[i]!.variable.name, from(arg)]),
        ),
        ...step.args.map((arg, i) => asked("argument", arg.span, [], step.node.arguments[i])),
      ];
    case "return":
      return step.value === null ? [] : [asked("return", span, [from(step.value)], step.node)];
    case "show":
      return [asked("show", step.block.node!.span, [from(step.caption)])];
    case "text": {
      const parts = step.parts.length === 0 ? [""] : step.parts;
      const takes = parts.map((each) =>
        typeof each === "string" ? JSON.stringify(each) : from(each),
      );
      return [asked("text", span, takes)];
    }
    case "literal":
      return [asked("literal", span, [JSON.stringify(step.value)])];
    case "read":
      return [asked("read", span, [step.variable.name])];
    case "host":
      return [asked("read", span, [step.name])];
    case "ask":
      return [asked("question", span, [from(step.question)])];
    case "say":
      return [asked("say", span, [from(step.value)])];
    case "exit":
      return [];
  }
}

/**
 * Parts the kinds of each body: first by what their own lines ask, then by which groups those lines run, until nothing
 * parts any more. Kinds that call each other alike stay together.
 */
function groupsOf(
  linesOf: ReadonlyMap<Kind, readonly Line[]>,
  tools: Tools,
): ReadonlyMap<Kind, number> {
  const checks = new Map<TypeCheckPlan | null, number>();
  const bodies = new Map<Body, number>();
  const numberOf = <T>(all: Map<T, number>, one: T): number => {
    if (!all.has(one)) all.set(one, all.size);
    return all.get(one)!;
  };
  const runs = new Map<Kind, readonly Kind[]>();
  let groups = groupedBy(linesOf.keys(), (kind) => {
    const lines = linesOf.get(kind)!;
    runs.set(
      kind,
      lines.flatMap((line) =>
        line.runs === null || line.runs.kind === null ? [] : [line.runs.kind],
      ),
    );
    return [
      numberOf(bodies, kind.body),
      ...lines.flatMap((line) => [
        ...line.asks.map(({ check }) => numberOf(checks, check)),
        // (by its place in the row each branch says which of its sides are closed)
        line.checks.reduce((all, { place }) => all + sideNumber(place), 0),
      ]),
    ];
  });
  for (let before = -1; before !== groups.count;) {
    before = groups.count;
    const { of } = groups;
    groups = groupedBy(linesOf.keys(), (kind) => {
      const own = runs.get(kind)!;
      tools.looks(own.length + 1, kind);
      return [of.get(kind)!, ...own.map((run) => of.get(run) ?? -1)];
    });
  }
  return groups.of;
}
/** The number of the group of each: those with the same row have one. */
function groupedBy<T>(
  all: Iterable<T>,
  rowOf: (one: T) => readonly number[],
): { readonly of: ReadonlyMap<T, number>; readonly count: number } {
  const root: Row = { next: new Map() };
  const of = new Map<T, number>();
  let count = 0;
  for (const one of all) {
    let at = root;
    for (const each of rowOf(one)) {
      const to = at.next.get(each) ?? { next: new Map() };
      at.next.set(each, to);
      at = to;
    }
    of.set(one, (at.group ??= count += 1));
  }
  return { of, count };
}
interface Row {
  readonly next: Map<number, Row>;
  group?: number;
}
/** An `if` or a loop of which the text does not say which way it goes, by the step that decides it. */
interface Branch {
  readonly node: ForkStatement;
  readonly by: Step;
}
function branchesOf({ way }: Body): readonly Branch[] {
  const found: Branch[] = [];
  const next = [...way];
  for (const turn of next) {
    if (turn.kind === "fork") {
      if (turn.runs === "both") found.push({ node: turn.node, by: turn.condition });
      next.push(...turn.first, ...turn.second);
    } else if (turn.kind === "loop") {
      const [first] = turn.body;
      const by = turn.condition ?? (first?.kind === "step" ? first.step : null);
      if (turn.runs === "maybe" && by !== null) found.push({ node: turn.node, by });
      next.push(...turn.head, ...turn.body);
    }
  }
  return found;
}
/** The sides that this kind of call never takes, where it comes to the line at all. */
function closedSides(
  facts: Facts,
  { node, by }: Branch,
  { all: { given, came, sides } }: View,
): readonly BranchSide[] {
  if (by.kind === "each") {
    const list = given.get(by.of)?.fact ?? facts.none;
    return came.has(by) && facts.holdsNoItem(list) ? ["first"] : [];
  }
  const { gone } = sides.get(node) ?? { gone: new Set() };
  return gone.size === 0 ? [] : (["first", "second"] as const).filter((side) => !gone.has(side));
}
const sideNumber = (place: CheckedPlace): number =>
  place.kind !== "side" ? 0 : place.side === "first" ? 1 : 2;
/** No value passes this check: it stands where the run would go on a side that the compiler left out (rule 1.11). */
const NOTHING_PASSES: TypeCheckPlan = {
  type: { kind: "never" },
  place: "a side that the compiler left out",
  proved: true,
};
const sidesLine = ({ node }: Branch, closed: readonly BranchSide[]): Line => ({
  asks: [],
  checks: closed.map((side) => ({ place: { kind: "side", node, side }, check: NOTHING_PASSES })),
  runs: null,
});
