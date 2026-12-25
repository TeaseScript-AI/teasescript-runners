import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { compileProjectWithBackend } from "../../src/compiler.js";
import type { PartCheckPlan, TypePlan } from "../../src/plan/model.js";
import type { SourceSpan } from "../../src/source.js";
import type { CoreRuntimeChecks, TypeAnalysisBackend } from "../../src/type-inference/backend.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../src/type-inference/core/backend.js";
import { coreRequest } from "../helpers/type-core-analysis.js";

// Each promised run-time check stands in the plan and in the game, at the place its sentence names and as strict as it
// says, and each check was told to the creator (V30 §13), on one short script per group of finds. What the guard asks
// and does not see: `tools/probe/promises/command.mjs`' header and `judge.mjs`' beside it.

interface Script {
  readonly source: string;
  /** Every name the compiler does not know, where it gives none. */
  readonly globals?: readonly string[];
  readonly builtins?: readonly string[];
}
interface Witness extends Script {
  readonly name: string;
  /** Its finds, each `LINE VERDICT | GROUP`: every break it has, and what else it stands for. */
  readonly finds: readonly string[];
}
interface Find {
  readonly verdict: string;
  readonly group: string;
  readonly line: number;
  readonly why: string;
}
/** What the guard calls of the compiler. */
interface Compiler {
  readonly compileProjectWithBackend: typeof compileProjectWithBackend;
  readonly CORE_BACKEND: TypeAnalysisBackend;
  readonly CandidateOutsideSlice: typeof CandidateOutsideSlice;
  readonly generateJavaScript: typeof generateJavaScript;
}
const COMPILER: Compiler = {
  compileProjectWithBackend,
  CORE_BACKEND,
  CandidateOutsideSlice,
  generateJavaScript,
};

const ROOT = new URL("../../../", import.meta.url);
const FIXTURES = new URL("tests/fixtures/promises/", ROOT);

// EVIDENCE: tools/probe/promises/pairs.mjs exports these two, over the built tree's modules.
const { pairReader, broken } = (await import(
  new URL("tools/probe/promises/pairs.mjs", ROOT).href
)) as {
  pairReader: (compiler: Compiler) => (script: Script) => readonly Find[] | null;
  broken: (find: Find) => boolean;
};

