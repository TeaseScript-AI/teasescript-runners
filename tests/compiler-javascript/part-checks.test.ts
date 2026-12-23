import assert from "node:assert/strict";
import test from "node:test";

import { compileProject, compileSourceWithBackend } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { writeJson } from "../../src/compiler/javascript/json.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { CORE_BACKEND } from "../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { loadPlay, playTrace } from "../helpers/expected-play/trace.js";
import { canonicalText } from "../helpers/runtime-state-comparison.js";
import { closing, type Expected, fault, says, stack, waited, wrongLines } from "./played.js";
import { wrongRow } from "./waiting/played-rows.js";

// The part checks of a `let` and of an assignment (`partChecks`), which the type core gives: a
// typed write below a variable that holds host data (`copy.open = seed`) makes each store of host data into it check
// that part. `PartCheckPlan` (`src/plan/model.ts`) states the rule: after the value's own check and before the store,
// each part the path reaches is checked as a type check does (`TSR058` at the value); a value without the part passes.

type Hosts = Readonly<Record<string, unknown>>;

/** A plain value of a row as the host's value: objects and lists as the runtime's shapes. */
function host(of: unknown): SerializableRuntimeValue {
  if (Array.isArray(of)) return { kind: "list", items: of.map(host) };
  if (of !== null && typeof of === "object")
    return {
      kind: "object",
      properties: Object.entries(of).map(([name, value]) => ({ name, value: host(value) })),
    };
  // EVIDENCE: invariant: the rows give only text, numbers and null beside objects and lists.
  return of as SerializableRuntimeValue;
}

function fresh(hosts: Hosts) {
  return {
    seed: 7,
    globals: Object.fromEntries(Object.entries(hosts).map(([name, of]) => [name, host(of)])),
  };
}

/** `source`'s plan, with each host value of `hosts` declared; it must hold part checks. */
function planOf(source: string, hosts: Hosts): InstructionPlan {
  const { plan } = compileProject([{ path: "main.tease", source }], {
    globals: Object.keys(hosts),
  });
  assert.ok(plan !== null, source);
  assert.ok(writeJson(plan).includes('"partChecks"'), source);
  return plan;
}

const SEED = "let seed: integer = 7\n";
/** A part check's fault at the stored value `text`, its message naming `part`. */
const misfit = (text: string, part: string) => fault("TSR058", "store", text, { message: part });
const OK = [...says("ok"), closing()];
/** The stack of a fault inside `f`, called as `f()`. */
const IN_F = stack(["f", "f()"]);

