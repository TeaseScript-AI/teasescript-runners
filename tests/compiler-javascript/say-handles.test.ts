import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import {
  type Continuation,
  loadPlay,
  type PlayTrace,
  playTrace,
} from "../helpers/expected-play/trace.js";
import { object, type Stores } from "../helpers/expected-play/expected-state.js";
import { closing, Compared, type Expected, fault, wrongTrace } from "./played.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A say used as a value (`sayCode` in `generate.ts`): its handle read, changed and removed through it (V30 §37),
// played on generated code. `{1}` names the first say's message, a handle being its say's sequence, and `handle(1)` its
// handle in a store; `messages` are the records a handle reaches at the end (`docs/runtime/INTERACTIONS.md`, "Message
// handles"). The handle's own rules are `tests/runtime/entries/message-handles.test.ts`'s.

/** A live message's record: the say that showed it, its current text, and whether it was removed. */
type Message = readonly [say: number, sourceText: string, removed?: true];

/** The handle of a play's `say`-th say, as a store holds it. */
type Handle = (say: number) => { readonly kind: "messageHandle"; readonly messageId: number };

/** A program, to which the test appends `exit`, its lines, the records at its end, and its other stores there. */
type Row = readonly [
  body: string,
  lines: readonly Expected[],
  messages: readonly Message[],
  stores: (handle: Handle) => Stores,
];

/** No store but the messages changes. */
const NONE = (): Stores => ({});
/** `m` holds the first say's handle. */
const M1 = (handle: Handle): Stores => ({ variables: { m: handle(1) } });

/** The index `[1][5]` fails (V30 §16). */
const BEYOND = fault("TSR025", "key", "5");

const PROGRAMS: readonly Row[] = [
  // A handle in a variable: its text, its removal, and the record its variable keeps at `exit`.
  [
    'let m = say "x", instant\nsay m.text, instant\nm.remove()',
    ['say "x"', 'say "x"', "removed {1}", closing()],
    [[1, "x", true]],
    M1,
  ],
  // A handle assigned, the other reader of a say's temporary, then a failure: the cleared temporary holds no record.
  [
    'let m = say "x", instant\nm = say "y", instant\nsay m.text, instant\nsay [1][5], instant',
    ['say "x"', 'say "y"', 'say "y"', BEYOND],
    [[2, "y"]],
    (handle) => ({ variables: { m: handle(2) } }),
  ],
  // A handle read in another say's text, then a failure.
  [
    'say (say "x", instant).text, instant\nsay [1][5], instant',
    ['say "x"', 'say "x"', BEYOND],
    [],
    NONE,
  ],
  // A block's handle whose scope ended and one still in scope at a failure inside its block.
  [
    'if true {\n  let ended = say "x", instant\n}\nif true {\n  let live = say "y", instant\n  say [1][5], instant\n}',
    ['say "x"', 'say "y"', BEYOND],
    [[2, "y"]],
    // Each handle's variable is its block's, not the root's.
    NONE,
  ],
  // A store into a handle's text through its prepared reference, read back, in the root region and a block.
  [
    'let m = say "x", instant\nm.text = "y"\nsay m.text, instant',
    ['say "x"', 'updated {1} "y"', 'say "y"', closing()],
    [[1, "y"]],
    M1,
  ],
  [
    'if true {\n  let m = say "x", instant\n  m.text = "y"\n  say m.text, instant\n}',
    ['say "x"', 'updated {1} "y"', 'say "y"', closing()],
    [],
    NONE,
  ],
];

/** `remove()` of a handle generated code selects, a value alone or a global's property, each also restored at its stops. */
const SELECTED: readonly Row[] = [
  ['(say "x", instant).remove()', ['say "x"', "removed {1}", closing()], [], NONE],
  [
    'global gm = {}\ngm = { m: say "x", instant }\ngm.m.remove()\nsay gm, instant',
    ['say "x"', "removed {1}", 'say "{ m: <message {1}> }"', closing()],
    [[1, "x", true]],
    (handle) => ({ globals: { gm: object({ m: handle(1) }) } }),
  ],
];

/** Each source's build, made once: each play starts a fresh session of it. */
const BUILDS = new Map<string, ReturnType<typeof loadPlay>>();

/** The build of `source`, made on its first play. */
function buildOf(source: string): ReturnType<typeof loadPlay> {
  let build = BUILDS.get(source);
  if (build === undefined) {
    const plan = compileProject([{ path: "main.tease", source }]).plan;
    assert.ok(plan !== null, source);
    build = loadPlay(plan, generateJavaScript(plan));
    BUILDS.set(source, build);
  }
  return build;
}

/**
 * Where `rows` played as `continued` do not give their lines and records, a message for each; each play credited to
 * `compared` in its way.
 */
async function wrongOf(
  rows: readonly Row[],
  compared: Compared<Row>,
  continued?: Continuation,
): Promise<string[]> {
  const wrong: string[] = [];
  for (const row of rows) {
    const [body, lines, messages, stores] = row;
    const source = `${body}\nexit`;
    const trace: PlayTrace = playTrace({
      build: await buildOf(source),
      fresh: { seed: 7 },
      operations: [{ kind: "run" }],
      ...(continued === undefined ? {} : { continued }),
    });
    const sequences = trace.operations
      .flatMap((operation) => (Array.isArray(operation.events) ? operation.events : []))
      .flatMap((event) =>
        typeof event === "object" && event !== null && !Array.isArray(event) && event.kind === "say"
          ? [Number(event.sequence)]
          : [],
      );
    const idOf = (say: number) => sequences[say - 1] ?? Number.NaN;
    const named = lines.map((line) =>
      typeof line === "string"
        ? line.replace(/\{(\d+)\}/gu, (_all, say: string) => String(idOf(Number(say))))
        : line,
    );
    const records = messages.map(([say, sourceText, removed]) => ({
      messageId: idOf(say),
      sourceText,
      ...(removed === undefined ? {} : { removed }),
    }));
    const { variables, ...rest } = stores((say) => ({
      kind: "messageHandle",
      messageId: idOf(say),
    }));
    const message = wrongTrace(trace, { "main.tease": source }, named, {
      ...rest,
      ...(continued === undefined
        ? { way: "plain", ...(variables === undefined ? {} : { variables }) }
        : { way: "restored" }),
      messages: records,
    });
    if (message !== null)
      wrong.push(`${source} (${JSON.stringify(continued ?? "plain")}): ${message}`);
    compared.add(row, continued === undefined ? "plain" : "restored");
  }
  return wrong;
}

/** Each row of `rows`, to be played in each of `ways`. */
const declared = (rows: readonly Row[], ways: readonly string[]) =>
  new Compared(
    rows.map((row) => [row, row[0]] as const),
    ways,
  );

test("a say used as a value gives its handle, read, changed and removed through it as V30 gives it", async () => {
  const compared = declared(PROGRAMS, ["plain"]);
  assert.deepEqual(await wrongOf(PROGRAMS, compared), []);
  assert.equal(compared.wrong(), null);
});

test("remove() of a message handle generated code selects, a value alone or a global's property, gives what V30 gives it, also restored at each stop", async () => {
  const compared = declared(SELECTED, ["plain", "restored"]);
  assert.deepEqual(
    [
      ...(await wrongOf(SELECTED, compared)),
      ...(await wrongOf(SELECTED, compared, { restoreAtStops: true })),
    ],
    [],
  );
  assert.equal(compared.wrong(), null);
});
