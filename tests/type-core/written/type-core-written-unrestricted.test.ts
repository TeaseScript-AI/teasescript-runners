// Unrestricted written types: a written collection's and an object's contents owe nothing, a copy of a written object
// is typed below it as its value (#1215, #4262), and a value read from an unrestricted written list owes each
// consumer's check (#1501).

import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import { compileSourceWithBackend } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { propertyStep } from "../../../src/type-inference/core/program.js";
import { withoutSharing } from "../../../src/type-inference/core/sharing.js";
import { plannedContent, plannedStores, runGlobals } from "../../helpers/type-core-route.js";
import { inMode, MODES } from "../../helpers/type-core-oracles.js";
import { sampled } from "../../helpers/sweep.js";
import {
  OBJECT_PROPERTY_MATRIX,
  UNRESTRICTED_COLLECTION_MATRIX,
  type UnrestrictedCase,
} from "../../helpers/type-core/written/type-core-written-unrestricted.js";
import {
  inBothOrders,
  sorted,
  checksOf,
  GLOBALS,
  prepare,
  decision,
} from "../../helpers/type-core/written/type-core-written-setup.js";

/**
 * The sources of `cases` whose answer differs from the case's (`owes`: nothing, a compile error, or a warning and the
 * last store's check) or whose place's levels differ, and how many the route planned and ran (each saying DONE). Each
 * mode compiles in both orders, its whole plans compared; a plan equal to the sharing's own runs nothing again. A case
 * not `executable` is not compiled: its plan is not observed.
 */
function owing(cases: readonly UnrestrictedCase[]): { wrong: string[]; full: number } {
  const wrong: string[] = [];
  let full = 0;
  for (const c of cases) {
    const { request, ids } = prepare(c.source);
    let ran: { readonly plan: InstructionPlan; readonly says: string[] } | undefined;
    for (const shared of [true, false]) {
      const run = () => {
        const answers = analyseCore(request);
        const levels = decision(answers, ids.get(c.place)!, c.path).levels;
        const result = {
          outcome: answers.outcome,
          diagnostics: answers.diagnostics.length,
          checks: answers.checks.length,
        };
        const plan: InstructionPlan | null | "outside" = c.executable
          ? compileSourceWithBackend(c.source, { globals: GLOBALS }, CORE_BACKEND).plan
          : "outside";
        return { levels, ...result, plan };
      };
      const { plan, ...result } = inBothOrders(() => (shared ? run() : withoutSharing(run)));
      if (plan !== "outside" && plan !== null && !isDeepStrictEqual(plan, ran?.plan))
        ran = { plan, says: runGlobals(plan, { hostValue: 1 }).said.map(({ text }) => text) };
      const observed = {
        ...result,
        plan:
          plan === "outside"
            ? "outside"
            : plan === null
              ? "no plan"
              : { checks: checksOf(plan), says: ran!.says },
      };
      if (shared && observed.plan !== "outside") full += 1;
      // (the source's last store, before its `say` and `exit`)
      const store = c.source.split("\n").at(-4)!;
      const at = c.source.lastIndexOf(store);
      const planned = (checks: string[]) =>
        c.executable ? { checks, says: ["DONE"] } : ("outside" as const);
      const expected = {
        levels: c.levels.map(sorted),
        ...(c.owes === "nothing"
          ? { outcome: "valid", diagnostics: 0, checks: 0, plan: planned([]) }
          : c.owes === "an error"
            ? {
                outcome: "compile-error",
                diagnostics: 1,
                checks: 0,
                plan: c.executable ? "no plan" : "outside",
              }
            : {
                outcome: "warning-runtime-check",
                diagnostics: 1,
                // (the stored value's check and the boundary's at the host read)
                checks: 2,
                plan: planned([`${at}:${at + store.length} integer`]),
              }),
      };
      if (JSON.stringify(observed) !== JSON.stringify(expected))
        wrong.push(`${c.name}${shared ? "" : " (no sharing)"}: ${JSON.stringify(observed)}`);
    }
  }
  return { wrong, full };
}

