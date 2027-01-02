/**
 * The look at the finished plan (`holdAgainstPlan`), on plans that the real lowering makes from bodies written by hand
 * (ADR 0033, decision 11; `docs/review-and-audit/TYPE-CHECKER.md`, maxims 3 and 11): a plan that does what its bodies
 * say passes, and each single difference planted in it, or in the bodies, is refused.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type {
  Block,
  CallArgument,
  CallExpression,
  Expression,
  FunctionDeclaration,
  FunctionParameter,
  Program,
  Statement,
} from "../../../src/ast.js";
import { compileProjectWithBackend } from "../../../src/compiler.js";
import type { InstructionPlan, TypePlan } from "../../../src/plan/model.js";
import type {
  ByValueCheck,
  CheckedPlace,
  PlannedBodies,
  PlannedBody,
  PlannedCheck,
  TypeAnalysisBackend,
  UncheckedPlace,
  UncheckedReason,
} from "../../../src/type-inference/backend.js";
import { holdAgainstPlan } from "../../../src/type-inference/checker/plan-look/hold-against-plan.js";
import { PlanLookError } from "../../../src/type-inference/checker/plan-look/places.js";

const INTEGER: TypePlan = { kind: "integer" };
const TEXT: TypePlan = { kind: "string" };
const NEVER: TypePlan = { kind: "never" };
const listOf = (element: TypePlan | null): TypePlan => ({ kind: "list", element });

/**
 * One entry of a body: the kind of place, its text in the source (in `a > b` the first `b` in `a`), and
 * its check, a check chosen by a value, `first` for an add that the earlier items settle, or why it has none.
 */
type Entry = readonly [
  kind: CheckedPlace["kind"],
  text: string,
  gives: TypePlan | UncheckedReason | "first" | Pick<ByValueCheck, "by" | "otherwise" | "name">,
  name?: string,
];
interface Body {
  readonly entries: readonly Entry[];
  /** By the text of a call, the function and which of its bodies, from 0; by the text of a block, its own body. */
  readonly runs?: Readonly<Record<string, readonly [name: string, body: number] | Body>>;
}
interface Script {
  readonly files: Readonly<Record<string, string>>;
  readonly bodies: readonly Body[];
  /** By the path of its file and its name: `main.tease worth`. */
  readonly functions?: Readonly<Record<string, readonly Body[]>>;
}

type Syntax = Program | Statement | Expression | CallArgument | FunctionParameter | Block;
function nodesIn(top: Syntax): readonly Syntax[] {
  const nodes: Syntax[] = [];
  const met = new Set<object>();
  const go = (each: unknown): void => {
    if (typeof each !== "object" || each === null || met.has(each)) return;
    met.add(each);
    if ("kind" in each && "span" in each)
      // EVIDENCE: invariant: in the parser's tree an object with a kind and a span is a node; `KINDS` picks of them.
      nodes.push(each as Syntax);
    for (const child of Object.values(each)) go(child);
  };
  go(top);
  return nodes;
}
const KINDS: Readonly<Record<CheckedPlace["kind"], (kind: string) => boolean>> = {
  store: (kind) => ["letStatement", "globalStatement", "assignmentStatement"].includes(kind),
  standing: (kind) => kind === "assignmentStatement",
  argument: (kind) => kind === "positionalArgument" || kind === "namedArgument",
  default: (kind) => kind === "functionParameter",
  return: (kind) => kind === "returnStatement",
  add: (kind) => kind === "callExpression",
  end: (kind) => kind === "functionDeclaration",
  closed: (kind) => kind.endsWith("Statement"),
  after: (kind) => kind.endsWith("Statement"),
  cell: (kind) => !/Statement|Argument|parenthesized/u.test(kind),
  shown: (kind) => !/Statement|Argument|parenthesized/u.test(kind),
};
function find(
  source: string,
  top: Syntax,
  text: string,
  isKind: (kind: string) => boolean,
): Syntax {
  const [outer, inner] = text.split(" > ");
  const textOf = ({ span }: Syntax): string => source.slice(span.start.offset, span.end.offset);
  const around = inner === undefined ? top : nodesIn(top).find((node) => textOf(node) === outer);
  assert.ok(around, `no '${outer}' in the source`);
  const found = nodesIn(around).filter(
    (node) => node !== around && isKind(node.kind) && textOf(node) === (inner ?? outer),
  );
  // (the first of that text, and there the value itself and not what holds it alone, as an option of a question does)
  const node = found.findLast(({ span }) => span.start.offset === found[0]!.span.start.offset);
  assert.ok(node, `no '${text}' in the source`);
  return node;
}

