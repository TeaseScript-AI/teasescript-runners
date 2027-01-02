// A copy keeps its source's written type: past a later copy back, at an inherited field's own store, through cycles of
// copies, at every field a literal's elements land, and through a join (#1709).

import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { analyseCore, coreResult } from "../../../src/type-inference/core/answers.js";
import { coreRecord } from "../../../src/type-inference/core/result.js";
import { withoutSharing } from "../../../src/type-inference/core/sharing.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { NOT_WHOLE, hostValuesBut, runGlobals, runNamed } from "../../helpers/type-core-route.js";
import { JSON_VALUES, object } from "../../helpers/type-core/type-core-discharge-runtime-setup.js";
import { inMode, MODES } from "../../helpers/type-core-oracles.js";
import {
  inBothOrders,
  GLOBALS,
  prepare,
  decision,
} from "../../helpers/type-core/written/type-core-written-setup.js";

test("a copy keeps its source's written type past a later copy back, and agrees with its source on a cycle of copies", () => {
  const levelsOf = (source: string, places: readonly string[], path = ["element"]) => {
    const { request, ids } = prepare(source);
    const run = () => {
      const answers = analyseCore(request);
      return {
        outcome: answers.outcome,
        exhausted: answers.budget.exhausted,
        levels: places.map((place) => decision(answers, ids.get(place)!, path).levels),
      };
    };
    const shared = inBothOrders(run);
    assert.deepEqual(
      inBothOrders(() => withoutSharing(run)),
      shared,
    );
    return shared;
  };
  // a copy back into the source after its own written copy closes no cycle its decision waits on
  const back = levelsOf(
    "let typed: list[null] = [null]\nlet a = null\nlet b = a\na = typed\na = b\nlet out = b\nout = [hostValue]\nexit\n",
    ["b", "out"],
  );
  // (`a`'s own `null` start before its written copy makes it optional, and its copies with it)
  assert.deepEqual(back.levels, [
    [["list", "null"], ["null"]],
    [["list", "null"], ["null"]],
  ]);
  const swap = levelsOf(
    "let typed: list[integer?] = [1]\nlet a = typed\nlet b = [2]\nlet tmp = a\na = b\nb = tmp\ntmp = [null]\nexit\n",
    ["tmp"],
  );
  assert.deepEqual(swap, {
    outcome: "valid",
    exhausted: null,
    levels: [[["list"], ["integer", "null"]]],
  });
  // a cycle of copies before the source's written copy: the copy admits what its source does
  const cycle = levelsOf(
    "let typed: list[null] = [null]\nlet a = null\nlet b = a\na = b\na = typed\nlet out = b\nout = [hostValue]\nexit\n",
    ["b", "out"],
  );
  assert.deepEqual(cycle.levels[1]![1], cycle.levels[0]![1]);
  // a place copied into itself at another path is no cycle: `a.q.p` copies `a.p`, in either order
  const inside = levelsOf(
    "let typed: null = null\nlet a = {p: typed, q: null}\na.q = a\nlet out = a.q.p\nout = hostValue\nexit\n",
    ["out"],
    [],
  );
  assert.deepEqual(inside, {
    outcome: "warning-runtime-check",
    exhausted: null,
    levels: [[["null"]]],
  });
  // a cycle of whole copies brings every member the written type's paths
  const round = levelsOf(
    "let typed: list[null] = [null]\nlet a0 = typed\nlet a1 = a0\nlet a2 = a1\na0 = a2\nlet out = a2\nout = hostValue\nexit\n",
    ["a1", "a2", "out"],
  );
  assert.deepEqual(round.levels, [
    [["list"], ["null"]],
    [["list"], ["null"]],
    [["list"], ["null"]],
  ]);
  // a place nesting itself without end stops at the deepest path a written type reaches, within the allowance
  const nesting = levelsOf(
    "let typed: list[integer] = [1]\nlet a = null\na = a[0]\na = [[typed]]\nlet out = a\nexit\n",
    ["out"],
    [],
  );
  assert.equal(nesting.exhausted, null);
});

/**
 * `value`, stored last in `source`, meets what `holds` says of the field it lands in: an error, or a warning and a
 * check, which lets the first of the host values through and stops the others at the place it names, `stops`.
 */
