import { PARKED_KINDS } from "../../../src/runtime/chain/waiting-kinds.js";

// The family of #3021: a file conversion or a lock beside a block, each action form crossed with its relations to a
// block, a source for each, and the host's inputs a play of it gives.

/**
 * A host's input, each followed by a run: the foreground action answered as the play's host answers it (`answer`) or
 * with a payload (`answerAs`), the action a running block parked answered as the host would answer it in the
 * foreground (`answerSuspended`), a scene time (with each running medium's progress for `media`), a button's press, a
 * medium's load.
 */
export type Input =
  | "answer"
  | "answerSuspended"
  | readonly ["answerAs", Readonly<Record<string, unknown>>]
  | readonly ["time", number, "media"?]
  | readonly ["press", number]
  | readonly ["load", number, number];

/**
 * How a block meets the action: the action inside the block (over a parked kind, or `none`), a block due while the
 * action's first step waits that starts over it (`interrupts`) or runs over it parked (`suspended`), queued behind its
 * first step, queued behind a later `work` step, or queued behind a `work` step and starting over the next, an ask.
 */
export type Relation =
  | "inside"
  | "interrupts"
  | "suspended"
  | "queued"
  | "queued at a later step"
  | "queued then interrupts";

export interface Case {
  readonly id: string;
  /** The action's form: its call and how it starts (`work`, `dialog`, `field`, `work-then-dialog`). */
  readonly form: string;
  readonly relation: Relation;
  readonly block: "timer" | "button" | "media";
  readonly parked?: (typeof PARKED_KINDS)[number] | "none";
  readonly source: string;
  readonly inputs: readonly Input[];
  /** The warnings its compile gives, by code in compiler order (`compileValidPlan`). */
  readonly warnings?: readonly string[];
}

export const FRESH = { seed: 7, wallClockMs: Date.UTC(2026, 10, 26, 12) };

const STORE = 'let f = fileFromBase64("aGVsbG8=", default: "")\n';
const TICK = 'timer async 100 ms {\n    say "block ran", instant\n}\n';
const HOLD =
  'timer async 100 ms {\n    say "block ran", instant\n    wait 500 ms\n    say "block returned", instant\n}\n';
const END = 'say "after ${v}", instant\nexit\n';
const inBlock = (expr: string) =>
  `timer async 100 ms {\n    let w = ${expr}\n    say "in block \${w}", instant\n}\n`;

/**
 * The file conversions: each call, the code that readies its operand, the expression that converts, and the warnings a
 * case of it compiles with.
 */
const FILE_CALLS = [
  ["fileFromBase64", "", 'fileFromBase64("aGVsbG8=", default: "")', []],
  ["fileToBase64", STORE, "fileToBase64(f)", []],
  ["hashFile", STORE, "hashFile(f)", []],
  ["toJson", STORE, "toJson([f, f])", []],
  [
    "fromJson",
    "",
    'fromJson("[\\"data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==\\", 1]", default: [])',
    ["TSV042"],
  ],
] as const;

const SECRET = 'let s = encryptText("plain", password: "pw", publicKey: false, timeLock: false)\n';
const LOCKED_FILE = `${STORE}let g = encryptFile(f, password: "pw", publicKey: false, timeLock: false)\n`;
const PW = 'password: "pw", publicKey: false, timeLock: false';
const CHOOSE = 'password: askPassword("Choose", hint: "four"), publicKey: false, timeLock: false';

/**
 * The locks: each call by how it starts, the code that readies its operand, its expression, and the steps a host that
 * submits and locks or opens meets, in order: `ask` the player's (the dialog or the password field), `work` the host's.
 */
const LOCK_FORMS = [
  ["encryptText:work", "", `encryptText("x", ${PW})`, ["work"]],
  ["encryptText:dialog", "", 'encryptText("x")', ["ask", "work"]],
  ["encryptText:field", "", `encryptText("x", ${CHOOSE})`, ["ask", "work"]],
  ["decryptText:work", SECRET, 'decryptText(s, password: "pw", default: "closed")', ["work"]],
  [
    "decryptText:work-then-dialog",
    SECRET,
    'decryptText(s, default: "closed")',
    ["work", "ask", "work"],
  ],
  [
    "decryptText:field",
    SECRET,
    'decryptText(s, password: askPassword("Password"), default: "closed")',
    ["ask", "work"],
  ],
  ["encryptFile:work", STORE, `encryptFile(f, ${PW})`, ["work"]],
  ["encryptFile:dialog", STORE, "encryptFile(f)", ["ask", "work"]],
  ["encryptFile:field", STORE, `encryptFile(f, ${CHOOSE})`, ["ask", "work"]],
  ["decryptFile:work", LOCKED_FILE, 'decryptFile(g, password: "pw", default: "")', ["work"]],
  [
    "decryptFile:field",
    LOCKED_FILE,
    'decryptFile(g, password: askPassword("Password"), default: "")',
    ["ask", "work"],
  ],
  [
    "decryptFile:work-then-dialog",
    LOCKED_FILE,
    'decryptFile(g, default: "")',
    ["work", "ask", "work"],
  ],
] as const;