const isBlock = (run: Body | readonly [name: string, body: number]): run is Body =>
  !Array.isArray(run);

/** A body that the test can still change. */
interface Made extends PlannedBody {
  readonly checks: PlannedCheck[];
  readonly unchecked: UncheckedPlace[];
  readonly runs: Map<CallExpression | Block, Made>;
}
interface MadeBodies extends PlannedBodies {
  readonly files: readonly Made[];
  readonly functions: ReadonlyMap<FunctionDeclaration, Made[]>;
}

function bodiesOf(script: Script, programs: readonly Program[]): MadeBodies {
  const sources = Object.values(script.files);
  const declared = new Map<string, FunctionDeclaration>();
  for (const [index, path] of Object.keys(script.files).entries())
    for (const statement of programs[index]!.statements)
      if (statement.kind === "functionDeclaration")
        declared.set(`${path} ${statement.name.name}`, statement);
  const paths = Object.keys(script.files);
  // (a body names bodies that are not filled yet, as functions can call each other)
  const empty = (): Made => ({ checks: [], unchecked: [], runs: new Map() });
  const functions = new Map<FunctionDeclaration, Made[]>();
  for (const [name, declaration] of declared)
    functions.set(declaration, (script.functions?.[name] ?? [{ entries: [] }]).map(empty));
  const fill = (into: Made, { entries, runs }: Body, top: Syntax, file: number): void => {
    const source = sources[file]!;
    const { checks, unchecked } = into;
    for (const [kind, text, gives, name] of entries) {
      // (in a function its declaration is the node itself)
      const node = kind === "end" ? top : find(source, top, text, KINDS[kind]);
      // EVIDENCE: invariant: `KINDS` gives a place of this kind the nodes that it can have.
      const place = { kind, node, ...(name === undefined ? {} : { name }) } as CheckedPlace;
      const named = text === "" ? kind : text;
      if (gives === "first") checks.push({ place, check: { place: named, first: true } });
      else if (typeof gives === "string") unchecked.push({ place, why: gives });
      else if ("by" in gives) checks.push({ place, check: { ...gives, place: named } });
      else checks.push({ place, check: { type: gives, place: named } });
    }
    for (const [text, run] of Object.entries(runs ?? {})) {
      const node = find(
        source,
        top,
        text,
        (kind) => kind === (isBlock(run) ? "block" : "callExpression"),
      );
      if (isBlock(run) && node.kind === "block") {
        const shown = empty();
        fill(shown, run, node, file);
        into.runs.set(node, shown);
      } else if (!isBlock(run) && node.kind === "callExpression") {
        const [name, body] = run;
        const declaration = declared.get(`${paths[file]} ${name}`)!;
        into.runs.set(node, functions.get(declaration)![body]!);
      }
    }
  };
  const files = programs.map((program, index) => {
    const body = empty();
    fill(body, script.bodies[index]!, program, index);
    return body;
  });
  for (const [name, bodies] of Object.entries(script.functions ?? {})) {
    const declaration = declared.get(name)!;
    const file = paths.indexOf(name.split(" ")[0]!);
    for (const [index, body] of bodies.entries())
      fill(functions.get(declaration)![index]!, body, declaration, file);
  }
  return { files, functions };
}

function made(script: Script): { readonly plan: InstructionPlan; readonly bodies: MadeBodies } {
  let bodies: MadeBodies | undefined;
  const backend: TypeAnalysisBackend = {
    name: "checker",
    analyze: ({ files }) => {
      bodies = bodiesOf(
        script,
        files.map(({ program }) => program),
      );
      const checked = {
        diagnostics: files.map(() => []),
        runtimeChecks: new Map(),
        formShapes: new Map(),
        ways: { paths: new Map(), operands: new Map(), cannotRun: new Set<string>() },
        unreachable: new Set<never>(),
        speakerFlow: { reads: new Map(), stores: new Map(), defaults: new Map() },
        storageTypes: [],
        known: () => undefined,
        untoldWays: null,
      };
      return {
        checked,
        bodies,
        facts: () => {
          throw new Error("No test compares the facts of a hand-written body.");
        },
      };
    },
  };
  const sources = Object.entries(script.files).map(([path, source]) => ({ path, source }));
  const { files, plan } = compileProjectWithBackend(sources, {}, backend);
  const errors = files.flatMap(({ diagnostics }) =>
    diagnostics.filter(({ severity }) => severity === "error").map(({ message }) => message),
  );
  assert.deepEqual(errors, []);
  assert.ok(plan && bodies);
  return { plan, bodies };
}