/** Each source, ending in `exit`, with its plays: the host values and the lines they give. */
const STORES: readonly (readonly [source: string, ...plays: (readonly [Hosts, Expected[]])[]])[] = [
  [
    `${SEED}let copy = hostInit\ncopy.open = seed\ncopy = hostValue\nsay "ok", instant\nexit`,
    [{ hostInit: { open: "x" }, hostValue: { open: 2 } }, [misfit("hostInit", "'copy.open'")]],
    [{ hostInit: { open: 1 }, hostValue: { open: "x" } }, [misfit("hostValue", "'copy.open'")]],
    [{ hostInit: { open: 1 }, hostValue: { open: 2 } }, OK],
    [{ hostInit: { open: 1 }, hostValue: null }, OK],
    [{ hostInit: { open: 1 }, hostValue: { open: null } }, [misfit("hostValue", "'copy.open'")]],
  ],
  // Locals of a function.
  [
    'function f {\n  let seed: integer = 7\n  let copy = hostInit\n  copy.open = seed\n  copy = hostValue\n  say "ok", instant\n}\nf()\nexit',
    [
      { hostInit: { open: "x" }, hostValue: { open: 2 } },
      [misfit("hostInit", "'copy.open'"), IN_F],
    ],
    [
      { hostInit: { open: 1 }, hostValue: { open: "x" } },
      [misfit("hostValue", "'copy.open'"), IN_F],
    ],
  ],
  // Two parts, in the plan's order.
  [
    'let s: integer = 7\nlet t: string = "x"\nlet copy = hostInit\ncopy.two = t\ncopy.one = s\ncopy = hostValue\nsay "ok", instant\nexit',
    [
      { hostInit: { one: 1, two: "a" }, hostValue: { one: "x", two: 2 } },
      [misfit("hostValue", "'copy.one'")],
    ],
    [
      { hostInit: { one: 1, two: "a" }, hostValue: { one: 3, two: 2 } },
      [misfit("hostValue", "'copy.two'")],
    ],
  ],
  // The whole value's type check comes first.
  [
    `${SEED}let copy = {n: 1, inner: hostInit}\ncopy.inner.open = seed\ncopy = hostValue\nsay "ok", instant\nexit`,
    [
      { hostInit: { open: 1 }, hostValue: { n: "x", inner: { open: "y" } } },
      [misfit("hostValue", "'copy' holds")],
    ],
    [
      { hostInit: { open: 1 }, hostValue: { n: 2, inner: { open: "y" } } },
      [misfit("hostValue", "'copy.inner.open'")],
    ],
  ],
  // An `otherwise`'s fallback, selected and skipped (V30 §18): the stored value is checked.
  [
    `${SEED}let copy = hostInit\ncopy.open = seed\ncopy = hostMaybe otherwise hostValue\nsay "ok", instant\nexit`,
    [
      { hostInit: { open: 1 }, hostMaybe: null, hostValue: { open: "x" } },
      [misfit("hostMaybe otherwise hostValue", "'copy.open'")],
    ],
    [{ hostInit: { open: 1 }, hostMaybe: { open: 3 }, hostValue: { open: "x" } }, OK],
  ],
  // A function's store before the `let` ran (V30 §29, TSR070): the checks come before the store.
  [
    `function f {\n  copy = hostValue\n}\nf()\n${SEED}let copy = hostInit\ncopy.open = seed\nsay "ok", instant\nexit`,
    [
      { hostInit: { open: 1 }, hostValue: { open: "x" } },
      [misfit("hostValue", "'copy.open'"), IN_F],
    ],
    [
      { hostInit: { open: 1 }, hostValue: { open: 2 } },
      [fault("TSR070", "target", "«copy» = hostValue"), IN_F],
    ],
  ],
  // A property the object may lack (ADR 0021 rule 1.4, TSR017 at the store): the checks come before it.
  [
    `${SEED}let copy = hostInit\ncopy.inner.open = seed\ncopy = hostOther\ncopy.inner = hostValue\nsay "ok", instant\nexit`,
    [
      { hostInit: { inner: { open: 1 } }, hostOther: {}, hostValue: { open: "x" } },
      [misfit("hostValue", "'copy.inner.open'")],
    ],
    [
      { hostInit: { inner: { open: 1 } }, hostOther: {}, hostValue: { open: 2 } },
      [fault("TSR017", "target", "«copy.inner» = hostValue")],
    ],
  ],
  // An element (V30 §16): the target's index is checked before the value.
  [
    `${SEED}let copy = [hostInit]\ncopy[0].open = seed\ncopy[hostIndex] = hostValue\nsay copy[0].open, instant\nexit`,
    [
      { hostInit: { open: 1 }, hostValue: { open: "x" }, hostIndex: 5 },
      [fault("TSR025", "key", "hostIndex")],
    ],
    [
      { hostInit: { open: 1 }, hostValue: { open: "x" }, hostIndex: 0 },
      [misfit("hostValue", "'open' of an element of 'copy'")],
    ],
    [{ hostInit: { open: 1 }, hostValue: { open: 3 }, hostIndex: 0 }, [...says("3"), closing()]],
  ],
  // A `+=` with part checks is stored whole, checked: into a top-level variable, a local, and a top-level variable from
  // a function.
  [
    `${SEED}let xs = hostInit\nxs[0] = seed\nxs += hostValue\nsay xs, instant\nexit`,
    [{ hostInit: [1], hostValue: [2] }, [...says("[7, 2]"), closing()]],
    [{ hostInit: [1], hostValue: ["x"] }, [misfit("xs += hostValue", "An element of 'xs'")]],
  ],
  [
    "function f {\n  let seed: integer = 7\n  let xs = hostInit\n  xs[0] = seed\n  xs += hostValue\n  say xs, instant\n}\nf()\nexit",
    [{ hostInit: [1], hostValue: ["x"] }, [misfit("xs += hostValue", "An element of 'xs'"), IN_F]],
  ],
  [
    `${SEED}let xs = hostInit\nxs[0] = seed\nfunction f {\n  xs += hostValue\n}\nf()\nsay xs, instant\nexit`,
    [{ hostInit: [1], hostValue: ["x"] }, [misfit("xs += hostValue", "An element of 'xs'"), IN_F]],
  ],
  // A global and a loop variable, each assigned and given a checked `+=`, stored whole; a global also from a function
  // and beside a type check.
  [
    `global copy = null\n${SEED}copy = hostInit\ncopy.open = seed\ncopy = hostValue\nsay copy.open, instant\nexit`,
    [{ hostInit: { open: 1 }, hostValue: { open: "x" } }, [misfit("hostValue", "'copy.open'")]],
    [{ hostInit: { open: 1 }, hostValue: { open: 2 } }, [...says("2"), closing()]],
  ],
  [
    `${SEED}for copy in [null] {\n  copy = hostInit\n  copy.open = seed\n  copy = hostValue\n  say copy.open, instant\n}\nexit`,
    [{ hostInit: { open: 1 }, hostValue: { open: "x" } }, [misfit("hostValue", "'copy.open'")]],
    [{ hostInit: { open: 1 }, hostValue: { open: 2 } }, [...says("2"), closing()]],
  ],
  [
    `global copy = null\n${SEED}copy = hostInit\ncopy.open = seed\nfunction f {\n  copy = hostValue\n}\nf()\nsay "ok", instant\nexit`,
    [
      { hostInit: { open: 1 }, hostValue: { open: "x" } },
      [misfit("hostValue", "'copy.open'"), IN_F],
    ],
  ],
  [
    `global copy = {n: 1, inner: null}\n${SEED}copy.inner = hostInit\ncopy.inner.open = seed\ncopy = hostValue\nsay "ok", instant\nexit`,
    [
      { hostInit: { open: 1 }, hostValue: { n: "bad", inner: { open: "x" } } },
      [misfit("hostValue", "'copy'")],
    ],
    [
      { hostInit: { open: 1 }, hostValue: { n: 2, inner: { open: "x" } } },
      [misfit("hostValue", "'copy.inner.open'")],
    ],
  ],
  [
    `global copy = null\n${SEED}copy = hostInit\ncopy[0].open = seed\ncopy += hostValue\nsay copy, instant\nexit`,
    [
      { hostInit: [{ open: 1 }], hostValue: [{ open: "x" }] },
      [misfit("copy += hostValue", "'open' of an element of 'copy'")],
    ],
    [
      { hostInit: [{ open: 1 }], hostValue: [{ open: 3 }] },
      [...says("[{ open: 7 }, { open: 3 }]"), closing()],
    ],
  ],
  [
    `${SEED}for copy in [null] {\n  copy = hostInit\n  copy[0].open = seed\n  copy += hostValue\n  say copy, instant\n}\nexit`,
    [
      { hostInit: [{ open: 1 }], hostValue: [{ open: "x" }] },
      [misfit("copy += hostValue", "'open' of an element of 'copy'")],
    ],
    [
      { hostInit: [{ open: 1 }], hostValue: [{ open: 3 }] },
      [...says("[{ open: 7 }, { open: 3 }]"), closing()],
    ],
  ],
];