/** Every action form: the file conversions, which are each one `work` step, and the locks, with the step each starts at. */
export const FORMS: ReadonlyMap<string, "work" | "ask"> = new Map([
  ...FILE_CALLS.map(([call]) => [`${call}:work`, "work"] as const),
  ...LOCK_FORMS.map(([form, , , steps]) => [form, steps[0]] as const),
]);

/** The host's inputs that ready an operand: a run's file store answered, a lock answered. */
const ready = (code: string): Input[] =>
  code === LOCKED_FILE ? ["answer", "answer"] : code === "" ? [] : ["answer"];
const answering = (steps: readonly string[]): Input[] => steps.map(() => "answer");

const cases: Case[] = [];
for (const [call, operand, expr, warnings] of FILE_CALLS) {
  const form = `${call}:work`;
  const warned = warnings.length === 0 ? {} : { warnings };
  cases.push(
    {
      id: `${form} queued`,
      form,
      relation: "queued",
      block: "timer",
      source: `${operand}${TICK}let v = ${expr}\n${END}`,
      inputs: [...ready(operand), ["time", 500], "answer"],
      ...warned,
    },
    {
      id: `${form} inside over delay`,
      form,
      relation: "inside",
      block: "timer",
      parked: "delay",
      source: `${operand}${inBlock(expr)}wait 1 s\nlet v = 0\n${END}`,
      inputs: [...ready(operand), ["time", 100], "answer", ["time", 1100]],
      ...warned,
    },
  );
}
for (const [form, operand, expr, steps] of LOCK_FORMS) {
  const work = steps[0] === "work";
  cases.push(
    {
      id: `${form} due at its first step`,
      form,
      relation: work ? "queued" : "interrupts",
      block: "timer",
      source: `${operand}${TICK}let v = ${expr}\n${END}`,
      inputs: [...ready(operand), ["time", 500], ...answering(steps)],
    },
    {
      id: `${form} inside over delay`,
      form,
      relation: "inside",
      block: "timer",
      parked: "delay",
      source: `${operand}${inBlock(expr)}wait 1 s\nlet v = 0\n${END}`,
      inputs: [...ready(operand), ["time", 100], ...answering(steps), ["time", 1100]],
    },
  );
  // A block that waits over an ask it parks; a lock that only works queues it as the row above does.
  if (steps.some((step) => step === "ask"))
    cases.push({
      id: `${form} under a block that waits`,
      form,
      relation: work ? "queued" : "suspended",
      block: "timer",
      source: `${operand}${HOLD}let v = ${expr}\n${END}`,
      inputs: [
        ...ready(operand),
        ["time", 200],
        ...(work ? [] : (["answerSuspended"] as const)),
        // The block returned; its steps are answered as the play goes on.
        ["time", 700],
      ],
    });
}
cases.push(
  {
    id: "decryptText:work-then-dialog due at work, starting over its dialog",
    form: "decryptText:work-then-dialog",
    relation: "queued then interrupts",
    block: "timer",
    source: `${SECRET}${TICK}let v = decryptText(s, default: "closed")\n${END}`,
    inputs: ["answer", ["time", 500], "answer", "answer", "answer"],
  },
  {
    // Its work answered `ask`, the dialog parked and answered while parked, submitted after the return, answered `ask`
    // again with a notice, then cancelled, which gives the default.
    id: "decryptFile:work-then-dialog due at work, its dialog parked, asked again and cancelled",
    form: "decryptFile:work-then-dialog",
    relation: "queued then interrupts",
    block: "timer",
    source: `${LOCKED_FILE}${HOLD}let v = decryptFile(g, default: "")\n${END}`,
    inputs: [
      ...ready(LOCKED_FILE),
      ["time", 200],
      ["answerAs", { kind: "ask" }],
      "answerSuspended",
      ["time", 800],
      ["answerAs", { kind: "submitted" }],
      ["answerAs", { kind: "ask", notice: "wrongPassword" }],
      ["answerAs", { kind: "cancelled" }],
    ],
  },
  {
    id: "encryptText:dialog due at its work step, queued behind it",
    form: "encryptText:dialog",
    relation: "queued at a later step",
    block: "timer",
    source: `${TICK.replace("100 ms", "300 ms")}let v = encryptText("x")\n${END}`,
    inputs: ["answer", ["time", 500], "answer"],
  },
  {
    id: "encryptText:dialog under a block that exits",
    form: "encryptText:dialog",
    relation: "suspended",
    block: "timer",
    source: `timer async 100 ms {\n    say "leaving", instant\n    exit\n}\nlet v = encryptText("x")\n${END}`,
    inputs: [["time", 200]],
  },
);

