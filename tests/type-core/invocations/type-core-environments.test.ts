// #2768 step 3a (ADR 0021 rule 1.5; design 92073 rows 1 to 3, ruling 92089): a call answered in its callee's
// environment, its inputs interned, through copies, guards, returns and relays, and the function gates that read it,
// with step 3b's rows (an argument read from a list's element, a parameter its function never reads) and a result
// checked as a variable's (r4-504); on the candidate route in the four modes, compiled and run.

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import { DiagnosticSeverity } from "../../../src/diagnostics.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import {
  CORE_BACKEND,
  coreGates,
  coreScreenCensus,
} from "../../../src/type-inference/core/backend.js";
import { CoreProgram } from "../../../src/type-inference/core/program.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { coreRequest, type SourceFile } from "../../helpers/type-core-analysis.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";
import { everyStopResumed, firstStop, saidTexts } from "../../helpers/type-core/emitted-build.js";
import { sampled } from "../../helpers/sweep.js";

const CARRY = "function carry(a) {\n  let copy = a\n  return copy\n}\n";
const main = (source: string): SourceFile[] => [{ path: "main.tease", source }];

/**
 * The candidate route's plan, alike in the four modes, with its diagnostics as `code@line` and its checks as
 * `field@path:line type`, and the types of its stores' checks alone (`typeCheck`).
 */
function planned(files: readonly SourceFile[]) {
  const each = MODES.map((mode) => inMode(mode, () => publishedRoute(files, ["hostValue"])));
  for (const other of each.slice(1))
    assert.equal(other.text, each[0]!.text, "the four modes differ");
  const { plan, diagnostics, text } = each[0]!;
  assert.ok(plan !== null && plan !== "outside", text);
  const checks = planCheckList(plan).map(
    (check) => `${check.field}@${check.path}:${check.line} ${check.type ?? ""}`,
  );
  return {
    plan,
    diagnostics: diagnostics.map((d) => `${d.code}@${d.span.start.line + 1}`),
    checks,
    stores: checks.filter((check) => check.startsWith("typeCheck@")),
  };
}

type Stored = readonly { readonly key: string; readonly value: SerializableRuntimeValue }[];

/** A run of `plan` over `stored`: what it says, and where it fails, as `code@line`. */
function ran(plan: InstructionPlan, stored: Stored = []) {
  const { status, events, session } = firstStop(plan, {
    globals: { hostValue: null },
    scriptStorage: stored.map((entry) => ({ ...entry })),
  });
  const failure = session.view().failure;
  if (status !== "failed") assert.equal(status, "halted");
  return {
    said: events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    failure:
      status === "failed" && failure !== undefined && failure !== null
        ? `${failure.code}@${failure.span.start.line + 1}`
        : null,
  };
}

test("#6110: a leaf's call with null takes its fallback with no warning and no check, in each form and order", () => {
  for (const source of [
    'let ignored = carry(3)\nsay carry(null) otherwise "guest", instant\nexit\n',
    'let ignored = carry(3)\nsay "${carry(null) otherwise "guest"}", instant\nexit\n',
    'say carry(null) otherwise "guest", instant\nlet ignored = carry(3)\nexit\n',
    'let ignored = carry(3)\nlet c = carry(null)\nsay c otherwise "guest", instant\nexit\n',
  ]) {
    const { plan, diagnostics, checks } = planned(main(CARRY + source));
    assert.deepEqual({ diagnostics, checks }, { diagnostics: [], checks: [] }, source);
    assert.deepEqual(ran(plan), { said: ["guest"], failure: null }, source);
  }
});

test("a leaf's integer call gives an integer beside its null call: the local it decides is checked as one", () => {
  const source = `${CARRY}let ignored = carry(null)\nlet n = carry(3)\nn = load("k", default: 0)\nsay "\${n}"\nexit\n`;
  const { plan, stores } = planned(main(source));
  assert.deepEqual(stores, ["typeCheck@main.tease:7 integer"]);
  assert.deepEqual(ran(plan, [{ key: "k", value: 7 }]), { said: ["7"], failure: null });
});

