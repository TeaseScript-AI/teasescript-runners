// A `say` used as a value on the candidate route (#3104): its operands judged as the statement's, its value the message
// handle, taken at the positions `HANDLE_POSITIONS` (`src/type-inference/core/slice-syntax/handle-positions.ts`) lists, a
// message's `text` read as text (the accepted record's r4-467), and played as V30 §37 says; every other use refused by
// name (#4478).

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend, type ProjectDiagnostic } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { restoreGeneratedSession } from "../../../src/runtime/chain/session.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { spanIn } from "../../helpers/type-core-answer-pairs.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles-publication.js";
import { emittedBuild, emittedSession, firstStop } from "../../helpers/type-core/emitted-build.js";

type Files = readonly { readonly path: string; readonly source: string }[];
type At = readonly [code: string, at: string];

const OPTIONS = { globals: ["hostValue"] };
const HOSTS: readonly SerializableRuntimeValue[] = [1, "x", null];
const L = 'let line = say "A", instant\n';
const HOST = 'speaker host { displayName: "Host" }\n';

const main = (source: string): Files => [{ path: "main.tease", source: `${source}\nexit\n` }];
/** The host values a source's runs take: each of `HOSTS` where it reads the host value, else one. */
const hostsOf = (files: Files): readonly SerializableRuntimeValue[] =>
  files.some((file) => file.source.includes("hostValue")) ? HOSTS : HOSTS.slice(0, 1);

/**
 * A run as V30 states it: its events (`say <text>`, `update <message> <text>`) and its end, `halted` unless it waits
 * (`waiting`) or fails with a code at a text.
 */
interface Ran {
  readonly events: readonly string[];
  readonly end?: "waiting" | { readonly fails: string; readonly at: string };
}

/**
 * What the route gives a source, stated before it runs: a plan with its warnings (`spanIn`'s form; an issue's number
 * where an existing difference of every kind, not this change's, decides them) and its run, the same for each host
 * value or one per host value; errors, no plan; or a refusal with its reason at a text.
 */
type Expected =
  | { readonly warnings: readonly At[] | `#${number}`; readonly run: Ran }
  | { readonly warnings: readonly At[] | `#${number}`; readonly runs: readonly Ran[] }
  | { readonly errors: readonly At[] }
  | { readonly refused: string; readonly at: string };

/** A run as `routed` gives it: its events, and its end or its failure's code at its span. */
type RunAnswer =
  | { readonly events: readonly string[]; readonly end: string }
  | { readonly events: readonly string[]; readonly fails: string };

/** A plan's run with a host value: its events and how it ends. */
function ran(plan: InstructionPlan, hostValue: SerializableRuntimeValue): RunAnswer {
  const result = firstStop(plan, { globals: { hostValue } });
  const events = result.events.flatMap((event) =>
    event.kind === "say"
      ? [`say ${event.text}`]
      : event.kind === "messageUpdated"
        ? [`update ${event.messageId} ${event.text}`]
        : [],
  );
  const failure = result.events.find((event) => event.kind === "runtimeFailure");
  if (failure?.kind === "runtimeFailure")
    return {
      events,
      fails: `${failure.code}@${failure.span.start.offset}:${failure.span.end.offset}`,
    };
  return { events, end: result.status };
}

const spans = (diagnostics: readonly ProjectDiagnostic[]) =>
  diagnostics.map((d) => `${d.code}@${d.span.start.offset}:${d.span.end.offset}`);

/** The route's answer to `files` (`publishedRoute`): its refusal, its errors, or its warnings and each host value's run. */
function routed(files: Files): { readonly answer: unknown; readonly warnings?: readonly string[] } {
  const { plan, diagnostics, outside, at } = publishedRoute(files, OPTIONS.globals);
  if (plan === "outside") return { answer: { refused: outside, at: `${at!.start}:${at!.end}` } };
  if (plan === null)
    return { answer: { errors: spans(diagnostics.filter((d) => d.severity === "error")) } };
  return {
    answer: { runs: hostsOf(files).map((hostValue) => ran(plan, hostValue)) },
    warnings: spans(diagnostics.filter((d) => d.severity !== "error")),
  };
}