const SCRIPTS: Readonly<Record<string, Script>> = {
  "two bodies, a default, a button and what is shown": {
    files: {
      "main.tease": `global lives: integer = 3
let points = 5
let names: string[] = ["Ann", ("Bo")]
function worth(what, extra = 1) {
    let own = what
    return own
}
say "You have \${points}."
points = worth(7)
let word = worth("a kiss", 2)
names.add(word)
names[0] = "Cas"
say names
say names.join(", ")
lives = points
showPermanentButton "More" {
    points = worth(points)
}
showPermanentButton "Less" {
    points = 0
}
save names as "names"
`,
    },
    bodies: [
      {
        entries: [
          ["store", "global lives: integer = 3", INTEGER],
          ["store", "let points = 5", INTEGER],
          ["store", 'let names: string[] = ["Ann", ("Bo")]', listOf(null)],
          ["cell", '"Ann"', TEXT],
          ["cell", '"Bo"', TEXT],
          ["shown", 'say "You have ${points}." > points', "plain"],
          ["store", "points = worth(7)", INTEGER],
          ["argument", "7", INTEGER],
          ["store", 'let word = worth("a kiss", 2)', "unknown"],
          ["argument", '"a kiss"', TEXT],
          ["argument", "2", INTEGER],
          ["add", "names.add(word)", TEXT],
          ["store", 'names[0] = "Cas"', TEXT],
          ["shown", "say names > names", listOf(TEXT)],
          ["shown", 'names.join(", ") > names', listOf(TEXT)],
          ["shown", 'say names.join(", ") > names.join(", ")', "plain"],
          ["store", "lives = points", INTEGER],
          ["shown", 'save names as "names" > names', listOf(TEXT)],
        ],
        runs: {
          "worth(7)": ["worth", 0],
          'worth("a kiss", 2)': ["worth", 1],
          "{\n    points = worth(points)\n}": {
            entries: [
              ["store", "points = worth(points)", INTEGER],
              ["argument", "points", INTEGER],
            ],
            runs: { "worth(points)": ["worth", 0] },
          },
          "{\n    points = 0\n}": { entries: [["store", "points = 0", INTEGER]] },
        },
      },
    ],
    functions: {
      "main.tease worth": [INTEGER, TEXT].map((type) => ({
        entries: [
          ["default", "extra = 1", INTEGER],
          ["store", "let own = what", type],
          ["return", "return own", type],
        ],
      })),
    },
  },
  "a closed side, a kind that stands in the place, and the end of a function": {
    files: {
      "main.tease": `let last = null
function keep(what): string {
    if what is string {
        last = what
        last = worth(what)
    }
    if what is integer {
        return
    }
}
function worth(what) {
    let first = what
    what = null
    if first is string {
        return "text"
    }
    return 5
}
keep(5)
last = worth(5)
last = "a"
let safe = 5 otherwise [last]
`,
    },
    bodies: [
      {
        entries: [
          ["store", "let last = null", "unknown"],
          ["argument", "keep(5) > 5", INTEGER],
          ["argument", "worth(5) > 5", INTEGER],
          [
            "standing",
            "last = worth(5)",
            {
              by: [
                { when: TEXT, type: TEXT },
                { when: INTEGER, type: INTEGER },
              ],
              otherwise: null,
              name: "last",
            },
          ],
          [
            "standing",
            'last = "a"',
            { by: [{ when: TEXT, type: TEXT }], otherwise: INTEGER, name: "last" },
          ],
          ["after", 'last = "a"', TEXT, "last"],
          ["store", "let safe = 5 otherwise [last]", INTEGER],
          ["cell", "let safe = 5 otherwise [last] > [last]", NEVER],
          ["cell", "[last] > last", "never"],
        ],
        runs: { "keep(5)": ["keep", 0], "worth(5)": ["worth", 0] },
      },
    ],
    functions: {
      "main.tease keep": [
        {
          entries: [
            ["closed", "last = what", NEVER],
            ["store", "last = what", "never"],
            ["store", "last = worth(what)", "never"],
            ["argument", "worth(what) > what", "never"],
            ["return", "return", TEXT],
            ["end", "", TEXT],
          ],
          runs: { "worth(what)": ["worth", 0] },
        },
      ],
      "main.tease worth": [
        {
          entries: [
            ["store", "let first = what", "unknown"],
            ["store", "what = null", "unknown"],
            ["return", 'return "text"', TEXT],
            ["return", "return 5", INTEGER],
          ],
        },
      ],
    },
  },
  "values worked out before the collection that takes them": {
    files: {
      "main.tease": `function one {
    return 1
}
let rows = [(one()), [2, one()], 3]
rows.addAll([one()])
let more = set[one(), 4]
let pair = { left: one(), right: 5 }
let prices = dict{ "rope": one() }
prices["rope"] = 6
let kinds = ["a", "b"]
let answer = askChoice("None", kinds, prefill: one())
say (one())
say [rows][0]
let text = toJson(rows)
say "\${rows}", one()
`,
    },
    bodies: [
      {
        entries: [
          ["store", "let rows = [(one()), [2, one()], 3]", "unknown"],
          ["cell", "(one()) > one()", INTEGER],
          ["cell", "[2, one()]", listOf(INTEGER)],
          ["cell", "[2, one()] > 2", INTEGER],
          ["cell", "[2, one()] > one()", INTEGER],
          ["cell", "[(one()), [2, one()], 3] > 3", INTEGER],
          ["cell", "rows.addAll([one()]) > [one()]", "unknown"],
          ["cell", "[one()] > one()", INTEGER],
          ["store", "let more = set[one(), 4]", "unknown"],
          ["cell", "set[one(), 4] > one()", INTEGER],
          ["cell", "set[one(), 4] > 4", INTEGER],
          ["store", "let pair = { left: one(), right: 5 }", "unknown"],
          ["cell", "{ left: one(), right: 5 } > one()", INTEGER],
          ["cell", "{ left: one(), right: 5 } > 5", INTEGER],
          ["store", 'let prices = dict{ "rope": one() }', "unknown"],
          ["cell", 'dict{ "rope": one() } > one()', INTEGER],
          ["store", 'prices["rope"] = 6', INTEGER],
          ["store", 'let kinds = ["a", "b"]', listOf(null)],
          ["cell", '["a", "b"] > "a"', TEXT],
          ["cell", '["a", "b"] > "b"', TEXT],
          ["store", 'let answer = askChoice("None", kinds, prefill: one())', "unknown"],
          ["shown", 'askChoice("None", kinds, prefill: one()) > kinds', listOf(TEXT)],
          ["shown", 'askChoice("None", kinds, prefill: one()) > one()', "plain"],
          ["shown", "say (one()) > one()", INTEGER],
          ["shown", "say [rows][0] > [rows][0]", "unknown"],
          ["cell", "[rows] > rows", "unknown"],
          ["store", "let text = toJson(rows)", TEXT],
          ["shown", "toJson(rows) > rows", listOf(null)],
          ["shown", '"${rows}" > rows', listOf(null)],
        ],
        runs: {
          "(one()) > one()": ["one", 0],
          "[2, one()] > one()": ["one", 0],
          "[one()] > one()": ["one", 0],
          "set[one(), 4] > one()": ["one", 0],
          "{ left: one(), right: 5 } > one()": ["one", 0],
          'dict{ "rope": one() } > one()': ["one", 0],
          'askChoice("None", kinds, prefill: one()) > one()': ["one", 0],
          "say (one()) > one()": ["one", 0],
          'say "${rows}", one() > one()': ["one", 0],
        },
      },
    ],
    functions: { "main.tease one": [{ entries: [["return", "return 1", INTEGER]] }] },
  },
  "two files with the same places, and an enum that both read": {
    files: {
      "main.tease": `global rows = [1]
function f(x) {
    return x
}
rows.add(f(2))
`,
      "side.tease": `global cats = [1]
function f(x) {
    return x
}
cats.add(f(2))
enum Ropes {
    short { lengths: [2, 3] }
    long { lengths: [9] }
}
say Ropes.short.lengths
`,
    },
    bodies: [
      {
        entries: [
          ["store", "global rows = [1]", listOf(null)],
          ["cell", "[1] > 1", INTEGER],
          ["add", "rows.add(f(2))", "first"],
          ["argument", "f(2) > 2", INTEGER],
        ],
        runs: { "f(2)": ["f", 0] },
      },
      {
        entries: [
          ["store", "global cats = [1]", listOf(INTEGER)],
          ["cell", "[1] > 1", INTEGER],
          ["add", "cats.add(f(2))", INTEGER],
          ["argument", "f(2) > 2", TEXT],
          ["cell", "[2, 3]", listOf(INTEGER)],
          ["cell", "[2, 3] > 2", INTEGER],
          ["cell", "[2, 3] > 3", INTEGER],
          ["shown", "Ropes.short.lengths", "unknown"],
        ],
        runs: { "f(2)": ["f", 0] },
      },
    ],
    functions: {
      "main.tease f": [{ entries: [["return", "return x", INTEGER]] }],
      "side.tease f": [{ entries: [["return", "return x", TEXT]] }],
    },
  },
};

