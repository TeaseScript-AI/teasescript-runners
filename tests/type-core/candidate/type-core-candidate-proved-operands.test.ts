// An operand of a kind no row of its operator takes on its side, beside a joined answer, on the candidate route
// (#4455): today's compile error over the whole operation and no plan, in the four modes, where the operand's form
// proves its kinds; the route's answer as before where it proves nothing.

import assert from "node:assert/strict";
import test from "node:test";

import { ANGLE_ARITHMETIC_ROUTE } from "../../../src/angle.js";
import { compileProjectWithBackend, type CompilationResult } from "../../../src/compiler.js";
import type { TypeAnalysisRequest } from "../../../src/type-inference/backend.js";
import { CORE_BACKEND, coreGates } from "../../../src/type-inference/core/backend.js";
import { inMode, MODES } from "../../helpers/type-core-oracles.js";
import {
  candidate,
  insideSlice,
  runWith,
} from "../../helpers/type-core/type-core-candidate-setup.js";

/** A value of each kind the cases write: a literal, or a written parameter with an argument. */
const VALUES: Readonly<
  Record<string, { readonly literal?: string; readonly type?: string; readonly argument: string }>
> = {
  boolean: { literal: "true", argument: "false" },
  angle: { type: "angle", argument: "30 deg" },
  time: { type: "time", argument: 'toTime("12:00")' },
  datetime: { type: "datetime", argument: 'toDateTime("2026-01-01T12:00")' },
};

/** A function of a joined answer `n`, called twice, whose body binds `body`; `kind`'s value as `bad` where written. */
function joined(body: string, kind: string, calls = ["4", "5"]): string {
  const value = VALUES[kind]!;
  const parameter = value.literal === undefined ? `, bad: ${value.type}` : "";
  const argument = value.literal === undefined ? `, ${value.argument}` : "";
  return (
    `function f(n${parameter}) {\n    let result = ${body}\n}\n` +
    calls.map((call) => `f(${call}${argument})\n`).join("") +
    "exit\n"
  );
}

/** The compile's diagnostics as severity, code and span, and whether it planned, in each of the four modes. */
function answers(source: string): string[] {
  return MODES.map((mode) =>
    inMode(mode, () => {
      const result = insideSlice(() => candidate(source));
      return result === null ? "refused" : answerOf(result);
    }),
  );
}

function answerOf(result: CompilationResult): string {
  const diagnostics = result.diagnostics.map(
    (d) => `${d.severity} ${d.code}@${d.span.start.offset}:${d.span.end.offset}`,
  );
  return `${result.plan === null ? "no plan" : "plan"} ${diagnostics.join(" ")}`.trim();
}

/** Today's error over `text`, the last occurrence in `source`, and no plan, in each of the four modes. */
function provedAt(source: string, text: string, code = "TSV043"): string[] {
  const start = source.lastIndexOf(text);
  return MODES.map(() => `no plan error ${code}@${start}:${start + text.length}`);
}

test("an operand of a kind no row takes on its side, beside a joined answer, is today's error over the operation, with no plan (V30 §13, #4455)", () => {
  // (either side; a kind the other side takes, `-`'s datetime; a comparison)
  for (const [body, kind] of [
    ["true + n", "boolean"],
    ["n + true", "boolean"],
    ["n - bad", "datetime"],
    ["n < true", "boolean"],
  ] as const) {
    const source = joined(body, kind);
    assert.deepEqual(answers(source), provedAt(source, body), body);
  }
});

