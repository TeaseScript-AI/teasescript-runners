// What the compiler concluded that each expression of a program may hold where it stands. This is the one place that asks
// the checker, through its table of moments. What it gives is plain data, which the cache can keep.
import { compileProject, compileProjectWithBackend } from "../src/compiler.js";
import type { Look } from "../src/compiler/javascript/model.js";
import { PlanControlFlow } from "../src/plan/control-flow.js";
import { expressionPlanChildren } from "../src/plan/expression-children.js";
import { instructionExpressions } from "../src/plan/instruction-expressions.js";
import type { InstructionPlan, PlanSourceLocation } from "../src/plan/model.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../src/type-inference/core/backend.js";
import { DefinitionIndex } from "../src/type-inference/core/definitions.js";
import { momentsOf } from "../src/type-inference/core/moments/moments.js";
import { EVERY, kindBits } from "../src/type-inference/core/narrowing/kind-bits.js";
import { CoreProgram, siteKey } from "../src/type-inference/core/program.js";

/** `kinds`: the value kinds it may be of, as bits; `element` and `parts`: the nodes of its parts, -1 for not known. */
interface ConcludedNode {
  readonly kinds: number;
  readonly element: number;
  readonly parts: readonly (readonly [step: string, node: number])[];
}

/**
 * Why an expression is held against nothing: the checker does not know what it may hold; or the compiler made it itself,
 * so that no expression of the script stands there, or another one does.
 */
type LeftAlone = "not known" | "made";

export interface Concluded {
  readonly nodes: readonly ConcludedNode[];
  /** The node of each of the program's `looks`, or why it has none. */
  readonly looks: readonly (number | LeftAlone)[];
}

/** The same, laid out for a watch that asks it at each value; each list by the number of a look. */
export interface Expected {
  readonly looks: readonly Look[];
  readonly nodes: readonly {
    readonly kinds: number;
    readonly element: number;
    readonly parts: ReadonlyMap<string, number>;
  }[];
  readonly alone: readonly (LeftAlone | null)[];
  /** The node, and the kinds that may come there, or -1 where it is left alone. */
  readonly node: Int32Array;
  readonly kinds: Int32Array;
  /** The first look at the same expression: one can stand in two instructions, as a call that is stored first. */
  readonly first: Int32Array;
}

export function expected(
  looks: readonly Look[],
  { nodes, looks: places }: Concluded,
  fileOf: (instruction: number) => number,
): Expected {
  const node = Int32Array.from(places, (at) => (typeof at === "number" ? at : -1));
  const firsts = new Map<string, number>();
  const first = Int32Array.from(looks, ({ instruction, span }, look) => {
    const words = `${fileOf(instruction)} ${span.so} ${span.eo}`;
    if (!firsts.has(words)) firsts.set(words, look);
    return firsts.get(words)!;
  });
  return {
    looks,
    nodes: nodes.map(({ parts, ...each }) => ({ ...each, parts: new Map(parts) })),
    alone: places.map((at) => (typeof at === "number" ? null : at)),
    node,
    kinds: node.map((at) => (at === -1 ? -1 : nodes[at]!.kinds)),
    first,
  };
}

/** The syntax that an expression of the plan comes from; at another one the compiler made it. */
const SOURCE: Partial<Record<Look["kind"], RegExp>> = {
  regex: /^regexLiteral$/u,
  duration: /^(?:durationLiteral|unitExpression)$/u,
  calendarDuration: /^(?:durationLiteral|unitExpression)$/u,
  identifier: /^identifier$/u,
  list: /^listLiteral$/u,
  object: /^objectLiteral$/u,
  set: /^setLiteral$/u,
  dict: /^dictLiteral$/u,
  template: /^stringLiteral$/u,
  property: /^propertyAccessExpression$/u,
  index: /^indexExpression$/u,
  call: /^callExpression$/u,
  // (what is kept of an expression of any kind, as of a call or of an operand before one that waits)
  temporary: /./u,
  preparedReference: /./u,
  debugMode: /./u,
  playerProfileField: /./u,
  unary: /^unaryExpression$/u,
  unit: /^unitExpression$/u,
  angleUnit: /^angleExpression$/u,
  binary: /^binaryExpression$/u,
  range: /^rangeExpression$/u,
  storageLoad: /^loadExpression$/u,
  tagQuery: /^tagQueryExpression$/u,
  typeTest: /^typeTestExpression$/u,
};

