import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FAMILIES } from "./families.mjs";
import { plant, Unanswered, Unknown } from "./plant.mjs";
import { counted, planted, plantings, playRuntime } from "./play.mjs";
import { only, reportOf } from "./run.mjs";
import { show } from "./show.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const MODEL = `
export interface Name { readonly kind: "name"; readonly name: string }
export interface Step { readonly kind: "step"; readonly object: Node }
export interface Held { readonly kind: "held"; readonly id: number }
export type Node = Name | Step | Held;
`;
/** What the mark that a planted build gets reads. */
const COMPILER = `
export type InstructionPlan = object;
const compiledPlans = new WeakMap<InstructionPlan, true>();
`;

const FAMILY = {
  name: "nodes",
  model: "src/model.ts",
  union: "Node",
  key: "kind",
  further: [{ as: "named_held", of: "held", adds: { name: "string" } }],
};

/** The asks at `source`, a file beside `model`, and its text once planted, with the twins of `kind` alone if given. */
function plantedText(t, source, model = MODEL, family = FAMILY, kind = undefined) {
  const root = mkdtempSync(path.join(tmpdir(), "kind-twins-test-"));
  t.after(() => rmSync(root, { recursive: true }));
  mkdirSync(path.join(root, "src"));
  symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"));
  const options = { strict: true, module: "NodeNext", target: "ES2024", types: [], noEmit: true };
  writeFileSync(path.join(root, "package.json"), '{ "type": "module" }');
  writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: options, include: ["src"] }),
  );
  writeFileSync(path.join(root, "src/compiler.ts"), COMPILER);
  writeFileSync(path.join(root, "src/model.ts"), model);
  writeFileSync(
    path.join(root, "src/read.ts"),
    `import type { Held, Name, Node, Step } from "./model.js";\n${source}`,
  );
  const asks = plant(root, family, kind).filter(({ file }) => file === "src/read.ts");
  return {
    places: asks.map(({ place }) => place),
    text: readFileSync(path.join(root, "src/read.ts"), "utf8"),
  };
}

test("a twin is answered where tsc asks, each form of question, and nowhere else", (t) => {
  const { places, text } = plantedText(
    t,
    `
const size = (node: Extract<Node, { kind: "name" }>): boolean => node.name.length > 0;
export function closed(node: Node): boolean {
  switch (node.kind) {
    case "name":
      return size(node);
    case "step":
    case "held":
      return false;
  }
  node satisfies never;
  return false;
}
export function open(node: Node, out: string[]): number {
  if (node.kind === "step") out.push("a step");
  switch (node.kind) {
    case "held":
      out.push("held");
      break;
    default:
      out.push("not held");
  }
  switch (node.kind) {
    case "name":
      return 1;
    case "step":
      return 2;
    case "held":
      return 3;
  }
}
export function root(node: Node): Name | Held {
  let at = node;
  while (at.kind === "step") at = at.object;
  return at;
}
export function held(node: Node): number | null {
  if (node.kind === "step" || node.kind === "name") return null;
  return node.id;
}
export const READ: { readonly [K in Node["kind"]]: (node: Extract<Node, { kind: K }>) => string } = {
  name: (node) => node.name,
  step: () => "",
  held: (node) => String(node.id),
};
export const COST = { name: 1, step: 2, held: 3 } as const satisfies Record<Node["kind"], number>;
export const label = (node: Held): "held" => node.kind;
export const forgets = (node: Node): boolean => node.kind === "name";
export function write(node: Step | Held): string {
  const first = node.kind === "held" ? node.id : node.object.kind;
  const later = node.kind === "held" ? "held" : "step";
  return first + later;
}
`,
    MODEL,
    {
      ...FAMILY,
      answers: [
        { of: "held", file: "src/read.ts", from: '"held" => node.kind', to: '"held" => "held"' },
      ],
    },
  );
  // (`label` has the family's answer by hand)
  assert.deepEqual(places, ["COST", "READ", "closed", "held", "open", "root", "write"]);
  // (the labels of `closed` and of the last `switch` of `open`)
  for (const label of ["t_name", "t_step", "t_held", "named_held"])
    assert.equal(text.split(`case "${label}": `).length - 1, 2, label);
  assert.match(text, /while \(\(at\.kind === "step" \|\| at\.kind === "t_step"\)\)/u);
  assert.match(
    text,
    /node\.kind === "step" \|\| node\.kind === "t_step"\) \|\| \(node\.kind === "name" \|\| node\.kind === "t_name"/u,
  );
  assert.match(text, /t_name: 1,/u);
  assert.match(text, /named_held: \(\(\.\.\.given/u);
  assert.match(text, /return size\(\(kindTwinOriginal\(node\) as never\)\)/u);
  assert.match(
    text,
    /first = \(node\.kind === "held" \|\| node\.kind === "t_held" \|\| node\.kind === "named_held"\)/u,
  );
  // What `tsc` does not ask about: a test alone, one before an error that it does not lead to, one after its answer.
  assert.match(text, /forgets = \(node: Node\): boolean => node\.kind === "name";/u);
  assert.match(text, /if \(node\.kind === "step"\) out\.push/u);
  assert.match(text, /later = node\.kind === "held" \? "held"/u);
});

test("a member written out, of several kinds or itself a union gets its twins too", (t) => {
  const { places, text } = plantedText(
    t,
    `
