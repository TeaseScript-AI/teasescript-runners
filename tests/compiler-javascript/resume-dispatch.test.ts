import assert from "node:assert/strict";
import { testPlace } from "../helpers/resume-place.js";
import test from "node:test";

import {
  resumeDispatch,
  type ResumeDispatch,
} from "../../src/compiler/javascript/resume-dispatch.js";
import { compileProject } from "../../src/compiler.js";
import { PlanControlFlow } from "../../src/plan/control-flow.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { type PlanRegion, type ResumeRows, resumeRows } from "../../src/plan/resume-rows.js";
import { type Construct, planStructure } from "../../src/plan/structure.js";
import { planWaits } from "../../src/plan/waits.js";

// Where a region's entered places stand among its constructs, checked against the points of the region's code read from
// the sequences' own positions (before and after each instruction of a run, before each other construct, and the ends
// of an if's true way, a while's head and a scope's body), not from the constructs' `from` and `to`.

const HOST = { globals: ["h"], images: [] };

function compiled(source: string): InstructionPlan {
  const result = compileProject([{ path: "main.tease", source }], HOST);
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
    source,
  );
  return result.plan!;
}

/** The roles a frame is entered at by the parts of the waiting form built so far: a region's entry, an await, a call's return. */
const ENTERED = new Set(["entry", "await", "completedCall"]);

interface Region {
  readonly region: PlanRegion;
  readonly start: number;
  readonly end: number;
  readonly constructs: readonly Construct[];
  readonly dispatch: ResumeDispatch;
}

const sameRegion = (left: PlanRegion, right: PlanRegion): boolean =>
  left.kind === "root"
    ? right.kind === "root" && left.file === right.file
    : right.kind === "function" && left.functionId === right.functionId;

/** Each root region and author function of `plan`, with its dispatch over the places its rows enter it at. */
function regions(plan: InstructionPlan, rows: ResumeRows): Region[] {
  const all: Omit<Region, "constructs" | "dispatch">[] = [
    ...plan.files.map((file, index) => ({
      region: { kind: "root", file: index } as const,
      start: file.startInstruction,
      end: file.rootEndInstruction,
    })),
    ...plan.functions
      .filter((definition) => definition.handler === null)
      .map((definition) => ({
        region: { kind: "function", functionId: definition.id } as const,
        start: definition.entryInstruction,
        end: definition.endInstruction,
      })),
  ];
  return all.map((each) => {
    const entered: number[] = [];
    // main.tease's root region is entered at its start place too, where a fresh session starts.
    if (each.region.kind === "root" && each.region.file === 0) entered.push(2 * each.start);
    for (const [place, list] of rows.places)
      if (list.some((row) => ENTERED.has(row.role) && sameRegion(row.region, each.region)))
        entered.push(place);
    const constructs = planStructure(plan.instructions, each);
    return { ...each, constructs, dispatch: resumeDispatch(constructs, each, entered) };
  });
}

const rowsOf = (plan: InstructionPlan): ResumeRows => {
  const flow = new PlanControlFlow(plan);
  return resumeRows(plan, planWaits(plan, flow));
};

/** A construct a point is in, and which part of it: an `if`'s way, or a loop's head or body. */
interface Link {
  readonly construct: Construct;
  readonly way: "true" | "false" | "head" | "body" | null;
}

/**
 * Every point of a region's code with the constructs around it, outermost first, read from the sequences: before and
 * after each instruction of a run, before each other construct (in the sequence around it), and at the end of a
 * sequence that ends inside its construct. An instruction a construct writes as its own head has no point after it
 * starts. A point already placed by an outer sequence keeps its place.
 */