test("each form whose kinds the code proves gives the error", () => {
  // (a form: the lines before the operation, the operand, the parameters and the calls' arguments after n)
  const forms: Readonly<Record<string, readonly [string, string, string, readonly string[]]>> = {
    literal: ["", "true", "", ["", ""]],
    written: ["", "bad", ", bad: boolean", [", true", ", false"]],
    decided: ["    let bad = false\n", "bad", "", ["", ""]],
    property: ["    let obj = {bad: true}\n", "obj.bad", "", ["", ""]],
    element: ["    let flags = [true]\n", "flags[0]", "", ["", ""]],
    get: ["    let flags = [true]\n", "flags.get(0, default: false)", "", ["", ""]],
    "written list's get, element first": [
      "",
      "xs.get(0, default: false)",
      ", xs: boolean[]",
      [", [true]", ", []"],
    ],
    "written list's get, default first": [
      "",
      "xs.get(0, default: false)",
      ", xs: boolean[]",
      [", []", ", [true]"],
    ],
    "written nullable": ["", "bad", ", bad: boolean?", [", true", ", null"]],
    "positive test of outside data": ["    if hostValue is boolean {\n", "hostValue", "", ["", ""]],
  };
  for (const [name, [before, read, parameters, calls]] of Object.entries(forms)) {
    const body = `n + ${read}`;
    const close = before.includes("{\n") ? "    }\n" : "";
    const source =
      `function f(n${parameters}) {\n${before}    let result = ${body}\n${close}}\n` +
      calls.map((call, index) => `f(${4 + index}${call})\n`).join("") +
      "exit\n";
    assert.deepEqual(answers(source), provedAt(source, body), name);
  }
});

test("a collection literal, a text with a part or a signed quantity proves its kind beside outside data (V30 §4, §13, ADR 0021 rule 1.8)", () => {
  for (const body of ["hostValue - [1]", 'hostValue - "a${1}"', "hostValue % -(5 s)"]) {
    const source = `let result = ${body}\nexit\n`;
    assert.deepEqual(answers(source), provedAt(source, body), body);
  }
});

test("a compound assignment's error is today's TSV041 at its value", () => {
  for (const [lines, value] of [
    ["    let value = n\n    value += true\n", "true"],
    ['    let value = n\n    value -= "a"\n', '"a"'],
    ["    let value = true\n    value += n\n", "n"],
  ] as const) {
    const source = `function f(n) {\n${lines}}\nf(4)\nf(5)\nexit\n`;
    assert.deepEqual(answers(source), provedAt(source, value, "TSV041"), lines);
  }
});

test("the error keeps today's fix: a time's route through a date, an angle's arithmetic", () => {
  for (const [body, kind, fix] of [
    ["bad + n", "time", "Combine it with a date first"],
    ["n - bad", "time", "Combine it with a date first"],
    ["n % bad", "angle", ANGLE_ARITHMETIC_ROUTE],
    ["bad % n", "angle", ANGLE_ARITHMETIC_ROUTE],
  ] as const)
    for (const mode of MODES)
      inMode(mode, () => {
        const { diagnostics } = candidate(joined(body, kind));
        assert.equal(diagnostics.length, 1, body);
        assert.ok(diagnostics[0]!.message.includes(fix), `${body}: ${diagnostics[0]!.message}`);
      });
});

test("the error needs no plan, so no gate that certifies one stands before it, and a refused source lists no gate for it", () => {
  // (beside a check at a function's place without a written type, or a diagnostic a transfer's mark reaches)
  for (const [source, text] of [
    ["function f(n) {\n    return n + true\n}\nlet a = f(4)\nlet b = f(5)\nexit\n", "n + true"],
    [
      "function f(n, flag: boolean) {\n    say n + flag\n}\nf(1, true)\nf(2, true)\nexit\n",
      "n + flag",
    ],
    // (beside a store of outside data the analysis cannot show fits its place, which a later gate refuses)
    [
      "function f(n, flag: boolean) {\n    let result = n + flag\n}\nf(4, true)\nf(5, false)\nlet y: integer = hostValue\nexit\n",
      "n + flag",
    ],
  ] as const)
    assert.deepEqual(answers(source), provedAt(source, text), text);
  // (an earlier refusal of the answers' stage stays the route's, and the error is no gate of the stages after it)
  let request: TypeAnalysisRequest | undefined;
  const files = [
    {
      path: "main.tease",
      source:
        'function f(n) {\n    let x = n + false\n    let q = askBooleans(n + false, texts: ["A"], prefill: [true])\n}\nf(4)\nf(5)\nexit\n',
    },
  ];
  assert.equal(
    insideSlice(() =>
      compileProjectWithBackend(
        files,
        { globals: [] },
        {
          name: "core",
          analyze: (received) => {
            request = received;
            return CORE_BACKEND.analyze(received);
          },
        },
      ),
    ),
    null,
  );
  assert.ok(request !== undefined);
  assert.deepEqual(
    coreGates(request).gates.map(({ refusal, stage }) => `${stage}: ${refusal.what}`),
    ["answers: an operand its instruction does not take"],
  );
});

