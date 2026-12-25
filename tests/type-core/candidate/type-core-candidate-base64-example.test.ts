// V30 §13's own example on the candidate route (#5740, decision 124941): `fromBase64`'s default is an integer literal
// where the call is the whole initializer of a `let` written exactly `string | integer`; other defaults keep the route's
// existing answer. Each row's answer is written from V30 and that decision before any engine ran.

import assert from "node:assert/strict";
import test from "node:test";

import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { runGlobals } from "../../helpers/type-core-route.js";

const GLOBALS = ["hostValue"];
const PASS = "function passIt(v) {\n return v\n}\n";

/** A row: its source and, for a plan, what it says with `hostValue` "@@" and "eA=="; else the wrong or refused text. */
type Row = readonly [
  name: string,
  source: string,
  answer: readonly [string, string] | { wrongAt: string } | { refusedAt: string },
];

const ROWS: readonly Row[] = [
  // the claim: V30's example in both orders, grouping round the call and round the default, the text from outside
  ["V30's example", "let r: string | integer = fromBase64(hostValue, default: 0)", ["0", "x"]],
  [
    "the other order, grouped",
    "let r: integer | string = ((fromBase64(hostValue, default: (7))))",
    ["7", "x"],
  ],
  // a default V30 calls wrong there is an error at it, one row a clause (V30 §13: a default of another type than text
  // or `null` only where a written union holds both; V30 §18: no written type reaches through a call), refused where the
  // call is the script's own
  [
    "a fraction",
    "let r: string | integer = fromBase64(hostValue, default: 2.5)",
    { wrongAt: "2.5" },
  ],
  [
    "a union without integer",
    "let r: string? = fromBase64(hostValue, default: 0)",
    { wrongAt: "0" },
  ],
  [
    "a built-in call round it",
    "let r: string | integer = toString(fromBase64(hostValue, default: 0))",
    { wrongAt: "0" },
  ],
  [
    "an identity call round it",
    `${PASS}let r: string | integer = (passIt(fromBase64(hostValue, default: 0)))`,
    { refusedAt: "0" },
  ],
];

for (const [name, body, answer] of ROWS)
  test(`fromBase64's integer default at a let of string | integer: ${name}`, () => {
    const source = `${body}\nsay r\nexit\n`;
    for (const mode of HELD_MODES) {
      const routed = mode.run(() => publishedRoute([{ path: "main.tease", source }], GLOBALS));
      if ("wrongAt" in answer) {
        const at = source.indexOf(answer.wrongAt);
        assert.equal(routed.plan, null, `${name}, ${mode.name}`);
        assert.deepEqual(
          routed.diagnostics.map((d) => [d.code, d.severity, d.span.start.offset]),
          [["TSV041", "error", at]],
          `${name}, ${mode.name}`,
        );
        continue;
      }
      if ("refusedAt" in answer) {
        assert.equal(routed.plan, "outside", `${name}, ${mode.name}`);
        assert.equal(
          routed.outside,
          "an argument that its built-in checks",
          `${name}, ${mode.name}`,
        );
        const at = routed.at!;
        assert.equal(source.slice(at.start, at.end), answer.refusedAt, `${name}, ${mode.name}`);
        continue;
      }
      assert.deepEqual(routed.diagnostics, [], `${name}, ${mode.name}`);
      const plan = routed.plan;
      assert.ok(plan !== null && plan !== "outside", `${name}, ${mode.name}: planned`);
      const said = ["@@", "eA=="].map(
        (hostValue) => runGlobals(plan, { hostValue }).said.map(({ text }) => text)[0],
      );
      assert.deepEqual(said, answer, `${name}, ${mode.name}`);
    }
  });