const refused = (plan: InstructionPlan, bodies: PlannedBodies, what: string): void =>
  assert.throws(() => holdAgainstPlan(plan, bodies), PlanLookError, what);

type Fields = Readonly<Record<string, unknown>>;
/** Gives another object for one that the plan holds, at `line` where it is an instruction, or null to leave it. */
type Change = (each: Fields, line: number | null) => Fields | null;
const isFields = (each: unknown): each is Fields =>
  typeof each === "object" && each !== null && !Array.isArray(each);

/** The plan once for each object in its instructions that `change` changes, with only that one changed. */
function* changed(plan: InstructionPlan, change: Change): Generator<InstructionPlan> {
  const numbers: number[] = [];
  const copy = (only: number | null): string => {
    let number = -1;
    return JSON.stringify(plan.instructions, function (this: unknown, name, each: unknown) {
      if (!isFields(each)) return each;
      // (a `say` whose words an earlier line works out keeps them too, and nothing reads them there)
      if (each["kind"] === "say" && "textTemporary" in each) return { ...each, value: null };
      number += 1;
      const other = change(each, this === plan.instructions ? Number(name) : null);
      if (other !== null && only === null) numbers.push(number);
      return number === only ? other : each;
    });
  };
  copy(null);
  for (const number of numbers) {
    // EVIDENCE: invariant: the plan's instructions, but for the one difference that the look has to find.
    const instructions = JSON.parse(copy(number)) as InstructionPlan["instructions"];
    yield { ...plan, instructions };
  }
}

