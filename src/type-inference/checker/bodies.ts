/**
 * Which kinds of call share a body in the plan, and what each line of a body asks there.
 *
 * Two kinds share one only where every check, every possible stop and every body that their lines run agree (ADR 0033,
 * decision 11). So a running function, a block and a save hold nothing about the kind of call that they came from.
 */
import type { Block, CallExpression } from "../../ast.js";
import type { TypeCheckPlan, TypePlan } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import type { PlannedBodies, PlannedBody, PlannedCheck } from "../backend.js";
import { addTo } from "./circles.js";
import { defaultOf, type Destination, destinationsOf } from "./destinations.js";
import type { Body, Parameter, Step } from "./graph.js";
import type { Check, Judge, Judged } from "./judge.js";
import type { Kind } from "./kinds.js";
import type { Looks } from "./looks.js";
import { type Asked, type CheckedBody, holdAgainstPlan } from "./plan-check.js";
import { placeOf, type Taken, type What } from "./plan-reading.js";
import type { Value } from "./values.js";

/** One line in one kind of call. */
interface Line {
  readonly asks: readonly Omit<Asked, "runs">[];
  readonly checks: readonly PlannedCheck[];
  /** Whether the line itself may stop the Tease, or a check of it. */
  readonly mayStop: boolean;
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

export function bodiesOf(looks: Looks, judge: Judge): PlannedBodies {
  const { calls, deadLookOf } = looks;
  const { script } = calls;
  const kindsOf = plannedKinds(looks);
  const planned = new Planned(looks, judge);
  const linesOf = new Map<Kind, readonly Line[]>();
  for (const [body, kinds] of kindsOf) {
    const defaultAt = defaultsAt(body);
    // The plan holds a default in every body. In that of a call that never uses it, it asks what it asks in another, and
    // where none uses it, what the look at dead code found there.
    const [any] = kinds;
    const leavesOut = body.parameters.map(
      ({ index }) =>
        kinds.find(({ args }) => args[index] === null) ??
        (any === undefined ? undefined : (deadLookOf(any) ?? any)),
    );
    for (const kind of kinds) {
      const asIn = (index: number | undefined): Kind =>
        index === undefined || kind.args[index] === null ? kind : leavesOut[index]!;
      linesOf.set(kind, [
        ...body.steps.map((step) => planned.lineOf(step, asIn(defaultAt.get(step)))),
        ...body.parameters.flatMap((own) =>
          own.fallback === null ? [] : [planned.defaultOf(own, asIn(own.index))],
        ),
      ]);
    }
  }
  const groupOf = groupsOf(linesOf);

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
function plannedKinds({
  calls,
  kindsOf,
  isLive,
  uncalled,
  deadLookOf,
}: Looks): ReadonlyMap<Body, readonly Kind[]> {
  const planned = new Map<Body, readonly Kind[]>();
  // (a body comes before the blocks that it shows)
  for (const body of calls.script.bodies) {
    if (body.kind !== "block") {
      planned.set(body, isLive(body) ? kindsOf.get(body)! : [uncalled.get(body)!]);
      continue;
    }
    const [show] = body.runBy;
    const own = planned.get(body.shownIn!)!.flatMap((frame) => {
      const shown = shownBy(show!, frame, deadLookOf);
      return shown === null ? [] : [shown];
    });
    planned.set(body, own);
  }
  return planned;
}
/** The kind that a call makes or a block runs in, also where only the look at dead lines came to it. */
const shownBy = (
  step: Body["runBy"][number],
  kind: Kind,
  deadLookOf: Looks["deadLookOf"],
): Kind | null => kind.runs.get(step) ?? deadLookOf(kind)?.runs.get(step) ?? null;

type Asking = (
  what: What,
  span: SourceSpan,
  takes?: readonly Taken[],
  node?: unknown,
) => Omit<Asked, "runs">;
/** What the plan has for each line, with one object for each check that is the same. */
class Planned {
  readonly #looks: Looks;
  readonly #judge: Judge;
  readonly #checks = new Map<
    Value,
    Map<string, { owed?: TypeCheckPlan; proved?: TypeCheckPlan }>
  >();

  constructor(looks: Looks, judge: Judge) {
    this.#looks = looks;
    this.#judge = judge;
  }
  lineOf(step: Step, kind: Kind): Line {
    const { calls, deadLookOf } = this.#looks;
    const { asked, line } = this.#asking(
      this.#judge.of(step, kind),
      destinationsOf(calls, step, kind),
    );
    const runs =
      step.kind === "call"
        ? { body: step.callee, node: step.node, kind: shownBy(step, kind, deadLookOf) }
        : step.kind === "show"
          ? { body: step.block, node: step.node, kind: shownBy(step, kind, deadLookOf) }
          : null;
    return { ...line, asks: asksOf(step, asked), runs };
  }
  defaultOf(own: Parameter, kind: Kind): Line {
    const taker = defaultOf(this.#looks.calls, own, kind);
    const { asked, line } = this.#asking(this.#judge.of(own, kind), taker === null ? [] : [taker]);
    const takes = [`${own.index}`, placeOf(own.fallback!.value.span)];
    return { ...line, asks: [asked("default", own.node.span, takes, own.node)], runs: null };
  }
  /** The checks as the judge has them, and beside them the types that the places have, which hang on nothing it said. */
  #asking(
    { faults, checks }: Judged,
    takers: readonly Destination[],
  ): { readonly asked: Asking; readonly line: Pick<Line, "checks" | "mayStop"> } {
    const { showing } = this.#looks.calls;
    const made = checks.flatMap((own): PlannedCheck[] => {
      const check = this.#checkOf(own);
      return check === null ? [] : [{ place: own.place, check }];
    });
    const byNode = new Map<unknown, TypeCheckPlan>(
      made.map(({ place, check }) => [place.node, check]),
    );
    const owed = new Map<unknown, TypePlan | null>(
      takers.map(({ place, type }) => [place?.node, showing.planOf(type)]),
    );
    const asked: Asking = (what, span, takes = [], node = null) => ({
      what,
      span,
      takes,
      check: byNode.get(node) ?? null,
      owes: owed.get(node) ?? null,
    });
    return { asked, line: { checks: made, mayStop: faults.length > 0 } };
  }
  /** One object for the same type and place. A proof has its mark: the run keeps checking it. */
  #checkOf({ type, name: place, isProved }: Check): TypeCheckPlan | null {
    const plan = this.#looks.calls.showing.planOf(type);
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
function asksOf(step: Step, asked: Asking): readonly Omit<Asked, "runs">[] {
  const { span } = step;
  const from = (operand: Step): number => placeOf(operand.span);
  switch (step.kind) {
    case "store":
      return [asked("store", span, [step.variable.name, from(step.value)], step.node)];
    case "each":
      return [asked("round", step.of.span, [step.variable.name])];
    case "part":
      return [asked("part", span, [from(step.of), from(step.index)])];
    case "sum":
    case "compare":
      return [asked("pair", span, [step.operator, from(step.left), from(step.right)])];
    case "nullTest": {
      const sides = step.isTurned ? ["null", from(step.of)] : [from(step.of), "null"];
      return [asked("null test", span, [step.operator, ...sides], step.node)];
    }
    case "condition":
      return [asked("condition", step.value.span)];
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
function groupsOf(linesOf: ReadonlyMap<Kind, readonly Line[]>): ReadonlyMap<Kind, number> {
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
        Number(line.mayStop),
        ...line.asks.map(({ check }) => numberOf(checks, check)),
      ]),
    ];
  });
  for (let before = -1; before !== groups.count;) {
    before = groups.count;
    const { of } = groups;
    groups = groupedBy(linesOf.keys(), (kind) => [
      of.get(kind)!,
      ...runs.get(kind)!.map((run) => of.get(run) ?? -1),
    ]);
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