test("a read of a place that holds null now and an integer later keeps main's answer: the fallback says (#6142's cut)", () => {
  const source = `${CARRY}let unrelated = carry("first")\nlet pending = null\nsay "\${carry(pending) otherwise "Empty"}", instant\npending = 7\nexit\n`;
  const { status, events } = everyStopResumed(planned(main(source)).plan);
  assert.deepEqual({ status, said: saidTexts(events) }, { status: "halted", said: ["Empty"] });
});

const OR_NONE =
  "function orNone(value) {\n  if value == null {\n    return null\n  }\n  return value\n}\n";

test("a null call through a guard, a value-less end, a relay, its copy or a body's call takes its fallback (rows 2, 3)", () => {
  for (const source of [
    `${OR_NONE}let ignored = orNone(3)\nsay orNone(null) otherwise "guest", instant\nexit\n`,
    'function firstOf(value) {\n  if value != null {\n    return value\n  }\n}\nlet ignored = firstOf(3)\nsay firstOf(null) otherwise "guest", instant\nexit\n',
    `${OR_NONE}function outer(value) {\n  return orNone(value)\n}\nlet ignored = outer(3)\nsay outer(null) otherwise "guest", instant\nexit\n`,
    `${OR_NONE}function outer(value) {\n  let kept = orNone(value)\n  return kept\n}\nlet ignored = outer(3)\nsay outer(null) otherwise "guest", instant\nexit\n`,
    `${OR_NONE}function greet {\n  say orNone(null) otherwise "guest", instant\n}\nlet ignored = orNone(3)\ngreet()\nexit\n`,
  ]) {
    const { plan, diagnostics, checks } = planned(main(source));
    assert.deepEqual({ diagnostics, checks }, { diagnostics: [], checks: [] }, source);
    assert.deepEqual(ran(plan), { said: ["guest"], failure: null }, source);
  }
});

test("a function with one call answered in one environment: a store's warning in its body stands with its check (row 3)", () => {
  const source =
    'function showPic(code) {\n  let pic = null\n  if code != null {\n    pic = "received/${code}"\n  }\n  pic = load "image.${code}", default: null\n  say pic otherwise "none", instant\n}\nshowPic("a")\nexit\n';
  const { plan, diagnostics, stores } = planned(main(source));
  assert.deepEqual(
    { diagnostics, stores },
    { diagnostics: ["TSV041@6"], stores: ["typeCheck@main.tease:6 null|string"] },
  );
  assert.deepEqual(ran(plan), { said: ["none"], failure: null });
  assert.deepEqual(ran(plan, [{ key: "image.a", value: "x" }]), { said: ["x"], failure: null });
  assert.deepEqual(ran(plan, [{ key: "image.a", value: 4 }]), { said: [], failure: "TSR058@6" });
  // (the gate the environment lifts is listed as lifted: the route answers no second time)
  const request = coreRequest(main(source))!;
  const { gates } = coreGates(request);
  assert.ok(
    gates.length > 0 && gates.every((gate) => gate.lift !== undefined),
    JSON.stringify(gates),
  );
  // (a call of it in another function's body: the caller's environment answers it, a relay, and the gate lifts)
  const relayed = source.replace(
    'showPic("a")\n',
    'function show(code) {\n  showPic(code)\n}\nshow("a")\n',
  );
  assert.deepEqual(planned(main(relayed)).diagnostics, ["TSV041@6"]);
  // (two live calls in one environment: the answer over all calls stays deferred, so main's refusal stands)
  const twice = source.replace('showPic("a")\n', 'showPic("a")\nshowPic("a")\n');
  for (const mode of MODES)
    assert.equal(
      inMode(mode, () => publishedRoute(main(twice), ["hostValue"])).plan,
      "outside",
      JSON.stringify(mode),
    );
  // (#6116: a diagnostic that reads a load of a key written as text keeps main's refusal)
  const declared =
    'let base: string = load("slot", default: "text")\nfunction keep(v) {\n  let n = v\n  n = load("slot", default: null)\n  say "${n}"\n}\nkeep(2)\nexit\n';
  for (const mode of MODES)
    assert.equal(
      inMode(mode, () => publishedRoute(main(declared), ["hostValue"])).plan,
      "outside",
      JSON.stringify(mode),
    );
});