export function read(node: Node): string {
  if (node.kind === "step") return node.how === "by" ? node.object.kind : node.how;
  switch (node.kind) {
    case "name":
    case "word":
      return "word";
    case "held":
      return String(node.id);
  }
  node satisfies never;
  return "";
}
`,
    `
export type Name = { readonly kind: "name" | "word" };
export type Step = { readonly kind: "step" } & (
  | { readonly how: "by"; readonly object: Node }
  | { readonly how: "on" }
);
export interface Held { readonly kind: "held"; readonly id: number }
export type Node = { readonly kind: "name" | "word" } | Step | Held;
`,
  );
  assert.deepEqual(places, ["read"]);
  assert.match(text, /node\.kind === "step" \|\| node\.kind === "t_step"/u);
  for (const label of ["t_name", "t_word", "t_held"])
    assert.match(text, new RegExp(`case "${label}"`, "u"));
});

test("a question with no known answer stops the tool by its place", (t) => {
  const source = `
export const label = (node: Held): "held" => node.kind;
`;
  assert.throws(
    () => plantedText(t, source),
    (error) => error instanceof Unanswered && /src\/read\.ts\(3,\d+\): TS2322/u.test(error.message),
  );
});

test("one kind is planted alone, with the family's further twins of it and the hand answers for it", (t) => {
  const source = `export const COST = { name: 1, step: 2, held: 3 } as const satisfies Record<Node["kind"], number>;