type Compile = typeof compileProjectWithBackend;

/** Compiles as `compileProject` does; `concluded` answers for the `looks` of the counted form of its plan. */
export function compileConcluding(
  sources: Parameters<Compile>[0],
  options: Parameters<Compile>[1],
): {
  readonly compiled: ReturnType<Compile>;
  concluded(plan: InstructionPlan, looks: readonly Look[]): Concluded;
} {
  let checked: CoreProgram | null = null;
  const backend: Parameters<Compile>[2] = {
    name: "core",
    analyze(request) {
      const files = request.files.map(({ source, picks, ...file }) => ({
        ...file,
        source: source!,
        picks: picks!,
      }));
      checked = new CoreProgram({ ...request, files });
      return CORE_BACKEND.analyze(request);
    },
  };
  return {
    compiled: compiledWith(backend, sources, options),
    concluded: (plan, looks) => concludedFor(checked!, plan, looks),
  };
}

function compiledWith(
  backend: Parameters<Compile>[2],
  ...[sources, options]: [Parameters<Compile>[0], Parameters<Compile>[1]]
): ReturnType<Compile> {
  try {
    return compileProjectWithBackend(sources, options, backend);
  } catch (error) {
    // Only without a backend of the caller's does the compiler tell of what it does not support yet as an error.
    if (!(error instanceof CandidateOutsideSlice)) throw error;
    return compileProject(sources, options);
  }
}

function concludedFor(
  program: CoreProgram,
  plan: InstructionPlan,
  looks: readonly Look[],
): Concluded {
  program.index();
  const made = madeIn(plan);
  const flow = new PlanControlFlow(plan);
  const places = looks.map(({ instruction, kind, span, temporary }) => {
    const site = { file: flow.fileOf(instruction), start: span.so, end: span.eo };
    const syntax = program.syntaxAt(site);
    // (the `-` of a `-=` is no expression of the script, but has its place)
    const isWritten = syntax === null ? kind === "binary" : SOURCE[kind]?.test(syntax.kind);
    if (
      isWritten !== true ||
      made.flags.has(temporary) ||
      made.words.has(wordsAt(instruction, span))
    )
      return "made";
    return program.placeBySite.get(siteKey(site)) ?? "not known";
  });
  const moments = momentsOf(program, new DefinitionIndex(program));
  const { at, nodes } = moments.whole(places.filter((place) => typeof place === "number"));
  const answers = at.values();
  return {
    looks: places.map((place) => {
      if (typeof place !== "number") return place;
      const node = answers.next().value!;
      return node === -1 ? "not known" : node;
    }),
    nodes: nodes.map(({ kinds, outside, unmet, element, parts }) => ({
      kinds: outside ? EVERY : unmet ? 0 : kinds.reduce((all, kind) => all | kindBits(kind), 0),
      element,
      parts,
    })),
  };
}

const wordsAt = (instruction: number, { so, eo }: PlanSourceLocation): string =>
  `${instruction} ${so} ${eo}`;

/**
 * What the compiler made in `plan`: the temporaries that say whether a default is still to be worked out, and the words
 * of an instruction at which several expressions stand, since the checker answers for one of them only, or at which it
 * asks whether the steps of an `is` before a key that waits lead somewhere.
 */
function madeIn(plan: InstructionPlan): {
  readonly flags: ReadonlySet<number | undefined>;
  readonly words: ReadonlySet<string>;
} {
  const flags = new Set<number>();
  const met = new Set<string>();
  const words = new Set<string>();
  for (const [index, instruction] of plan.instructions.entries()) {
    const flag = "defaultTemporary" in instruction ? instruction.defaultTemporary : null;
    if (typeof flag === "number") flags.add(flag);
    // The jump behind them reads that at their words. Later it holds what the whole `is` gives, which is the script's.
    if (instruction.kind === "prepareReference" && instruction.answer !== undefined)
      words.add(wordsAt(index + 1, instruction.span));
    const open = [...instructionExpressions(instruction)];
    for (let next = open.pop(); next !== undefined; next = open.pop()) {
      const key = wordsAt(index, next.span);
      (met.has(key) ? words : met).add(key);
      open.push(...expressionPlanChildren(next));
    }
  }
  return { flags, words };
}