test("an argument read from a list's element binds its values; a missing element stops the run at the read (step 3b)", () => {
  // (V30 §16, r4-501: the call is answered as `showPic("b")` is)
  const show = (list: string) =>
    `function showPic(code) {\n  let pic = null\n  if code != null {\n    pic = "received/\${code}"\n  }\n  pic = load "image.\${code}", default: null\n  say pic otherwise "none", instant\n}\nlet parts = "${list}".split(" ")\nshowPic(parts[1])\nexit\n`;
  const { plan, diagnostics, stores } = planned(main(show("a b")));
  assert.deepEqual(
    { diagnostics, stores },
    { diagnostics: ["TSV041@6"], stores: ["typeCheck@main.tease:6 null|string"] },
  );
  assert.deepEqual(ran(plan), { said: ["none"], failure: null });
  assert.deepEqual(ran(plan, [{ key: "image.b", value: "x" }]), { said: ["x"], failure: null });
  assert.deepEqual(ran(plan, [{ key: "image.b", value: 4 }]), { said: [], failure: "TSR058@6" });
  assert.deepEqual(ran(planned(main(show("a"))).plan), { said: [], failure: "TSR025@10" });
});

test("a store into a parameter its function never reads owes no check (step 3b row 2)", () => {
  // (ADR 0021 rule 1.5: `data` is each call's argument and nothing reads it; the load keeps its own repair, V30 §25)
  const unread =
    'function send(data, files) {\n  say "sent", instant\n  return ""\n}\nlet r = send({a: load("k", default: 0)}, [])\nlet s = send({a: 1}, ["f"])\nexit\n';
  const { plan, diagnostics, checks, stores } = planned(main(unread));
  assert.deepEqual({ diagnostics, stores }, { diagnostics: [], stores: [] });
  assert.deepEqual(checks.filter((check) => /^(repair|storageLoad\.type)@/u.test(check)).sort(), [
    "repair@main.tease:5 ",
    "storageLoad.type@main.tease:5 integer",
  ]);
  assert.deepEqual(ran(plan, [{ key: "k", value: "x" }]), {
    said: ["sent", "sent"],
    failure: null,
  });
});

test("a return in a function whose parameters all have a type takes its result's scalar check as a variable's (r4-504)", () => {
  const path =
    'function path {\n  return "p${load("k", default: 0)}/"\n}\nsay path(), instant\nexit\n';
  const { plan, stores } = planned(main(path));
  assert.deepEqual(stores, ["typeCheck@main.tease:2 string"]);
  // (V30 §25: a saved value of another kind takes the load's default)
  assert.deepEqual(ran(plan, [{ key: "k", value: "x" }]), { said: ["p0/"], failure: null });
});

test("such a return keeps #2667's refusal for an unknown part, a check below the root or of no scalar, an untyped parameter (r4-504)", () => {
  for (const source of [
    // (#6193: the global's open element is decided by the fallback; V30 says Ada)
    'global choices: list = ["Ada", null]\nfunction get {\n  return choices[0] otherwise fromJson(hostValue, default: 0)\n}\nsay "${get()}", instant\nexit\n',
    // (a written `list?` global's open element has no node in the return to show it; V30 says Mira)
    'global entries: list? = ["Mira"]\nfunction pick {\n  return entries otherwise [load("alt", default: 4)]\n}\nsay "${pick()[0]}", instant\nexit\n',
    // (a range is V30 §13's program-control type, no scalar)
    'function rounds {\n  return 1..=load("k", default: 3)\n}\nfor i in rounds() {\n  say "${i}", instant\n}\nexit\n',
    'function path(tag) {\n  return "p${load("k", default: 0)}/"\n}\nsay path(1), instant\nexit\n',
  ])
    for (const mode of MODES)
      assert.equal(
        inMode(mode, () => publishedRoute(main(source), ["hostValue"])).plan,
        "outside",
        `${source}\n${JSON.stringify(mode)}`,
      );
});