/** The roots below a block's own file conversion or lock, by the kind the block parks, and the inputs to its start. */
const PARKS: readonly (readonly [NonNullable<Case["parked"]>, string, readonly Input[]])[] = [
  ["chatPacingGate", 'say "Read this one slowly, all of it, word by word."\n', [["time", 100]]],
  ["interaction", 'let q = askText("Name?")\n', [["time", 100]]],
  [
    "mediaPlayback",
    'playAudio "a.mp3"\n',
    [
      ["load", 1, 5000],
      ["time", 100, "media"],
    ],
  ],
  ["lock", 'let z = encryptText("z")\n', [["time", 100], "answerSuspended"]],
  ["none", `let z = encryptText("z", ${PW})\n`, [["time", 100], "answer"]],
];
for (const [parked, root, inputs] of PARKS)
  for (const [form, operand, expr] of [
    ["hashFile:work", STORE, "hashFile(f)"],
    ["encryptText:dialog", "", 'encryptText("y")'],
  ] as const)
    cases.push({
      id: `${form} inside over ${parked}`,
      form,
      relation: "inside",
      block: "timer",
      parked,
      source: `${operand}${inBlock(expr)}${root}let v = 0\n${END}`,
      inputs: [...ready(operand), ...inputs],
    });

const BUTTON = 'showPermanentButton "B" {\n    say "button ran", instant\n    wait 500 ms\n}\n';
const MEDIA = 'playAudio async "a.mp3" {\n    say "media block ran", instant\n    wait 500 ms\n}\n';
cases.push(
  {
    id: "encryptText:dialog under a button's block",
    form: "encryptText:dialog",
    relation: "interrupts",
    block: "button",
    source: `${BUTTON}let v = encryptText("x")\n${END}`,
    inputs: [["press", 1], "answerSuspended", ["time", 600], "answer", "answer"],
  },
  {
    id: "hashFile:work with a button's block queued",
    form: "hashFile:work",
    relation: "queued",
    block: "button",
    source: `${STORE}${BUTTON}let v = hashFile(f)\n${END}`,
    inputs: ["answer", ["press", 1], "answer", ["time", 600]],
  },
  {
    id: "encryptText:dialog under a media's block",
    form: "encryptText:dialog",
    relation: "interrupts",
    block: "media",
    source: `${MEDIA}let v = encryptText("x")\n${END}`,
    inputs: [
      ["load", 1, 200],
      ["time", 300, "media"],
      "answerSuspended",
      ["time", 900],
      "answer",
      "answer",
    ],
  },
  {
    id: "hashFile:work with a media's block queued",
    form: "hashFile:work",
    relation: "queued",
    block: "media",
    source: `${STORE}${MEDIA}let v = hashFile(f)\n${END}`,
    inputs: ["answer", ["load", 1, 200], ["time", 300, "media"], "answer", ["time", 900]],
  },
);

export const CASES: readonly Case[] = cases;

/**
 * The relations no case holds, by the step the action starts at, each with its reason: a block interrupts neither a
 * file conversion nor a lock's `work` step (`interruptibleAction`); one due while an ask waits starts over it.
 */
export const IMPOSSIBLE: Readonly<Record<string, string>> = {
  "work interrupts": "a block interrupts no host step: interruptibleAction gives null",
  "work suspended": "a block interrupts no host step, so none runs over one parked",
  "ask queued": "a block due while an ask waits starts over it instead",
};

/**
 * The block sources played beside the timer's, a representative axis: once queued, `startChainBlock` starts the three
 * alike, and what makes each due is its own family's. Each holds one lock form and one file form.
 */
export const BLOCK_SOURCES = {
  button: ["encryptText:dialog interrupts", "hashFile:work queued"],
  media: ["encryptText:dialog interrupts", "hashFile:work queued"],
} as const;

/**
 * A block's `goto` of a label out of the root's unfinished `let`, its lock's ask parked: the play reaches `halted` as
 * today's, whose save is #4438's known difference.
 */
export const TRANSFER: Case = {
  id: "encryptText:dialog left by a block's goto",
  form: "encryptText:dialog",
  relation: "suspended",
  block: "timer",
  source:
    'timer async 100 ms {\n    wait 500 ms\n    goto done\n}\nlet v = encryptText("x")\nsay "unreachable", instant\nlabel done\nsay "arrived", instant\nexit\n',
  inputs: [
    ["time", 200],
    ["time", 700],
  ],
};
