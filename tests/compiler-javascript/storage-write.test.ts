import assert from "node:assert/strict";
import test from "node:test";
import { NATIVE_BINDINGS } from "../../src/compiler/javascript/expressions.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../../src/runtime/host-data/script-storage.js";
import {
  acknowledged,
  list,
  type State,
  type Way,
} from "../helpers/expected-play/expected-state.js";
import {
  type Continuation,
  loadPlay,
  type PlayStep,
  playTrace,
} from "../helpers/expected-play/trace.js";
import { childTest } from "../helpers/child-bound.js";
import { moduleBindings } from "./bindings.js";
import { inSmallStack } from "./growth-helpers.js";
import { compiled } from "./literals.js";
import {
  closing,
  Compared,
  type Expected,
  fault,
  says,
  stack,
  warning,
  wrongTrace,
} from "./played.js";

// Script storage's writes in main.tease's root region (V30 §25), played on generated code: at once without persistent
// storage, else each waiting for the host's acknowledgement, a step of the play whose request, completion and events
// `docs/runtime/VALUES-AND-STORAGE.md` ("Script storage") gives. A write's request shows its key and its value as plain
// data, `null` for a delete.

/** The host's answer to the write the session waits for. */
const STORED = { actionKind: "storageWrite", payload: { kind: "stored" } } as const;
const FAILED = { actionKind: "storageWrite", payload: { kind: "failed" } } as const;

/** A persistent write, as the row declares it: how the host answers it, its key, and its value, `null` for a delete. */
type Write = readonly [outcome: "stored" | "failed", key: string, value: unknown];
/** A host answer: a write's; or an ask's, its text. */
type Answer = Write | { readonly ask: string };

/** A run, then for each answer its completion of the action the session waits for, and the run after it. */
function answered(answers: readonly Answer[]): PlayStep[] {
  return [
    { kind: "run" },
    ...answers.flatMap((answer): PlayStep[] => [
      (before) => {
        // EVIDENCE: invariant: `projectRecord`'s state is a projected snapshot, whose `foregroundAction` is the one waited for.
        const { foregroundAction } = before.at(-1)!.state as {
          foregroundAction: { actionId: number };
        };
        const request =
          "ask" in answer
            ? {
                actionKind: "interaction",
                interactionKind: "text",
                payload: { kind: "submittedText", submittedText: answer.ask },
              }
            : answer[0] === "stored"
              ? STORED
              : FAILED;
        return {
          kind: "completeAction",
          request: { actionId: foregroundAction.actionId, ...request },
        };
      },
      { kind: "run" },
    ]),
  ];
}

/** The storage after each operation of `answered(answers)`, from `start` (`acknowledged`): an ask's changes nothing. */
const viewsOf = (start: Readonly<Record<string, unknown>>, answers: readonly Answer[]) =>
  acknowledged(
    start,
    answers.map((answer) => ("ask" in answer ? null : answer)),
  );

/**
 * A persistent write's request, its acknowledgement and its completion: of `value`, `null` for a delete; `waiting`, the
 * lines its stop shows after its request; `completing`, those its acknowledgement gives before its completion; then the
 * run after it, whose line opens its slice.
 */
function write(
  outcome: "stored" | "failed",
  key: string,
  value: unknown,
  waiting: readonly Expected[] = [],
  completing: readonly Expected[] = [],
): Expected[] {
  return [
    `request storageWrite key=${JSON.stringify(key)} value=${JSON.stringify(value)}`,
    ...waiting,
    `complete storageWrite {"kind":${JSON.stringify(outcome)}}`,
    ...completing,
    `completed storageWrite completed key=${JSON.stringify(key)} outcome=${JSON.stringify(outcome)}`,
    "run",
  ];
}

/** Each source's build, made once: each play starts a fresh session of it. */
const BUILDS = new Map<string, ReturnType<typeof loadPlay>>();

/**
 * Where `body`'s play, to which the test appends `exit`, does not give `lines` and the state `state` states, a message
 * saying so.
 */
async function wrongOf(
  body: string,
  play: {
    fresh: Parameters<typeof playTrace>[0]["fresh"];
    operations: readonly PlayStep[];
    continued?: Continuation;
  },
  lines: readonly Expected[],
  state: State,
  options?: Parameters<typeof compiled>[1],
): Promise<string | null> {
  const source = `${body}\nexit`;
  let build = BUILDS.get(source);
  if (build === undefined) {
    const plan = compiled(source, options);
    if (plan === null) return `${body}: does not compile`;
    build = loadPlay(plan, generateJavaScript(plan));
    BUILDS.set(source, build);
  }
  const trace = playTrace({
    build: await build,
    fresh: play.fresh,
    operations: play.operations,
    ...(play.continued === undefined ? {} : { continued: play.continued }),
  });
  const message = wrongTrace(trace, { "main.tease": source }, lines, state);
  return message === null
    ? null
    : `${body} (${JSON.stringify(play.continued ?? "plain")}): ${message}`;
}