/** `cases` with their contents and arrivals each a sweep's sample (`sampled`), whole under `TEASESCRIPT_SWEEP=full`. */
function swept(cases: readonly UnrestrictedCase[]): UnrestrictedCase[] {
  const contents = new Set(sampled([...new Set(cases.map(({ content }) => content))]));
  const arrivals = new Set(sampled([...new Set(cases.map(({ arrival }) => arrival))]));
  return cases.filter(({ content, arrival }) => contents.has(content) && arrivals.has(arrival));
}

test("an unrestricted written collection takes any known contents, owing nothing for its elements", (t) => {
  const cases = swept(UNRESTRICTED_COLLECTION_MATRIX);
  const { wrong, full } = owing(cases);
  t.diagnostic(
    `${cases.length} sources (${full} planned and run), both orders, sharing on and off`,
  );
  assert.deepEqual(wrong, []);
});

test("an object's properties take any contents in every form; a copy's and a projection's are typed as their value", (t) => {
  const cases = swept(OBJECT_PROPERTY_MATRIX);
  const { wrong, full } = owing(cases);
  t.diagnostic(
    `${cases.length} sources (${full} planned and run), both orders, sharing on and off`,
  );
  assert.deepEqual(wrong, []);
});

const object = (
  ...fields: (readonly [string, SerializableRuntimeValue])[]
): SerializableRuntimeValue => ({
  kind: "object",
  properties: fields.map(([name, value]) => ({ name, value })),
});
const rows: readonly {
  readonly lines: string;
  /** `place.step…` (`[]` an element), its admission as `written`, `copied` or `decided`, and its kinds. */
  readonly levels: readonly (readonly [string, string])[];
  /**
   * Each line storing host data: its target, the kinds its C9 boundary at the host read is against and its whole
   * checked type, `null` where it owes none.
   */
  readonly stores: readonly (readonly [string, string, string | null, string | null])[];
  /** Host values, and the line whose value stops the run (`null`: it says DONE). */
  readonly runs?: readonly (readonly [Record<string, SerializableRuntimeValue>, string | null])[];
}[] = [
  {
    lines: "let typed: object = {n: 1}\nlet out = typed\nout = hostValue",
    levels: [
      ["out", "copied object"],
      ["out.n", "decided integer"],
      ["typed", "written object"],
      ["typed.n", "decided unknown"],
    ],
    stores: [["out = hostValue", "out", "object", "{}"]],
  },
  {
    lines: "let typed: object? = {n: 1}\nlet out = typed\nout = hostValue",
    levels: [
      ["out", "copied null,object"],
      ["out.n", "decided integer"],
    ],
    stores: [["out = hostValue", "out", "null,object", "null|{}"]],
  },
  {
    lines: "let typed: list[object] = [{n: 1}]\nlet out = typed\nout = hostValue",
    levels: [
      ["out", "copied list"],
      ["out.[]", "copied object"],
      ["out.[].n", "decided integer"],
    ],
    stores: [["out = hostValue", "out", "list", "list<{}>"]],
  },
  {
    // (a field named as an internal step: a quoted key step)
    lines:
      "let typed: object = {element: 1}\nlet a = typed\nlet b = a\nlet out = b\nout = hostValue",
    levels: [
      ["out", "copied object"],
      ["out.element", "decided integer"],
    ],
    stores: [["out = hostValue", "out", "object", "{}"]],
  },
  {
    lines: "let typed: object = {n: 1}\nlet rec = {o: typed}\nlet out = rec.o\nout = hostValue",
    levels: [
      ["out", "copied object"],
      ["out.n", "decided integer"],
    ],
    stores: [["out = hostValue", "out", "object", "{}"]],
  },
  {
    lines: "let typed: object = {n: 1}\nlet rec = {o: typed}\nrec = hostValue",
    levels: [
      ["rec", "decided object"],
      ["rec.o", "copied object"],
      ["rec.o.n", "decided integer"],
    ],
    stores: [["rec = hostValue", "rec", "object", "{o: {}}"]],
  },
  {
    lines:
      "let typed: object = {n: 1}\nlet count: integer = 2\nlet rec = {c: count, o: typed}\nrec = hostValue",
    levels: [
      ["rec.c", "copied integer"],
      ["rec.o", "copied object"],
      ["rec.o.n", "decided integer"],
    ],
    stores: [["rec = hostValue", "rec", "object", "{c: integer, o: {}}"]],
  },
  {
    lines: "let rec = {n: 1}\nlet out = rec\nout = hostValue",
    levels: [
      ["out", "decided object"],
      ["out.n", "decided integer"],
    ],
    stores: [["out = hostValue", "out", "object", "{n: integer}"]],
  },
  {
    // a field a store decides before the written copy reaches its record, its copied value deciding the same, nested
    // too
    lines:
      "let typed: object = {n: 1}\nlet out = hostInit\nout.n = 2\nout = typed\nout.n = hostValue",
    levels: [
      ["out", "copied object"],
      ["out.n", "decided integer"],
    ],
    stores: [
      ["let out = hostInit", "out", "object", "{}"],
      ["out.n = hostValue", "out.n", "integer", "integer"],
    ],
    runs: [
      [{ hostInit: object(["n", 1]), hostValue: 3 }, null],
      [{ hostInit: object(["n", 1]), hostValue: "text" }, "out.n = hostValue"],
      [{ hostInit: 5, hostValue: "text" }, "let out = hostInit"],
    ],
  },
  {
    lines:
      "let typed: object = {n: {m: 1}}\nlet out = hostInit\nout.n.m = 2\nout = typed\nout.n.m = hostValue",
    levels: [
      // (a part holding an object stays open at its own level: #4704)
      ["out.n", "copied unknown"],
      ["out.n.m", "decided integer"],
    ],
    stores: [
      ["let out = hostInit", "out", "object", "{}"],
      ["out.n.m = hostValue", "out.n.m", "integer", "integer"],
    ],
    runs: [
      [{ hostInit: object(["n", object(["m", 1])]), hostValue: "text" }, "out.n.m = hostValue"],
    ],
  },
  {
    // (its control: a copied record whose own literal decides it keeps the field a store decided first)
    lines:
      "let typed: object = {n: 1}\nlet count: integer = 2\nlet rec = {c: count, o: typed}\nlet out = hostInit\nout.c = 3\nout = rec\nout.c = hostValue",
    levels: [
      ["out", "decided object"],
      ["out.c", "decided integer"],
      ["out.o", "copied object"],
      ["out.o.n", "decided integer"],
    ],
    stores: [
      ["let out = hostInit", "out", "object", "{c: integer, o: {}}"],
      ["out.c = hostValue", "out.c", "integer", "integer"],
    ],
    runs: [
      [{ hostInit: object(["c", 1], ["o", object()]), hostValue: 4 }, null],
      [{ hostInit: object(["c", 1], ["o", object()]), hostValue: "text" }, "out.c = hostValue"],
    ],
  },
];