/** `expected` in the shape `routed` gives, its texts placed in `files`' main source. */
function placed(files: Files, expected: Expected): ReturnType<typeof routed> {
  const source = files[0]!.source;
  const at = (text: string): string => {
    const { start, end } = spanIn(source, text);
    return `${start}:${end}`;
  };
  const coded = (list: readonly At[]) => list.map(([code, text]) => `${code}@${at(text)}`);
  if ("refused" in expected) return { answer: { refused: expected.refused, at: at(expected.at) } };
  if ("errors" in expected) return { answer: { errors: coded(expected.errors) } };
  const runs = "run" in expected ? hostsOf(files).map(() => expected.run) : expected.runs;
  return {
    answer: {
      runs: runs.map(({ events, end }) =>
        end === undefined || end === "waiting"
          ? { events, end: end ?? "halted" }
          : { events, fails: `${end.fails}@${at(end.at)}` },
      ),
    },
    ...(typeof expected.warnings === "string" ? {} : { warnings: coded(expected.warnings) }),
  };
}

const says = (...events: string[]): Ran => ({ events });
const QUIET = [] as const;

// (each row's answer by V30 §8, §12, §13, §37 and ADR 0021 rules 1.5 and 1.7, stated before the route runs)
const ROWS: readonly (readonly [name: string, files: Files, expected: Expected])[] = [
  // the value, its operands judged as the statement's
  ["a let's start value", main(L), { warnings: QUIET, run: says("say A") }],
  ["bounded", main('let line = say("A", instant)'), { warnings: QUIET, run: says("say A") }],
  [
    "written",
    main('let line: messageHandle = say("A", instant)'),
    { warnings: QUIET, run: says("say A") },
  ],
  [
    "paced",
    main('let line = say "A", 2 s'),
    { warnings: QUIET, run: { events: ["say A"], end: "waiting" } },
  ],
  ["smart pacing", main('let line = say "A"'), { warnings: QUIET, run: says("say A") }],
  [
    "a presentation",
    main('let line = say bubble() ("Plain", instant)'),
    { warnings: QUIET, run: says("say Plain") },
  ],
  [
    "unskippable",
    main('let line = say unskippable ("Wait", instant)'),
    { warnings: QUIET, run: says("say Wait") },
  ],
  [
    "a speaker",
    main(`${HOST}let line = say as host "A", instant`),
    { warnings: QUIET, run: says("say A") },
  ],
  [
    "an outside value shown",
    main("let line = say hostValue, instant"),
    { warnings: QUIET, runs: [says("say 1"), says("say x"), says("say null")] },
  ],
  [
    "an outside pacing",
    main('let line = say "A", hostValue'),
    {
      warnings: [["TSV078", "hostValue"]],
      run: { events: [], end: { fails: "TSR050", at: 'say "A", hostValue' } },
    },
  ],
  [
    "an outside colour",
    main('let line = say bubble(color: hostValue) ("Plain", instant)'),
    { warnings: QUIET, run: says("say Plain") },
  ],
  // (#3279: an outside operand inside a shown text warns, as the statement's does)
  [
    "an interpolated outside value",
    main('let line = say "n ${hostValue}", instant'),
    { warnings: "#3279", runs: [says("say n 1"), says("say n x"), says("say n null")] },
  ],
  [
    "a rejected colour",
    main('let line = say "[color=nope]x[/color]", instant'),
    { errors: [["TSC008", '"[color=nope]x[/color]"']] },
  ],
  [
    "a text pacing",
    main('let line = say "A", "x"'),
    { refused: "an operand its instruction does not take", at: '"x"' },
  ],
  // (a pacing known to be negative, written or read, is the statement's error, V30 §35)
  [
    "a written negative pacing",
    main('let line = say "A", -((0.4 ms))'),
    { errors: [["TSV011", "-((0.4 ms))"]] },
  ],
  [
    "a known negative pacing",
    main('let d = -1 s\nlet line = say "A", d'),
    { errors: [["TSV011", 'say "A", «d»']] },
  ],
  // (a read of a written union, shown or as the pacing, as the statement takes it)
  [
    "a union shown",
    main("let text: integer | string = 1\nlet line = say text, instant"),
    { warnings: QUIET, run: says("say 1") },
  ],
  [
    "a union pacing",
    main('let pace: duration | integer = 1 s\nlet line = say "A", pace'),
    { warnings: QUIET, run: { events: ["say A"], end: "waiting" } },
  ],
  // the positions
  [
    "a plain store into a variable",
    main('let line = null\nline = say "A", instant'),
    { warnings: QUIET, run: says("say A") },
  ],
  [
    "the same message",
    main(`${L}let b = line\nif line == b {\n  say "same"\n}`),
    { warnings: QUIET, run: says("say A", "say same") },
  ],
  [
    "another message",
    main(`${L}let b = say "B", instant\nif line != b {\n  say "other"\n}`),
    { warnings: QUIET, run: says("say A", "say B", "say other") },
  ],
  [
    "a say value as an operand",
    main('let a = say "A", instant\nif say("B", instant) == a {\n  say "same"\n}'),
    { warnings: QUIET, run: says("say A", "say B") },
  ],
  [
    "parentheses",
    main('let line = (say "A", instant)\nline.text = "B"\nif (line) == (line) {\n  say "same"\n}'),
    { warnings: QUIET, run: says("say A", "update 1 B", "say same") },
  ],
  [
    "an identity call",
    main(
      'function keep(m) {\n  return m\n}\nlet line = say("A", instant)\nlet copy = keep(line)\ncopy.text = "B"',
    ),
    { warnings: QUIET, run: says("say A", "update 1 B") },
  ],
  [
    "a global",
    main('global g = null\ng = say "A", instant\nif g != null {\n  g.text = "B"\n}'),
    { warnings: QUIET, run: says("say A", "update 1 B") },
  ],
  [
    "a loop's new message",
    main(`${L}repeat 2 {\n  line = say "B", instant\n  line.text += "!"\n}`),
    { warnings: QUIET, run: says("say A", "say B", "update 2 B!", "say B", "update 4 B!") },
  ],
  // a message's text
  ["a text read", main(`${L}say line.text`), { warnings: QUIET, run: says("say A", "say A") }],
  [
    "a say value's own text",
    main('say say("A", instant).text'),
    { warnings: QUIET, run: says("say A", "say A") },
  ],
  [
    "a text read into text",
    main(`${L}let t: string = line.text\nsay t`),
    { warnings: QUIET, run: says("say A", "say A") },
  ],
  [
    "its length",
    main(`${L}let k: integer = line.text.length\nsay k`),
    { warnings: QUIET, run: says("say A", "say 1") },
  ],
  [
    "text joined",
    main(`${L}say line.text + "!"`),
    { warnings: QUIET, run: says("say A", "say A!") },
  ],
  [
    "text compared",
    main(`${L}if line.text == "A" {\n  say "a"\n}`),
    { warnings: QUIET, run: says("say A", "say a") },
  ],
  [
    "text into a whole number",
    main(`${L}let n: integer = line.text`),
    { errors: [["TSV041", "line.text"]] },
  ],
  ["a store", main(`${L}line.text = "B"`), { warnings: QUIET, run: says("say A", "update 1 B") }],
  [
    "an empty store",
    main(`${L}line.text = ""`),
    { warnings: QUIET, run: says("say A", "update 1 ") },
  ],
  ["the same text", main(`${L}line.text = "A"`), { warnings: QUIET, run: says("say A") }],
  [
    "interpolated text",
    main(`${L}let n = 3\nline.text = "Strokes: \${n}"`),
    { warnings: QUIET, run: says("say A", "update 1 Strokes: 3") },
  ],
  [
    "an append",
    main(`${L}line.text += "."\nsay line.text`),
    { warnings: QUIET, run: says("say A", "update 1 A.", "say A.") },
  ],
  [
    "through a copy",
    main(`${L}let b = line\nb.text = "C"\nsay line.text`),
    { warnings: QUIET, run: says("say A", "update 1 C", "say C") },
  ],
  [
    "in a block, with an outside value",
    main(
      'if hostValue == 1 {\n  let m = say prose() ("A", instant)\n  m.text += "."\n  m.text = "B ${hostValue}"\n}',
    ),
    { warnings: "#3279", runs: [says("say A", "update 1 A.", "update 1 B 1"), says(), says()] },
  ],
  [
    "a written parameter",
    main('function upd(m: messageHandle) {\n  m.text = "B"\n}\nsay "x"'),
    { warnings: QUIET, run: says("say x") },
  ],
  [
    "a written parameter in a list",
    main('function keep(m: messageHandle) {\n  let xs = [m]\n}\nsay "x"'),
    { warnings: QUIET, run: says("say x") },
  ],
  [
    "outside data a test narrows",
    main(
      "if hostValue is messageHandle {\n  say hostValue.text\n  let copy = hostValue\n  say copy.text\n}",
    ),
    { warnings: QUIET, run: says() },
  ],
  [
    "a store into outside data a test narrows",
    main('if hostValue is messageHandle {\n  hostValue.text = "x"\n}'),
    { warnings: [["TSV043", "hostValue.text"]], run: says() },
  ],
  [
    "an object's text",
    main('let o = { text: "t" }\no.text = "u"\nsay o.text'),
    { warnings: QUIET, run: says("say u") },
  ],
  // (#4479: the null warning inside a `!= null` guard at a store through a member, which every kind meets)
  [
    "may be null, guarded",
    main(
      'let m = null\nif hostValue == 1 {\n  m = say "A", instant\n}\nif m != null {\n  m.text = "B"\n}',
    ),
    { warnings: "#4479", runs: [says("say A", "update 1 B"), says(), says()] },
  ],
  [
    "the converted Teases' shape",
    main(
      'let n = 0\nlet line = null\nrepeat 3 {\n  n += 1\n  if line == null {\n    line = say bubble() ("Count: ${n}", instant)\n  } else {\n    line.text = "Count: ${n}"\n  }\n  line.text += "."\n}',
    ),
    {
      warnings: "#4479",
      run: says(
        "say Count: 1",
        "update 1 Count: 1.",
        "update 1 Count: 2",
        "update 1 Count: 2.",
        "update 1 Count: 3",
        "update 1 Count: 3.",
      ),
    },
  ],
  [
    "may be null",
    main('let m = null\nif hostValue == 1 {\n  m = say "A", instant\n}\nm.text = "B"'),
    { errors: [["TSV043", '«m.text» = "B"']] },
  ],
  [
    "a store of a text into a written handle",
    main('let line: messageHandle? = null\nline = "x"'),
    { errors: [["TSV041", '"x"']] },
  ],
  [
    "a say value's text as a target",
    main('say("A", instant).text = "B"'),
    { errors: [["TSP002", 'say("A", instant)«».text']] },
  ],
  [
    "a switch on a handle",
    main('let a = say "A", instant\nlet b = a\nswitch b {\n  case a {\n    say "same"\n  }\n}'),
    { errors: [["TSV047", "case «a»"]] },
  ],
  // a copy in a collection, a member, a parameter or a result names the same message, and a store into its text is
  // judged as through the variable (#4478)
  ["shown", main(`${L}say line`), { warnings: QUIET, run: says("say A", "say <message 1>") }],
  [
    "a text stored through a list's element",
    main('let xs = [say("A", instant)]\nxs[0].text = "B"'),
    { warnings: QUIET, run: says("say A", "update 1 B") },
  ],
  [
    "a text stored through an object's member",
    main(`${L}let o = { m: line }\no.m.text = "B"`),
    { warnings: QUIET, run: says("say A", "update 1 B") },
  ],
  [
    "a text stored through a parameter",
    main(`function upd(m) {\n  m.text = "B"\n}\n${L}upd(line)`),
    { warnings: QUIET, run: says("say A", "update 1 B") },
  ],
  [
    "a text stored through a result",
    main('function mk {\n  return say("A", instant)\n}\nlet h = mk()\nh.text = "B"'),
    { warnings: QUIET, run: says("say A", "update 1 B") },
  ],
  [
    "a number stored through a list's element",
    main('let xs = [say("A", instant)]\nxs[0].text = 5'),
    { errors: [["TSV041", "xs[0].text = «5»"]] },
  ],
  [
    "outside data stored through a parameter",
    main(`function upd(m) {\n  m.text = hostValue\n}\n${L}upd(line)`),
    {
      warnings: [["TSV041", "m.text = «hostValue»"]],
      runs: [
        { events: ["say A"], end: { fails: "TSR058", at: "m.text = «hostValue»" } },
        says("say A", "update 1 x"),
        { events: ["say A"], end: { fails: "TSR058", at: "m.text = «hostValue»" } },
      ],
    },
  ],
  ["a number stored", main(`${L}line.text = 5`), { errors: [["TSV041", "line.text = «5»"]] }],
];

