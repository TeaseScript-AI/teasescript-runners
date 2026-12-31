import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import baseTest from "node:test";

import { compileProjectWithBackend } from "../../src/compiler.js";
import type { GeneratedEvent } from "../../src/runtime/chain/session.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../src/type-inference/core/backend.js";
import { planCheckList } from "../helpers/plan-checks.js";
import { HELD_MODES } from "../helpers/type-core-held-host.js";
import { refusedExpression } from "../helpers/type-core/refused-marker.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The compiled test runs from dist/tests; the tool lives in tools/ at the checkout root.
const probe = fileURLToPath(new URL("../../../tools/probe.mjs", import.meta.url));
const judge = fileURLToPath(new URL("../../../tools/probe/judge.mjs", import.meta.url));
const OPTIONS = { globals: ["hostValue"] };
// Each kind of event a probe run's session makes: a new kind does not compile here until it is listed.
const EVENT_KINDS = {
  say: true,
  messageUpdated: true,
  messageRemoved: true,
  exit: true,
  actionRequested: true,
  actionCompleted: true,
  playerTranscript: true,
  permanentButtonPressed: true,
  developerWarning: true,
  runtimeFailure: true,
  scriptStorageEdited: true,
} satisfies Record<GeneratedEvent["kind"], true>;
/** A case the route refuses whose creator also reads an error found before the type analysis. */
const BESIDE = {
  name: "beside",
  source: 'let chosen = "Vera"\nspeaker vera { firstName: chosen }\nsay vera.firstName\nexit\n',
};

/** A run, an answer and a line as the probe prints them (`tools/probe-route.mjs`'s header). */
interface Run {
  readonly input: string | number;
  readonly status?: string;
  readonly summary?: string;
  readonly events?: readonly string[];
  readonly checkpoints?: number;
  readonly answered?: number;
  readonly storage?: unknown;
  readonly threw?: string;
  readonly [field: string]: unknown;
}
interface Answer {
  readonly outcome: string;
  readonly runs?: readonly Run[];
  readonly [field: string]: unknown;
}
interface Line {
  readonly name: string;
  readonly route: Readonly<Record<string, Answer>>;
  readonly modes: readonly (readonly string[])[];
  readonly [field: string]: unknown;
}
/** A node of `--at`'s items. */
interface AtNode {
  readonly kind: string;
  readonly items: readonly string[];
  readonly marks: readonly string[];
  readonly routeBrings: Readonly<Record<string, boolean>>;
  readonly [field: string]: unknown;
}