test("an omitted argument takes its default alone in its environment, not the answer over all calls (row 3)", () => {
  const source =
    'function pick(n = "abc") {\n  return n\n}\nlet ignored = pick(3)\nsay "${pick().length}", instant\nexit\n';
  const { plan, diagnostics } = planned(main(source));
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(ran(plan), { said: ["3"], failure: null });
});

test("a function that reads its own result over all calls, or stores outside its own variables, keeps main's answer", () => {
  // (`f(null)` returns the integer `f(3)` gave: an environment that bound `a` to null there would call it text)
  for (const [source, line] of [
    [
      'let last = null\nfunction f(a) {\n  if a == null {\n    return last\n  }\n  return a\n}\nlast = f(3)\nlet t: string = f(null) otherwise "guest"\nsay t, instant\nexit\n',
      9,
    ],
    [
      'let seen = null\nfunction f(a) {\n  if a == null {\n    return seen\n  }\n  seen = a\n  return a\n}\nlet ignored = f(3)\nlet t: string = f(null) otherwise "guest"\nsay t, instant\nexit\n',
      10,
    ],
  ] as const) {
    const { plan, diagnostics } = planned(main(source));
    // (the store's warning and the fallback's, as main gives them)
    assert.deepEqual(diagnostics, [`TSV041@${line}`, `TSV041@${line}`], source);
    assert.deepEqual(ran(plan), { said: [], failure: `TSR058@${line}` }, source);
  }
});

test("an error a call's environment gives, in the body or at the caller's use of its result, is published (rows 2, 3)", () => {
  for (const [source, codes] of [
    [
      'function sizeOf(value) {\n  return value.length\n}\nsay "${sizeOf(5)}", instant\nexit\n',
      ["TSV043@2"],
    ],
    // (a text return under a condition: only `r("b")`'s environment gives it, V30 §§5, 11)
    [
      'function r(v) {\n  if v is string {\n    return v + "!"\n  }\n  return v > 0\n}\nsay "${r("a")}"\nif r(2) {\n  say "yes"\n}\nif r("b") {\n  say "no"\n}\nexit\n',
      ["TSV043@11"],
    ],
  ] as const)
    for (const mode of MODES) {
      const { plan, diagnostics } = inMode(mode, () => publishedRoute(main(source), ["hostValue"]));
      assert.deepEqual(
        { plan, codes: diagnostics.map((d) => `${d.code}@${d.span.start.line + 1}`) },
        { plan: null, codes },
        `${source}\n${JSON.stringify(mode)}`,
      );
    }
});

test("a nullable load into the integer from a call gives the store error and no gate", () => {
  const files = main(
    `${CARRY}let ignored = carry(null)\nlet n = carry(3)\nn = load("k", default: null)\nsay "\${n}"\nexit\n`,
  );
  for (const mode of MODES) {
    const { plan, diagnostics } = inMode(mode, () => publishedRoute(files, ["hostValue"]));
    assert.deepEqual(
      {
        plan,
        errors: diagnostics
          .filter((d) => d.severity === DiagnosticSeverity.Error)
          .map((d) => `${d.code}@${d.span.start.line + 1}`),
      },
      { plan: null, errors: ["TSV041@7"] },
      JSON.stringify(mode),
    );
  }
  const request = coreRequest(files)!;
  const census = coreScreenCensus(request);
  assert.deepEqual(
    { gates: census.gates, sites: census.sites },
    { gates: coreGates(request).gates, sites: [] },
  );
});

/** A program can be indexed more than once. Keep each program in the order it was first indexed. */
function indexedPrograms(t: TestContext): Set<CoreProgram> {
  const programs = new Set<CoreProgram>();
  const { index } = CoreProgram.prototype;
  t.mock.method(CoreProgram.prototype, "index", function (this: CoreProgram) {
    programs.add(this);
    index.call(this);
  });
  return programs;
}