test("a say value is a message handle at the positions the route takes it, and runs as V30 §37 says; elsewhere it is refused", () => {
  const failing: string[] = [];
  for (const [name, files, expected] of ROWS)
    for (const mode of HELD_MODES) {
      const { answer, warnings } = mode.run(() => routed(files));
      // (warnings an issue's existing difference decides are not this change's to state)
      const got =
        "warnings" in expected && typeof expected.warnings === "string"
          ? { answer }
          : { answer, warnings };
      const wanted = placed(files, expected);
      if (JSON.stringify(got) !== JSON.stringify(wanted))
        failing.push(
          `${name} [${mode.name}]: ${JSON.stringify(got)}, not ${JSON.stringify(wanted)}`,
        );
    }
  assert.deepEqual(failing, []);
});

test("a say value shows as the say statement shows it: its speaker, presentation and skipping", () => {
  for (const say of [
    'say bubble() ("Plain", instant)',
    'say unskippable "Wait", 2 s',
    'say as host prose() "A", instant',
  ]) {
    const shown = (source: string) => {
      const plan = compileProjectWithBackend(main(`${HOST}${source}`), OPTIONS, CORE_BACKEND).plan!;
      const { events } = firstStop(plan);
      // (the events as shown, without the source spans the `let` moves)
      return JSON.stringify(events, (key, value: unknown) => (key === "span" ? undefined : value));
    };
    assert.deepEqual(shown(`let line = ${say}`), shown(say), say);
  }
});

