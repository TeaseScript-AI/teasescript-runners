// #4320: an operand of open type at a `save`'s and a `delete`'s key, a `wait`'s amount and a `showImage`'s image. The
// cells come from the operand table (each row's `open` forms); each case's answer is stated from V30 §13, V30 §22,
// V30 §25, V30 §27 and ERRORS.md: its checks and runs, the instruction's fault at its span, or no plan where a value
// inside the operand is a compile error. The instruction's own check as the script runs is the claim's guard.

import assert from "node:assert/strict";
import test from "node:test";

import { type ProjectDiagnostic } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import {
  OPERAND_POSITIONS,
  operandRules,
  type OpenForm,
} from "../../../src/type-inference/core/slice-syntax/operand-rules.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { playGenerated } from "../../helpers/generated-play/generated-play.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";

const MAIN = "main.tease";
const GLOBALS = ["hostValue"];
/** `carry`'s answer joins its calls (`deferred`): ADR 0021 rule 1.5 types each call, the core all of them together. */
const CARRY = "function carry(a) {\n  let copy = a\n  return copy\n}\n";
/** A draw of `(-1..3)` that is not below zero, so a wait that took the range would end without a fault. */
const SEED = 123456789;

type Host = SerializableRuntimeValue;
type Entry = { readonly key: string; readonly value: Host };

/** The candidate route's plan of `source`, or its diagnostics, or the construct it rejects, alike in the four modes. */
function routed(source: string): ReturnType<typeof publishedRoute> {
  const each = MODES.map((mode) =>
    inMode(mode, () => publishedRoute([{ path: MAIN, source }], GLOBALS)),
  );
  for (const other of each.slice(1))
    assert.equal(other.text, each[0]!.text, `the four modes differ\n${source}`);
  return each[0]!;
}

/** Each compile error as `code@start:end`. */
function errorsOf(diagnostics: readonly ProjectDiagnostic[]): string[] {
  return diagnostics
    .filter((diagnostic) => diagnostic.severity === "error")
    .map((d) => `${d.code}@${d.span?.start.offset}:${d.span?.end.offset}`);
}

function routePlan(source: string): InstructionPlan {
  const route = routed(source);
  assert.ok(
    route.plan !== null && route.plan !== "outside",
    `${source}\n${route.text.slice(0, 400)}`,
  );
  return route.plan;
}

/** One play of `plan` as generated code: its end, its fault as `code@start:end`, what it said and each wait's length. */
async function played(plan: InstructionPlan, hostValue: Host, stored: readonly Entry[]) {
  const events: InterpreterEvent[] = [];
  const { ended } = await playGenerated({
    plan,
    fresh: {
      seed: SEED,
      globals: { hostValue },
      scriptStorage: stored.map((entry) => ({ ...entry })),
    },
    events,
  });
  const fault = events.find((event) => event.kind === "runtimeFailure");
  return {
    ended,
    fault:
      fault === undefined
        ? null
        : `${fault.code}@${fault.span.start.offset}:${fault.span.end.offset}`,
    said: events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    waits: events.flatMap((event) =>
      event.kind === "actionRequested" && event.action.kind === "delay"
        ? [event.action.deadlineMs - event.action.createdAtMs]
        : [],
    ),
  };
}

/** What storage and the stage hold once a plan with no wait has run on its generated code. */
function state(plan: InstructionPlan, hostValue: Host, stored: readonly Entry[]) {
  const { state: after } = firstStop(plan, {
    globals: { hostValue },
    scriptStorage: stored.map((entry) => ({ ...entry })),
  }).session.inspectState();
  return { storage: JSON.stringify(after.scriptStorage), image: after.stageImage };
}

// --- the cells ---

interface Row {
  readonly statement: (operand: string) => string;
  /** Two constants of a kind the row takes, one for each call. */
  readonly values: readonly [string, string];
}