/** The probe's run on a case file and, where given, a domain file, each written as JSON. */
function spawnRoute(cases: unknown, args: readonly string[], domain?: unknown) {
  const folder = mkdtempSync(join(tmpdir(), "probe-route-"));
  try {
    writeFileSync(join(folder, "cases.json"), JSON.stringify(cases));
    const domainArgs =
      domain === undefined
        ? []
        : (writeFileSync(join(folder, "domain.json"), JSON.stringify(domain)),
          ["--domain", join(folder, "domain.json")]);
    return spawnSync(
      process.execPath,
      [probe, "--route", ...args, ...domainArgs, "--cases", join(folder, "cases.json")],
      { encoding: "utf8", timeout: 60_000 },
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The probe's lines for a case file and, where given, a domain file. */
function probeLines(cases: unknown, args: readonly string[], domain?: unknown): Line[] {
  const child = spawnRoute(cases, args, domain);
  assert.equal(child.status, 0, child.stderr);
  return child.stdout
    .trim()
    .split("\n")
    .map((line) => {
      // EVIDENCE: invariant: the probe prints one JSON object of these fields per line; each assertion reads its own.
      const parsed = JSON.parse(line) as Line;
      return parsed;
    });
}

/** The record of `list` whose `key` is `value`, which must be there. */
function named<T extends Readonly<Record<string, unknown>>>(
  list: readonly T[],
  key: string,
  value: unknown,
): T {
  const found = list.find((each) => each[key] === value);
  assert.ok(found !== undefined, `no ${key} ${String(value)}`);
  return found;
}

/** An answer's runs, which it must have. */
function runsOf(answer: Answer | undefined): readonly Run[] {
  assert.ok(answer?.runs !== undefined, "the answer has runs");
  return answer.runs;
}

/** Each group of `modes` holds exactly the modes whose answers equal its members'. */
function assertGrouped(line: Line): void {
  assert.deepEqual(line.modes.flat().sort(), HELD_MODES.map((mode) => mode.name).sort());
  for (const a of HELD_MODES)
    for (const b of HELD_MODES)
      assert.equal(
        line.modes.some((group) => group.includes(a.name) && group.includes(b.name)),
        JSON.stringify(line.route[a.name]) === JSON.stringify(line.route[b.name]),
        `${a.name} / ${b.name}`,
      );
}

type Files = readonly { readonly path: string; readonly source: string }[];

/** `path:line:column` of an offset in `path`'s source, counted from 1. */
function placeOf(files: Files, path: string, offset: number): string {
  const before = (files.find((file) => file.path === path)?.source ?? "")
    .slice(0, offset)
    .split("\n");
  return `${path}:${before.length}:${(before.at(-1) ?? "").length + 1}`;
}

/**
 * The answer the probe prints for a compile, items and runs aside, from the compiler's own result; a refusal's reason
 * is the syntax screen's, the only refusal of the cases it is given, and no other diagnostic stands beside one.
 */
function expected(files: Files, compile: () => ReturnType<typeof compileProjectWithBackend>) {
  let compiled;
  try {
    compiled = compile();
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice)) throw error;
    const source = files.find((file) => file.path === error.path)?.source ?? "";
    return {
      outcome: "refused",
      refusal: {
        what: error.what,
        at: placeOf(files, error.path, error.site.start),
        text: source.slice(error.site.start, error.site.end),
        limit: error.limit,
        because: "(the syntax screen)",
      },
      shown: [],
    };
  }
  const diagnostics = compiled.diagnostics.map((d) => ({
    severity: d.severity,
    code: d.code,
    message: d.message,
    at: `${d.path}:${d.span.start.line + 1}:${d.span.start.column + 1}`,
    text: (files.find((file) => file.path === d.path)?.source ?? "").slice(
      d.span.start.offset,
      d.span.end.offset,
    ),
  }));
  return compiled.plan === null || diagnostics.some((d) => d.severity === "error")
    ? { outcome: "errors", diagnostics }
    : { outcome: "plan", diagnostics, checks: planCheckList(compiled.plan) };
}

/** An answer without its items and runs, which are checked apart. */
function bare(answer: Answer | undefined) {
  assert.ok(answer !== undefined);
  const { items: _items, runs: _runs, ...rest } = answer;
  return rest;
}

test("probe --route prints each case's answers in each of the route's modes, and no other compile's", () => {
  const cases = [
    {
      name: "plans",
      files: [{ path: "main.tease", source: "let n: integer = hostValue\nexit\n" }],
    },
    {
      name: "refused",
      files: [{ path: "main.tease", source: `let d = (${refusedExpression()}) s\nexit\n` }],
    },
    { name: "errors", files: [{ path: "main.tease", source: 'let n: integer = "x"\nexit\n' }] },
    {
      name: "second file",
      files: [
        { path: "main.tease", source: 'goto "rooms/hall.tease"\n' },
        {
          path: "rooms/hall.tease",
          source: `let n: integer = hostValue\nlet d = (${refusedExpression()}) s\nexit\n`,
        },
      ],
    },
  ];
  // (main.tease:1:18 is `hostValue`'s place in the first case; in the last, the same place is in the second file)
  const lines = probeLines(cases, ["--globals", "hostValue", "--at", "main.tease:1:18", "--run"]);
  assert.deepEqual(
    lines.map((line) => line.name),
    cases.map((each) => each.name),
  );
  for (const each of cases) {
    const line = named(lines, "name", each.name);
    assert.deepEqual(line.globals, ["hostValue"]);
    assert.equal("today" in line, false, each.name);
    for (const mode of HELD_MODES)
      assert.deepEqual(
        bare(line.route[mode.name]),
        expected(each.files, () =>
          mode.run(() => compileProjectWithBackend(each.files, OPTIONS, CORE_BACKEND)),
        ),
        `${each.name}, ${mode.name}`,
      );
    assertGrouped(line);
  }
  // (each case keeps its role: it plans, is refused by name, errors, or is refused in its second file)
  const outcomes = (line: Line) => Object.values(line.route).map((a) => a.outcome);
  const plans = named(lines, "name", "plans");
  assert.deepEqual(outcomes(plans), Array(4).fill("plan"));
  assert.deepEqual(outcomes(named(lines, "name", "refused")), Array(4).fill("refused"));
  assert.deepEqual(outcomes(named(lines, "name", "errors")), Array(4).fill("errors"));
  // (a case's own `globals` declares its names as `--globals` does, #6730)
  const own = named(probeLines([{ ...cases[0], globals: ["hostValue"] }], []), "name", "plans");
  assert.deepEqual(own.globals, ["hostValue"]);
  assert.deepEqual(outcomes(own), Array(4).fill("plan"));
  const second = named(lines, "name", "second file");
  for (const mode of HELD_MODES) {
    assert.equal(runsOf(plans.route[mode.name]).length, 1);
    // (the read of `hostValue`, to 1:27: one item, unknown, entering from outside there, ADR 0021 rule 1.7)
    assert.match(
      JSON.stringify(plans.route[mode.name]?.items),
      /\{"kind":"expression","end":"1:27","route":"\w+","items":\["unknown\|[^"]*\|ingress@0:17"\],/,
      mode.name,
    );
    assert.deepEqual(
      second.route[mode.name]?.items,
      [],
      `${mode.name}: no node there in main.tease`,
    );
    assert.match(
      JSON.stringify(second.route[mode.name]?.refusal),
      /"at":"rooms\/hall\.tease:2:10"/,
    );
  }
  for (const line of lines)
    for (const answer of Object.values(line.route))
      if (answer.outcome !== "plan") assert.equal(answer.runs, undefined, line.name);
  // (`--compare-route` reads the probe's output whole: compared with itself, nothing differs)
  const folder = mkdtempSync(join(tmpdir(), "probe-route-compare-"));
  try {
    const path = join(folder, "lines.jsonl");
    writeFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
    const compared = spawnSync(process.execPath, [probe, "--compare-route", path, path], {
      encoding: "utf8",
    });
    assert.deepEqual(
      [compared.status, compared.stdout],
      [0, "0 of 4 cases differ, 0 fail\n"],
      compared.stderr,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }

  const malformed = spawnRoute({ name: "not an array" }, []);
  assert.equal(malformed.status, 2);
  assert.match(malformed.stderr, /^--cases: a case file is a JSON array of cases\./);
});

test("probe --route gives each refusal's reason, the syntax screen's, its gate's or none named, and the errors a creator also reads, in its record and its line (#7834)", () => {
  const cases = [
    { name: "screen", source: `let a = ${refusedExpression()}\nexit\n` },
    { name: "gate", source: 'let s = "a"\ns += hostValue\nexit\n' },
    { name: "none named", source: 'let x = askText(askChoice [1, "a"])\nexit\n' },
    BESIDE,
  ];
  const reasons = {
    screen: "(the syntax screen)",
    gate: "an operation with an operand neither host data nor an unmarked integer (compound into let binding)",
    "none named": "(none named)",
    beside: "(none named)",
  };
  const found = { severity: "error", code: "TSV055", at: "main.tease:2:27", text: "chosen" };
  const lines = probeLines(cases, ["--globals", "hostValue"]);
  assert.deepEqual(
    lines.map((line) => line.name),
    Object.keys(reasons),
  );
  for (const [line, because] of lines.map(
    (line, at) => [line, Object.values(reasons)[at]] as const,
  ))
    for (const mode of HELD_MODES) {
      const answer = line.route[mode.name];
      assert.equal(answer?.outcome, "refused", `${line.name}, ${mode.name}`);
      assert.partialDeepStrictEqual(answer.refusal, { because }, `${line.name}, ${mode.name}`);
      if (line.name === "beside") assert.partialDeepStrictEqual(answer.shown, [found]);
      else assert.deepEqual(answer.shown, [], line.name);
    }
  const summary = spawnRoute(cases, ["--globals", "hostValue", "--summary"]);
  assert.equal(summary.status, 0, summary.stderr);
  for (const [name, because] of Object.entries(reasons))
    assert.match(
      summary.stdout,
      new RegExp(
        `^"${name}" \\| .*», because ${RegExp.escape(because)}` +
          `${name === "beside" ? "; shown beside it error TSV055 main\\.tease:2:27" : ""}$`,
        "mu",
      ),
    );
});

test("probe --route --at names the compile errors and warnings outside its place on standard error, and nothing for a clean source", () => {
  const cases = [
    { name: "clean", files: [{ path: "main.tease", source: "let n = 1\nsay n\nexit\n" }] },
    {
      name: "undeclared host value",
      files: [{ path: "main.tease", source: "let n = 1\nsay hostValue\nexit\n" }],
    },
    // (the same problem at the place itself is no problem elsewhere)
    { name: "at the place", files: [{ path: "main.tease", source: "say hostValue\nexit\n" }] },
    // (what stands beside a refusal counts, the refusal itself does not)
    BESIDE,
  ];
  const child = spawnRoute(cases, ["--at", "main.tease:1:5"]);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(
    child.stderr,
    '"undeclared host value": elsewhere: 1 error (TSV002)\n"beside": elsewhere: 1 error (TSV055)\n',
  );
  assert.equal(child.stdout.trim().split("\n").length, 4);
  // (a span ends before its end place: `hostValue` ends at 1:14)
  const end = spawnRoute(cases.slice(2, 3), ["--at", "main.tease:1:14"]);
  assert.equal(end.stderr, '"at the place": elsewhere: 1 error (TSV002)\n');
});

test("probe --route --at gives each item's tested and proved marks and the route query's answer for each kind", () => {
  // (#6805: a guard a call may undo, then a switch; its twin stores `null` in a branch between, V30 §13's error)
  const head =
    'global g: integer? = 5\nglobal h = 0\nfunction other {\n  say "hi"\n  if g == 99 {\n    g = null\n  }\n}\n' +
    "function f: integer {\n  if g == null { return 0 }\n  other()\n";
  const tail = "  switch g {\n    case is integer { return 1 }\n  }\n}\nsay f()\nexit\n";
  // (each read at 15:10: the subject `g` of `switch g`, the undone case padded by three empty lines, and `hostValue`
  // where a type test proved it an integer)
  const lines = probeLines(
    [
      { name: "undone", files: [{ path: "main.tease", source: `${head}\n\n\n${tail}` }] },
      {
        name: "twin",
        files: [{ path: "main.tease", source: `${head}  if h == 1 {\n    g = null\n  }\n${tail}` }],
      },
      {
        name: "proved",
        globals: ["hostValue"],
        files: [
          {
            path: "main.tease",
            source: `${"\n".repeat(13)}if hostValue is integer {\n     say hostValue\n}\nexit\n`,
          },
        ],
      },
    ],
    ["--at", "main.tease:15:10"],
  );
  // (the undone `null` and its twin's are both `tested`: only the route query tells them apart, no route bringing the
  // `null` unchecked past the call, the branch store bringing it)
  const expectedAt = [
    ["undone", ["integer", "null"], ["", "t"], { integer: false, null: false }],
    ["twin", ["integer", "null"], ["", "t"], { integer: false, null: true }],
    ["proved", ["integer"], ["p"], { integer: false }],
  ] as const;
  for (const [name, kinds, marks, brings] of expectedAt)
    for (const mode of HELD_MODES) {
      // EVIDENCE: invariant: `--at`'s items are its nodes' entries, `probe-route.mjs`' header; the asserts read them.
      const nodes = named(lines, "name", name).route[mode.name]?.items as readonly AtNode[];
      const node = named(nodes, "kind", "expression");
      const at = `${name}, ${mode.name}`;
      assert.deepEqual(
        node.items.map((item) => item.split("|")[0]),
        kinds,
        at,
      );
      assert.deepEqual(node.marks, marks, at);
      assert.deepEqual(node.routeBrings, brings, at);
    }
});

test("probe --route --run plays each mode's plan over the domain's host and stored values, saved at every wait", () => {
  const source =
    'let s = load("k", default: 0)\nlet n = hostValue\nsay "${n} ${s}"\nwait 1 s\nlet a = askText("Q?")\nsay a\nsave n as "k"\nexit\n';
  const photo = {
    name: "photo",
    source: 'let p = takePhoto()\nsay "taken"\nexit\n',
    inputs: [
      {
        answers: [
          { kind: "captured", media: { kind: "image", reference: "captured-media:probe:1" } },
        ],
      },
    ],
  };
  const failing = { name: "failing", source: "let xs = [1]\nsay xs[3]\nexit\n", inputs: [{}] };
  const stopped = {
    name: "stopped",
    source: "let i = 0\nwhile i >= 0 {\n  i = i + 1\n}\nexit\n",
    inputs: [{ storage: [{ key: "k", value: 1 }] }],
  };
  const domain = [
    {
      label: "whole",
      globals: { hostValue: 3 },
      storage: [{ key: "k", value: 7 }],
      answers: [{ kind: "submittedText", submittedText: "hi" }],
    },
    { label: "plain array", globals: { hostValue: [1] } },
    { label: "fraction", globals: { hostValue: 2.5 } },
    { label: "list", globals: { hostValue: { kind: "list", items: ["a"] } } },
    { label: "refused answer", globals: { hostValue: 1 }, answers: [{ kind: "activate" }] },
  ];
  const lines = probeLines(
    [{ name: "domain", source }, photo, failing, stopped],
    ["--run"],
    domain,
  );
  const line = named(lines, "name", "domain");
  assert.deepEqual(line.globals, ["hostValue"]);
  for (const [mode, answer] of Object.entries(line.route)) {
    const runs = runsOf(answer);
    assert.deepEqual(
      runs.map((run) => run.input),
      ["whole", "plain array", "fraction", "list", "refused answer"],
      mode,
    );
    const whole = named(runs, "input", "whole");
    const fraction = named(runs, "input", "fraction");
    const list = named(runs, "input", "list");
    const plain = named(runs, "input", "plain array");
    assert.equal(whole.status, "halted", mode);
    assert.deepEqual(
      whole.events?.filter((event) => event.startsWith("say:")),
      ["say: 3 7", "say: Q?", "say: hi"],
      mode,
    );
    assert.deepEqual([whole.checkpoints, whole.answered, whole.scriptTimeMs], [2, 1, 1000], mode);
    assert.deepEqual(whole.storage, [{ key: "k", value: 3 }], mode);
    assert.ok(fraction.events?.includes("say: 2.5 0"), mode);
    assert.match(fraction.summary ?? "", /waiting for text$/, mode);
    assert.deepEqual([fraction.checkpoints, fraction.answered], [2, 0], mode);
    // (a collection in the runtime's encoding reaches the session, where a plain array is refused)
    assert.equal(list.status, "waiting", mode);
    assert.match(plain.threw ?? "", /^TypeError: /, mode);
    const refused = named(runs, "input", "refused answer");
    assert.deepEqual([refused.status, refused.answered], ["waiting", 1], mode);
    assert.match(refused.summary ?? "", /, answer 1 refused: invalidPayload \(/, mode);
  }
  for (const [mode, answer] of Object.entries(named(lines, "name", "failing").route))
    assert.match(
      runsOf(answer)[0]?.events?.join("\n") ?? "",
      /^runtime failure TSR\d+ at main\.tease:2:\d+: /m,
      mode,
    );
  const stoppedLine = named(lines, "name", "stopped");
  for (const answer of Object.values(stoppedLine.route)) {
    const [run] = runsOf(answer);
    assert.deepEqual([run?.status, run?.storage], ["running", null]);
  }
  const photoLine = named(lines, "name", "photo");
  for (const answer of Object.values(photoLine.route)) {
    const [taken] = runsOf(answer);
    assert.deepEqual([taken?.status, taken?.checkpoints, taken?.answered], ["halted", 1, 1]);
  }
  // (a run names no difference from another compile's run, #5759)
  for (const each of lines) {
    for (const answer of Object.values(each.route))
      for (const run of runsOf(answer))
        assert.equal("differs" in run, false, `${each.name} ${String(run.input)}`);
    assertGrouped(each);
  }
});

test("probe --route gives each compile the case's package images, which a tagged pick reads", () => {
  const images = [
    { path: "images/bed-a.jpg", keywords: ["bedroom", "punishment: 2"] },
    { path: "images/hall.jpg", keywords: ["hall"] },
  ];
  const empty = 'showImage tagged "attic"\nexit\n';
  const lines = probeLines(
    [
      { name: "empty pick", source: empty, images },
      { name: "no images", source: empty },
      { name: "pick", source: 'showImage tagged "bedroom"\nsay "shown"\nexit\n', images },
    ],
    ["--run"],
  );
  for (const mode of HELD_MODES) {
    // (V30 §41: a pick no package image can match is TST002; without the images it is known only when it runs)
    const warned = named(lines, "name", "empty pick").route[mode.name];
    assert.match(JSON.stringify(warned?.diagnostics), /"code":"TST002"/, mode.name);
    assert.deepEqual(
      named(lines, "name", "no images").route[mode.name]?.diagnostics,
      [],
      mode.name,
    );
    const [unknown] = runsOf(named(lines, "name", "no images").route[mode.name]);
    assert.match(unknown?.events?.join("\n") ?? "", /^warning TSW011 /m, mode.name);
    const [shown] = runsOf(named(lines, "name", "pick").route[mode.name]);
    assert.deepEqual([shown?.status, shown?.events], ["halted", ["say: shown", "exit"]], mode.name);
  }
});

test("probe --route --shard gives a part of the case file's cases, and the parts together one run's records", () => {
  const cases = ["a", "b", "c"].map((name) => ({ name, source: `say "${name}"\nexit\n` }));
  const whole = probeLines(cases, ["--run"]);
  const [first, second] = ["0/2", "1/2"].map((part) =>
    probeLines(cases, ["--run", "--shard", part]),
  );
  assert.deepEqual(first, [whole[0], whole[2]]);
  assert.deepEqual(second, [whole[1]]);
});

test("probe --route declares a case's and an input's host functions to the compile and the run; an undeclared one is unknown", () => {
  // (the store `runtime-type-checks.test.ts`'s `storedObject` plays, its `pick` giving back its argument)
  const held =
    'let o = { v: 0 }\nfunction put(x: object) {\n    o = x\n}\nput(pick({ v: "bad" }))\nexit\n';
  const lines = probeLines(
    [
      { name: "held form", source: held, hostFunctions: { pick: "argument" } },
      { name: "undeclared", source: held },
      {
        name: "value",
        source: 'wait 1 s\nsay "${reading()}"\nexit\n',
        hostFunctions: { reading: { value: 1 } },
        inputs: [
          { label: "case's" },
          { label: "input's", hostFunctions: { reading: { value: "t" } } },
        ],
      },
    ],
    ["--run"],
  );
  const heldLine = named(lines, "name", "held form");
  assert.deepEqual(heldLine.hostFunctions, ["pick"]);
  const value = named(lines, "name", "value");
  for (const mode of HELD_MODES) {
    const answer = heldLine.route[mode.name];
    assert.deepEqual(
      [...JSON.stringify(answer?.diagnostics).matchAll(/"code":"(\w+)"/gu)].map(
        (match) => match[1],
      ),
      ["TSV041", "TSV041"],
      mode.name,
    );
    const [run] = runsOf(answer);
    assert.deepEqual(
      run?.events,
      [
        `runtime failure TSR058 at main.tease:3:9: 'o' holds an object, so it cannot take an object with text (string) "bad" at .v.`,
      ],
      mode.name,
    );
    const undeclared = named(lines, "name", "undeclared").route[mode.name];
    assert.equal(undeclared?.outcome, "errors", mode.name);
    assert.match(JSON.stringify(undeclared?.diagnostics), /"code":"TSV018"/, mode.name);
    // (a run continued from its save at the wait still has its host functions, the input's for a name both give)
    const runs = runsOf(value.route[mode.name]);
    assert.deepEqual(
      runs.map((each) => [
        each.input,
        each.checkpoints,
        each.events?.filter((event) => event.startsWith("say:")),
      ]),
      [
        ["case's", 1, ["say: 1"]],
        ["input's", 1, ["say: t"]],
      ],
      mode.name,
    );
  }
});

test("probe --route --run --every-path plays each input on each build and continuation, each giving the same run; a press of a shown permanent button runs its block on each, one of a button not shown is refused by name, never passed on", () => {
  const source = 'say "a"\nwait 1 s\nlet x = askText("Q?")\nsave x as "k"\nsay x\nexit\n';
  const answers = [{ kind: "submittedText", submittedText: "hi" }];
  const button =
    'wait 1 ms\nshowPermanentButton "Look" {\nsay "clicked", instant\n}\nwait 5 ms\nlet x = askText("Q?")\nsay x, instant\nexit\n';
  const lines = probeLines(
    [
      { name: "paths", source, inputs: [{ label: "hi", answers }] },
      {
        name: "button",
        source: button,
        inputs: [
          { label: "press", answers: [{ press: "Look" }, ...answers] },
          // (passed on to the ask, it would be refused as the ask's answer)
          { label: "no such button", answers: [{ press: "Nope" }] },
        ],
      },
    ],
    ["--run", "--every-path"],
  );
  for (const [mode, answer] of Object.entries(named(lines, "name", "paths").route)) {
    const runs = runsOf(answer);
    // (a restore or a fork at each of the two waits, none live)
    assert.deepEqual(
      runs.map((run) => [run.input, run.build, run.continuation, run.checkpoints]),
      ["release", "debug"].flatMap((build) =>
        ["restore", "live", "fork"].map((continuation) => [
          "hi",
          build,
          continuation,
          continuation === "live" ? 0 : 2,
        ]),
      ),
      mode,
    );
    for (const run of runs)
      assert.deepEqual(
        [run.status, run.events, run.answered, run.storage],
        ["halted", runs[0]?.events, 1, [{ key: "k", value: "hi" }]],
        `${mode}, ${String(run.build)} ${String(run.continuation)}`,
      );
    assert.deepEqual(
      runs[0]?.events?.filter((event) => event.startsWith("say: ")),
      ["say: a", "say: Q?", "say: hi"],
      mode,
    );
  }
  for (const [mode, answer] of Object.entries(named(lines, "name", "button").route)) {
    const runs = runsOf(answer);
    assert.equal(runs.length, 12, mode);
    for (const run of runs) {
      const at = `${mode}, ${String(run.input)} ${String(run.build)} ${String(run.continuation)}`;
      const said = run.events?.filter((event) => event.startsWith("say: "));
      if (run.input === "press") {
        assert.deepEqual(
          [run.status, run.answered, run.summary],
          ["halted", 2, "halted, script time 6 ms"],
          at,
        );
        assert.deepEqual(said, ["say: clicked", "say: Q?", "say: hi"], at);
      } else {
        assert.deepEqual([run.status, run.answered, said], ["waiting", 1, ["say: Q?"]], at);
        assert.match(run.summary ?? "", /, answer 1 refused: button "Nope" not shown$/u, at);
      }
    }
  }
  const unplayed = spawnRoute([{ name: "paths", source }], ["--every-path"]);
  assert.equal(unplayed.status, 2, unplayed.stdout);
  assert.match(unplayed.stderr, /^--every-path applies to --route --run only\./u);
});

test("probe --route --run --stepped plays each input with Step and Step to event, live and restored at every stop, as the release run plays it", () => {
  const lines = probeLines(
    [
      { name: "stops", source: 'say "a", instant\nwait 1 s\nsay "b", instant\nexit\n' },
      {
        // (both timers are due at 1 s: time moved on before the second block starts would end the run later)
        name: "blocks",
        source:
          'timer async 1 s {\nsay "B1", instant\nsay "B2", instant\n}\ntimer async 1 s {\nsay "H", instant\nwait 3500 ms\nexit\n}\nwait 5 s\nexit\n',
      },
      {
        name: "press",
        source:
          'showPermanentButton "Look" {\nsay "clicked", instant\n}\nsay "read"\nsay "next"\nlet x = askText("Q?")\nexit\n',
        inputs: [{ readingMs: 400, answers: [{ press: "Look", at: 500 }] }],
      },
    ],
    ["--run", "--every-path", "--stepped"],
  );
  const expected = [
    ["stops", 1000, ["a", "b"], [5, 3]],
    ["blocks", 4500, ["B1", "B2", "H"], [10, 7]],
    ["press", 800, ["read", "next", "clicked", "Q?"], null],
  ] as const;
  const pathOf = (run: Run) => `${String(run.build)} ${String(run.continuation)}`;
  for (const [name, time, said, restores] of expected)
    for (const [mode, answer] of Object.entries(named(lines, "name", name).route)) {
      const [release, ...others] = runsOf(answer);
      assert.deepEqual(
        [release?.scriptTimeMs, release?.events?.filter((event) => event.startsWith("say: "))],
        [time, said.map((text) => `say: ${text}`)],
        `${name}, ${mode}`,
      );
      const stepped = others.slice(5);
      assert.deepEqual(stepped.map(pathOf), [
        "step live",
        "step restore",
        "event live",
        "event restore",
      ]);
      for (const run of stepped)
        assert.deepEqual(
          [run.status, run.events, run.scriptTimeMs, run.storage],
          [release?.status, release?.events, time, []],
          `${name}, ${mode}, ${pathOf(run)}`,
        );
      // (each statement reached and each wait; each message, wait and settlement, and the wait where a block can start)
      if (restores !== null)
        assert.deepEqual([stepped[1]?.checkpoints, stepped[3]?.checkpoints], restores, mode);
    }
  const unplayed = spawnRoute([{ name: "a", source: "exit\n" }], ["--stepped"]);
  assert.equal(unplayed.status, 2, unplayed.stdout);
  assert.match(unplayed.stderr, /^--stepped applies to --route --run only\./u);
});

test("probe --route --run --message-times gives each message the time it was said at on every path, so a block that starts late in the same order shows", () => {
  const blocks = (first: string, second: string) =>
    `timer async 1 s {\nsay "B", instant\nwait ${first}\n}\ntimer async 2 s {\nsay "H", instant\nwait ${second}\n}\nwait 5 s\nexit\n`;
  const lines = probeLines(
    [
      { name: "on time", source: blocks("500 ms", "2500 ms") },
      { name: "late", source: blocks("2500 ms", "500 ms") },
      {
        // (one step of the media's progress passes both cues)
        name: "cues",
        source:
          'playAudio async "a.mp3" {\nat 1200 ms { say "B", instant }\nat 1700 ms { say "H", instant }\n}\nwait 8 s\nexit\n',
      },
    ],
    ["--run", "--every-path", "--stepped", "--media-loaded", "--message-times"],
  );
  const expected = { "on time": [1000, 2000], late: [1000, 3500], cues: [1200, 1700] };
  for (const [name, [first, second]] of Object.entries(expected))
    for (const [mode, answer] of Object.entries(named(lines, "name", name).route)) {
      const runs = runsOf(answer);
      assert.equal(runs.length, 10, mode);
      for (const run of runs)
        assert.deepEqual(
          [run.scriptTimeMs, run.events?.filter((event) => event.startsWith("say"))],
          [8000, [`say at ${first} ms: B`, `say at ${second} ms: H`]],
          `${name}, ${mode}, ${String(run.build)} ${String(run.continuation)}`,
        );
    }
  const unplayed = spawnRoute([{ name: "a", source: "exit\n" }], ["--message-times"]);
  assert.equal(unplayed.status, 2, unplayed.stdout);
  assert.match(unplayed.stderr, /^--message-times applies to --route --run only\./u);
});

test("probe --route --run gives a lock's steps and dialog, and a file store, the input's next answers, saved at each", () => {
  const lines = probeLines(
    [
      {
        name: "decrypt without a key",
        source: 'say decryptText("AAAA", default: "d"), instant\nexit\n',
      },
      {
        name: "store",
        source: 'say fileFromBase64("/9j/", default: "d"), instant\nexit\n',
        inputs: [
          { label: "stored", answers: [{ kind: "stored", references: ["stored-file:1"] }] },
          { label: "failed", answers: [{ kind: "failed" }] },
        ],
      },
    ],
    ["--run"],
    [
      {
        label: "opened",
        answers: [{ kind: "ask" }, { kind: "submitted" }, { kind: "opened", text: "secret" }],
      },
      { label: "cancelled", answers: [{ kind: "ask" }, { kind: "cancelled" }] },
      { label: "no answer" },
    ],
  );
  for (const [mode, answer] of Object.entries(
    named(lines, "name", "decrypt without a key").route,
  )) {
    const runs = runsOf(answer);
    const said = (label: string) =>
      named(runs, "input", label).events?.filter((event) => event.startsWith("say:"));
    const opened = named(runs, "input", "opened");
    assert.deepEqual([opened.status, opened.checkpoints, opened.answered], ["halted", 3, 3], mode);
    assert.deepEqual(said("opened"), ["say: secret"], mode);
    assert.deepEqual(said("cancelled"), ["say: d"], mode);
    assert.match(named(runs, "input", "no answer").summary ?? "", /waiting for lock$/, mode);
  }
  for (const [mode, answer] of Object.entries(named(lines, "name", "store").route)) {
    const runs = runsOf(answer);
    const stored = named(runs, "input", "stored");
    assert.deepEqual([stored.status, stored.answered], ["halted", 1], mode);
    assert.ok(stored.events?.includes("say: stored-file:1"), mode);
    // (a store the host could not make gives the default, with TSW019)
    const failed = named(runs, "input", "failed").events ?? [];
    assert.ok(failed.includes("say: d"), mode);
    assert.ok(
      failed.some((event) => event.startsWith("warning TSW019 ")),
      mode,
    );
  }
});

test("probe --route --run --media-loaded reports a play's media loaded and its progress a second a clock move, so a run goes on past it, to a timer that comes due first and not past a stop for the player; without it the run stops at the play", () => {
  const cases = [
    { name: "blocking", source: 'playAudio "beat.mp3"\nsay "after"\nexit\n' },
    { name: "async", source: 'playAudio async "beat.mp3"\nwait 2 s\nsay "after"\nexit\n' },
    {
      name: "overlapping",
      source: 'playAudio async "a.mp3"\nwait 1500 ms\nplayAudio "b.mp3"\nsay "after"\nexit\n',
    },
    // (round 1's cases: a button no answer takes, and a timer due during a play)
    {
      name: "button",
      source: 'playAudio async "a.mp3"\nshowButton "Continue", timeout: 1 s\nsay "after"\nexit\n',
    },
    { name: "timer", source: 'timer async 250 ms {\n    exit\n}\nplayAudio "a.mp3"\nexit\n' },
  ];
  const loaded = probeLines(cases, ["--run", "--media-loaded"]);
  // (without the option the overlapping case stops at its first play, as the async one does)
  const stopped = probeLines(cases.slice(0, 2), ["--run"]);
  // (the blocking play ends with its media, 10 s long, saved at each of its 10 clock moves and at the wait before its
  // load; the async one plays on under the wait; of two plays the second ends 10 s after it starts)
  for (const [name, status, scriptTimeMs, checkpoints] of [
    ["blocking", "halted", 10_000, 11],
    ["async", "halted", 2_000, undefined],
    ["overlapping", "halted", 11_500, undefined],
    ["button", "waiting", 0, undefined],
    ["timer", "halted", 250, undefined],
  ] as const) {
    for (const [mode, answer] of Object.entries(named(loaded, "name", name).route)) {
      const [run] = runsOf(answer);
      assert.deepEqual([run?.status, run?.scriptTimeMs], [status, scriptTimeMs], mode);
      if (checkpoints !== undefined) assert.equal(run?.checkpoints, checkpoints, mode);
      assert.equal(
        run?.events?.includes("say: after"),
        status === "halted" && name !== "timer",
        mode,
      );
    }
    if (name === "blocking" || name === "async")
      for (const [mode, answer] of Object.entries(named(stopped, "name", name).route))
        assert.match(runsOf(answer)[0]?.summary ?? "", /waiting for mediaPlayback$/u, mode);
  }
  const refused = spawnRoute(cases, ["--media-loaded"]);
  assert.equal(refused.status, 2, refused.stdout);
  assert.match(refused.stderr, /--media-loaded applies to --run only/u);
});

test("probe --judge's header says how expected answers write each kind of event a run makes", () => {
  const text = readFileSync(judge, "utf8");
  const header = text.slice(0, text.search(/^(?!\/\/)/mu));
  for (const kind of Object.keys(EVENT_KINDS)) assert.ok(header.includes(`\`${kind}\``), kind);
});