/**
 * #1215 (V30 §13: `object` is any object), as V30 §12 re-answers it (#4262): a copy of a written `object` whose start
 * has fields is typed below it as its value, the written object staying unrestricted; a scalar-typed field beside it
 * and an inferred record's field keep their restriction, and a field a store decides before the copy owes its check.
 */
test("a copy of a written object is typed below it as its value in the analysis and the plan, the written object unrestricted (#1215)", () => {
  for (const { lines, levels, stores, runs = [] } of rows) {
    const source = `${lines}\nsay "DONE"\nexit\n`;
    const { request, ids } = prepare(source);
    // a line's span, and its stored value's (after its ` = `)
    const spans = (line: string): readonly [string, string] => {
      const start = source.indexOf(`${line}\n`);
      const value = start + line.indexOf(" = ") + 3;
      return [`${start}:${start + line.length}`, `${value}:${start + line.length}`];
    };
    const expected = {
      levels: levels.map(([path, admitted]) => `${path} ${admitted}`),
      boundaries: stores
        .flatMap(([line, target, against]) =>
          against === null ? [] : [`${target} [${against}] ${spans(line)[1]}`],
        )
        .sort(),
      checks: stores.flatMap(([line, target, , type]) =>
        type === null ? [] : [`${target} ${spans(line).join(" ")} ${type}`],
      ),
    };
    const observe = () => {
      const answers = analyseCore(request);
      return {
        levels: levels.map(([path]) => {
          const [name, ...steps] = path.split(".");
          const { admitted } = answers.place(
            ids.get(name!)!,
            steps.map((step) => (step === "[]" ? "element" : propertyStep(step))),
          );
          const by = admitted.by === "decided" && admitted.inherited ? "copied" : admitted.by;
          return `${path} ${by}${admitted.by === "undecided" ? "" : ` ${sorted(admitted.kinds).join(",")}`}`;
        }),
        boundaries: answers.checks
          .filter((found) => found.boundary)
          .map(
            (found) =>
              `${found.target} [${sorted(found.against).join(",")}] ${found.site.start}:${found.site.end}`,
          )
          .sort(),
        plan: compileSourceWithBackend(source, { globals: GLOBALS }, CORE_BACKEND).plan,
      };
    };
    const shared = inBothOrders(observe);
    const unshared = inBothOrders(() => withoutSharing(observe));
    for (const [mode, { plan, ...analysed }] of [
      ["", shared],
      [" (no sharing)", unshared],
    ] as const) {
      assert.ok(plan !== null, `${lines}${mode}`);
      assert.deepEqual(analysed.levels, expected.levels, `${lines}${mode}: admission`);
      assert.deepEqual(analysed.boundaries, expected.boundaries, `${lines}${mode}: C9`);
      assert.deepEqual(plannedStores(plan), expected.checks, `${lines}${mode}: plan`);
    }
    assert.ok(
      isDeepStrictEqual(unshared.plan, shared.plan),
      `${lines}: the plans with and without sharing`,
    );
    for (const [globals, stop] of runs) {
      const ran = runGlobals(shared.plan!, globals);
      assert.deepEqual(
        [ran.status, ran.failure, ran.said.map(({ text }) => text)],
        stop === null ? ["halted", null, ["DONE"]] : ["failed", `TSR058@${spans(stop)[1]}`, []],
        `${lines} with ${JSON.stringify(globals)}`,
      );
    }
  }
});