/** Each row with `open`, by `kind:position`. */
const ROWS: Readonly<Record<string, Row>> = {
  "saveStatement:key": { statement: (x) => `save 1 as ${x}`, values: ['"a"', '"b"'] },
  "deleteStatement:key": { statement: (x) => `delete ${x}`, values: ['"a"', '"b"'] },
  "loadExpression:key": {
    statement: (x) => `let read = load(${x}, default: 0)`,
    values: ['"a"', '"b"'],
  },
  "waitStatement:amount": { statement: (x) => `wait ${x} s`, values: ["1", "2"] },
  "showImageStatement:image": {
    statement: (x) => `showImage ${x}`,
    values: ['"a.jpg"', '"b.jpg"'],
  },
};

/** Each form of `OPEN_FORMS` around a value, keyed by the form: one added there fails to build without its template. */
const FORMS: Readonly<Record<OpenForm, (value: string) => string>> = {
  read: (value) => value,
  call: (value) => `carry(${value})`,
  element: (value) => `[${value}][0]`,
};

const CELLS = Object.keys(OPERAND_POSITIONS).flatMap((kind) =>
  Object.entries(operandRules(kind) ?? {}).flatMap(([position, rule]) =>
    (rule.open ?? []).map((form) => ({
      id: `${kind}:${position}`,
      row: ROWS[`${kind}:${position}`]!,
      form,
    })),
  ),
);

/** `statement` inside a function whose untyped parameter two calls fill, after `carry` where it calls it. */
const inFunction = (statement: string, calls: readonly string[], parameters = "v"): string =>
  `${statement.includes("carry(") ? CARRY : ""}function f(${parameters}) {\n  ${statement}\n}\n${calls.map((call) => `f(${call})\n`).join("")}`;

test("#4320: the table's open forms are the accepted ones: a read at a save's, a delete's and a load's key, a read and a call at a wait's amount, a read, a call and an element read at an image", () => {
  assert.deepEqual(CELLS.map(({ id, form }) => `${id} ${form}`).sort(), [
    "deleteStatement:key read",
    "loadExpression:key read",
    "saveStatement:key read",
    "showImageStatement:image call",
    "showImageStatement:image element",
    "showImageStatement:image read",
    "waitStatement:amount call",
    "waitStatement:amount read",
  ]);
});

test("#4320: at each row's open forms, an operand a function's joined answer leaves open is published in the four modes and runs: the key saved or deleted, the wait taken, the image shown", async () => {
  for (const { id, row, form } of CELLS) {
    const source = `${inFunction(row.statement(FORMS[form]("v")), row.values)}exit\n`;
    const plan = routePlan(source);
    const stored: readonly Entry[] = [
      { key: "a", value: 5 },
      { key: "b", value: 6 },
    ];
    const route = await played(plan, 0, stored);
    assert.equal(route.ended, "halted", source);
    const kind = id.split(":")[0]!;
    if (kind === "waitStatement") assert.deepEqual(route.waits, [1000, 2000], source);
    else {
      const after = state(plan, 0, stored);
      const expected: Readonly<Record<string, Partial<typeof after>>> = {
        saveStatement: { storage: JSON.stringify(stored.map(({ key }) => ({ key, value: 1 }))) },
        deleteStatement: { storage: "[]" },
        loadExpression: { storage: JSON.stringify(stored) },
        showImageStatement: { image: "b.jpg" },
      };
      assert.deepEqual({ ...after, ...expected[kind] }, after, source);
    }
  }
});

// --- the check ---

/** Representative values of kinds each row does not take, with the code (ERRORS.md); `stored` where storage holds it too. */
const WRONG: Readonly<
  Record<string, readonly (readonly [value: Host, code: string, stored: boolean])[]>
> = {
  saveStatement: [
    [7, "TSR054", true],
    [2.5, "TSR054", true],
    [true, "TSR054", true],
    [null, "TSR054", false],
  ],
  deleteStatement: [
    [7, "TSR054", true],
    [2.5, "TSR054", true],
    [true, "TSR054", true],
    [null, "TSR054", false],
  ],
  loadExpression: [
    [7, "TSR054", true],
    [2.5, "TSR054", true],
    [true, "TSR054", true],
    [null, "TSR054", false],
  ],
  waitStatement: [
    ["x", "TSR027", true],
    [true, "TSR027", true],
    [null, "TSR027", false],
    [-1, "TSR050", false],
    [{ kind: "range", start: -1, end: 3, inclusive: false }, "TSR050", true],
  ],
  showImageStatement: [
    [7, "TSR050", true],
    [true, "TSR050", true],
  ],
};

