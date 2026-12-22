// The image requests on the candidate route (#3103): `takePhoto` (V30 §33, §41 "Image tags") and `askImage` (V30 §20),
// their answers stored and used as today's compiler runs them, each image given and none (the camera unavailable, a
// skip), their arguments as today's checker takes them, the request `askImage` opens, and what the route refuses by name.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { normalizeColor } from "../../../src/color.js";
import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { GeneratedSessionView } from "../../../src/runtime/chain/host-operations.js";
import {
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { emittedBuild, emittedSession, firstStop } from "../../helpers/type-core/emitted-build.js";
import { answers, sitedIn } from "../../helpers/type-core/one-answer.js";
import { checksOf } from "../../helpers/type-core/type-core-candidate-setup.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const OPTIONS = { globals: ["hostValue"] };
const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
/** Host values for each operand form: text, a number, `null`, tags, and lists `captureTags` refuses. */
const DOMAIN: readonly SerializableRuntimeValue[] = [
  "x",
  2,
  null,
  list("bedroom", "punishment: 4"),
  list(1),
  list("not a tag!"),
  list(),
];
/** `askImage`'s too: a boolean, and an image filter of each option. */
const IMAGE_DOMAIN: readonly SerializableRuntimeValue[] = [
  ...DOMAIN,
  true,
  list(".png"),
  list("image/png"),
];
const PHOTO = "captured-media:photo:1";
// (the trusted store vouches for every photo the run takes and every image the player gives)
const MEDIA = { capturedMedia: { holds: () => true } };

/**
 * The answer to a waiting action: a photo taken or an image given, else the camera unavailable or the request skipped
 * (`given` false).
 */
function completion(action: GeneratedSessionView["foregroundAction"], given: boolean) {
  if (action?.kind === "interaction" && action.interactionKind === "image")
    return {
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: "image",
      payload: given ? { kind: "image", reference: PHOTO } : { kind: "skip" },
    };
  if (action?.kind !== "capture") return null;
  return {
    actionId: action.actionId,
    actionKind: "capture",
    payload: given
      ? { kind: "captured", media: { kind: "image", reference: PHOTO } }
      : { kind: "unavailable", reason: "denied" },
  };
}

/**
 * A run of `plan` with `hostValue`, each image request answered: how it ends, an answer it refused (a skip of a request
 * that allows none), what it said and the Stage's image.
 */
function answered(
  plan: InstructionPlan,
  hostValue: SerializableRuntimeValue,
  given: boolean,
): string {
  const { events: first, session } = firstStop(plan, { globals: { hostValue } });
  const events = [...first];
  let refused = "";
  for (let n = 0; session.view().status === "waiting" && n < 4; n += 1) {
    const request = completion(session.view().foregroundAction, given);
    if (request === null) break;
    const done = session.completeAction(request, MEDIA);
    if (done.outcome.kind !== "completed") {
      refused = ` ${done.outcome.kind}`;
      break;
    }
    events.push(...done.events, ...session.run().events);
  }
  const failure = events.find((event) => event.kind === "runtimeFailure");
  const said = events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  return `${session.view().status}${refused} ${failure ? `${failure.code}@${failure.span.start.offset}` : "-"} [${said.join(" | ")}] ${JSON.stringify(session.inspectState().state.stageImage ?? null)}`;
}

/**
 * The runs a source can tell apart: over `DOMAIN`, or `IMAGE_DOMAIN` for an `askImage`, where it reads the host global,
 * else one; an image and none.
 */
const runs = (plan: InstructionPlan, source: string): string[] =>
  (source.includes("hostValue")
    ? source.includes("askImage")
      ? IMAGE_DOMAIN
      : DOMAIN
    : [null]
  ).flatMap((hostValue) => [answered(plan, hostValue, true), answered(plan, hostValue, false)]);

/** A compile's diagnostics as `severity code «site»`. */
function diagnosed(
  source: string,
  diagnostics: readonly {
    severity: string;
    code: string;
    span: { start: { offset: number }; end: { offset: number } };
  }[],
): string[] {
  return diagnostics.map(
    (d) => `${d.severity} ${d.code} «${source.slice(d.span.start.offset, d.span.end.offset)}»`,
  );
}

/**
 * A row: its source, today's diagnostics and the route's answer, each stated before either compiler runs: diagnostics
 * as `severity code «site»`, or the route's refusal as `what «site»`. Where both plan, the route carries today's checks
 * and its runs are today's.
 */
type Row = readonly [source: string, today: readonly string[], route: readonly string[] | string];

function rows(cases: readonly Row[]): void {
  for (const [body, own, routed] of cases) {
    const source = `${body}\nexit\n`;
    const files = [{ path: "main.tease", source }];
    const current = compileProject(files, OPTIONS);
    assert.deepEqual(diagnosed(source, current.diagnostics), own, `${body}: today`);
    for (const mode of HELD_MODES) {
      const at = `${body} [${mode.name}]`;
      let compiled;
      try {
        compiled = mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
      } catch (error) {
        if (!(error instanceof CandidateOutsideSlice)) throw error;
        assert.equal(
          `${error.what} «${source.slice(error.site.start, error.site.end)}»`,
          routed,
          at,
        );
        continue;
      }
      assert.deepEqual(diagnosed(source, compiled.diagnostics), routed, at);
      if (own.some((line) => line.startsWith("error "))) continue;
      assert.ok(current.plan !== null && compiled.plan !== null, at);
      const carried = new Set(checksOf(compiled.plan));
      assert.deepEqual(
        checksOf(current.plan).filter((check) => !carried.has(check)),
        [],
        `${at}: today's checks`,
      );
      assert.deepEqual(runs(compiled.plan, source), runs(current.plan, source), `${at}: runs`);
    }
  }
}

/** A row both compilers plan without a diagnostic. */
const plans = (source: string): Row => [source, [], []];
/** A row whose route answer is today's one error (#3971). */
const erred = (source: string, today: string): Row => [source, [today], [today]];
const TAKEN = "an argument that its built-in checks";

test("takePhoto plans as today's, with today's checks and runs, for each operand form it takes", () => {
  rows(
    [
      "let p = takePhoto()\nshowImage p",
      "takePhoto()",
      "showImage takePhoto()",
      "let p: string? = takePhoto()\nshowImage p",
      'let p = takePhoto()\nif p != null {\n  showImage p\n  say "got ${p}"\n}',
      'let p = takePhoto()\nif p == null {\n  say "none"\n}',
      'let p = takePhoto() otherwise "a.png"\nlet q: string = p\nshowImage q',
      'let p = takePhoto()\nsay "got ${p}"',
      'let p = takePhoto()\nsave p as "photo"',
      "function f(v) {\n  return v\n}\nlet p = takePhoto()\nshowImage f(p)",
      "function g {\n  return takePhoto()\n}\nshowImage g()",
      "let p = takePhoto()\np = null\nshowImage p",
      'let p = takePhoto(tags: ["bedroom", "punishment: 4"])\nshowImage p',
      'let level = 3\nlet p = takePhoto(tags: ["bedroom", "punishment: ${level}"])',
      // (a repeated tag, V30 §41: it counts once, as `tests/runtime/media/photo-tags.test.ts` shows)
      'takePhoto(tags: ["a", "a: 1"])',
      "takePhoto(tags: [])",
      "takePhoto(tags: hostValue)",
      'takePhoto(tags: [hostValue, "b"])',
      'let t = ["bedroom"]\ntakePhoto(tags: t)',
      'function g(t) {\n  return takePhoto(tags: t)\n}\nshowImage g(["a"])',
      "if hostValue is string {\n  takePhoto(tags: [hostValue])\n}",
      // (tags a function gives, read before the capture is requested: `tests/runtime/media/photo-tags.test.ts`)
      'function m {\n  say "m"\n  return ["bedroom"]\n}\nlet p = takePhoto(tags: m())\nsay "after"',
    ].map(plans),
  );
  // #6358 tracks the extra warning for the list at the same store.
  const warnings = ["warning TSV041 «hostValue»", "warning TSV041 «hostValue»"];
  rows([["let t: string[] = hostValue\ntakePhoto(tags: t)", warnings, warnings]]);
});

test("takePhoto's answer is text or null: today's error where it does not fit, at the call or at its use", () => {
  rows([
    ["let p: string = takePhoto()", ["error TSV041 «takePhoto()»"], ["error TSV041 «takePhoto()»"]],
    [
      "let p: integer = takePhoto()",
      ["error TSV041 «takePhoto()»"],
      ["error TSV041 «takePhoto()»"],
    ],
    [
      "let p: integer? = takePhoto()",
      ["error TSV041 «takePhoto()»"],
      ["error TSV041 «takePhoto()»"],
    ],
    [
      'let p: string = ""\np = takePhoto()',
      ["error TSV041 «takePhoto()»"],
      ["error TSV041 «takePhoto()»"],
    ],
    ['let p = takePhoto()\nlet q = p + "x"', ["error TSV043 «p»"], ["error TSV043 «p»"]],
    plans('let p = takePhoto()\nif p != null {\n  let q = p + "x"\n}'),
    // (the corpus's form: a written `string?` declared `null`, then the answer)
    plans("let p: string? = null\np = takePhoto()\nshowImage p"),
    plans("let p = null\np = takePhoto()\nshowImage p"),
  ]);
  // A later possible null makes the inferred place optional (ADR 0021 rule 1.2, #3771), and the Stage shows none.
  const later = 'let p = ""\np = takePhoto()\nshowImage p\nexit\n';
  answers(later, { plan: true, diagnostics: [] }, (plan) => {
    assert.equal(answered(plan, null, true), `halted - [] ${JSON.stringify(PHOTO)}`);
    assert.equal(answered(plan, null, false), "halted - [] null");
  });
});

/** The places an image request's answer decides by its first store (ADR 0021 rules 1.1, 1.6), each with a later integer. */
const DECIDERS: Readonly<Record<string, (call: string) => readonly [source: string, at: string]>> =
  {
    direct: (call) => [`let p = ${call}\np = 1\nsay p`, "1"],
    copy: (call) => [`let p = ${call}\nlet q = p\nq = 2\nsay q`, "2"],
    element: (call) => [`let ps = [${call}]\nps[0] = 3\nsay "done"`, "3"],
    list: (call) => [`let ps = [${call}]\nps = [4]\nsay "done"`, "4"],
    property: (call) => [`let box = { p: ${call} }\nbox.p = 5\nsay "done"`, "5"],
    "declared null": (call) => [`let p = null\np = ${call}\np = 6\nsay p`, "6"],
    fallback: (call) => [`let p = ${call} otherwise "a.png"\np = 7\nsay p`, "7"],
  };
// (a skippable askImage's answer, `string?` as takePhoto's; one that is never `null` makes the fallback's TSV062 too)
const DECIDING_CALLS: readonly string[] = ["takePhoto()", 'askImage("Q", allowSkip: true)'];

test("a later store of another kind into a place the answer decided is today's error at that store", () => {
  const cases: Row[] = [];
  for (const make of Object.values(DECIDERS))
    for (const call of DECIDING_CALLS) {
      const [source, at] = make(call);
      cases.push([source, [`error TSV041 «${at}»`], [`error TSV041 «${at}»`]]);
    }
  rows(cases);
});

test("outside data stored into a place takePhoto's answer decided keeps today's check (#3844)", () => {
  const warned = ["warning TSV041 «hostValue»"];
  rows([
    ["let p = takePhoto()\np = hostValue\nshowImage p", warned, warned],
    ["let p = takePhoto()\nlet q = p\nq = hostValue\nshowImage q", warned, warned],
    ["let p = null\np = takePhoto()\np = hostValue\nshowImage p", warned, warned],
    ["let p: string? = takePhoto()\np = hostValue\nshowImage p", warned, warned],
  ]);
});

test("takePhoto rejects known invalid tags (V30 §41)", () => {
  rows([
    erred('let s = "bedroom"\ntakePhoto(tags: s)', "error TSV043 «s»"),
    erred("takePhoto(tags: [1, 2])", "error TSV043 «[1, 2]»"),
    erred('takePhoto(tags: ["a", null])', 'error TSV043 «["a", null]»'),
    erred('takePhoto(tags: ["not a tag!"])', 'error TST005 «"not a tag!"»'),
    erred('takePhoto(tags: ["a: 1", "a: 2"])', 'error TST004 «"a: 2"»'),
  ]);
});

test("a takePhoto tags: operand none of whose values it takes is today's error (V30 §41); one it does not take otherwise is refused at the operand", () => {
  rows([
    // Only the guard or fallback establishes that the tags fit (#3728).
    ["let t: string[]? = hostValue\nif t != null {\n  takePhoto(tags: t)\n}", [], `${TAKEN} «t»`],
    [
      'let t: string[]? = hostValue\ntakePhoto(tags: t otherwise ["room"])',
      [],
      `${TAKEN} «t otherwise ["room"]»`,
    ],
  ]);
});

test("a tags: list read from a place is judged by the place's element kinds, empty or not, read directly or carried", () => {
  rows([
    // (a place whose elements are no texts, or not only texts: refused at the operand, where today errs)
    ["let t = [1]\nt = []\ntakePhoto(tags: t)", ["error TSV043 «t»"], `${TAKEN} «t»`],
    ["let t: integer[] = []\ntakePhoto(tags: t)", ["error TSV043 «t»"], `${TAKEN} «t»`],
    [
      'let t: string?[] = []\nt = ["room"]\ntakePhoto(tags: t)',
      ["error TSV043 «t»"],
      `${TAKEN} «t»`,
    ],
    [
      "let t: integer[] = [1]\nt = hostValue\ntakePhoto(tags: t)",
      ["error TSV043 «t»"],
      `${TAKEN} «t»`,
    ],
    ["let t = [1]\nt = []\nlet u = t\ntakePhoto(tags: u)", ["error TSV043 «u»"], `${TAKEN} «u»`],
    [
      "let o = { t: [1] }\no.t = []\ntakePhoto(tags: o.t)",
      ["error TSV043 «o.t»"],
      `${TAKEN} «o.t»`,
    ],
    [
      "let t: integer[] = hostValue\nlet u = t\ntakePhoto(tags: u)",
      ["error TSV043 «u»"],
      `${TAKEN} «u»`,
    ],
    [
      "let h: integer[] = hostValue\nlet l = [h]\ntakePhoto(tags: l[0])",
      ["error TSV043 «l[0]»"],
      `${TAKEN} «l[0]»`,
    ],
    [
      "let h: integer[][] = hostValue\nfor t in h {\n  takePhoto(tags: t)\n}",
      ["error TSV043 «t»"],
      `${TAKEN} «t»`,
    ],
  ]);
});

test("takePhoto accepts tags from text lists and empty untyped lists", () => {
  rows(
    [
      "let t: string[] = []\ntakePhoto(tags: t)",
      "let t = []\ntakePhoto(tags: t)",
      'let t = ["a"]\nt = []\ntakePhoto(tags: t)',
      'let t: string[] = ["a"]\nlet u = t\ntakePhoto(tags: u)',
      'let o = { t: ["a"] }\ntakePhoto(tags: o.t)',
    ].map(plans),
  );
});

test("askImage plans as today's, with today's checks and runs, for each argument form it takes", () => {
  rows(
    [
      'let p = askImage("Show me")\nshowImage p\nsay "got ${p}"',
      'let p = askImage(message: "Show me")\nshowImage p',
      "let p = askImage(allowFile: true)\nshowImage p",
      'let n = 3\nlet p = askImage("Show me ${n}")',
      'let q = "Q"\nlet p = askImage(q)',
      "let p = askImage(3)",
      "let p = askImage(hostValue)",
      'let p = askImage("Q", hint: "Attach a photo")',
      'let p = askImage("Q", hint: hostValue)',
      'let p = askImage("Q", allowCamera: false)',
      'let p = askImage("Q", allowCamera: true, allowFile: false)',
      // (one source read from a variable: both plan, and the request fails with TSR052 as it opens)
      'let f = false\nlet p = askImage("Q", allowCamera: f, allowFile: false)',
      'let p = askImage("Q", allowFile: hostValue)',
      'let p = askImage("Q", allowSkip: true)\nif p == null {\n  say "skipped"\n} else {\n  showImage p\n}',
      'let p = askImage("Q", allowSkip: false)\nlet t = p + "x"\nsay t',
      'let p = askImage("Q")\nlet t = p + "x"\nsay t',
      'let p: string = askImage("Q", allowSkip: (false))',
      'let p = askImage("Q", allowSkip: true) otherwise "none.png"\nlet q: string = p\nshowImage q',
      'let p = askImage("Q", allowSkip: hostValue)\nsay "${p}"',
      'let p: string? = askImage("Q", allowSkip: true)\nshowImage p',
      'let p = askImage("Q", types: [".png", ".jpg"])',
      'let p = askImage("Q", types: [".png"], mime: ["image/png"])',
      'let t = [".png"]\nlet p = askImage("Q", types: t)',
      'let t: string[] = []\nlet p = askImage("Q", types: t)',
      'let p = askImage("Q", types: hostValue)',
      'let p = askImage("Q", mime: hostValue)',
      'let p = askImage("Q", types: [hostValue, ".png"])',
      'let e = "png"\nlet p = askImage("Q", types: [".${e}"])',
      // (a text in parentheses or computed is checked as the request opens, on both: TSR052)
      'let p = askImage("Q", types: [("png")])',
      'let p = askImage bubble(color: "#336699") ("Q")',
      'let p = askImage prose ("Show me your setup", hint: "Attach a photo")',
      'let p = askImage bubble(color: hostValue) ("Q")',
      'showImage askImage("Q")',
      'let p = askImage("Q")\nlet n = p.length',
      'let ps = [askImage("Q"), askImage("R", allowSkip: true)]\nsay "${ps[0]} ${ps[1]}"',
      'function g {\n  return askImage("Q")\n}\nshowImage g()',
      'function f(v) {\n  return v\n}\nlet p = askImage("Q", allowSkip: true)\nshowImage f(p)',
      'let p = null\np = askImage("Q")\nshowImage p',
      'askImage("Q")',
      'if askImage("Q", allowSkip: true) == null {\n  say "none"\n}',
    ].map(plans),
  );
});

test("askImage checks optional answers, stored values and presentation arguments", () => {
  const warned = ["warning TSV041 «hostValue»"];
  rows([
    [
      'let p = askImage("Q", allowSkip: true)\nlet t = p + "x"',
      ["error TSV043 «p»"],
      ["error TSV043 «p»"],
    ],
    ...['askImage("Q", allowSkip: true)', 'askImage("Q", allowSkip: b)'].map((call): Row => [
      `let b = true\nlet p: string = ${call}`,
      [`error TSV041 «${call}»`],
      [`error TSV041 «${call}»`],
    ]),
    [
      'let p: integer = askImage("Q")',
      ['error TSV041 «askImage("Q")»'],
      ['error TSV041 «askImage("Q")»'],
    ],
    ['let p = askImage("Q")\np = 1', ["error TSV041 «1»"], ["error TSV041 «1»"]],
    // (an answer that is never `null`: its fallback never runs, V30 §18)
    [
      'let p = askImage("Q") otherwise "x"',
      ['warning TSV062 «otherwise "x"»'],
      ['warning TSV062 «otherwise "x"»'],
    ],
    // The answer decides the place checked at the later store (#3844).
    ['let p = askImage("Q")\np = hostValue\nshowImage p', warned, warned],
    [
      'let pics: string[] = ["a"]\npics[0] = askImage("Q", allowSkip: true)',
      ['error TSV041 «askImage("Q", allowSkip: true)»'],
      ['error TSV041 «askImage("Q", allowSkip: true)»'],
    ],
    // (a presentation's known values: the shared check after the analysis, V30 §37)
    ...['"nope"', "c"].map((color): Row => [
      `let c = "nope"\nlet p = askImage bubble(color: ${color}) ("Q")`,
      [`error TSC008 «${color}»`],
      [`error TSC008 «${color}»`],
    ]),
  ]);
});

test("askImage's answer is text, or also null unless allowSkip: is left out or written false", () => {
  // A skippable answer may be null, so it is a compile error in a place of text that holds no null (V30 §13, §20);
  // the route warns and checks the store.
  const call = 'askImage("Q", allowSkip: true)';
  for (const [body, at] of [
    [`let pics: string[] = [${call}]`, call],
    [`let pics: string[] = []\npics = [${call}]`, call],
    [`let pics: string[][] = [[${call}]]`, call],
    [`let pics: string dict = dict{ "pic": ${call} }`, call],
    [`let pic = ${call}\nlet pics: string[] = [pic]`, "[«pic»]"],
  ]) {
    const source = `${body}\nexit\n`;
    answers(source, { plan: false, diagnostics: sitedIn(source, `error TSV041 ${at}`) });
  }
});

test("askImage plans a computed presentation and rejects invalid arguments (V30 §20)", () => {
  // The presentation is evaluated before the arguments.
  const computed = 'let p = askImage prose(font: escapeMarkup("a")) (max(1, 2))\nexit\n';
  answers(computed, { plan: true, diagnostics: [] }, (plan) =>
    assert.deepEqual(
      [answered(plan, null, true), answered(plan, null, false)],
      ["halted - [2] null", "waiting invalidPayload - [2] null"],
    ),
  );
  rows([
    erred("let p = askImage([1, 2])", "error TSV040 «[1, 2]»"),
    erred('let q = ["a"]\nlet p = askImage(q)', "error TSV040 «q»"),
    erred('let p = askImage("Q", hint: ["a"])', 'error TSV040 «["a"]»'),
    erred('let p = askImage("Q", allowCamera: "yes")', 'error TSV043 «"yes"»'),
    erred('let b = 1\nlet p = askImage("Q", allowCamera: b)', "error TSV043 «b»"),
    erred('let p = askImage("Q", allowSkip: "no")', 'error TSV043 «"no"»'),
    erred('let p = askImage("Q", types: ".png")', 'error TSV043 «".png"»'),
    erred('let p = askImage("Q", types: [1])', "error TSV043 «[1]»"),
  ]);
});

test("an askImage argument none of whose values it takes is today's error (V30 §20); a filter list read from a place or a filter value it cannot take is refused at the argument, and both sources written false at the call", () => {
  const refused = (source: string, today: string, at: string): Row => [
    source,
    [today],
    `${TAKEN} «${at}»`,
  ];
  rows([
    // (a list read from a place, which may be empty: its elements' kind proves no bad element, refused, #3971)
    refused('let t = [1]\nlet p = askImage("Q", types: t)', "error TSV043 «t»", "t"),
    // (a value check no rule of V30 or ADR 0021 makes a compile error: refused, #2720)
    refused('let p = askImage("Q", types: [])', "error TSV043 «[]»", "[]"),
    refused('let p = askImage("Q", types: ["jpg"])', 'error TSV043 «"jpg"»', '["jpg"]'),
    refused(
      'let p = askImage("Q", mime: ["text/plain"])',
      'error TSV043 «"text/plain"»',
      '["text/plain"]',
    ),
    // (a filter from a load of no written type: refused, where today plans and the request checks it as it opens)
    ['let s = load("k", default: hostValue)\nlet p = askImage("Q", types: s)', [], `${TAKEN} «s»`],
    ...[
      'askImage("Q", allowCamera: false, allowFile: false)',
      'askImage("Q", allowCamera: (false), allowFile: false)',
    ].map((call): Row => [
      `let p = ${call}`,
      [`error TSV043 «${call}»`],
      `this call expression «${call}»`,
    ]),
  ]);
});

/** Each plan of a source: today's and the route's in each held mode, which plans it. */
function eachPlan(source: string, check: (plan: InstructionPlan) => void): void {
  const files = [{ path: "main.tease", source: `${source}\nexit\n` }];
  const today = compileProject(files, OPTIONS);
  assert.ok(today.plan, `${source}: today`);
  check(today.plan);
  for (const mode of HELD_MODES) {
    const compiled = mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
    assert.ok(compiled.plan, `${source} [${mode.name}]`);
    check(compiled.plan);
  }
}

/** A session of `plan` restored from `save`, which it saves again as written. */
function restored(plan: InstructionPlan, save: string): GeneratedRuntimeSession {
  const loaded = restoreGeneratedSession(emittedBuild(plan), save);
  assert.equal(loaded.exportSave(), save);
  return loaded;
}

/** An answer these tests give a waiting interaction: a text, an image, or a skip. */
type Answer =
  | { readonly kind: "submittedText"; readonly submittedText: string }
  | { readonly kind: "image"; readonly reference: string }
  | { readonly kind: "skip" };

/** The waiting interaction answered with `payload`, and the run after it: the events of both. */
function answer(session: GeneratedRuntimeSession, payload: Answer): GeneratedEvent[] {
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "interaction");
  const done = session.completeAction(
    {
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: action.interactionKind,
      payload,
    },
    MEDIA,
  );
  assert.equal(done.outcome.kind, "completed");
  return [...done.events, ...session.run().events];
}