for (const [name, script] of Object.entries(SCRIPTS))
  test(`the look at the finished plan: ${name}`, () => {
    const { plan, bodies } = made(script);
    holdAgainstPlan(plan, bodies);

    let planted = 0;
    const all = [
      ...bodies.files,
      ...[...bodies.functions.values()].flat(),
      ...bodies.files.flatMap(({ runs }) =>
        [...runs].flatMap(([node, body]) => (node.kind === "block" ? [body] : [])),
      ),
    ];
    const plant = (what: string, change: Change): void => {
      for (const wrong of changed(plan, change)) {
        planted += 1;
        refused(wrong, bodies, `${what}, number ${planted}`);
      }
    };
    for (const field of ["typeCheck", "cellCheck"]) {
      plant(`no ${field}`, (each) =>
        field in each
          ? Object.fromEntries(Object.entries(each).filter(([own]) => own !== field))
          : null,
      );
      plant(`another ${field}`, (each) =>
        field in each ? { ...each, [field]: { type: { kind: "boolean" }, place: "" } } : null,
      );
    }
    plant("another function", (each, line) => {
      const call = line === null ? undefined : plan.instructions[line];
      if (call?.kind !== "callFunction") return null;
      const other = plan.functions.find(
        ({ id, handler }) => id !== call.functionId && handler === null,
      );
      return other === undefined ? null : { ...each, functionId: other.id };
    });
    plant("another block", ({ handlerFunctionId, ...rest }) => {
      const other = plan.functions.find(
        ({ id, handler }) => id !== handlerFunctionId && handler !== null,
      );
      return handlerFunctionId === undefined || other === undefined
        ? null
        : { ...rest, handlerFunctionId: other.id };
    });
    plant("a line with its check left out", (each, line) =>
      line !== null && "typeCheck" in each
        ? {
            kind: "evaluate",
            expression: { kind: "literal", value: 1, span: each["span"] },
            span: each["span"],
          }
        : null,
    );
    // (a check that a value chooses: tests of the variable, each before a check of the value and a jump to the store)
    const isHeld = (line: number | null): boolean => {
      const held = line === null ? undefined : plan.instructions[line];
      return (
        held?.kind === "evaluate" &&
        held.expression.kind === "temporary" &&
        held.expression.cellCheck !== undefined
      );
    };
    plant("another value behind a test", (each, line) =>
      isHeld(line)
        ? {
            ...each,
            expression: {
              ...(isFields(each["expression"]) ? each["expression"] : {}),
              temporaryId: 0,
            },
          }
        : null,
    );
    plant("another way past a test", (each, line) =>
      line !== null &&
      (each["kind"] === "jump"
        ? isHeld(line - 1)
        : each["kind"] === "jumpIfFalse" && isHeld(line + 1))
        ? { ...each, target: Number(each["target"]) + 1 }
        : null,
    );
    plant("another value in the place", (each, line) =>
      line !== null && each["kind"] === "assign" && plan.instructions[line - 1]?.kind === "jump"
        ? { ...each, value: { ...(isFields(each["value"]) ? each["value"] : {}), temporaryId: 0 } }
        : null,
    );
    plant("a check that no body gives", (each, line) =>
      line !== null &&
      ["declareBinding", "assign", "returnValue"].includes(String(each["kind"])) &&
      !("typeCheck" in each)
        ? { ...each, typeCheck: { type: INTEGER, place: "" } }
        : null,
    );
    plant("an instruction that it does not know", (each, line) =>
      line !== null ? { ...each, kind: "notYetKnown" } : null,
    );
    assert.ok(planted > 0);

    for (const body of all) {
      const forgets = <Of extends PlannedCheck | UncheckedPlace>(list: Of[]): void => {
        for (let left = list.length; left > 0; left -= 1) {
          const [entry] = list.splice(0, 1);
          const { kind, node } = entry!.place;
          refused(plan, bodies, `no entry for the ${kind} at ${node.span.start.offset}`);
          list.push(entry!);
        }
      };
      forgets(body.checks);
      forgets(body.unchecked);
      for (const [node, run] of Array.from(body.runs)) {
        body.runs.delete(node);
        refused(plan, bodies, `no body for the ${node.kind} at ${node.span.start.offset}`);
        body.runs.set(node, run);
      }
    }
    for (const own of bodies.functions.values()) {
      own.push({ checks: [], unchecked: [], runs: new Map() });
      refused(plan, bodies, "a body that is not in the plan");
      own.pop();
    }
  });