function points(constructs: readonly Construct[]): Map<number, readonly Link[]> {
  const found = new Map<number, readonly Link[]>();
  const place = (point: number, chain: readonly Link[]): void => {
    if (!found.has(point)) found.set(point, chain);
  };
  const pending: { list: readonly Construct[]; chain: readonly Link[]; end: number | null }[] = [
    { list: constructs, chain: [], end: null },
  ];
  while (pending.length > 0) {
    const { list, chain, end } = pending.shift()!;
    for (const child of list) {
      if (child.kind === "run") {
        for (let index = child.from; index < child.to; index += 1) {
          place(2 * index, chain);
          place(2 * index + 1, chain);
        }
        continue;
      }
      place(2 * child.from, chain);
      const into = (way: Link["way"]): readonly Link[] => [...chain, { construct: child, way }];
      if (child.kind === "if") {
        pending.push({ list: child.whenTrue, chain: into("true"), end: child.elseJump });
        if (child.whenFalse !== null)
          pending.push({ list: child.whenFalse, chain: into("false"), end: null });
      } else if (child.kind === "loop") {
        if (child.head.length > 0)
          pending.push({ list: child.head, chain: into("head"), end: child.at });
        pending.push({ list: child.body, chain: into("body"), end: null });
      } else if (child.kind === "default")
        pending.push({ list: child.body, chain: into(null), end: null });
      else pending.push({ list: child.body, chain: into(null), end: child.to - 1 });
    }
    if (end !== null) place(2 * end, chain);
  }
  return found;
}

/** Every construct but runs, walked with a stack. */
function constructsOf(list: readonly Construct[]): Construct[] {
  const found: Construct[] = [];
  const pending = [...list];
  while (pending.length > 0) {
    const construct = pending.pop()!;
    if (construct.kind === "run") continue;
    found.push(construct);
    if (construct.kind === "if")
      pending.push(...construct.whenTrue, ...(construct.whenFalse ?? []));
    else if (construct.kind === "loop") pending.push(...construct.head, ...construct.body);
    else pending.push(...construct.body);
  }
  return found;
}

/** The dispatch agrees with the points for every entered place and construct of `region`. */
function checkAgainstPoints(region: Pick<Region, "constructs" | "dispatch">, label: string): void {
  const { constructs, dispatch } = region;
  const at = points(constructs);
  for (const place of dispatch.places)
    assert.ok(at.has(place), `${label}: the entered place ${place} is at no point of the code`);
  for (const construct of constructsOf(constructs)) {
    const { first, end } = dispatch.inside(construct);
    const expected = dispatch.places.filter((place) =>
      at.get(place)!.some((link) => link.construct === construct),
    );
    assert.deepEqual(
      dispatch.places.slice(first, end),
      expected,
      `${label}: ${construct.kind} at ${construct.from}`,
    );
    if (construct.kind === "if")
      for (const place of expected) {
        const link: Link = at.get(place)!.find((each) => each.construct === construct)!;
        assert.equal(
          dispatch.onTrueWay(construct, place),
          link.way === "true",
          `${label}: ${place}`,
        );
      }
  }
}

/** A link as the family names it: `if:<way>`, `<loopKind>:<part>`, `default`; scope blocks are left out. */
function described(plan: InstructionPlan, chain: readonly Link[]): string[] {
  return chain.flatMap(({ construct, way }) => {
    if (construct.kind === "scope") return [];
    if (construct.kind === "if") return [`if:${way}`];
    if (construct.kind === "loop") {
      const start = plan.instructions[construct.at]!;
      assert.ok(start.kind === "loopStart");
      return [`${start.loopKind}:${way}`];
    }
    return [construct.kind];
  });
}

type Stop = "wait" | "call" | "ask";

/**
 * The family's kinds: a statement kind's source around `HOLE`, which takes a stop as a statement; an expression kind's
 * around `EXPR`, which takes it as a condition or a default (a `wait` is no expression). Each with the chain its stop's
 * place stands in, outermost first.
 */
const KINDS: readonly (readonly [string, "statement" | "expression", string, readonly string[]])[] =
  [
    ["if true way", "statement", 'if h > 0 {\nHOLE\n} else {\nsay "b", instant\n}', ["if:true"]],
    ["if false way", "statement", 'if h > 0 {\nsay "a", instant\n} else {\nHOLE\n}', ["if:false"]],
    ["if without else", "statement", "if h > 0 {\nHOLE\n}", ["if:true"]],
    ["repeat body", "statement", "repeat 2 {\nHOLE\n}", ["repeat:body"]],
    ["for body", "statement", "for item in [1, 2] {\nHOLE\n}", ["for:body"]],
    ["while body", "statement", "let i = 0\nwhile i < 2 {\ni += 1\nHOLE\n}", ["while:body"]],
    ["while head", "expression", 'while EXPR {\nsay "x", instant\n}', ["while:head"]],
    [
      "while head, in its short circuit",
      "expression",
      "let i = 0\nwhile i < 3 and EXPR {\ni += 1\n}",
      ["while:head", "if:true"],
    ],
    ["parameter default", "expression", "", ["default"]],
  ];