/** Each play's way: as it is, restored at each stop, or forked at each stop. */
const WAYS = [
  ["plain", undefined],
  ["restored", { restoreAtStops: true }],
  ["forked", { forkAtStops: true }],
] as const satisfies readonly (readonly [Way, Continuation | undefined])[];

const BODY = 'let xs = [1, 2]\nsave xs as h\nsave "two" as "b"\ndelete h';
/** The simple program's persistent writes: `h` is `"a"`. */
const SIMPLE: readonly Write[] = [
  ["stored", "a", list(1, 2)],
  ["stored", "b", "two"],
  ["stored", "a", null],
];

/**
 * The simple program's plays: without persistent storage, each write at once and no event; with it, each waiting for
 * the host's acknowledgement, the storage changing only once a write is stored (`docs/runtime/VALUES-AND-STORAGE.md`).
 */
const PLAYS = [
  [false, [], [closing()]],
  [true, SIMPLE, [...SIMPLE.flatMap((each) => write(...each)), closing()]],
] as const;

test("a save and a delete change storage at once, or once the host acknowledges each, also restored at each stop", async () => {
  const wrong: (string | null)[] = [];
  const ways = WAYS.slice(0, 2);
  const compared = new Compared(
    PLAYS.map((play) => [play, `persistent ${String(play[0])}`] as const),
    ways.map(([way]) => way),
  );
  // `save` creates the key, `delete` removes it (V30 §25).
  for (const [way, continued] of ways)
    for (const play of PLAYS) {
      const [persistent, writes, lines] = play;
      wrong.push(
        await wrongOf(
          BODY,
          {
            fresh: { seed: 7, globals: { h: "a" }, persistentScriptStorage: persistent },
            operations: answered(writes),
            ...(continued && { continued }),
          },
          lines,
          {
            way,
            ...(way === "plain" && { variables: { xs: list(1, 2) } }),
            storage: { b: "two" },
            ...(writes.length > 0 && { views: viewsOf({}, writes) }),
          },
          { globals: ["h"] },
        ),
      );
      compared.add(play, way);
    }
  // A key that is not text fails at the key, after its value and before storage takes the write (TSR054).
  wrong.push(
    await wrongOf(
      "save 1 as h",
      { fresh: { seed: 7, globals: { h: 3 } }, operations: [{ kind: "run" }] },
      [fault("TSR054", "key", "as «h»")],
      { way: "plain" },
      { globals: ["h"] },
    ),
  );
  assert.deepEqual(
    wrong.filter((each) => each !== null),
    [],
  );
  assert.equal(compared.wrong(), null);
});

/** A row's write `at`, with its `waiting` and `completing` lines (`write`). */
type Written = (
  at: number,
  waiting?: readonly Expected[],
  completing?: readonly Expected[],
) => Expected[];