const said = (events: readonly { readonly kind: string }[]): string[] =>
  events.flatMap((event) => (event.kind === "say" && "text" in event ? [String(event.text)] : []));

test("the request askImage opens holds its arguments as written, its question in its mode, through saves", () => {
  const source =
    'let p = askImage bubble(color: askText("Color?")) (hint: askText("Hint?"), allowCamera: false, types: [".PNG"], message: askText("Question?"), mime: ["image/png"], allowSkip: true) otherwise "fallback.png"\nshowImage p\nsave p as "photo"';
  eachPlan(source, (plan) => {
    let session = emittedSession(plan);
    let events: readonly GeneratedEvent[] = session.run().events;
    // (the presentation's options first, then the arguments in source order, V30 §20)
    for (const [question, text] of [
      ["Color?", "#336699"],
      ["Hint?", "Upload one"],
      ["Question?", "Please upload"],
    ] as const) {
      assert.deepEqual(said(events), [question]);
      session = restored(plan, session.exportSave());
      events = answer(session, { kind: "submittedText", submittedText: text });
    }
    const action = session.view().foregroundAction;
    assert.ok(action?.kind === "interaction" && action.interactionKind === "image");
    assert.deepEqual(action.ui, {
      kind: "image",
      question: "Please upload",
      hint: "Upload one",
      allowCamera: false,
      allowFile: true,
      allowSkip: true,
      types: [".PNG"],
      mime: ["image/png"],
      accessibleName: { kind: "localizedDefault", key: "answer" },
    });
    const asked = events.find((event) => event.kind === "say");
    assert.ok(asked?.kind === "say");
    assert.equal(asked.presentation?.kind, "bubble");
    assert.equal(asked.presentation?.color, normalizeColor("#336699"));
    const save = session.exportSave();
    for (const [payload, value] of [
      [{ kind: "image", reference: PHOTO }, PHOTO],
      [{ kind: "skip" }, "fallback.png"],
    ] as const) {
      const saved = restored(plan, save);
      answer(saved, payload);
      const { state } = saved.inspectState();
      assert.equal(state.stageImage, value);
      assert.deepEqual(state.scriptStorage, [{ key: "photo", value }]);
    }
  });
});