test("a message changed after a save is the one restored, also through a collection, a member or a parameter", () => {
  for (const source of [
    `${L}wait 1 s\nline.text = "B"`,
    'let xs = [say("A", instant)]\nwait 1 s\nxs[0].text = "B"',
    `${L}let o = { m: line }\nwait 1 s\no.m.text = "B"`,
    `function upd(m) {\n  wait 1 s\n  m.text = "B"\n}\n${L}upd(line)`,
  ]) {
    const plan = compileProjectWithBackend(main(source), OPTIONS, CORE_BACKEND).plan!;
    const waiting = emittedSession(plan);
    waiting.run();
    assert.equal(waiting.view().status, "waiting", source);
    const save = waiting.exportSave();
    const restored = restoreGeneratedSession(emittedBuild(plan), save);
    assert.equal(restored.exportSave(), save, source);
    const resumed = [...restored.observeTime(1_000).events, ...restored.run().events];
    assert.deepEqual(
      resumed.flatMap((event) =>
        event.kind === "messageUpdated" ? [[event.messageId, event.text]] : [],
      ),
      [[1, "B"]],
      source,
    );
  }
});

/** The core analysis's value answer and contract answer at each named text, in both solver orders. */
function answered(source: string, texts: readonly string[]): string[] {
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null, source);
  return HELD_MODES.slice(0, 2).map((mode) => {
    const answers = mode.run(() => analyseCore(request));
    return texts
      .map((text) => {
        const { start, end } = spanIn(source, text);
        const node = answers.graph.nodes.find(
          (candidate) =>
            candidate.kind === "expression" &&
            candidate.span?.start.offset === start &&
            candidate.span.end.offset === end,
        );
        const answer = node === undefined ? null : answers.at(node);
        assert.ok(answer !== null && answer !== undefined, `${text} in ${source}`);
        const tags = (items: readonly { readonly tag: string }[]) =>
          items.map((item) => item.tag).join("|");
        const contract =
          answer.place === null
            ? "-"
            : tags(answers.place(answer.place.id, answer.place.path).contract.kinds);
        return `${text}: ${tags(answer.items)} / ${contract}`;
      })
      .join("; ");
  });
}