test("V30 §13, V30 §22, V30 §25 and V30 §27: at each row, a value of a kind it does not take, from host data and from storage, fails with the instruction's code at its span, storage unchanged, and a fitting value runs", async () => {
  const fitting: Readonly<Record<string, Host>> = {
    saveStatement: "k",
    deleteStatement: "k",
    loadExpression: "k",
    waitStatement: 2,
    showImageStatement: "a.jpg",
  };
  for (const [kind, row] of Object.entries(ROWS).map(
    ([id, row]) => [id.split(":")[0]!, row] as const,
  )) {
    const host = `${row.statement("hostValue")}\nsay "after"\nexit\n`;
    const load = `let key = "src"\nlet v = load(key, default: ${kind === "waitStatement" ? "1" : '"a.jpg"'})\n`;
    const fromStorage = `${load}${row.statement("v")}\nsay "after"\nexit\n`;
    // (an image's fault spans the whole instruction; the others', the operand)
    const span = (source: string, operand: string): string => {
      const statement = row.statement(operand);
      const at = source.indexOf(statement);
      const start = at + row.statement("\u0000").indexOf("\u0000");
      return kind === "showImageStatement"
        ? `${at}:${at + statement.length}`
        : `${start}:${start + operand.length}`;
    };
    const kept: readonly Entry[] = [{ key: "k", value: 1 }];
    for (const [value, code, stored] of WRONG[kind]!) {
      const cases: (readonly [string, Host, readonly Entry[], string])[] = [
        [host, value, kept, "hostValue"],
        ...(stored ? [[fromStorage, 0, [...kept, { key: "src", value }], "v"] as const] : []),
      ];
      for (const [source, hostValue, storage, operand] of cases) {
        const plan = routePlan(source);
        const route = await played(plan, hostValue, storage);
        assert.equal(
          route.fault,
          `${code}@${span(source, operand)}`,
          `${source}\n${JSON.stringify(value)}`,
        );
        assert.deepEqual([route.ended, route.said], ["failed", []], source);
        if (kind === "saveStatement" || kind === "deleteStatement")
          assert.equal(state(plan, hostValue, storage).storage, JSON.stringify(storage), source);
      }
    }
    // (a fitting value runs to `after` with its effect: the key saved or deleted, the wait taken, the image shown)
    const start = kind === "saveStatement" ? [] : kept;
    const good = await played(routePlan(host), fitting[kind]!, start);
    assert.deepEqual([good.ended, good.fault, good.said], ["halted", null, ["after"]], host);
    const effect = new Map<string, unknown>([
      ["saveStatement", { storage: JSON.stringify([{ key: "k", value: 1 }]), image: null }],
      ["deleteStatement", { storage: "[]", image: null }],
      ["loadExpression", { storage: JSON.stringify(kept), image: null }],
      ["waitStatement", [2000]],
      ["showImageStatement", { storage: JSON.stringify(kept), image: "a.jpg" }],
    ]);
    assert.deepEqual(
      kind === "waitStatement" ? good.waits : state(routePlan(host), fitting[kind]!, start),
      effect.get(kind),
      host,
    );
  }
});

// --- errors inside an operand ---

const WRITTEN: readonly (readonly [type: string, values: readonly [string, string]])[] = [
  ["string", ['"a"', '"b"']],
  ["integer", ["1", "2"]],
  ["boolean", ["true", "false"]],
  ["duration", ["1 s", "2 s"]],
  ["list", ["[1]", "[2]"]],
];