export function word(node: Node) { return node; }`;
  const file = "src/read.ts";
  const answers = [
    { of: "name", file, from: "name: 1", to: "name: 9" },
    { file, from: "step: 2", to: "step: 8" },
  ];
  const family = { ...FAMILY, answers, words: [{ file, names: ["word"] }] };
  const { text } = plantedText(t, source, MODEL, family, "held");
  assert.match(text, /t_held: 3/u);
  assert.match(text, /named_held: 3/u);
  assert.match(text, /step: 8/u);
  assert.doesNotMatch(text, /t_name|t_step|name: 9/u);
  // (a function that only words a message takes a twin planted alone as its kind too)
  assert.match(
    plantedText(t, source, MODEL, family, "step").text,
    /return kindTwinOriginal\(node\)/u,
  );
  assert.throws(
    () => plantedText(t, source, MODEL, family, "hold"),
    (error) => error instanceof Unknown && error.message.endsWith(": name step held named_held"),
  );
});

const span = { so: 0, eo: 1 };
const name = (text) => ({ kind: "identifier", name: text, span });
const reference = { kind: "preparedReference", temporaryId: 1, span };
/** `a[…] = f(b)`, with the reference to `a` prepared first. */
const PLAN = {
  functions: [],
  instructions: [
    { kind: "prepareReference", expression: name("a"), destinationTemporary: 1, span },
    {
      kind: "assign",
      target: {
        kind: "index",
        object: reference,
        index: { kind: "temporary", temporaryId: 2, span },
        span,
      },
      value: {
        kind: "call",
        callee: name("f"),
        arguments: [{ kind: "positional", value: name("b") }],
        span,
      },
      span,
    },
    { kind: "validateCallReceiver", receiver: reference, method: "add", span },
  ],
};
const KINDS = ["identifier", "property", "index", "call", "temporary", "preparedReference"];
const { expressions } = FAMILIES;

test("each place has its own row, and a place that refuses any other kind none", () => {
  const met = Object.fromEntries(
    plantings(expressions, KINDS).map(({ row, twin }) => {
      const count = counted(twin(PLAN), -1);
      planted(PLAN, expressions, count.pick);
      return [row, count.met()];
    }),
  );
  assert.deepEqual(
    Object.entries(met).filter(([, count]) => count > 0),
    [
      ["node t_identifier", 2],
      ["node t_call", 1],
      ["stored t_index", 1],
      ["called t_identifier", 1],
      ["held t_preparedReference", 1],
      ["held named_reference own", 1],
      ["held named_reference other", 1],
      ["every", 6],
    ],
  );
});

test("a planting changes the nodes it names and leaves the plan as it was", () => {
  const before = structuredClone(PLAN);
  const held = plantings(expressions, KINDS).find(({ row }) => row === "held named_reference own");
  const copy = planted(PLAN, expressions, held.twin(PLAN));
  assert.deepEqual(PLAN, before);
  const expected = structuredClone(before);
  expected.instructions[1].target.object = { ...reference, kind: "named_reference", name: "a" };
  assert.deepEqual(copy, expected);

  const second = counted(plantings(expressions, KINDS)[0].twin(PLAN), 1);
  const one = planted(PLAN, expressions, second.pick);
  assert.equal(one.instructions[0].expression.kind, "identifier");
  assert.equal(one.instructions[1].value.arguments[0].value.kind, "t_identifier");
});

const job = (
  shard,
  { differs = 0, threw = 0, shards = 2, plans = 3, unplayed = [], family = "expressions" } = {},
) => {
  const row = { plants: 2, refused: 1, threw, differs, reasons: { "GenerationRefused: x": 1 } };
  const rows = { "node t_call": row };
  return {
    id: `job${shard}`,
    outcome: "done",
    result: { family, shard, shards, plans, unplayed, uncompiled: [`held ${shard}`], rows },
  };
};

test("the report sums the shards and is equal only where all was played and nothing differs", () => {
  const { lines, status } = reportOf([job(0), job(1)]);
  assert.match(
    lines[0],
    /^node t_call +plants 4 refused 2 threw 0 differs 0 \{"GenerationRefused: x":2\}$/u,
  );
  assert.deepEqual(JSON.parse(lines[1]), {
    family: "expressions",
    verdict: "equal",
    plans: 6,
    refused: 2,
    unplayed: [],
    uncompiled: ["held 0", "held 1"],
    failed: [],
    notEnded: [],
    missing: [],
  });
  assert.equal(status, 0);
  assert.equal(reportOf([job(0), job(1, { differs: 1 })]).status, 1);
  assert.equal(reportOf([job(0), job(1, { threw: 1 })]).status, 1);
  assert.equal(reportOf([job(0, { shards: 0 })]).status, 0);
  for (const jobs of [
    [job(0), job(0)],
    [job(0, { differs: 1 }), { id: "b", outcome: "failed" }],
    [job(0, { shards: 0, unplayed: ["a case"] })],
    [job(0, { shards: 0, plans: 0 })],
    [job(0), job(1, { family: "instructions --runtime" })],
  ])
    assert.equal(reportOf(jobs).status, 3);
});

test("a play that throws for the plan as compiled is no equal one, though each copy throws alike (#9405)", async () => {
  const all = plantings(expressions, KINDS).filter(({ row }) => row === "every");
  const noted = [];
  const note = (...details) => noted.push(details);
  const reported = async (given) => {
    const zero = { programs: 0, nodes: 0, plants: 0, refused: 0, threw: 0, played: 0, differs: 0 };
    const rows = { every: { ...zero, reasons: {} } };
    const engine = { adoptMark() {} };
    const runtime = { codeOf: async () => ({}), plays: async () => ({ plain: given }) };
    const how = { engine, runtime, family: expressions, all, note };
    await playRuntime({ ...how, rows, plan: PLAN, item: {} });
    const own = job(0, { shards: 0 });
    return reportOf([{ ...own, result: { ...own.result, rows } }]);
  };
  assert.equal((await reported("[]")).status, 0);
  const { lines, status } = await reported("!TypeError: no table after []");
  assert.equal(status, 1);
  assert.match(
    lines.find((line) => line.startsWith("(as compiled)")),
    / threw 1 .*\{"plain: !TypeError: no table after \[\]":1\}$/u,
  );
  const given = "!TypeError: no table after []";
  assert.deepEqual(noted, [["(as compiled)", "throws", { how: "plain", given }]]);
});

test("the asks of one commit alone are told by file and place", () => {
  const ask = (file, place, code) => ({ file, place, code });
  assert.deepEqual(
    only([ask("a", "f", 1), ask("a", "g", 1)], [ask("a", "f", 2), ask("b", "g", 1)]),
    [ask("a", "g", 1)],
  );
});

test("a script of a planted tree is shown from its source, equal or with what is apart", async (t) => {
  const tree = mkdtempSync(path.join(tmpdir(), "kind-twins-show-test-"));
  t.after(() => rmSync(tree, { recursive: true }));
  symlinkSync(path.join(ROOT, "node_modules"), path.join(tree, "node_modules"));
  const analyses = `const none = () => [];