/** `all` without one entry for each of `taken`. */
function without(all: readonly string[], taken: readonly string[]): string[] {
  const left = [...taken];
  return all.filter((each) => {
    const at = left.indexOf(each);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

test("each promise has its check and each check its warning, but for the known breaks", () => {
  // EVIDENCE: the fixture is this test's own list, written in `Witness`'s form.
  const witnesses = JSON.parse(
    readFileSync(new URL("witnesses.json", FIXTURES), "utf8"),
  ) as readonly Witness[];
  // (the known breaks, group to issue: a repaired one leaves the list, and none joins it)
  const known = readFileSync(new URL("known.tsv", FIXTURES), "utf8")
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((line) => {
      const [group, issue, ...more] = line.split("\t");
      assert.ok(group && issue?.includes("#") && more.length === 0, `no group and issue: ${line}`);
      return group;
    });
  const held = witnesses
    .flatMap(({ finds }) => finds.map((find) => find.replace(/^\d+ /u, "")))
    .filter((group) => !/^\w ok /u.test(group));
  assert.deepEqual([...new Set(held)].sort(), known.toSorted());

  const pairsOf = pairReader(COMPILER);
  const wrong = witnesses.flatMap(({ name, finds: expected, ...script }) => {
    const finds = pairsOf(script);
    if (finds === null) return [`${name}: gives no plan`];
    const written = (find: Find): string => `${find.line} ${find.verdict} | ${find.group}`;
    // (a promise that goes together with its check leaves no break: its find is gone)
    return [
      ...without(expected, finds.map(written)).map((find) => `${name}: gone: ${find}`),
      ...without(finds.filter(broken).map(written), expected).map(
        (find) => `${name}: new: ${find}`,
      ),
    ];
  });
  assert.deepEqual(wrong, []);
});

type Checked = ReturnType<TypeAnalysisBackend["analyze"]>["checked"];
/** The tables of checks an analysis gives: all but `calls`, which none fills in (#7927). */
type Table = Exclude<keyof CoreRuntimeChecks, "calls"> | "runtimeChecks";
/** A planted change and the breaks it has to give, each `LINE VERDICT`; a text: why the table cannot have the change. */
type Crossing = readonly [finds: string, script: Script, fault: Partial<Compiler>] | string;
type Change = "lost" | "narrowed" | "widened" | "moved" | "unwarned" | "game";

const lineOf = ({ span }: { readonly span: SourceSpan }): number => span.start.line + 1;
const analysed = (edit: (checked: Checked) => Checked): Partial<Compiler> => ({
  CORE_BACKEND: {
    name: CORE_BACKEND.name,
    analyze: (request) => {
      const outcome = CORE_BACKEND.analyze(request);
      return { ...outcome, facts: () => outcome.facts(), checked: edit(outcome.checked) };
    },
  },
});
const whole = (edit: (map: Checked["runtimeChecks"]) => Checked["runtimeChecks"]) =>
  analysed((checked) => ({ ...checked, runtimeChecks: edit(checked.runtimeChecks) }));
const core = (edit: (all: CoreRuntimeChecks) => Partial<CoreRuntimeChecks>) =>
  analysed((checked) => {
    assert.ok(checked.coreChecks !== undefined);
    return { ...checked, coreChecks: { ...checked.coreChecks, ...edit(checked.coreChecks) } };
  });
/** `map` with the check on `line` changed, or taken out where `change` gives `null`. */
function on<K extends { readonly span: SourceSpan }, V>(
  map: ReadonlyMap<K, V> | undefined,
  line: number,
  change: (check: V) => V | null,
): Map<K, V> {
  const all = [...(map ?? [])];
  assert.ok(all.some(([node]) => lineOf(node) === line));
  return new Map(
    all.flatMap(([node, check]): [K, V][] => {
      const now = lineOf(node) === line ? change(check) : check;
      return now === null ? [] : [[node, now]];
    }),
  );
}
/** `map` with the checks on two lines in each other's place. */
function exchanged<K extends { readonly span: SourceSpan }, V>(
  map: ReadonlyMap<K, V> | undefined,
  one: number,
  other: number,
): Map<K, V> {
  const at = (line: number): V => [...(map ?? [])].find(([node]) => lineOf(node) === line)![1];
  return on(
    on(map, one, () => at(other)),
    other,
    () => at(one),
  );
}
const less = <K extends { readonly span: SourceSpan }>(set: ReadonlySet<K>, line: number) =>
  new Set([...set].filter((node) => lineOf(node) !== line));
const gone = (): null => null;
const typed =
  (type: TypePlan) =>
  <V extends { readonly type?: TypePlan }>(check: V): V => ({ ...check, type });
const INTEGER: TypePlan = { kind: "integer" };
const either = (...kinds: readonly ("number" | "string" | "null" | "integer")[]): TypePlan => ({
  kind: "union",
  members: kinds.map((kind) => ({ kind })),
});
/** Without the warnings on `line` that begin so. */
const silent = (line: number, start: string): Partial<Compiler> => ({
  compileProjectWithBackend: (...asked) => {
    const made = compileProjectWithBackend(...asked);
    const diagnostics = made.diagnostics.filter(
      (each) => each.span?.start.line !== line - 1 || !each.message.startsWith(start),
    );
    assert.ok(diagnostics.length < made.diagnostics.length);
    return { ...made, diagnostics };
  },
});
const game = (edit: (module: string) => string): Partial<Compiler> => ({
  generateJavaScript: (...asked) => {
    const generated = generateJavaScript(...asked);
    const module = edit(generated.module);
    assert.notEqual(module, generated.module);
    return { ...generated, module };
  },
});
/** The first check of a number in the game, for a whole number. */
const narrowGame = game((module) =>
  module.replace('{\\"kind\\":\\"number\\"}', '{\\"kind\\":\\"integer\\"}'),
);
const unflagged = (flag: string): Partial<Compiler> =>
  game((module) => module.replace(`\\"${flag}\\":true`, `\\"${flag}\\":false`));

const script = (source: string, globals = "h k", builtins = ""): Script => ({
  source: `${source}\nexit\n`,
  globals: globals.split(" "),
  builtins: builtins === "" ? [] : [builtins],
});
const STORES = script("let a: number = h\nlet b: string = k");
const CELLS = script('let a = [1.5, h]\nlet b = ["x", k]\nsay a[1]\nsay b[1]');
const PARTS = script(
  'let s: number = 7\nlet t: string = "x"\nlet copy = h\ncopy.one = s\ncopy.two = t\ncopy = k',
);
const TWIN_PARTS = script("let s: number = 7\nlet copy = h\ncopy.one = s\ncopy.two = s\ncopy = k");
const ADDS = script(
  'function put(v) {\n  let xs = []\n  xs.addAll([{key: h}, {key: null}])\n  xs.add({key: 1.5})\n  xs.add({other: v})\n  let ys = []\n  ys.addAll([{key: k}, {key: null}])\n  ys.add({key: "a"})\n  ys.add({other: v})\n}\nput(4)\nput("four")',
);
const CHOSEN = script(
  'function f(x, y) {\n  wait 2 ms\n  x = y\n  say x\n}\nf(1, h)\nf("none", h)\nlet z: integer = 1\nz = k',
);
const FALLBACKS = script(
  "let n: number? = null\nsay n otherwise h\nlet t: string? = null\nsay t otherwise k",
);
const DEFAULT = script("let xs: number[] = [1.5]\nsay xs.get(9, default: h)");
const HOLDERS = script("let o = h\no.n = 1\no.m = 2", "h");
const INDEXES = script(
  "let xs: integer[] = [1]\nsay xs.get(h + k, default: 1)\nsay xs.get(k, default: 1)",
);
const PARSE = script("let o = fromJson(h, default: {n: 1.5})\nsay o.n", "h");
const WRITES = script(
  "function hurry(x) {\n  const own = x\n  own.remaining = 1 s\n  const other = x\n  other.remaining = 2 s\n}\nlet t = timer async hidden 30 s\nhurry(t)\nhurry({ remaining: 5 s })",
);

const NO_TYPE = "an entry is its node alone, without a type";
const NO_KINDS =
  "an entry names its constant and has no type: the run alone tells a speaker or a handle from data";
const NO_PLACE =
  "an entry is its node alone: at another one it is `lost` here and `unwarned` there";
const NO_STOP =
  "it takes a default for what does not fit: it stops nothing, so no warning promises it";
const one = (change: (part: PartCheckPlan) => PartCheckPlan | null, line = 6): Partial<Compiler> =>
  core(({ partChecks }) => ({
    partChecks: on(partChecks, line, (parts) =>
      parts.flatMap((part) => {
        const now = part.place === "'copy.one'" ? change(part) : part;
        return now === null ? [] : [now];
      }),
    ),
  }));
const kinds = (...now: readonly ("integer" | "number" | "string")[]): Partial<Compiler> =>
  core(({ chosenChecks }) => ({
    chosenChecks: on(chosenChecks, 3, (check) => ({ ...check, kinds: now })),
  }));

/** Each table of checks a compile publishes, by each change that can break its pair. */
const TABLE: Readonly<Record<Table, Readonly<Record<Change, Crossing>>>> = {
  runtimeChecks: {
    lost: ["1 P LOST", STORES, whole((map) => on(map, 1, gone))],
    narrowed: ["1 C UNTOLD, 1 P STRICTER", STORES, whole((map) => on(map, 1, typed(INTEGER)))],
    widened: [
      "1 C UNTOLD, 1 P WIDER",
      STORES,
      whole((map) => on(map, 1, typed(either("number", "string")))),
    ],
    moved: [
      "1 C UNTOLD, 1 P WIDER, 2 C UNTOLD, 2 P WIDER",
      STORES,
      whole((map) => exchanged(map, 1, 2)),
    ],
    unwarned: [
      "2 C UNTOLD",
      script("let a: number = h\nlet b: number = k"),
      silent(2, "'b' is declared"),
    ],
    game: ["1 OTHER IN THE GAME", STORES, narrowGame],
  },
  cellChecks: {
    lost: ["1 P LOST", CELLS, core((all) => ({ cellChecks: on(all.cellChecks, 1, gone) }))],
    narrowed: [
      "1 C UNTOLD, 1 P STRICTER",
      CELLS,
      core((all) => ({ cellChecks: on(all.cellChecks, 1, typed(INTEGER)) })),
    ],
    widened: [
      "1 C UNTOLD, 1 P WIDER",
      CELLS,
      core((all) => ({ cellChecks: on(all.cellChecks, 1, typed(either("number", "string"))) })),
    ],
    moved: [
      "1 C UNTOLD, 1 P WIDER, 2 C UNTOLD, 2 P STRICTER",
      CELLS,
      core((all) => ({ cellChecks: exchanged(all.cellChecks, 1, 2) })),
    ],
    // (two calls in two literals, alike in their text)
    unwarned: [
      "2 C UNTOLD",
      script("say [1, pick()][1]\nsay [2, pick()][1]", "h", "pick"),
      silent(2, "This value may be"),
    ],
    game: ["1 OTHER IN THE GAME", CELLS, narrowGame],
  },
  partChecks: {
    lost: ["6 P OTHER PART", PARTS, one(gone)],
    narrowed: ["6 C UNTOLD, 6 P STRICTER", PARTS, one(typed(INTEGER))],
    widened: ["6 C UNTOLD, 6 P WIDER", PARTS, one(typed(either("number", "string")))],
    moved: [
      "6 C OTHER PART, 6 P OTHER PART, 6 P STRICTER",
      PARTS,
      one((part) => ({ ...part, path: [{ property: "two" }] })),
    ],
    unwarned: ["5 C UNTOLD", TWIN_PARTS, silent(5, "'copy.one' holds")],
    game: ["3 OTHER IN THE GAME", PARTS, narrowGame],
  },
  addChecks: {
    lost: ["3 P LOST", ADDS, core((all) => ({ addChecks: on(all.addChecks, 3, gone) }))],
    narrowed: [
      "3 C UNTOLD, 3 P STRICTER",
      ADDS,
      core((all) => ({
        addChecks: on(
          all.addChecks,
          3,
          typed({ kind: "object", properties: [{ name: "key", type: { kind: "null" } }] }),
        ),
      })),
    ],
    widened: [
      "3 C UNTOLD, 3 P WIDER",
      ADDS,
      core((all) => ({
        addChecks: on(
          all.addChecks,
          3,
          typed({
            kind: "object",
            properties: [{ name: "key", type: either("number", "string", "null") }],
          }),
        ),
      })),
    ],
    moved: [
      "3 C UNTOLD, 3 P WIDER, 7 C UNTOLD, 7 P WIDER",
      ADDS,
      core((all) => ({ addChecks: exchanged(all.addChecks, 3, 7) })),
    ],
    unwarned: ["4 C UNTOLD", ADDS, silent(4, "The compiler cannot check here yet")],
    game: ["3 OTHER IN THE GAME", ADDS, narrowGame],
  },
  chosenChecks: {
    lost: ["3 P LOST", CHOSEN, core((all) => ({ chosenChecks: on(all.chosenChecks, 3, gone) }))],
    narrowed: ["3 C UNTOLD, 3 P STRICTER", CHOSEN, kinds("integer")],
    widened: ["3 C UNTOLD, 3 P WIDER", CHOSEN, kinds("number", "string")],
    // (a compile has one such check at most here, so it goes to a store of another name)
    moved: [
      "3 P LOST, 9 C UNTOLD",
      CHOSEN,
      analysed((checked) => {
        const [check] = checked.coreChecks?.chosenChecks?.values() ?? [];
        const store = [...checked.runtimeChecks.keys()].find((node) => lineOf(node) === 9);
        assert.ok(checked.coreChecks && check && store?.kind === "assignmentStatement");
        const chosenChecks = new Map([[store, check]]);
        return { ...checked, coreChecks: { ...checked.coreChecks, chosenChecks } };
      }),
    ],
    unwarned: ["3 C UNTOLD", CHOSEN, silent(3, "'x' has the type")],
    // (the same kinds, each checked where the other was tested)
    game: [
      "3 OTHER IN THE GAME",
      CHOSEN,
      game((module) =>
        module.replaceAll(
          /(integer|string)(\\"\},\\"place\\":\\"chosenChecks)/gu,
          (_, kind, rest) => (kind === "integer" ? `string${rest}` : `integer${rest}`),
        ),
      ),
    ],
  },
  fallbackChecks: {
    lost: [
      "2 P LOST",
      FALLBACKS,
      core((all) => ({ fallbackChecks: on(all.fallbackChecks, 2, gone) })),
    ],
    narrowed: [
      "2 C UNTOLD, 2 P STRICTER",
      DEFAULT,
      core((all) => ({ fallbackChecks: on(all.fallbackChecks, 2, typed(INTEGER)) })),
    ],
    widened: [
      "2 C UNTOLD, 2 P WIDER",
      DEFAULT,
      core((all) => ({
        fallbackChecks: on(all.fallbackChecks, 2, typed(either("number", "string"))),
      })),
    ],
    moved: [
      "2 C UNTOLD, 2 P WIDER, 4 C UNTOLD, 4 P WIDER",
      FALLBACKS,
      core((all) => ({ fallbackChecks: exchanged(all.fallbackChecks, 2, 4) })),
    ],
    unwarned: [
      "3 C UNTOLD",
      script("let n: number? = null\nsay n otherwise h\nsay n otherwise k"),
      silent(3, "The fallback"),
    ],
    game: ["2 OTHER IN THE GAME", FALLBACKS, narrowGame],
  },
  requireExisting: {
    lost: ["2 P LOST", HOLDERS, core((all) => ({ requireExisting: less(all.requireExisting, 2) }))],
    narrowed: NO_TYPE,
    widened: NO_TYPE,
    moved: NO_PLACE,
    unwarned: ["2 C UNTOLD", HOLDERS, silent(2, "'o' may not have")],
    game: ["3 NOT IN THE GAME", HOLDERS, unflagged("requireExisting")],
  },
  constantWrites: {
    lost: [
      "3 P LOST",
      WRITES,
      core((all) => ({ constantWrites: on(all.constantWrites, 3, gone) })),
    ],
    narrowed: NO_KINDS,
    widened: NO_KINDS,
    // (the run would stop at each write, but name the other's constant)
    moved: [
      "3 C UNTOLD, 3 P OTHER PART, 5 C UNTOLD, 5 P OTHER PART",
      WRITES,
      core((all) => ({ constantWrites: exchanged(all.constantWrites, 3, 5) })),
    ],
    unwarned: ["3 C UNTOLD", WRITES, silent(3, "'own' was declared")],
    // (under a key the run does not read)
    game: [
      "3 NOT IN THE GAME",
      WRITES,
      game((module) =>
        module.replace(
          '\\"constantWrite\\":{\\"path\\":\\"own.',
          '\\"unread\\":{\\"path\\":\\"own.',
        ),
      ),
    ],
  },
  indexChecks: {
    lost: ["2 P LOST", INDEXES, core((all) => ({ indexChecks: less(all.indexChecks, 2) }))],
    narrowed: NO_TYPE,
    widened: NO_TYPE,
    moved: NO_PLACE,
    // (the `+` in the index keeps its own warnings)
    unwarned: ["2 C UNTOLD", INDEXES, silent(2, "A list index")],
    game: ["3 NOT IN THE GAME", INDEXES, unflagged("indexCheck")],
  },
  expected: {
    lost: NO_STOP,
    narrowed: NO_STOP,
    widened: NO_STOP,
    moved: NO_STOP,
    unwarned: NO_STOP,
    game: ["1 NOT IN THE GAME", PARSE, narrowGame],
  },
  repairs: {
    lost: NO_STOP,
    narrowed: NO_STOP,
    widened: NO_STOP,
    moved: NO_STOP,
    unwarned: NO_STOP,
    game: NO_STOP,
  },
};

/** The breaks of a script with a fault planted, each `LINE VERDICT` once. */
function breaksOf(given: Script, fault: Partial<Compiler>): string {
  const finds = pairReader({ ...COMPILER, ...fault })(given);
  assert.ok(finds !== null, given.source);
  const breaks = finds.filter(broken).map(({ line, verdict }) => `${line} ${verdict}`);
  return [...new Set(breaks)].sort().join(", ");
}

test("each table of checks shows each change that breaks its pair", () => {
  const request = coreRequest([{ path: "main.tease", source: CHOSEN.source }], CHOSEN.globals);
  assert.ok(request !== null);
  const published = Object.keys(CORE_BACKEND.analyze(request).checked.coreChecks ?? {});
  assert.deepEqual([...published, "runtimeChecks"].sort(), Object.keys(TABLE).sort());
  const got: string[] = [];
  const wanted: string[] = [];
  for (const [table, changes] of Object.entries(TABLE))
    for (const [change, crossing] of Object.entries(changes)) {
      if (typeof crossing === "string") continue;
      const [finds, given, fault] = crossing;
      got.push(`${table} ${change}: ${breaksOf(given, {})} > ${breaksOf(given, fault)}`);
      wanted.push(`${table} ${change}:  > ${finds}`);
    }
  assert.deepEqual(got, wanted);
});

/** A store that a function's calls share, one with a whole number and one with an outside value. */
const shared = (start: string, place: string, value: string): Script =>
  script(`global s = ${start}\nfunction put(v) {\n  ${place} = ${value}\n}\nput(1)\nput(h)`, "h");

test("a warning that names a list's elements or a variable's parts is held to the check there (#8637)", () => {
  const many = (kind: "list" | "set", element: TypePlan): TypePlan => ({ kind, element });
  // (each a check of another kind, or of the right kind at another level)
  const ofLists: readonly TypePlan[] = [
    many("list", { kind: "string" }),
    many("set", INTEGER),
    many("list", many("list", INTEGER)),
    INTEGER,
  ];
  const ofValues: readonly TypePlan[] = [
    { kind: "string" },
    { kind: "union", members: [{ kind: "string" }, many("list", either("integer", "null"))] },
  ];
  const stores: readonly (readonly [Script, readonly TypePlan[]])[] = [
    [shared("null", "s", "[v]"), ofLists],
    [shared("{n: null}", "s.n", "[v]"), ofLists],
    [shared("{n: null}", "s.n", "v"), ofValues],
  ];
  for (const [given, others] of stores) {
    const without = whole((map) => on(map, 3, gone));
    const wrong = others.map((other) => whole((map) => on(map, 3, typed(other))));
    assert.deepEqual(
      [{}, without, ...wrong].map((fault) => breaksOf(given, fault)),
      ["", "3 P LOST", ...others.map(() => "3 C UNTOLD, 3 P WIDER")],
      given.source,
    );
  }
});

test("a check that the lowering or the game's text does not show is a break", () => {
  const unread: Partial<Compiler> = {
    // (the plan is made without the part checks that the compile then publishes)
    compileProjectWithBackend: (files, options, backend) =>
      compileProjectWithBackend(files, options, {
        name: backend.name,
        analyze: (request) => {
          const outcome = backend.analyze(request);
          assert.ok(outcome.checked.coreChecks !== undefined);
          const coreChecks = { ...outcome.checked.coreChecks, partChecks: new Map() };
          return { ...outcome, checked: { ...outcome.checked, coreChecks } };
        },
      }),
  };
  assert.deepEqual(
    [
      breaksOf(PARTS, unread),
      breaksOf(
        PARTS,
        game((module) => module.replaceAll(/partChecks#\d+#/gu, "")),
      ),
      breaksOf(
        PARTS,
        game((module) => module.replace(/^const K =/mu, " const K =")),
      ),
    ],
    [
      "3 NOT IN THE GAME, 3 UNASKED, 6 NOT IN THE GAME, 6 UNASKED",
      "3 NOT IN THE GAME, 6 NOT IN THE GAME",
      "3 UNREAD IN THE GAME, 4 UNREAD IN THE GAME, 5 UNREAD IN THE GAME, 6 UNREAD IN THE GAME",
    ],
  );
});