test("when only the base screen uses environments, both dispatches retry with their combined work apart", (t) => {
  const programs = indexedPrograms(t);
  const files = main(
    `let z = {length: 9}\nsay z.length\n${CARRY}say carry(3)\nlet u: integer | string = 3\nlet x = u\nsay x\nexit\n`,
  );
  for (const mode of MODES) {
    programs.clear();
    inMode(mode, () => publishedRoute(files, ["hostValue"]));
    const [owned, screen, ...retries] = programs;
    assert.ok(owned && screen);
    assert.equal(owned.work.charged("environments"), false);
    assert.equal(screen.work.charged("environments"), true);
    const previous = owned.work.whole + screen.work.whole;
    assert.deepEqual(
      retries.map(({ environments, work }) => [
        environments,
        work.apartCounts().get("environmentAttempt"),
      ]),
      [
        [false, previous],
        [false, previous],
      ],
      JSON.stringify(mode),
    );
  }
});

test("the analysis that types a default's open field `null` has an allowance of its own, runs too where the one before it runs out of work, and counts that one once (#8305)", (t) => {
  const programs = indexedPrograms(t);
  const files = main(
    'let v = load("k", default: [{a: 1, n: null}, {a: 2}])\nlet t = 0\nt += v[0].n otherwise 0\nsay t\nexit\n',
  );
  const asked = main(
    'let v = load("k", default: [{a: 1, n: null}, {a: 2}])\nfunction twice(q) { return q }\nlet a = twice(1)\nlet b = twice("x")\nsay a\nsay v[0].n otherwise 0\nexit\n',
  );
  for (const mode of MODES) {
    programs.clear();
    inMode(mode, () => publishedRoute(files, []));
    const [open, closed] = [...programs].map(({ work }) => work.total);
    assert.ok(open! > closed!, JSON.stringify(mode));
    for (const limit of [open!, closed!]) {
      programs.clear();
      const { plan } = inMode(mode, () => publishedRoute(files, [], limit));
      assert.ok(plan !== null && plan !== "outside", JSON.stringify(mode));
      const [first, second, ...rest] = [...programs].map(({ work }) => work);
      assert.ok(first && second && rest.length === 0, JSON.stringify(mode));
      assert.equal(second.apartCounts().get("earlierAnalyses"), first.whole, JSON.stringify(mode));
    }
    assert.equal(inMode(mode, () => publishedRoute(files, [], closed! - 1)).plan, null);
    // one whose last unit goes to a known value the compiler asks after the route's answer
    programs.clear();
    inMode(mode, () => publishedRoute(asked, []));
    const [whole] = [...programs].map(({ work }) => work.total);
    const { plan } = inMode(mode, () => publishedRoute(asked, [], whole! - 1));
    assert.ok(plan !== null && plan !== "outside", JSON.stringify(mode));
  }
});

test("a retry after an outside copy counts each dispatch once, including both base screens (#6463)", (t) => {
  const programs = indexedPrograms(t);
  const files = main(
    "let o = {v: 0}\nfunction put(w: object) {\n  o = w\n}\nput(hostValue)\n" +
      `let z = {length: 9}\nsay z.length\n${CARRY}say carry(3)\nlet u: integer | string = 3\nlet x = u\nsay x\nexit\n`,
  );
  for (const mode of MODES) {
    programs.clear();
    inMode(mode, () => publishedRoute(files, ["hostValue"]));
    const work = [...programs].map((p) => p.work);
    const own = work.map(
      (w) =>
        w.whole -
        (w.apartCounts().get("environmentAttempt") ?? 0) -
        (w.apartCounts().get("earlierAnalyses") ?? 0),
    );
    const first = own.slice(0, 4).reduce((a, b) => a + b, 0);
    const prior = first + own[4]! + own[5]!;
    assert.deepEqual(
      work
        .slice(4)
        .map(
          (w) =>
            w.apartCounts().get("earlierAnalyses") ?? w.apartCounts().get("environmentAttempt"),
        ),
      [first, undefined, prior, prior],
      JSON.stringify(mode),
    );
  }
});