function checkCopy(
  source: string,
  holds: string,
  value: string,
  stops: string | null,
  [fitting, ...others]: readonly SerializableRuntimeValue[] = [5, ...NOT_WHOLE],
) {
  const start = source.lastIndexOf(
    value,
    source.indexOf("\nsay") < 0 ? source.length : source.indexOf("\nsay"),
  );
  assert.ok(start >= 0, source);
  const end = start + value.length;
  for (const mode of MODES) {
    const { plan, diagnostics } = inMode(mode, () => compileSource(source, { globals: GLOBALS }));
    assert.deepEqual(
      diagnostics.map((d) => [
        d.severity,
        d.code,
        d.span.start.offset,
        d.span.end.offset,
        d.message.split(" since ")[0],
      ]),
      [[stops === null ? "error" : "warning", "TSV041", start, end, holds]],
      source,
    );
    if (stops === null) {
      assert.equal(plan, null);
      continue;
    }
    assert.ok(plan, source);
    assert.deepEqual(
      runGlobals(plan, { hostValue: fitting! }),
      {
        status: "halted",
        failure: null,
        said: [{ text: "stored", at: source.indexOf('say "stored"') }],
      },
      source,
    );
    for (const hostValue of others)
      assert.deepEqual(
        runNamed(plan, { hostValue }),
        { run: { status: "failed", failure: `TSR058@${start}:${end}`, said: [] }, place: stops },
        source,
      );
  }
}

const HOLDS = "holds a whole number (integer)";

test("a copy's inherited written field checks the value at the copy's own store (#1049)", () => {
  for (const copies of [
    "let a = root",
    "let first = root\nlet a = first",
    "let other = root\nlet a = root",
  ]) {
    const prefix = `let typed: integer = 1\nlet root = {f: typed, g: typed}\n${copies}\n`;
    const wrong = `${prefix}a.f = "x"\nexit\n`;
    const host = `${prefix}a.f = hostValue\nsay "stored"\nexit\n`;
    checkCopy(wrong, `'a.f' ${HOLDS}`, '"x"', null);
    checkCopy(host, `'a.f' ${HOLDS}`, "hostValue", "'a.f'");
    // (a `null` default leaves the parse's result open to the receiving field's check, which takes that `null`)
    const call = "fromJson(hostValue, default: null, files: false)";
    checkCopy(host.replace("hostValue", call), `'a.f' ${HOLDS} or null`, call, "'a.f'", [
      "5",
      ...Object.entries(JSON_VALUES).flatMap(([kind, json]) =>
        kind === "integer" || kind === "null" ? [] : [json],
      ),
    ]);
  }
});

test("copies of different sources, self copies and cycles check a field where the copy lands (#1059)", () => {
  const typed = "let typed:integer=1\n";
  const self = `${typed}let a={f:typed}\na=a\na=a\nexit\n`;
  const host = `${typed}let root={f:typed}\nlet other={f:hostValue,g:typed}\nlet a=root\na=other\nsay "stored"\nexit\n`;
  const text = `${typed}let root={f:typed}\nlet other={f:"s",g:typed}\nlet a=root\na=other\nexit\n`;
  const cycle = `${typed}let root={f:typed}\nlet bad={f:"s"}\nlet a=root\nlet b={p:a}\na=b.p\na=bad\nexit\n`;
  // The host field reaches the copy through the cycle.
  const round = `${typed}let root={f:typed,g:typed}\nlet other={f:hostValue,g:typed}\nlet a=other\na=a\nlet c=root\nc=a\nsay "stored"\nexit\n`;
  for (const mode of MODES) {
    const { plan, diagnostics } = inMode(mode, () => compileSource(self, { globals: GLOBALS }));
    assert.deepEqual(diagnostics, []);
    assert.ok(plan);
    assert.deepEqual(runGlobals(plan, { hostValue: 5 }), {
      status: "halted",
      failure: null,
      said: [],
    });
  }
  // (the check is the whole copy's, so a run names the copy and the field below it)
  checkCopy(host, `'a.f' ${HOLDS}`, "other", "'a'");
  checkCopy(text, `'a.f' ${HOLDS}`, "other", null);
  checkCopy(cycle, `'a.f' ${HOLDS}`, "bad", null);
  checkCopy(round, `'c.f' ${HOLDS}`, "a", "'c'");
  // (a copy takes a whole host value only where it is an object whose field fits)
  const whole = `${typed}let root={f:typed}\nlet a=root\na=hostValue\nsay "stored"\nexit\n`;
  const start = whole.indexOf("hostValue");
  const failure = `TSR058@${start}:${start + "hostValue".length}`;
  for (const mode of MODES) {
    const { plan } = inMode(mode, () => compileSource(whole, { globals: GLOBALS }));
    assert.ok(plan);
    assert.equal(runGlobals(plan, { hostValue: object({ f: 5 }) }).status, "halted");
    for (const hostValue of [...hostValuesBut("object"), ...NOT_WHOLE.map((f) => object({ f }))])
      assert.deepEqual(
        runNamed(plan, { hostValue }),
        { run: { status: "failed", failure, said: [] }, place: "'a'" },
        JSON.stringify(hostValue),
      );
  }
});