test("a message's text is text on the value side and in the contract, from the one held receiver decision, in both orders", () => {
  const cases: readonly (readonly [source: string, texts: readonly string[], expected: string])[] =
    [
      // (the value side, and the contract side through the stores into a variable)
      [`${L}let n: integer = line.text\nexit\n`, ["line.text"], "line.text: string / string"],
      // (the contract side alone: a written parameter's member)
      [
        "function t(m: messageHandle) {\n  return m.text\n}\nexit\n",
        ["m.text"],
        "m.text: string / string",
      ],
      // (a say value's own text: its value, and its contract through a variable it is stored into)
      [
        'let t = say("A", instant).text\nsay t\nexit\n',
        ['say("A", instant).text', "say «t»"],
        'say("A", instant).text: string / -; say «t»: string / string',
      ],
      // (outside data a test narrows: no decision is held at a host key; its copy's is)
      [
        "if hostValue is messageHandle {\n  say hostValue.text\n  let copy = hostValue\n  say copy.text\n}\nexit\n",
        ["hostValue.text", "copy.text"],
        "hostValue.text: unknown / unknown; copy.text: string / string",
      ],
      // (an untyped parameter called from two sites, each with a message)
      [
        `${L}function f(k) {\n  say k.text\n}\nf(line)\nf(line)\nexit\n`,
        ["k.text"],
        "k.text: string / string",
      ],
      // (a handle round a loop)
      [
        'let a = say "A", instant\nlet b = a\nrepeat 2 {\n  a = b\n  b = a\n  b.text += "."\n}\nsay b.text\nexit\n',
        ["say «b.text»"],
        "say «b.text»: string / string",
      ],
      // (a receiver reached round a loop through records and a handle: its held decision, which its contract read anew
      // does not give)
      [
        'let line = say("A", instant)\nlet o = {m: {m: line}}\nrepeat 2 {\n  o = o.m\n}\nsay o.m.text\nexit\n',
        ["o.m.text"],
        "o.m.text: string / string",
      ],
      // (the receiver and member demands in one component)
      [
        'function f(flag: boolean) {\n  if flag {\n    return say("A", instant)\n  }\n  return f(true).text\n}\nsay f(false)\nexit\n',
        ["f(true).text"],
        "f(true).text: string / -",
      ],
      // (a receiver that may be a speaker: F19a's, also with both references in one component)
      [
        "function g(r: speaker | messageHandle) {\n  say r.text\n}\nexit\n",
        ["r.text"],
        "r.text: unknown / unknown",
      ],
      [
        'speaker narrator { text: "S" }\nfunction a(flag: boolean) {\n  if flag {\n    return say("A", instant)\n  }\n  return b(flag)\n}\nfunction b(flag: boolean) {\n  if flag {\n    return narrator\n  }\n  return a(flag).text\n}\nsay a(false)\nexit\n',
        ["a(flag).text"],
        "a(flag).text: unknown / -",
      ],
    ];
  for (const [source, texts, expected] of cases)
    assert.deepEqual(answered(source, texts), [expected, expected], source);
});