test("a value read from an unrestricted written list owes each receiving consumer's check, the list still unrestricted (#1501)", () => {
  const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
    kind: "list",
    items,
  });
  // (the list held in another list: a read through that carrier answers the written domain, which says what the list may
  // hold, not what it holds; the source list keeps any element, so a value fails only where it is received)
  const setup = 'let xs: list = [hostValue, 4]\nlet carrier = [xs]\nsay "BEFORE"\n';
  const rows: readonly {
    readonly lines: string;
    /** The receiving statement, and the warning's code and text at the receiving value. */
    readonly receiving: string;
    readonly warned: readonly (readonly [string, string])[];
    /** The plan's check there, its texts by their spans: checked stores, or other content (`plannedContent`). */
    readonly stores: readonly (readonly string[])[];
    readonly content: readonly (readonly string[])[];
    /** Host values the consumer takes, and ones it does not. */
    readonly fitting: readonly SerializableRuntimeValue[];
    readonly forbidden: readonly SerializableRuntimeValue[];
  }[] = [
    {
      lines: "let result: integer = carrier[0][0]\nsay result",
      receiving: "let result: integer = carrier[0][0]",
      warned: [["TSV041", "carrier[0][0]"]],
      stores: [["result", "let result: integer = carrier[0][0]", "carrier[0][0]", "integer"]],
      content: [],
      fitting: [2],
      forbidden: [2.5, "bad", true, null],
    },
    {
      // the complete written type, its element included
      lines: "let result: list[integer] = carrier[0][0]\nsay result.length",
      receiving: "let result: list[integer] = carrier[0][0]",
      warned: [
        ["TSV041", "carrier[0][0]"],
        ["TSV041", "carrier[0][0]"],
      ],
      stores: [
        ["result", "let result: list[integer] = carrier[0][0]", "carrier[0][0]", "list<integer>"],
      ],
      content: [],
      fitting: [list(2, 4), list()],
      forbidden: [list("bad", 4), list(2.5), 2],
    },
    {
      // a property store cannot create the property; the copy, which may hold outside data, is checked by the kind that
      // store decides (V30 §12)
      lines: "let target = carrier[0][0]\ntarget.n = 1",
      receiving: "let target = carrier[0][0]\ntarget.n = 1",
      warned: [
        ["TSV041", "carrier[0][0]"],
        ["TSV043", "target.n"],
      ],
      stores: [],
      content: [["requireExisting", "target.n = 1", "target.n"]],
      fitting: [object(["n", 2])],
      forbidden: [object(["n", "bad"]), object(), 2],
    },
    {
      // a default that stands in for a number, a copy of the value
      lines: "let v = carrier[0][0]\nlet fixed: list[number] = [1.5]\nsay fixed.get(9, default: v)",
      receiving: "say fixed.get(9, default: v)",
      warned: [["TSV041", "v"]],
      stores: [],
      content: [["fallbackCheck", "fixed.get(9, default: v)", "number"]],
      fitting: [2, 2.5],
      forbidden: ["bad", true],
    },
  ];
  for (const { lines, receiving, warned, stores, content, fitting, forbidden } of rows) {
    const source = `${setup}${lines}\nsay "AFTER"\nexit\n`;
    // (a text's span, searched from the receiving statement on)
    const from = source.indexOf(receiving);
    const span = (text: string): string => {
      const start = source.indexOf(text, from);
      return `${start}:${start + text.length}`;
    };
    const planned = (entries: readonly (readonly string[])[]): string[] =>
      entries.map(([first, ...texts]) =>
        [first, ...texts.slice(0, -1).map(span), texts.at(-1)].join(" "),
      );
    const compiled = MODES.map((mode) =>
      inMode(mode, () => compileSourceWithBackend(source, { globals: GLOBALS }, CORE_BACKEND)),
    );
    for (const [index, { diagnostics, plan }] of compiled.entries()) {
      const where = `${lines} in mode ${index}`;
      // the decision: the runtime-check warning at the receiving value, nothing else
      assert.deepEqual(
        diagnostics.map(
          (d) => `${d.severity} ${d.code}@${d.span.start.offset}:${d.span.end.offset}`,
        ),
        warned.map(([code, text]) => `warning ${code}@${span(text)}`),
        where,
      );
      // the plan: the check at the receiving statement, against the whole written type
      assert.ok(plan !== null, where);
      assert.deepEqual(plannedStores(plan), planned(stores), where);
      assert.deepEqual(plannedContent(plan, source), planned(content), where);
      assert.ok(isDeepStrictEqual(plan, compiled[0]!.plan), `${where}: the plan of mode 0`);
    }
    // the runs: a fitting value reaches AFTER; another fails at the receiving statement, having said only BEFORE
    const [start, end] = [from, from + receiving.length];
    for (const value of fitting) {
      const ran = runGlobals(compiled[0]!.plan!, { hostValue: value });
      assert.deepEqual(
        [ran.status, ran.said.at(-1)?.text],
        ["halted", "AFTER"],
        `${lines} with ${JSON.stringify(value)}`,
      );
    }
    for (const value of forbidden) {
      const ran = runGlobals(compiled[0]!.plan!, { hostValue: value });
      const [, at, to] = /@(\d+):(\d+)$/.exec(ran.failure ?? "") ?? [];
      assert.deepEqual(
        [ran.status, ran.said.map(({ text }) => text), Number(at) >= start && Number(to) <= end],
        ["failed", ["BEFORE"], true],
        `${lines} with ${JSON.stringify(value)}: ${ran.failure}`,
      );
    }
  }
});