test("#4320 with the coordinator's rulings on it: inside an open form's operand, a binding with a written type that an untyped parameter fills and an operator beside a joined answer each get what their cell states: no plan, the operator's error, or a plan", () => {
  // (what each cell's sources get, by `WRITTEN` and then the operator: `e` no plan, with the operator's error alone; `r`
  // no plan otherwise; `-` a plan, whose instruction checks the value as the script runs, which the test of V30 §13 above
  // holds; `?` a value of a wrong kind behind a call's joined answer, which has a plan today: not held)
  const expected = (id: string, form: OpenForm): string =>
    form === "call"
      ? id === "waitStatement:amount"
        ? "?-???e"
        : "-????e"
      : id === "waitStatement:amount"
        ? "r-rrre"
        : "-rrrre";
  for (const { id, row, form } of CELLS) {
    const sources = [
      ...WRITTEN.map(([type, values]) =>
        inFunction(`let m: ${type} = v\n  ${row.statement(FORMS[form]("m"))}`, values),
      ),
      inFunction(
        row.statement(FORMS[form]("(n + flag)")),
        [`${row.values[0]}, true`, `${row.values[1]}, true`],
        "n, flag: boolean",
      ),
    ].map((source) => `${source}exit\n`);
    const wanted = expected(id, form);
    const got = sources.map((source, index) => {
      if (wanted[index] === "?") return "?";
      const route = routed(source);
      if (route.plan === "outside") return "r";
      if (route.plan !== null) return "-";
      const at = source.indexOf("n + flag");
      const errors = errorsOf(route.diagnostics);
      return errors.join() === `TSV043@${at}:${at + "n + flag".length}` ? "e" : "r";
    });
    assert.equal(got.join(""), wanted, `${id} ${form}`);
  }
});

test("#4320: an admitted operand with a known error inside gives that error's code at its span in the four modes; a typed argument of a wrong kind inside it publishes no plan", () => {
  const first = (type: string) =>
    `function first(x, y: ${type}) {\n  let copy = x\n  return copy\n}\n`;
  const at = (statement: string, values: readonly [string, string], before = "") =>
    `${before}function f(n, flag: boolean) {\n  ${statement}\n}\nf(${values[0]}, true)\nf(${values[1]}, true)\nexit\n`;
  const timeout = (option: string) => `first(n, (showButton "Continue", timeout: ${option}))`;
  // (each source with its error's code and operand)
  const sources: (readonly [source: string, code: string, operand: string])[] = [
    [at("showImage [n][flag]", ROWS["showImageStatement:image"]!.values), "TSV043", "flag"],
  ];
  for (const id of ["waitStatement:amount", "showImageStatement:image"]) {
    const { statement, values } = ROWS[id]!;
    sources.push(
      [at(statement('first(n, ["a"][flag])'), values, first("string")), "TSV043", "flag"],
      [at(statement('first(n, ["a"][1.5])'), values, first("string")), "TSV043", "1.5"],
      [at(`let t = -2 s\n  ${statement(timeout("t"))}`, values, first("duration")), "TSV011", "t"],
      [at(statement(timeout("0 s")), values, first("duration")), "TSV011", "0 s"],
    );
  }
  for (const [source, code, operand] of sources) {
    const route = routed(source);
    assert.ok(route.plan !== "outside", `${source}\n${route.text.slice(0, 400)}`);
    const errors = errorsOf(route.diagnostics).map((error) => {
      const [found, start, end] = error.split(/[@:]/u);
      return `${found} «${source.slice(Number(start), Number(end))}»`;
    });
    assert.deepEqual(errors, [`${code} «${operand}»`], source);
  }
  for (const id of ["waitStatement:amount", "showImageStatement:image"]) {
    const { statement, values } = ROWS[id]!;
    const typed = at(
      statement("carry(n, flag)"),
      values,
      "function carry(x, y: integer) {\n  let copy = x\n  return copy\n}\n",
    );
    const route = routed(typed);
    assert.ok(
      errorsOf(route.diagnostics).some((error) => error.startsWith("TSV041")),
      typed,
    );
    assert.ok(route.plan === null || route.plan === "outside", typed);
  }
});