const STATEMENTS: Readonly<Partial<Record<Stop, string>>> = {
  wait: "wait 1 s",
  call: "let r = g()",
};
const EXPRESSIONS: Readonly<Partial<Record<Stop, string>>> = {
  call: "g() > 0",
  ask: 'askBoolean("Ready?")',
};

/** The place the stop of the family's source enters its region at, with the role its row has: the hole's own stop. */
function stopPlace(plan: InstructionPlan, stop: Stop): { place: number; role: string } {
  const g = plan.functions.find((definition) => definition.name === "g");
  const found = plan.instructions.flatMap((instruction, index) =>
    stop === "wait" && instruction.kind === "wait"
      ? [{ place: 2 * index + 1, role: "await" }]
      : stop === "ask" && instruction.kind === "interaction"
        ? [{ place: 2 * index + 1, role: "await" }]
        : stop === "call" && instruction.kind === "callFunction" && instruction.functionId === g?.id
          ? [{ place: 2 * (index + 1), role: "completedCall" }]
          : [],
  );
  assert.equal(found.length, 1, `one ${stop} in the source`);
  return found[0]!;
}

test("the family: each stop stands where its source puts it, in its row's role, and the dispatch agrees with the points", () => {
  // The axes: each kind of construct a stop can stand in; each stop it takes there, a `wait`'s await or a call's return
  // as a statement, a call's return or an ask's await as an expression; the deepest kind's call also inside a repeat
  // round. A parameter default stands in its function's region.
  const covered = new Set<string>();
  for (const [kind, position, around, chain] of KINDS)
    for (const stop of ["wait", "call", "ask"] as const) {
      const hole = position === "statement" ? STATEMENTS[stop] : EXPRESSIONS[stop];
      // A blocking interaction is no parameter default (TSV032).
      if (hole === undefined || (kind === "parameter default" && stop === "ask")) continue;
      for (const nested of kind === "while head, in its short circuit" && stop === "call"
        ? [false, true]
        : [false]) {
        const body = around.replace(position === "statement" ? "HOLE" : "EXPR", hole);
        const source =
          kind === "parameter default"
            ? `function g { return 1 }\nfunction f(a = ${hole}) {\nreturn a\n}\nlet r = f()\nexit`
            : `function g { return 1 }\n${nested ? `repeat 2 {\n${body}\n}` : body}\nexit`;
        const label = `${kind}, ${stop}${nested ? ", in a round" : ""}`;
        const plan = compiled(source);
        const rows = rowsOf(plan);
        const all = regions(plan, rows);
        for (const region of all) checkAgainstPoints(region, label);
        const { place, role } = stopPlace(plan, stop);
        const region = all.find((each) => each.start <= place >> 1 && place >> 1 < each.end)!;
        assert.ok(
          rows.places
            .get(testPlace(place))
            ?.some((row) => row.role === role && sameRegion(row.region, region.region)),
          `${label}: place ${place} has no ${role} row in its region`,
        );
        assert.ok(region.dispatch.places.includes(place), `${label}: ${place} is not entered`);
        const links = points(region.constructs).get(place)!;
        assert.deepEqual(described(plan, links), nested ? ["repeat:body", ...chain] : chain, label);
        if (kind === "if without else") {
          const inner = [...links]
            .reverse()
            .find((link) => link.construct.kind === "if")!.construct;
          assert.ok(inner.kind === "if" && inner.whenFalse === null, label);
        }
        covered.add(label);
      }
    }
  // Six statement kinds × two stops; two head kinds × two stops; the short circuit's call in a round; a default's call.
  assert.equal(covered.size, 6 * 2 + 2 * 2 + 1 + 1);
});