test("an askImage argument of a kind it cannot take, from the host or stored data, fails when the request opens", () => {
  // (each argument read before a question asked after it, so that the run fails past a save taken there)
  const wrong: readonly (readonly [string, SerializableRuntimeValue, string])[] = [
    ["message", list("question"), "TSR021"],
    ["hint", list("hint"), "TSR021"],
    ["allowCamera", "false", "TSR052"],
    ["allowFile", null, "TSR052"],
    ["allowSkip", 1, "TSR052"],
    ["types", true, "TSR052"],
    ["types", list(), "TSR052"],
    ["types", list(1), "TSR052"],
    ["types", list("png"), "TSR052"],
    ["mime", "image/png", "TSR052"],
    ["mime", list(), "TSR052"],
    ["mime", list("text/plain"), "TSR052"],
  ];
  for (const [field, value, code] of wrong)
    // (a stored value of no written type, as the host's, where the argument takes one: a typed load gives its default
    // for another kind, a filter from such a load is refused by name, as takePhoto's tags are, and an absent key loads
    // the host's `null` again)
    for (const origin of field === "types" || field === "mime" || value === null
      ? ["host"]
      : (["host", "stored"] as const)) {
      const after = field === "hint" ? "message" : "hint";
      const setup = origin === "stored" ? 'let s = load("k", default: hostValue)\n' : "";
      const read = origin === "stored" ? "s" : "hostValue";
      const options =
        origin === "host"
          ? { globals: { hostValue: value } }
          : {
              globals: { hostValue: null },
              scriptStorage: value === null ? [] : [{ key: "k", value }],
            };
      eachPlan(
        `${setup}let p = askImage(${field}: ${read}, ${after}: askText("Resume?"))`,
        (plan) => {
          const first = emittedSession(plan, "release", options);
          assert.deepEqual(said(first.run().events), ["Resume?"], `${field} ${origin}`);
          const saved = restored(plan, first.exportSave());
          const ended = answer(saved, { kind: "submittedText", submittedText: "Resume" });
          const failure = ended.find((event) => event.kind === "runtimeFailure");
          assert.equal(
            failure?.kind === "runtimeFailure" ? failure.code : null,
            code,
            `${field} ${origin}`,
          );
          assert.equal(saved.view().foregroundAction, null);
        },
      );
    }
});

test("a presentation's options are no property names: a record parsed later keeps the order it has without them", () => {
  // (the route orders a parsed record's fields by the names the program writes, #3789; `color` is a presentation option)
  const tail =
    'let o = { b: 1 }\no = { b: 2, kind: "z", color: "x" }\nlet r = fromJson(hostValue, default: o)\nsay toJson(r)';
  const hostValue = '{"b": 4, "color": "c", "kind": "k"}';
  for (const mode of HELD_MODES) {
    const said = ['askImage bubble(color: "#336699") ("Q")', 'askImage("Q")'].map((call) => {
      const files = [{ path: "main.tease", source: `let p = ${call}\n${tail}\nexit\n` }];
      const compiled = mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
      assert.ok(compiled.plan, `${call} [${mode.name}]`);
      return answered(compiled.plan, hostValue, true);
    });
    assert.equal(said[0], said[1], mode.name);
  }
});