test("environments used only by the census's own questions do not start a retry", (t) => {
  const programs = indexedPrograms(t);
  const request = coreRequest(
    main('function pair(a, b) {\n  return a + b\n}\nsay pair(1, 2)\nsay pair("x", "y")\nexit\n'),
  )!;
  for (const mode of MODES) {
    programs.clear();
    const census = inMode(mode, () => coreScreenCensus(request));
    assert.ok(census.sites.length > 0);
    const [root] = programs;
    assert.ok(root?.work.charged("environments"));
    for (const { work } of programs)
      assert.equal(work.apartCounts().has("environmentAttempt"), false);
  }
});

test("a save takes each call's own kind: text fits a text field, an integer there is V30's compile error", () => {
  const save = (other: string, name: string) =>
    main(
      `${CARRY}let ignored = carry(${other})\nlet old = load("k", default: {p: {level: 0, name: ""}})\nsave {p: {level: 1, name: carry(${name})}} as "k"\nexit\n`,
    );
  const { plan, diagnostics } = planned(save("3", '"Ada"'));
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(ran(plan), { said: [], failure: null });
  for (const mode of MODES) {
    const { plan: none, diagnostics: errors } = inMode(mode, () =>
      publishedRoute(save('"x"', "3"), ["hostValue"]),
    );
    assert.deepEqual(
      { plan: none, errors: errors.map((d) => `${d.code}@${d.span.start.line + 1}`) },
      { plan: null, errors: ["TSV041@7"] },
      JSON.stringify(mode),
    );
  }
});

test("named arguments bind by name, in any order (C1)", () => {
  const source =
    'function pick(first, second) {\n  let copy = first\n  return copy\n}\nlet ignored = pick(first: 3, second: 4)\nsay pick(second: 3, first: null) otherwise "guest", instant\nexit\n';
  const { plan, diagnostics } = planned(main(source));
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(ran(plan), { said: ["guest"], failure: null });
});

test("two files' functions of one name are each their own declaration (C1), and a fraction widens every call (C2)", () => {
  const hold = "function hold(a) {\n  let copy = a\n  return copy\n}\n";
  const files: SourceFile[] = [
    {
      path: "main.tease",
      source: `${hold}let n = hold(2)\nn = load("k", default: 0)\nsay "\${n}"\ncall "annex.tease"\nexit\n`,
    },
    {
      path: "annex.tease",
      source: `${hold}let m = hold(2)\nm = load("j", default: 0)\nsay "\${m}"\nlet w = hold(0.5)\nend\n`,
    },
  ];
  // (main's hold has integer calls alone; annex's widens to a number)
  assert.deepEqual(planned(files).stores, [
    "typeCheck@annex.tease:6 number",
    "typeCheck@main.tease:6 integer",
  ]);
});

test("a widened call's warning names the parameter another call's fraction widens, as the answer over all calls does", () => {
  const shake = "function shake(a) {\n  let copy = a\n  return copy\n}\n";
  for (const [source, at] of [
    [`${shake}let k: integer = shake(3)\nlet w = shake(0.5)\nexit\n`, "TSV041@5 'shake(3)'"],
    [
      `${shake}let speed = 1\nspeed = speed * 1.5\nlet w = shake(speed)\nlet n = shake(2)\nrepeat n {\n  say "x", instant\n}\nexit\n`,
      "TSV011@9 'n'",
    ],
  ] as const) {
    const [code, name] = at.split(" ");
    const { diagnostics } = publishedRoute(main(source), ["hostValue"]);
    assert.deepEqual(
      diagnostics.map((d) => `${d.code}@${d.span.start.line + 1}`),
      [code],
      source,
    );
    assert.ok(
      diagnostics[0]!.message.endsWith(
        `${name} gets its value from a parameter of a function called from more than one place.`,
      ),
      diagnostics[0]!.message,
    );
  }
});