// Writes inside an if's ways, scope blocks and loop bodies (`storageWriteCode`), each acknowledged by the host: stored,
// or failed (`TSW014`, the old value kept); one also of an ask's answer, said in the chat as by `say` (V30 §20). Each
// row declares its answers once, from which its operations, its lines' writes and its storage after each come.
const NESTED: readonly (readonly [
  name: string,
  body: string,
  stored: readonly RuntimeScriptStorageEntrySnapshot[],
  answers: readonly Answer[],
  lines: (written: Written) => readonly Expected[],
  variables: Readonly<Record<string, unknown>>,
])[] = [
  [
    "an if's two ways, a scope block, a for and a while body in a root",
    'let n = 1\nif n > 0 {\n  save 1 as "a"\n} else {\n  delete "a"\n}\nif n < 0 {\n  say "t", instant\n} else {\n  delete "a"\n}\nswitch n {\n  default {\n    save [1, 2] as "b"\n  }\n}\nfor x in [1, 2] {\n  let xs = [x, 7]\n  save xs as "${xs.removeFirst()}"\n  say load("${x}", default: [0]), instant\n  if x > 1 {\n    delete "b"\n  }\n}\nlet i = 0\nwhile i < 2 {\n  i = i + 1\n  save i as "d"\n}',
    [],
    [
      ["stored", "a", 1],
      ["stored", "a", null],
      ["stored", "b", list(1, 2)],
      // The value before the key: `[x, 7]` under the key its `removeFirst()` gives.
      ["stored", "1", list(1, 7)],
      ["stored", "2", list(2, 7)],
      ["stored", "b", null],
      ["stored", "d", 1],
      ["stored", "d", 2],
    ],
    (written) => [
      ...written(0),
      ...written(1),
      ...written(2),
      ...written(3),
      ...says("[1, 7]"),
      ...written(4),
      ...says("[2, 7]"),
      ...written(5),
      ...written(6),
      ...written(7),
      closing(),
    ],
    // The loops' variables are their bodies'.
    { n: 1, i: 2 },
  ],
  [
    "an if in a loop in a function",
    'function keep(xs) {\n  for x in xs {\n    if x > 0 {\n      save x as "k"\n    } else {\n      delete "k"\n    }\n  }\n}\nkeep([1, 0, 2])\nsay load("k", default: -1), instant',
    [],
    [
      ["stored", "k", 1],
      ["stored", "k", null],
      ["stored", "k", 2],
    ],
    // The first write waits inside `keep`, so the stack holds its call until the function returns.
    (written) => [
      ...written(0, [stack(["keep", "keep([1, 0, 2])"])]),
      ...written(1),
      ...written(2),
      ...says("2"),
      closing(),
      "stack",
    ],
    {},
  ],
  [
    "a failed write over a stored value and its load in a repeat",
    'repeat 1 {\n  save 7 as "f"\n  say load("f", default: 0), instant\n}',
    [{ key: "f", value: 91 }],
    [["failed", "f", 7]],
    (written) => [
      // RECORDED: #4013, 3, the warning's place among the completion's events and its site.
      ...written(0, [], [warning("TSW014", 'save 7 as "f"')]),
      ...says("91"),
      closing(),
    ],
    {},
  ],
  [
    "a write of an ask's answer",
    'let n = 1\nif n > 0 {\n  save askText("Q?") as "q"\n}\nsay load("q", default: ""), instant',
    [],
    [{ ask: "Ana" }, ["stored", "q", "Ana"]],
    (written) => [
      ...says("Q?"),
      'request interaction interactionKind="text" expectedResult="string" target="standardChat" ui={"accessibleName":{"key":"answer","kind":"localizedDefault"},"hint":null,"kind":"text"}',
      'complete interaction text {"kind":"submittedText","submittedText":"Ana"}',
      'transcript standardChat "Ana"',
      'completed interaction completed interactionKind="text" result="Ana" transcriptText="Ana"',
      "run",
      ...written(1),
      ...says("Ana"),
      closing(),
    ],
    { n: 1 },
  ],
];

test("a save and a delete in the if ways, scope blocks and loop bodies of a root or a function, a failed one too, write what V30 gives, as they are, restored and forked while each write waits", async () => {
  const wrong: (string | null)[] = [];
  const compared = new Compared(
    NESTED.map((row) => [row, row[0]] as const),
    WAYS.map(([way]) => way),
  );
  for (const row of NESTED)
    for (const [way, continued] of WAYS) {
      const [name, body, scriptStorage, answers, lines, variables] = row;
      const views = viewsOf(
        Object.fromEntries(scriptStorage.map(({ key, value }) => [key, value])),
        answers,
      );
      const written: Written = (at, waiting, completing) => {
        const answer = answers[at]!;
        if ("ask" in answer) throw new Error(`answer ${at} is an ask's`);
        return write(...answer, waiting, completing);
      };
      wrong.push(
        await wrongOf(
          body,
          {
            fresh: { seed: 7, persistentScriptStorage: true, scriptStorage },
            operations: answered(answers),
            ...(continued && { continued }),
          },
          lines(written),
          { way, ...(way === "plain" && { variables }), storage: views.at(-1)!, views },
        ).then((message) => message && `${name}: ${message}`),
      );
      compared.add(row, way);
    }
  assert.deepEqual(
    wrong.filter((each) => each !== null),
    [],
  );
  assert.equal(compared.wrong(), null);
});

childTest(
  "a value of 9,000 operations among 22,000 elements generates in a small stack, and 2,000 writes stay within the native bindings",
  async () => {
    // The negations' statements, and the plain numbers alone, are each more than one `push` takes as spread arguments there.
    assert.equal(
      await inSmallStack(`
      const elements = [...Array(9_000).fill("-1"), ...Array(13_000).fill("1")].join(", ");
      const plan = compiledPlan('save [' + elements + '] as "k"\\nexit');
      answer(generateJavaScript(plan).module.includes("rt.storageWrite("));`),
      "true",
    );
    const writes = Array(2_000).fill('save x as "k"').join("\n");
    const { module } = generateJavaScript(compiled(`let x = [1]\n${writes}\nexit`)!);
    assert.ok(moduleBindings(module).most <= NATIVE_BINDINGS);
  },
);
