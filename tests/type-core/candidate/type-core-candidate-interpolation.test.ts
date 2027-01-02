import assert from "node:assert/strict";
import test from "node:test";

import {
  EMPTY_INTERPOLATED_LIST_MESSAGE,
  INTERPOLATED_LIST_MESSAGE,
} from "../../../src/shown-text-rules.js";
import { CandidateOutsideSlice } from "../../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  candidate,
  inBothOrders,
  inBothOrdersAs,
  insideSlice,
  runWith,
  sited,
} from "../../helpers/type-core/type-core-candidate-setup.js";

/*
 * Reach step 3a, the C11 lift (ADR 0021 rule 2.4, V30 §8, §16, §34): text with `${…}` is inside the slice, each value
 * judged by the operand table's `stringLiteral` row; its kinds against today's checker are the declared positions'
 * samples. Here the one clause they cannot show: an unknown of external origin is admitted with the runtime's check,
 * its warning at the value (#2718's), in both orders.
 */
test("an unknown of external origin at `${…}` is admitted with the runtime's check, warned at the value (reach 3a, ADR 0021 rule 2.4)", () => {
  const source = 'say """from ${hostValue}"""\nexit\n';
  const answer = inBothOrders(() =>
    insideSlice(() => {
      const result = candidate(source);
      return { plan: result.plan !== null, diagnostics: sited(result) };
    }),
  );
  assert.deepEqual(answer, { plan: true, diagnostics: ["warning TSV042@14"] });
});

/*
 * #3144: a list literal at `${…}` judged as today's checker judges it (V30 §16), with today's sentences: empty at the
 * literal, its parentheses unwrapped; else at each element `${…}` cannot show, as written, its parentheses included; an
 * unconstrained host value's elements not as proved bad. Held lists by kind: `type-core-candidate-shown-lists.test.ts`.
 */
test("a list literal at `${…}` is an error where today's checker sees one, at today's site (#3144, V30 §16)", () => {
  const cases: readonly (readonly [string, readonly (readonly [number, string])[]])[] = [
    ['say "${(([]))}"', [[9, EMPTY_INTERPOLATED_LIST_MESSAGE]]],
    [
      'say "${[(({a: 1})), ({a: 2})]}"',
      [
        [8, INTERPOLATED_LIST_MESSAGE],
        [20, INTERPOLATED_LIST_MESSAGE],
      ],
    ],
    ['say "${[[]]}"', [[8, INTERPOLATED_LIST_MESSAGE]]],
    ['let h = hostValue\nsay "${[h]}"', []],
  ];
  for (const [source, errors] of cases) {
    const answer = inBothOrders(() =>
      insideSlice(() =>
        candidate(`${source}\nexit\n`)
          .diagnostics.filter((d) => d.severity === "error")
          .map((d) => [d.span.start.offset, d.message]),
      ),
    );
    assert.deepEqual(
      answer,
      errors.map(([offset, message]) => [offset, message]),
      source,
    );
  }
});

/*
 * V30 §16: a list at `${…}` shows one item only once all of them can be shown. An unknown's list plans with the run's
 * check, which stops at the read before any item is shown; at the seed below, a check of some items only would say
 * `item=allowed` (final review, comment 63178).
 */
test("a host list with an item `${…}` cannot show stops the run at its read, none of it shown (#5107, V30 §16)", () => {
  const source = 'let h = hostValue\nsay "ready"\nsay "item=${h}"\nexit\n';
  const [compiled] = inBothOrdersAs(
    () => candidate(source),
    (result) => ({ plan: result.plan !== null, diagnostics: sited(result) }),
  );
  const host: SerializableRuntimeValue = {
    kind: "list",
    items: ["allowed", { kind: "object", properties: [{ name: "n", value: 9 }] }],
  };
  assert.deepEqual(runWith(compiled.plan!, host, 35107), {
    status: "failed",
    says: ["ready"],
    failure: "TSV042@42:43",
  });
});

// (C11's TSV042 for a list of objects a function returns: every kind its calls give offends, so the error stands over
// all calls, #2768 comment 59200)
test("a list of objects a function's transfer gives at `${…}` is V30's error there (#3144, #2768)", () => {
  const source = 'function echo(x: list[object]) {\n  return x\n}\nsay "${echo([{a: 1}])}"\nexit\n';
  const answer = inBothOrders(() => {
    try {
      return sited(candidate(source));
    } catch (error) {
      if (error instanceof CandidateOutsideSlice) return error.what;
      throw error;
    }
  });
  assert.deepEqual(answer, ["error TSV042@53"]);
});