test("a literal's elements are compared at every field copies land, decided or not, after a rejection too", () => {
  // (each source's complete record, one in both orders and with the sharing on and off: `main`'s)
  const record = (source: string): ReturnType<typeof coreRecord> => {
    const run = (): ReturnType<typeof coreRecord> =>
      coreRecord(coreResult(analyseCore(coreRequest([{ path: "main.tease", source }], GLOBALS)!)), [
        "main.tease",
      ]);
    const shared = inBothOrders(run);
    assert.deepEqual(
      inBothOrders(() => withoutSharing(run)),
      shared,
    );
    return shared;
  };
  // (the error at an element's last occurrence of its text)
  const errors = (source: string, ...texts: string[]) => ({
    outcome: texts.length === 0 ? "valid" : "compile-error",
    diagnostics: texts.map((text) => {
      const offset = source.lastIndexOf(text);
      return {
        class: "compile-error",
        kind: "written-target",
        site: { file: "main.tease", offset, end: offset + text.length },
      };
    }),
    runtimeChecks: [],
  });
  const typed = 'let t:string="ok"\nlet root={spare:t}\n';
  const cases: readonly (readonly [string, string, ...string[]])[] = [
    // a field the copy lands, met by a plain element after it and before it
    ["landed first", `${typed}let other={spare:1}\nlet a=[root,other]\n`, "other"],
    ["plain first", `${typed}let other={spare:1}\nlet a=[other,root]\n`, "root"],
    // under rejection: a third element, and the root's own store rejected
    [
      "a third element",
      `${typed}let other={spare:1}\nlet more={spare:2}\nlet a=[other,root,more]\n`,
      "root",
    ],
    [
      "a rejected store",
      `${typed}root.spare=5\nlet other={spare:1}\nlet a=[root,other]\n`,
      "5",
      "other",
    ],
    // under a guard: the literal, and a store at the root's field
    [
      "a guarded literal",
      `${typed}let other={spare:1}\nlet a=[root]\nif hostValue == 1 { a=[root,other] }\n`,
      "other",
    ],
    [
      "a guarded store",
      `${typed}if hostValue == 1 { root.spare = "x" }\nlet other={spare:1}\nlet a=[other,root]\n`,
      "root",
    ],
    // through a copy, with and without its own store
    ["a copy", `${typed}let b=root\nlet other={spare:1}\nlet a=[other,b]\n`, "b"],
    [
      "a copy's store",
      'let t:string="ok"\nlet root={spare:t,extra:1}\nlet b=root\nb.extra=2\nlet other={spare:1}\nlet a=[b,other]\n',
      "other",
    ],
    // a union the plain element's kind fits: the list's elements fit the union, in either order (#2289)
    [
      "a union",
      'let t:integer|string="ok"\nlet root={spare:t}\nlet other={spare:1}\nlet a=[other,root]\n',
    ],
    // two plain elements where another store's copy lands
    [
      "two plain elements",
      `${typed}let o1={spare:1}\nlet o2={spare:"x"}\nlet a=[root]\na=[o2,o1]\n`,
      "o1",
    ],
  ];
  for (const [name, body, ...texts] of cases) {
    const source = `${body}exit\n`;
    assert.deepEqual(record(source), errors(source, ...texts), name);
  }
});

/**
 * #1709 (ADR 0021 1.3, `joinedDomain`): a list join's written operand keeps its written element type, so a written
 * `list[integer?]` joined with a list of text mixes `integer | null` and `string` (TSV044), whichever operand comes
 * first, in the four modes: `null` among a type's kinds decides by those kinds, only a type of `null` alone decides
 * nothing. The controls join it with what its type holds, and give nothing.
 */
test("a join of a written nullable list with a list of another type errs, in either order (#1709)", () => {
  for (const [join, length] of [
    ['a + ["x"]', null],
    ['["x"] + a', null],
    ["a + [2]", "2"],
    ["[2, null] + a", "3"],
    ["a + [null]", "2"],
  ] as const)
    for (const mode of MODES) {
      const source = `let a: list[integer?] = [1]\nlet b = ${join}\nsay b.length\nexit\n`;
      const { diagnostics, plan } = inMode(mode, () => compileSource(source));
      if (length === null) {
        const at = source.indexOf(join);
        assert.equal(plan, null);
        assert.deepEqual(
          diagnostics.map((d) => [d.severity, d.code, d.span.start.offset, d.span.end.offset]),
          [["error", "TSV044", at, at + join.length]],
          source,
        );
      } else {
        assert.deepEqual(diagnostics, [], source);
        assert.ok(plan);
        assert.deepEqual(
          runGlobals(plan, {}),
          { status: "halted", failure: null, said: [{ text: length, at: source.indexOf("say") }] },
          source,
        );
      }
    }
});