/** A construct's head instructions: its name, its index, and whether the place before it is inside the construct. */
function headsOf(construct: Construct): readonly (readonly [string, number, boolean])[] {
  switch (construct.kind) {
    case "if":
      return construct.elseJump === null
        ? [["jumpIfFalse", construct.at, false]]
        : [
            ["jumpIfFalse", construct.at, false],
            ["jump past the false way", construct.elseJump, true],
          ];
    case "loop":
      return [["loopStart", construct.at, construct.head.length > 0]];
    case "default":
      return [["prepareParameterDefault", construct.at, false]];
    case "scope":
      return [
        ["enterScope", construct.from, false],
        ["leaveScope", construct.to - 1, true],
      ];
    case "run":
      return [];
  }
}

test("a construct's head instruction has no place once it starts; before it and the ends of its sequences have one", () => {
  const plan = compiled(
    [
      "function g { return 1 }",
      "function f(a = g()) { return a }",
      "let i = 0",
      "while i < 2 { i += 1 }",
      'if h > 0 { say "a", instant } else { say "b", instant }',
      "let r = f()",
      "exit",
    ].join("\n"),
  );
  const seen = new Set<string>();
  for (const { constructs, start, end, dispatch } of regions(plan, rowsOf(plan))) {
    const region = { start, end };
    const at = points(constructs);
    for (const construct of constructsOf(constructs))
      for (const [name, index, within] of headsOf(construct)) {
        // After the head started: no place. Before it: a place, inside its construct exactly where the points say.
        assert.throws(
          () => resumeDispatch(constructs, region, [2 * index + 1]),
          /writes as its head/u,
          name,
        );
        const alone = resumeDispatch(constructs, region, [2 * index]);
        const range = alone.inside(construct);
        assert.equal(range.end - range.first === 1, within, `${name} at ${index}`);
        assert.equal(
          at.get(2 * index)!.some((link) => link.construct === construct),
          within,
          `${name} at ${index}: the points`,
        );
        if (construct.kind === "if" && within)
          assert.ok(alone.onTrueWay(construct, 2 * index), `${name} at ${index}: the true way`);
        seen.add(name);
      }
    if (start > 0)
      assert.throws(
        () => resumeDispatch(constructs, region, [2 * start - 1]),
        /outside the region/u,
      );
    assert.throws(() => resumeDispatch(constructs, region, [2 * end]), /outside the region/u);
    assert.throws(
      () => resumeDispatch(constructs, region, [2 * start + 0.5]),
      /outside the region/u,
    );
    const run = constructs.find((each) => each.kind === "run");
    if (run !== undefined) assert.throws(() => dispatch.inside(run), /holds no place/u);
  }
  assert.deepEqual([...seen].sort(), [
    "enterScope",
    "jump past the false way",
    "jumpIfFalse",
    "leaveScope",
    "loopStart",
    "prepareParameterDefault",
  ]);
});

test("a while whose head starts with an if where the loop starts: the shared start stands before both, and places are taken once, in order", () => {
  // Instructions 0 to 9: the head's `jumpIfFalse` at 0 with its true way 1–2, the `loopStart` at 3, the body 4–7, then
  // 8 and 9 after the loop. Written as constructs, as the lowering puts a condition's first read before its jump.
  const branch: Construct = {
    kind: "if",
    from: 0,
    to: 3,
    at: 0,
    whenTrue: [{ kind: "run", from: 1, to: 3 }],
    elseJump: null,
    whenFalse: null,
  };
  const loop: Construct = {
    kind: "loop",
    from: 0,
    to: 8,
    at: 3,
    head: [branch],
    body: [{ kind: "run", from: 4, to: 8 }],
  };
  const constructs: readonly Construct[] = [loop, { kind: "run", from: 8, to: 10 }];
  const region = { start: 0, end: 10 };
  const dispatch = resumeDispatch(constructs, region, [9, 0, 2, 5, 9, 6, 16, 0]);
  assert.deepEqual(dispatch.places, [0, 2, 5, 6, 9, 16]);
  const placesIn = (construct: Construct): readonly number[] => {
    const { first, end } = dispatch.inside(construct);
    return dispatch.places.slice(first, end);
  };
  assert.deepEqual(placesIn(loop), [2, 5, 6, 9]);
  assert.deepEqual(placesIn(branch), [2, 5]);
  checkAgainstPoints({ constructs, dispatch }, "shared start");
  assert.throws(() => resumeDispatch(constructs, region, [1]), /writes as its head/u);
  assert.throws(() => resumeDispatch(constructs, region, [7]), /writes as its head/u);
});