test("the look refuses a reason that the plan itself speaks against", () => {
  const wrong: readonly (readonly [source: string, ...entries: readonly Entry[]])[] = [
    // A play comes to the line.
    ["let points = 5\n", ["store", "let points = 5", "never"]],
    // The creator wrote a type that does not take every value.
    ["let points: integer = 5\n", ["store", "let points: integer = 5", "any"]],
    ["let points: integer = 5\n", ["store", "let points: integer = 5", "unknown"]],
    // Only a value that is shown can be plain.
    ["let points = 5\n", ["store", "let points = 5", "plain"]],
    // A check and a reason for one place.
    ["let points = 5\n", ["store", "let points = 5", INTEGER], ["store", "let points = 5", "any"]],
    // A check that takes more than the written type, in the plan and in the body alike.
    ["let points: integer = 5\n", ["store", "let points: integer = 5", TEXT]],
    [
      "let points: integer = 5\npoints = 6\n",
      ["store", "let points: integer = 5", INTEGER],
      ["store", "points = 6", TEXT],
    ],
  ];
  for (const [source, ...entries] of wrong) {
    const { plan, bodies } = made({ files: { "main.tease": source }, bodies: [{ entries }] });
    refused(plan, bodies, `${source} ${JSON.stringify(entries)}`);
  }
  // A reason at a place that the look does not ask, such as the text of a button, is no difference.
  const source = 'showPermanentButton "More" {\n}\n';
  const block = { entries: [] };
  const { plan, bodies } = made({
    files: { "main.tease": source },
    bodies: [{ entries: [["shown", '"More"', "plain"]], runs: { "{\n}": block } }],
  });
  holdAgainstPlan(plan, bodies);
  // An entry of an enum that no line reads is not in the plan, and its check is none that is missing.
  const unread = made({
    files: { "main.tease": "enum Ropes {\n    long { lengths: [9] }\n}\n" },
    bodies: [{ entries: [["cell", "[9] > 9", INTEGER]] }],
  });
  holdAgainstPlan(unread.plan, unread.bodies);
});