test("a let's or an assignment's part checks, from source through the type core, give what each row states", async (t) => {
  const wrong: string[] = [];
  let plays = 0;
  for (const [source, ...rows] of STORES) {
    // (every row of a source names the same host values)
    const plan = planOf(source, rows[0]![0]);
    const build = await loadPlay(plan, generateJavaScript(plan));
    for (const [values, lines] of rows) {
      const trace = playTrace({ build, fresh: fresh(values), operations: [{ kind: "run" }] });
      const message = wrongLines(trace, { "main.tease": source }, lines);
      if (message !== null) wrong.push(`${source} (${JSON.stringify(values)}): ${message}`);
      plays += 1;
    }
  }
  t.diagnostic(`plays: ${plays}`);
  assert.deepEqual(wrong, []);
});

test("a part check of a store into a parameter is generated and made, as at any other variable", async () => {
  const call = "f({ open: 1 })";
  const source = `function f(copy) {\n  copy = { open: 2 }\n  say copy.open, instant\n}\n${call}\nexit`;
  const plays: readonly (readonly ["string" | "integer", readonly Expected[]])[] = [
    ["integer", [...says("2"), closing()]],
    ["string", [misfit("{ open: 2 }", "'copy.open'"), stack(["f", call])]],
  ];
  for (const [kind, lines] of plays) {
    // The type core publishes no such check, so the backend adds it to the core's answer.
    const { plan, diagnostics } = compileSourceWithBackend(
      source,
      {},
      {
        name: "core",
        analyze(request) {
          const outcome = CORE_BACKEND.analyze(request);
          const f = request.files[0]!.program.statements[0]!;
          assert.ok(f.kind === "functionDeclaration");
          const store = f.body.statements[0]!;
          assert.ok(store.kind === "assignmentStatement");
          const { checked } = outcome;
          assert.ok(checked.coreChecks !== undefined);
          const partChecks = new Map(checked.coreChecks.partChecks).set(store, [
            { path: [{ property: "open" }], type: { kind }, place: "'copy.open'" },
          ]);
          const coreChecks = { ...checked.coreChecks, partChecks };
          return { ...outcome, checked: { ...checked, coreChecks } };
        },
      },
    );
    assert.ok(plan !== null, JSON.stringify(diagnostics));
    const build = await loadPlay(plan, generateJavaScript(plan));
    const trace = playTrace({ build, fresh: { seed: 7 }, operations: [{ kind: "run" }] });
    assert.equal(wrongLines(trace, { "main.tease": source }, lines), null, kind);
  }
});