test("where the operand proves nothing, the route answers as before: valid operations plan and play", () => {
  for (const [body, calls] of [
    ["n + 1", ["4", "5"]],
    ['"a" + n', ['"b"', '"c"']],
  ] as const) {
    const source = `function f(n) {\n    let result = ${body}\n}\n${calls.map((call) => `f(${call})\n`).join("")}exit\n`;
    const { plan } = candidate(source);
    assert.ok(plan !== null, body);
    assert.equal(runWith(plan, null).status, "halted", body);
  }
});

test("where the operand proves nothing, there is no error over the operation", () => {
  const whole = (source: string, text: string): boolean => {
    const start = source.lastIndexOf(text);
    return answers(source).some((answer) =>
      answer.includes(`error TSV043@${start}:${start + text.length}`),
    );
  };
  for (const [name, source, text] of [
    // (a kind some row takes beside the refused one; a kind only a row by value takes there; the kind a call passes,
    // with each call's alike, beside an unknown; an unknown; a fitting written type no call reaches, whose read has no
    // item; elements read under a guard)
    [
      "nullable",
      "function f(n, bad: integer?) {\n    let result = n + bad\n}\nf(4, 2)\nf(5, 3)\nexit\n",
      "n + bad",
    ],
    [
      "fitting default",
      "function f(n) {\n    let flags = [true]\n    let result = n + flags.get(0, default: 1)\n}\nf(4)\nf(5)\nexit\n",
      "n + flags.get(0, default: 1)",
    ],
    [
      "by value",
      "function f(n) {\n    let result = 1 calendar day * n\n}\nf(2)\nf(3)\nexit\n",
      "1 calendar day * n",
    ],
    // (in the next three V30 gives an error per call, ADR 0021 rule 1.5; the route gives none, held under #4367)
    [
      "call-dependent",
      "function f(n, b) {\n    let result = n + b\n}\nf(4, true)\nf(5, false)\nexit\n",
      "n + b",
    ],
    [
      "each call's alike",
      'function f(n, b) {\n    let result = n + b\n}\nf(4, true)\nf("x", true)\nexit\n',
      "n + b",
    ],
    [
      "a call's beside an unknown",
      "function f(b) {\n    let result = hostValue + b\n}\nf(true)\nexit\n",
      "hostValue + b",
    ],
    [
      "unknown",
      "function f(n) {\n    let result = n + hostValue\n}\nf(4)\nf(5)\nexit\n",
      "n + hostValue",
    ],
    ["uncalled written", "function f(n, x: integer) {\n    let result = n + x\n}\nexit\n", "n + x"],
    // (a property or element that holds null: today's null check at the read)
    [
      "property holding null",
      "function f(n) {\n    let o = {d: null}\n    let r = n / o.d\n}\nf(4)\nf(5)\nexit\n",
      "n / o.d",
    ],
    [
      "element holding null",
      "function f(n) {\n    let xs = [null]\n    let r = n + xs[0]\n}\nf(4)\nf(5)\nexit\n",
      "n + xs[0]",
    ],
    [
      "guarded elements",
      "function f(n, xs: boolean[]) {\n    if xs is set {\n        let x = n + xs.get(0, default: true)\n    }\n}\nf(4, [true])\nf(5, [])\nexit\n",
      "n + xs.get(0, default: true)",
    ],
  ] as const)
    assert.equal(whole(source, text), false, name);
  // (beside a definite operand: a warning with today's fixes, which name that operand)
  const { diagnostics } = candidate(
    "function f(d: datetime, z: datetime?) {\n    let x = d - z\n}\n" +
      'f(toDateTime("2026-01-01T12:00"), toDateTime("2026-01-02T12:00"))\nf(toDateTime("2026-01-01T12:00"), null)\nexit\n',
  );
  assert.ok(
    diagnostics.some((d) => d.message.includes("toAbsoluteDateTime")),
    diagnostics.map((d) => d.message).join(" | "),
  );
});