test("a body that writes its parameter, or a written parameter type, gives V30's errors in every mode", () => {
  for (const [source, error] of [
    [
      'function reset(a) {\n  a = null\n  return a\n}\nlet ignored = reset("x")\nsay "${reset(3) + 1}", instant\nexit\n',
      "TSV043@6",
    ],
    [
      'function widen(a: number) {\n  let c = a\n  return c\n}\nlet n = widen(3)\nrepeat n {\n  say "x", instant\n}\nexit\n',
      "TSV011@6",
    ],
  ] as const)
    for (const mode of MODES) {
      const { plan, diagnostics } = inMode(mode, () => publishedRoute(main(source), ["hostValue"]));
      assert.deepEqual(
        {
          plan,
          errors: diagnostics
            .filter((d) => d.severity === DiagnosticSeverity.Error)
            .map((d) => `${d.code}@${d.span.start.line + 1}`),
        },
        { plan: null, errors: [error] },
        `${source}\n${JSON.stringify(mode)}`,
      );
    }
});

test("N environments beside N member reads take index steps in proportion to N: each reads its root's lanes (#6170)", () => {
  const steps = (n: number) =>
    analyseCore(
      coreRequest(
        main(
          Array.from(
            { length: n },
            (_, i) => `function f${i}(v) {\n  let c = v\n  return c\n}\n`,
          ).join("") +
            Array.from(
              { length: n },
              (_, i) =>
                `let r${i} = f${i}(${i})\nlet o${i} = {a: ${i}}\nsay "\${r${i}} \${o${i}.a}", instant\n`,
            ).join("") +
            "exit\n",
        ),
      )!,
    ).budget.counts.get("indexSteps");
  // (equal steps for each 8 functions more: no term of environments times read families)
  assert.equal(steps(24)! - steps(16)!, steps(16)! - steps(8)!);
});

test("calls with equal inputs share one environment: other sites, unread arguments and values of one kind add none (C2)", () => {
  const units = (calls: (i: number) => string, k: number) =>
    analyseCore(
      coreRequest(
        main(
          `function pick(a, b) {\n  let copy = a\n  return copy\n}\n${Array.from({ length: k }, (_, i) => `let x${i} = ${calls(i)}\n`).join("")}exit\n`,
        ),
      )!,
    ).budget.counts.get("environments");
  const unread = ["1", '"x"', "true", "2.5", "null"];
  for (const [what, calls] of [
    ["equal inputs", () => "pick(null, 1)"],
    ["unread arguments", (i: number) => `pick(null, ${unread[i % unread.length]})`],
    ["values of one kind", (i: number) => `pick(${i}, 0)`],
  ] as const) {
    const one = units(calls, 1);
    assert.ok(one !== undefined && one > 0, what);
    assert.equal(units(calls, unread.length + 1), one, what);
  }
});

test("at every work limit below a compile's least, both entry points refuse it with one TSC012 and no plan (C7)", () => {
  const files = main(
    `${CARRY}let ignored = carry(3)\nsay carry(null) otherwise "guest", instant\nexit\n`,
  );
  const counts = analyseCore(coreRequest(files)!).budget.counts;
  assert.ok((counts.get("applications") ?? 0) > 0 && (counts.get("environments") ?? 0) > 0);
  const entries = [
    (limit: number) =>
      compileProjectWithBackend(
        files,
        { globals: ["hostValue"], typeAnalysisWorkLimit: limit },
        CORE_BACKEND,
      ),
    (limit: number) =>
      compileProject(files, { globals: ["hostValue"], typeAnalysisWorkLimit: limit }),
  ];
  for (const compile of entries) {
    let [low, high] = [1, 1 << 24];
    assert.ok(compile(high).plan !== null);
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (compile(middle).plan !== null) high = middle;
      else low = middle + 1;
    }
    for (const limit of sampled(Array.from({ length: low - 1 }, (_, i) => i + 1))) {
      const result = compile(limit);
      assert.deepEqual(
        { codes: result.diagnostics.map((d) => d.code), planned: result.plan !== null },
        { codes: ["TSC012"], planned: false },
        `${limit} of ${low}`,
      );
    }
  }
});