/** A function `g` that waits, then gives the host's `hostValue`. */
const WAITS = "function g {\n  wait 1 s\n  return hostValue\n}\n";

/** A wait in a call of `g` from the frames `outer`, the stack shown at its request. */
const inG = (...outer: readonly (readonly [string, string])[]): Expected[] => [
  waited(1000)[0],
  stack(...outer, ["g", "g()"]),
  ...waited(1000).slice(1),
];
/** The root's `wait 1 s` after the call, the stack emptied at its request. */
const AFTER = [waited(2000)[0], "stack", ...waited(2000).slice(1)];

/**
 * A part-checked store with a stop before or after it, ending in `exit`, with its plays: the host values, the lines, and
 * the global `copy` at the end where the source declares it.
 */
const STOPS: readonly (readonly [
  name: string,
  source: string,
  plays: readonly (readonly [Hosts, readonly Expected[], unknown?])[],
])[] = [
  [
    "a let's value that waits",
    `${WAITS}${SEED}let copy = g()\ncopy.open = seed\nwait 1 s\nsay copy.open, instant`,
    [
      [{ hostValue: { open: 2 } }, [...inG(), ...AFTER, ...says("7"), closing()]],
      [{ hostValue: { open: "x" } }, [...inG(), misfit("g()", "'copy.open'"), "stack"]],
    ],
  ],
  [
    "an assignment's value that waits",
    `${WAITS}${SEED}let copy = hostInit\ncopy.open = seed\ncopy = g()\nwait 1 s\nsay copy.open, instant`,
    [
      [
        { hostInit: { open: 1 }, hostValue: { open: 2 } },
        [...inG(), ...AFTER, ...says("2"), closing()],
      ],
      [
        { hostInit: { open: 1 }, hostValue: { open: "x" } },
        [...inG(), misfit("g()", "'copy.open'"), "stack"],
      ],
    ],
  ],
  [
    "an assigned value used after an ask",
    `${SEED}let copy = hostInit\ncopy.open = seed\ncopy = hostValue\nsay copy.open + askInteger("N?"), instant`,
    [
      [
        { hostInit: { open: 1 }, hostValue: { open: 2 } },
        [
          ...says("N?"),
          `request interaction interactionKind="number" expectedResult="number" target="standardChat" ui=${canonicalText(
            {
              kind: "number",
              hint: null,
              integer: true,
              accessibleName: { kind: "localizedDefault", key: "number" },
            },
            { sortKeys: true },
          )}`,
          'complete interaction number {"kind":"submittedText","submittedText":"1"}',
          'transcript standardChat "1"',
          'completed interaction completed interactionKind="number" result=1 transcriptText="1"',
          ...says("3"),
          closing(),
        ],
      ],
    ],
  ],
  [
    "a local's += whose right side waits",
    `${WAITS}function f {\n  let seed: integer = 7\n  let xs = hostInit\n  xs[0] = seed\n  xs += g()\n  wait 1 s\n  say xs, instant\n}\nf()`,
    [
      [
        { hostInit: [1], hostValue: [2] },
        [
          ...inG(["f", "f()"]),
          waited(2000)[0],
          IN_F,
          ...waited(2000).slice(1),
          ...says("[7, 2]"),
          closing(),
          "stack",
        ],
      ],
      [
        { hostInit: [1], hostValue: ["x"] },
        [...inG(["f", "f()"]), misfit("xs += g()", "An element of 'xs'"), IN_F],
      ],
    ],
  ],
  [
    "a property's value that waits",
    `${WAITS}${SEED}let copy = {inner: hostInit}\ncopy.inner.open = seed\ncopy.inner = g()\nwait 1 s\nsay copy.inner.open, instant`,
    [
      [
        { hostInit: { open: 1 }, hostValue: { open: "x" } },
        [...inG(), misfit("g()", "'copy.inner.open'"), "stack"],
      ],
    ],
  ],
  [
    "a global's += whose right side waits",
    `${WAITS}global copy = null\n${SEED}copy = hostInit\ncopy[0].open = seed\ncopy += g()\nwait 1 s\nsay copy, instant`,
    [
      [
        { hostInit: [{ open: 1 }], hostValue: [{ open: 2 }] },
        [...inG(), ...AFTER, ...says("[{ open: 7 }, { open: 2 }]"), closing()],
        [{ open: 7 }, { open: 2 }],
      ],
      // The checked `+=` is refused before its store: `copy` keeps what it held.
      [
        { hostInit: [{ open: 1 }], hostValue: [{ open: "x" }] },
        [...inG(), misfit("copy += g()", "'open' of an element of 'copy'"), "stack"],
        [{ open: 7 }],
      ],
    ],
  ],
  [
    "a loop variable's += whose right side waits",
    `${WAITS}${SEED}for copy in [null] {\n  copy = hostInit\n  copy[0].open = seed\n  copy += g()\n  wait 1 s\n  say copy, instant\n}`,
    [
      [
        { hostInit: [{ open: 1 }], hostValue: [{ open: 2 }] },
        [...inG(), ...AFTER, ...says("[{ open: 7 }, { open: 2 }]"), closing()],
      ],
      [
        { hostInit: [{ open: 1 }], hostValue: [{ open: "x" }] },
        [...inG(), misfit("copy += g()", "'open' of an element of 'copy'"), "stack"],
      ],
    ],
  ],
];

test("a part-checked store that waits, or whose result is used after a stop, is checked after its stop, plain, restored at each stop and forked", async () => {
  for (const [name, source, plays] of STOPS) {
    const plan = planOf(`${source}\nexit`, plays[0]![0]);
    for (const [hosts, lines, copy] of plays) {
      const { globals } = fresh(hosts);
      assert.equal(
        await wrongRow({
          files: `${source}\nexit`,
          plan,
          fresh: fresh(hosts),
          lines,
          stores: { globals: copy === undefined ? globals : { ...globals, copy: host(copy) } },
          ways: ["-", "R", "A"],
        }),
        null,
        `${name} ${JSON.stringify(hosts)}`,
      );
    }
  }
});
