/**
 * The new type checker (ADR 0033), in the order in which its parts work: the graph of the script, then the walk through each
 * kind of call, then the judge, then what the creator reads and what the plan holds.
 *
 * No compile asks it unless its caller hands it over as the backend (`compileProjectWithBackend`).
 */
import type { Statement } from "../../ast.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../../diagnostics.js";
import { placeKey } from "../../way-facts.js";
import {
  type AnalysisLimit,
  type TypeAnalysisBackend,
  type TypeAnalysisOutcome,
  TypeAnalysisRefused,
  type TypeAnalysisRequest,
  type TypeCheckResult,
} from "../backend.js";
import { bodiesOf } from "./bodies.js";
import type { Body, Script, Side, Test, Way } from "./graph.js";
import { Judge } from "./judge.js";
import type { Kind } from "./kinds.js";
import { graphOf } from "./lines.js";
import { type Looks, looksAt } from "./looks.js";
import { messagesOf, notTakenYet } from "./messages.js";

export const CHECKER_BACKEND: TypeAnalysisBackend = { name: "checker", analyze };

function analyze({ files, options }: TypeAnalysisRequest): TypeAnalysisOutcome {
  const [main, second] = files;
  const script = graphOf(main!.program.statements, 0, new Set(options.globals));
  if (script.tooDeep !== null) throw refusalAt("nesting", script.tooDeep, null);
  const refused = [
    ...script.notTaken.map(({ form, span }) => notTakenYet(form, span)),
    ...(second === undefined ? [] : [notTakenYet("a second file", main!.program.span)]),
    ...script.noTypes.map(({ why, span }) =>
      createDiagnostic(DiagnosticSeverity.Error, "TSV041", why, span),
    ),
  ];
  if (refused.length > 0) return outcomeOf(files.length, refused, null);

  const work = new Work(script, options.typeAnalysisWorkLimit);
  const looks = looksAt(script, (kind, cost) => work.charge(kind, cost));
  const judge = new Judge(looks.calls);
  const diagnostics = messagesOf(looks, judge);
  const isRight = diagnostics.every(({ severity }) => severity !== DiagnosticSeverity.Error);
  const outcome = outcomeOf(files.length, diagnostics, looks);
  return isRight ? { ...outcome, bodies: bodiesOf(looks, judge) } : outcome;
}

/** What the rest of the compile takes, with what only later forms of the language bring left empty. */
function outcomeOf(
  fileCount: number,
  diagnostics: readonly Diagnostic[],
  looks: Looks | null,
): TypeAnalysisOutcome {
  const { ways, unreachable } = looks === null ? NO_WAYS : waysOf(looks);
  const checked: TypeCheckResult = {
    diagnostics: Array.from({ length: fileCount }, (_, file) => (file === 0 ? diagnostics : [])),
    runtimeChecks: new Map(),
    formShapes: new Map(),
    ways,
    unreachable,
    speakerFlow: { reads: new Map(), stores: new Map(), defaults: new Map() },
    storageTypes: [],
    known: () => undefined,
  };
  return {
    checked,
    facts: () => {
      throw new Error("The new type checker gives no facts to compare yet.");
    },
  };
}
type Reach = Pick<TypeCheckResult, "ways" | "unreachable">;
const NO_WAYS: Reach = {
  ways: { paths: new Map(), operands: new Map(), cannotRun: new Set() },
  unreachable: new Set(),
};

/** Which ways of the source can run, for the checks that follow the plan: those that some kind of call takes. */
function waysOf({ calls, kindsOf, isLive, isDead }: Looks): Reach {
  const paths: Map<Statement, readonly boolean[]> = new Map();
  const cannotRun = new Set<string>();
  const unreachable = new Set<Statement>();
  const follow = (way: Way, body: Body): void => {
    const isAside = !isLive(body);
    const next = [...way];
    for (const turn of next) {
      if (turn.kind === "line") {
        const isNever = isDead(turn.node, body);
        if (isNever) unreachable.add(turn.node);
        if (isNever || isAside) cannotRun.add(placeKey(body.file, turn.node.span));
      } else if (turn.kind === "step") {
        const { step } = turn;
        if (step.kind === "call" && (isAside || isDead(step, body)))
          cannotRun.add(placeKey(body.file, step.span));
      } else {
        const { runs, test } = turn;
        const kinds = kindsOf.get(body)!;
        const isFirst = runs !== "second" && runs !== "never";
        const isSecond = runs !== "first" && runs !== "surely" && runs !== "endlessly";
        paths.set(turn.node, [
          isFirst && isTaken(test, "first", kinds),
          isSecond && isTaken(test, "second", kinds),
        ]);
        if (turn.kind === "fork") next.push(...turn.first, ...turn.second);
        else next.push(...turn.head, ...turn.body);
      }
    }
  };
  for (const body of calls.script.bodies) {
    follow(body.way, body);
    for (const { fallback } of body.parameters) if (fallback !== null) follow(fallback.way, body);
  }
  return { ways: { paths, operands: new Map(), cannotRun }, unreachable };
}
/** Whether some kind of call goes on a side of a test. Of a test that none comes to nothing is known. */
function isTaken(test: Test | null, side: Side, kinds: readonly Kind[]): boolean {
  if (test === null) return true;
  const taken = kinds.flatMap(({ sides }) => [...(sides.get(test.by)?.keys() ?? [])]);
  return taken.length === 0 || taken.includes(side);
}

/** The work that a script may cost, in steps walked and values handed on (`compiler.checker-work-allowance`). */
const WORK_FLOOR = 3_000_000;
const WORK_PER_STEP = 64;

class Work {
  readonly #limit: number;
  readonly #spent = new Map<Body, { cost: number; readonly kinds: Set<Kind> }>();
  #total = 0;

  constructor({ bodies }: Script, limit: number | undefined) {
    const steps = bodies.reduce((sum, body) => sum + body.steps.length, 0);
    this.#limit = limit ?? Math.max(WORK_FLOOR, WORK_PER_STEP * steps);
  }
  /** Counts what a kind of call cost; past the limit the body that cost most is named. */
  charge(kind: Kind, cost: number): void {
    let own = this.#spent.get(kind.body);
    if (own === undefined) this.#spent.set(kind.body, (own = { cost: 0, kinds: new Set() }));
    own.cost += cost;
    own.kinds.add(kind);
    this.#total += cost;
    if (this.#total <= this.#limit) return;
    const [costliest] = [...this.#spent].sort(([, a], [, b]) => b.cost - a.cost);
    const [body, { kinds }] = costliest!;
    throw refusalAt("work", body, kinds.size);
  }
}
/** A refusal at a function's name, or at the first line of anything else. */
function refusalAt(
  limit: AnalysisLimit,
  { node, file, way }: Body,
  kinds: number | null,
): TypeAnalysisRefused {
  if (node?.kind === "functionDeclaration")
    return new TypeAnalysisRefused(limit, file, node.name.span, "function", kinds);
  const first = way.find((turn) => turn.kind === "line")!;
  return new TypeAnalysisRefused(limit, file, (node ?? first.node).span, "file");
}