export { none as playGenerated, none as planWaits, none as resumePlaces, none as instructionDraws, none as drawsByEffect,
  none as drawsTimerDuration, none as continuationAnalysis, none as heldRootWrites, none as callFixedReferences };`;
  const files = {
    "package.json": '{ "type": "module" }',
    "src/kind-twins-support.ts": `// family instructions\nconst OF: object = {"t_exit":["exit",[]]};\n`,
    // (each word of the script is an instruction; the generator knows `exit` alone)
    "src/compiler.ts": `
import { kindsOf } from "./words.js";
export const compileSource = (text: string) =>
  text === "" ? { plan: null, diagnostics: [{ code: "TSP001", message: "Empty.", span: { start: { line: 0, column: 0 } } }] }
    : { plan: { instructions: kindsOf(text).map((kind) => ({ kind, span: {} })) } };
export function adoptMark(): void {}`,
    "src/words.ts": `export const kindsOf = (text: string): string[] => text.trim().split(" ");`,
    "src/compiler/javascript/generate.ts": `
export const generateJavaScript = (plan: any, form?: any) => {
  const kinds = plan.instructions.map(({ kind }: any) => (form === undefined ? "any" : kind === "exit" ? "exit" : "other"));
  if (form?.form === "counted" && !kinds.includes("exit")) throw new Error("no exit");
  return { module: \`const K = JSON.parse(\${JSON.stringify(JSON.stringify(kinds))});\nrun();\`, table: {} };
};`,
    "tests/helpers/generated-play/generated-play.ts": analyses,
    "src/plan/waits.ts": analyses,
    "src/plan/resume-rows.ts": analyses,
    "src/plan/instruction-draws.ts": analyses,
    "src/plan/continuation-analysis.ts": analyses,
    "src/plan/held-roots.ts": analyses,
    "exit.tease": "say exit",
    "say.tease": "say",
    "empty.tease": "",
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(tree, file)), { recursive: true });
    writeFileSync(path.join(tree, file), text);
  }
  const shown = async (script) => {
    const { lines, status } = await show(tree, path.join(tree, script));
    return { text: lines.join("\n"), status };
  };
  const { text, status } = await shown("exit.tease");
  assert.equal(status, 1);
  assert.match(text, /^t_exit: 1 of .*exit\.tease\n/u);
  assert.match(text, /^ {2}release: equal$/mu);
  assert.match(
    text,
    /debug: differs\n@@.*\n K\[0\] = "other"\n-K\[1\] = "exit"\n\+K\[1\] = "other"\n run/u,
  );
  assert.match(text, /counted: differs\n!Error: no exit$/u);
  assert.deepEqual((await shown("say.tease")).status, 2);
  assert.match((await shown("empty.tease")).text, /gives no plan:\n {2}1:1 TSP001 Empty\./u);
  // A plant that was stopped has written no mark yet.
  writeFileSync(path.join(tree, "src/compiler.ts"), "");
  assert.equal((await shown("exit.tease")).status, 2);
});
