import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import baseTest from "node:test";

import { compileProject, compileSource } from "../../../src/compiler.js";
import { writeJson } from "../../../src/compiler/javascript/json.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { PlayHost } from "../../helpers/generated-play/fixtures.js";
import { waitingPlan } from "../../helpers/generated-waiting/waiting-side.js";
import { closing, exit, type Expected, fault, says, stack, waited, warning } from "../played.js";
import { type Answer, wrongRow } from "./played-rows.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const MODULES = "tests/helpers/generated-waiting/modules";

// File conversions and locks in generated code: each is emitted as a re-entry at `R = 2i + 1` (`reentryCode`), and one
// that waits resumes there with the host's answer. Three tables of one emitter: each form in each position an ask is admitted in, the host's answers a
// play does not give, and the runtime side's fixtures' plays.

const FRESH = { seed: 7, globals: { h: "text" } };
const OPTIONS = { globals: ["h"] };

/** The Base64 of a PNG file's first 8 bytes and the start of its header, a file of an image type (V30 §33). */
const PNG = "iVBORw0KGgoAAAANSUhEUg==";
const PHOTO = `let photo = fileFromBase64("${PNG}", default: "")`;
const LOCK = 'password: "pw", publicKey: false, timeLock: false';
const SLOW = "function slow(text: string) {\n  wait 1 s\n  return text\n}";

/**
 * The lines of a play whose file stores and locks a host answers as it holds them (`held`, `PlayHost`): each store a
 * fresh reference `test-file-<n>`, a read the Base64 of the reference's UTF-8 and a hash its SHA-256, a text locked as
 * the Base64 of `locked <n>`, a file locked or opened a fresh reference; the stored files shown after each change; the
 * stack, where it changes, after the request the play waits at.
 */
class Lines {
  readonly host = new PlayHost();
  readonly lines: Expected[] = [];
  readonly #stored: string[] = [];
  #locked = 0;
  #stack: Expected | null = null;
  /** Whether a stack was shown: the play's last run then leaves the call's frame, after its `exit`. */
  stacked = false;
  /** The draws of the session's generator the play takes. */
  draws = 0;

  /** The stack the next request is made in, shown after it. */
  within(stacked: Expected): void {
    this.#stack = stacked;
  }

  /** A request's line, then the stack it is made in where it changed. */
  #requested(line: string): void {
    this.lines.push(line);
    if (this.#stack !== null) {
      this.lines.push(this.#stack);
      this.stacked = true;
    }
    this.#stack = null;
  }

  /** A store of `PNG`'s bytes, and its fresh reference. */
  store(): string {
    const reference = this.host.freshReference("file");
    this.#requested(
      `request fileStore operation="store" files=[{"type":"image/png","base64":"${PNG}"}] references=[]`,
    );
    this.lines.push(
      `complete fileStore {"kind":"stored","references":["${reference}"]}`,
      `completed fileStore completed outcome="stored" references=["${reference}"]`,
    );
    this.#files(reference);
    return reference;
  }

  /** A read of `reference`, and its bytes as Base64. */
  read(reference: string): string {
    const bytes = this.host.fileBytes(reference);
    this.#requested(`request fileStore operation="read" files=[] references=["${reference}"]`);
    this.lines.push(
      `complete fileStore {"kind":"read","files":["${bytes}"]}`,
      'completed fileStore completed outcome="read" references=[]',
    );
    return bytes;
  }

  /** A hash of `reference`, and its SHA-256. */
  hash(reference: string): string {
    const hash = this.host.fileHash(reference);
    this.#requested(`request fileStore operation="hash" files=[] references=["${reference}"]`);
    this.lines.push(
      `complete fileStore {"kind":"hashed","hashes":["${hash}"]}`,
      'completed fileStore completed outcome="hashed" references=[]',
    );
    return hash;
  }

  /** `encryptText` of "x" with the password "pw", and its lock. */
  lockText(): string {
    const text = Buffer.from(`locked ${this.#locked}`, "utf8").toString("base64");
    this.#locked += 1;
    this.#requested(request("x", "encryptText"));
    this.lines.push(
      `complete lock {"kind":"locked","text":"${text}"}`,
      'completed lock completed outcome="locked"',
    );
    return text;
  }

  /** `decryptText` of `text` with the password "pw", which opens to "x". */
  openText(text: string): string {
    this.#requested(request(text, "decryptText"));
    this.lines.push(
      'complete lock {"kind":"opened","text":"x"}',
      'completed lock completed outcome="opened"',
    );
    return "x";
  }

  /** `encryptFile` of `reference` with the password "pw", and the locked file's fresh reference. */
  lockFile(reference: string): string {
    const file = this.host.freshReference("file");
    this.#requested(request(reference, "encryptFile"));
    this.lines.push(
      `complete lock {"kind":"locked","file":"${file}"}`,
      `completed lock completed outcome="locked" file="${file}"`,
    );
    this.#files(file);
    return file;
  }

  /** `decryptFile` of `reference` with the password "pw", and the opened file's fresh reference, of no known type. */
  openFile(reference: string): string {
    const file = this.host.freshReference("file");
    this.#requested(request(reference, "decryptFile"));
    this.lines.push(
      `complete lock {"kind":"opened","file":"${file}","type":"application/octet-stream"}`,
      `completed lock completed outcome="opened" file="${file}"`,
    );
    this.#files(file);
    return file;
  }

  #files(reference: string): void {
    this.#stored.push(reference);
    this.lines.push(`files ${JSON.stringify(this.#stored)}`);
  }
}

/**
 * A lock's step for `value`: its `work` step with the password "pw" and no other opener by default; else its phase,
 * its written password (`null`: none), the openers its dialog offers, its password field's hint and its `key:`.
 */
const request = (
  value: string,
  call: string,
  {
    phase = "work",
    password = "pw",
    choices = [],
    hint,
    key,
  }: {
    readonly phase?: string;
    readonly password?: string | null;
    readonly choices?: readonly string[];
    readonly hint?: string | null;
    readonly key?: string;
  } = {},
): string =>
  `request lock${key === undefined ? "" : ` key=${JSON.stringify(key)}`} value=${JSON.stringify(value)} call="${call}" phase="${phase}"${password === null ? "" : ` password=${JSON.stringify(password)}`} choices=${JSON.stringify(choices)} publicKeys=[]${hint === undefined ? "" : ` passwordField(${hint === null ? "" : `hint=${JSON.stringify(hint)}`})`} resumes=0`;

/** A lock step answered with `payload`, and its completion's outcome. */
const answered = (payload: Readonly<Record<string, unknown>>, outcome: string): string[] => [
  `complete lock ${JSON.stringify(payload)}`,
  `completed lock completed outcome="${outcome}"`,
];

/** A decrypt call's dialog: its `work` step with no opener asks, and its dialog is answered `answer`. */
const dialog = (value: string, call: string, answer: string): string[] => [
  request(value, call, { password: null }),
  ...answered({ kind: "ask" }, "ask"),
  request(value, call, { phase: "ask", password: null }),
  ...answered({ kind: answer }, answer),
];

/** A file store answered as failed, its completion's lines. */
const FAILED_STORE = [
  'complete fileStore {"kind":"failed"}',
  'completed fileStore completed outcome="failed" references=[]',
];
/** A wait of 1 s ending at `deadlineMs` inside `frames`, observed at its deadline. */
const inside = (
  deadlineMs: number,
  ...frames: readonly (readonly [string, string])[]
): Expected[] => [waited(deadlineMs)[0], stack(...frames), ...waited(deadlineMs).slice(1)];
const STORE = `request fileStore operation="store" files=[{"type":"image/png","base64":"${PNG}"}] references=[]`;

/** The names a form's setup binds, each to the reference or lock its play gave. */
type Names = Readonly<Record<string, string>>;

/**
 * A form: its setup lines and their play, its expression and the play of one evaluation, which gives the text
 * `"${r}"` says of its value (V30 §13 "JSON and Base64", "Hashes", "Encryption"; V30 §33 "Stored files").
 */
interface Form {
  readonly setup: readonly string[];
  readonly ready: (lines: Lines) => Names;
  readonly expression: string;
  readonly evaluate: (lines: Lines, names: Names) => string;
  /** A test of its value for a `while`'s head, `${expression} != ""` when absent. */
  readonly test?: (expression: string) => string;
  /** Parameter defaults reject lock calls as interactive (`TSV032`). */
  readonly lock?: true;
  /** The draws each say of its value takes, none when absent. */
  readonly drawn?: number;
  /** The warnings its compile gives in a position, by code in compiler order; none where a position is absent. */
  readonly warnings?: Readonly<Record<string, readonly string[]>>;
  /**
   * Played at the top level only: it waits for nothing of its own, so in each other position its setup's store, where
   * it has one, is `fileFromBase64`'s and its re-entry's way on that of the forms that wait (test review, ruling 44050).
   */
  readonly topOnly?: true;
}

const photo = (lines: Lines): Names => ({ photo: lines.store() });
const none = (): Names => ({});

const FORMS: Readonly<Record<string, Form>> = {
  // A file's type comes from its bytes: the host's are no image's, so `application/octet-stream`.
  "toJson with a file": {
    setup: [PHOTO],
    ready: photo,
    expression: "toJson([photo])",
    evaluate: (lines, { photo }) =>
      JSON.stringify([`data:application/octet-stream;base64,${lines.read(photo!)}`]),
  },
  "toJson without a file": {
    setup: [],
    ready: none,
    expression: "toJson([1, 2])",
    evaluate: () => "[1,2]",
    topOnly: true,
  },
  "toJson with files: false": {
    setup: [PHOTO],
    ready: photo,
    expression: "toJson([photo], files: false)",
    evaluate: (_lines, { photo }) => JSON.stringify([photo]),
    topOnly: true,
  },
  "toJson with a computed files:": {
    setup: [PHOTO],
    ready: photo,
    expression: 'toJson([photo], files: h != "text")',
    evaluate: (_lines, { photo }) => JSON.stringify([photo]),
    topOnly: true,
  },
  // RECORDED: each say of `"${r}"` of the list `[file, 1]` draws one item (V30 §4, list selection in interpolation),
  // by seed 7 the file; a while's head reads its length and draws none. No document says which item a draw gives.
  "fromJson storing a file": {
    setup: [],
    ready: none,
    expression: `fromJson("[\\"data:image/png;base64,${PNG}\\", 1]", default: [])`,
    evaluate: (lines) => lines.store(),
    test: (expression) => `${expression}.length > k`,
    drawn: 1,
    // (its list's element type is not settled, so a shown element warns and is checked when the script runs, V30 §13
    // "JSON and Base64" and "Compile errors, warnings"; a parameter's default also warns at its unwritten parameter's
    // use, ADR 0021 rule 1.5)
    warnings: {
      "top level": ["TSV042"],
      "an if's way": ["TSV042"],
      "a flat else if chain's middle link": ["TSV042"],
      "a loop's body": ["TSV042"],
      "a function, called twice": ["TSV078", "TSV042", "TSV042"],
      "a parameter's default": ["TSV078", "TSV042"],
      "another call's lazy default": ["TSV042"],
    },
  },
  fileFromBase64: {
    setup: [],
    ready: none,
    expression: `fileFromBase64("${PNG}", default: "")`,
    evaluate: (lines) => lines.store(),
  },
  fileToBase64: {
    setup: [PHOTO],
    ready: photo,
    expression: "fileToBase64(photo)",
    evaluate: (lines, { photo }) => lines.read(photo!),
  },
  hashFile: {
    setup: [PHOTO],
    ready: photo,
    expression: "hashFile(photo)",
    evaluate: (lines, { photo }) => lines.hash(photo!),
  },
  encryptText: {
    setup: [],
    ready: none,
    expression: `encryptText("x", ${LOCK})`,
    evaluate: (lines) => lines.lockText(),
    lock: true,
  },
  decryptText: {
    setup: [`let s = encryptText("x", ${LOCK})`],
    ready: (lines) => ({ s: lines.lockText() }),
    expression: 'decryptText(s, password: "pw", default: "no")',
    evaluate: (lines, { s }) => lines.openText(s!),
    lock: true,
  },
  encryptFile: {
    setup: [PHOTO],
    ready: photo,
    expression: `encryptFile(photo, ${LOCK})`,
    evaluate: (lines, { photo }) => lines.lockFile(photo!),
    lock: true,
  },
  decryptFile: {
    setup: [PHOTO, `let lf = encryptFile(photo, ${LOCK})`],
    ready: (lines) => {
      const file = lines.store();
      return { photo: file, lf: lines.lockFile(file) };
    },
    expression: 'decryptFile(lf, password: "pw", default: "")',
    evaluate: (lines, { lf }) => lines.openFile(lf!),
    lock: true,
  },
};

const EMPTY = "stack";
const indent = (lines: readonly string[]): string[] => lines.map((line) => `  ${line}`);
const SAY = 'say "${r}", instant';

/** A position an ask is admitted in: the source around a form, and its play's lines but the closing `exit`'s. */
interface Position {
  readonly source: (form: Form) => readonly string[];
  readonly play: (form: Form, lines: Lines) => void;
}

/** The setup played, then the form evaluated once and its text said. */
function once(form: Form, lines: Lines): void {
  said(form, lines, form.evaluate(lines, form.ready(lines)));
}

/** `text`, the form's value, said, and the draws that takes (`Form.drawn`). */
function said(form: Form, lines: Lines, text: string): void {
  lines.lines.push(...says(text));
  lines.draws += form.drawn ?? 0;
}

const POSITIONS: Readonly<Record<string, Position>> = {
  "top level": { source: (form) => [...form.setup, `let r = ${form.expression}`, SAY], play: once },
  "an if's way": {
    source: (form) => [
      ...form.setup,
      'if h == "text" {',
      ...indent([`let r = ${form.expression}`, SAY]),
      "}",
    ],
    play: once,
  },
  "a flat else if chain's middle link": {
    source: (form) => [
      ...form.setup,
      'if h == "a" {',
      '  say "a", instant',
      '} else if h == "text" {',
      ...indent([`let r = ${form.expression}`, SAY]),
      "} else {",
      '  say "c", instant',
      "}",
    ],
    play: once,
  },
  "a loop's body": {
    source: (form) => [
      ...form.setup,
      "repeat 2 {",
      ...indent([`let r = ${form.expression}`, SAY]),
      "}",
    ],
    play: (form, lines) => {
      const names = form.ready(lines);
      for (let round = 0; round < 2; round += 1) said(form, lines, form.evaluate(lines, names));
    },
  },
  "a function, called twice": {
    source: (form) => [
      "function g {",
      ...indent([...form.setup, `return ${form.expression}`]),
      "}",
      "let r = g()",
      SAY,
      "let q = g()",
      'say "${q}", instant',
    ],
    play: (form, lines) => {
      for (const call of ["r = «g()»", "q = «g()»"]) {
        lines.within(stack(["g", call]));
        once(form, lines);
      }
    },
  },
  // Its head is true twice and false at `k < 2` the third time, its form evaluated first each time.
  "a while's head, evaluated three times": {
    source: (form) => [
      ...form.setup,
      "let k = 0",
      `while ${form.test?.(form.expression) ?? `${form.expression} != ""`} and k < 2 {`,
      "  k = k + 1",
      "}",
      'say "${k}", instant',
    ],
    play: (form, lines) => {
      const names = form.ready(lines);
      for (let round = 0; round < 3; round += 1) form.evaluate(lines, names);
      lines.lines.push(...says("2"));
    },
  },
  // The default is evaluated for the call that leaves its argument out, not for the one that gives it (V30 §11).
  "a parameter's default": {
    source: (form) => [
      ...form.setup,
      `function f(x = ${form.expression}) {`,
      "  return x",
      "}",
      "let r = f()",
      SAY,
      'let q = f("given")',
      'say "${q}", instant',
    ],
    play: (form, lines) => {
      const names = form.ready(lines);
      lines.within(stack(["f", "f()"]));
      said(form, lines, form.evaluate(lines, names));
      lines.lines.push(...says("given"));
    },
  },
  // Text that is no JSON gives the default, evaluated only then (V30 §13, §18).
  "another call's lazy default": {
    source: (form) => [
      ...form.setup,
      `let r = fromJson("not json", default: ${form.expression})`,
      SAY,
    ],
    play: once,
  },
};

/** A file conversion and a lock played restored and forked in every position; the others at the top level only. */
const EVERY_WAY = new Set(["fileFromBase64", "decryptText"]);

test("each file conversion and lock plays as V30 says in each position an ask is admitted in, restored and forked at the top level, and one of each kind in every position", async () => {
  for (const [formName, form] of Object.entries(FORMS))
    for (const [positionName, position] of Object.entries(POSITIONS)) {
      if (form.topOnly === true && positionName !== "top level") continue;
      const label = `${formName} in ${positionName}`;
      const source = `${position.source(form).join("\n")}\nexit`;
      if (form.lock === true && positionName === "a parameter's default") {
        const codes = compileSource(source, OPTIONS).diagnostics.map((each) => each.code);
        assert.deepEqual([...new Set(codes)], ["TSV032"], label);
        continue;
      }
      const lines = new Lines();
      position.play(form, lines);
      const ways =
        positionName === "top level" || EVERY_WAY.has(formName)
          ? (["-", "RF", "A"] as const)
          : (["-"] as const);
      assert.equal(
        await wrongRow({
          files: source,
          plan: compileValidPlan(source, OPTIONS, form.warnings?.[positionName]),
          fresh: FRESH,
          lines: [...lines.lines, closing(), ...(lines.stacked ? [EMPTY] : [])],
          draws: lines.draws,
          ways,
        }),
        null,
        label,
      );
    }
});

const at =
  (n: number, answer: Readonly<Record<string, unknown>>): Answer =>
  (_action, index) =>
    index === n ? answer : undefined;
const FAILED = { kind: "failed" };
const HELD: Answer = () => undefined;
/** The SHA-256 of the stored photo `test-file-1`'s bytes, the host's (`PlayHost.fileHash`); a text locked first; a key. */
const HASH = new PlayHost().fileHash("test-file-1");
const LOCKED = Buffer.from("locked 0", "utf8").toString("base64");
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
/** The photo stored as `test-file-1`. */
const stored = (): string[] => [
  STORE,
  'complete fileStore {"kind":"stored","references":["test-file-1"]}',
  'completed fileStore completed outcome="stored" references=["test-file-1"]',
  'files ["test-file-1"]',
];
/** JSON text of one data URL, which fits a text default, so that `fromJson` stores it (V30 §13). */
const URL = `"\\"data:image/png;base64,${PNG}\\""`;

/** Sources whose host answers fail, refuse, cancel or take several steps, and their lines. */
const SCRIPTED: readonly (readonly [
  label: string,
  source: string,
  answer: Answer,
  lines: readonly Expected[],
])[] = [
  [
    "a store that fails owes its default, which waits",
    `${SLOW}\nlet p = fileFromBase64("iVBORw0KGgoAAAANSUhEUg==", default: slow("none"))\nsay "\${p}", instant`,
    at(0, FAILED),
    [
      STORE,
      ...FAILED_STORE,
      warning("TSW019", `fileFromBase64("${PNG}", default: slow("none"))`),
      ...inside(1000, ["slow", 'slow("none")']),
      ...says("none"),
      closing(),
      EMPTY,
    ],
  ],
  [
    "a read that fails",
    `${PHOTO}\nsay fileToBase64(photo), instant`,
    at(1, FAILED),
    [
      ...stored(),
      'request fileStore operation="read" files=[] references=["test-file-1"]',
      ...FAILED_STORE,
      fault("TSR085", "function", "fileToBase64(photo)"),
    ],
  ],
  [
    "a hash that fails, the second in a function in a loop",
    `${PHOTO}\nfunction d(f) {\n  return hashFile(f)\n}\nrepeat 2 {\n  say d(photo), instant\n}`,
    at(2, FAILED),
    [
      ...stored(),
      'request fileStore operation="hash" files=[] references=["test-file-1"]',
      stack(["d", "d(photo)"]),
      `complete fileStore {"kind":"hashed","hashes":["${HASH}"]}`,
      'completed fileStore completed outcome="hashed" references=[]',
      ...says(HASH),
      'request fileStore operation="hash" files=[] references=["test-file-1"]',
      ...FAILED_STORE,
      fault("TSR085", "function", "hashFile(f)"),
    ],
  ],
  [
    "toJson's read that fails",
    `${PHOTO}\nsay toJson([photo]), instant`,
    at(1, FAILED),
    [
      ...stored(),
      'request fileStore operation="read" files=[] references=["test-file-1"]',
      ...FAILED_STORE,
      fault("TSR085", "function", "toJson([photo])"),
    ],
  ],
  [
    "fromJson's store that fails owes its default, which waits",
    `${SLOW}\nlet xs = fromJson(${URL}, default: slow("late"))\nsay "\${xs}", instant`,
    at(0, FAILED),
    [
      STORE,
      ...FAILED_STORE,
      warning("TSW019", `fromJson(${URL}, default: slow("late"))`),
      ...inside(1000, ["slow", 'slow("late")']),
      ...says("late"),
      closing(),
      EMPTY,
    ],
  ],
  [
    "a store that fails in a while's head ends the loop by its default",
    'let k = 0\nwhile fileFromBase64("iVBORw0KGgoAAAANSUhEUg==", default: "") != "" and k < 3 {\n  k = k + 1\n}\nsay "${k}", instant',
    at(1, FAILED),
    [
      ...stored(),
      STORE,
      ...FAILED_STORE,
      warning("TSW019", `fileFromBase64("${PNG}", default: "")`),
      ...says("1"),
      closing(),
    ],
  ],
  [
    "a lock that fails",
    `say encryptText("x", ${LOCK}), instant`,
    at(0, { kind: "failed", reason: "unavailable" }),
    [
      request("x", "encryptText"),
      ...answered({ kind: "failed", reason: "unavailable" }, "failed"),
      fault("TSR086", "function", `encryptText("x", ${LOCK})`),
    ],
  ],
  [
    "a file lock that cannot read its file",
    `${PHOTO}\nsay encryptFile(photo, ${LOCK}), instant`,
    at(1, { kind: "failed", reason: "unreadable" }),
    [
      ...stored(),
      request("test-file-1", "encryptFile"),
      ...answered({ kind: "failed", reason: "unreadable" }, "unreadable"),
      fault("TSR085", "function", `encryptFile(photo, ${LOCK})`),
    ],
  ],
  [
    "an open that does not open owes its default, which waits",
    `${SLOW}\nlet s = encryptText("x", ${LOCK})\nsay decryptText(s, password: "pw", default: slow("closed")), instant`,
    at(1, { kind: "notOpened" }),
    [
      request("x", "encryptText"),
      ...answered({ kind: "locked", text: LOCKED }, "locked"),
      request(LOCKED, "decryptText"),
      ...answered({ kind: "notOpened" }, "notOpened"),
      ...inside(1000, ["slow", 'slow("closed")']),
      ...says("closed"),
      closing(),
      EMPTY,
    ],
  ],
  [
    "an unlock dialog cancelled, in a function after a wait, then the same call's submitted",
    `function open(t) {\n  wait 1 s\n  return decryptText(t, default: "none")\n}\nlet s = encryptText("x", ${LOCK})\nsay open(s), instant\nsay open(s), instant`,
    at(2, { kind: "cancelled" }),
    [
      request("x", "encryptText"),
      ...answered({ kind: "locked", text: LOCKED }, "locked"),
      ...inside(1000, ["open", `${LOCK})\nsay «open(s)»`]),
      request(LOCKED, "decryptText", { password: null }),
      ...answered({ kind: "ask" }, "ask"),
      request(LOCKED, "decryptText", { phase: "ask", password: null }),
      ...answered({ kind: "cancelled" }, "cancelled"),
      ...says("none"),
      ...inside(2000, ["open", "instant\nsay «open(s)»"]),
      request(LOCKED, "decryptText", { password: null }),
      ...answered({ kind: "ask" }, "ask"),
      request(LOCKED, "decryptText", { phase: "ask", password: null }),
      ...answered({ kind: "submitted" }, "submitted"),
      request(LOCKED, "decryptText", { password: null }),
      ...answered({ kind: "opened", text: "x" }, "opened"),
      ...says("x"),
      closing(),
      EMPTY,
    ],
  ],
  [
    "a lock whose dialog offers the public key, the one opener written true",
    'say encryptText("payload", password: "pw", publicKey: true, timeLock: false), instant',
    HELD,
    [
      request("payload", "encryptText", { phase: "ask", choices: ["publicKey"] }),
      ...answered({ kind: "submitted" }, "submitted"),
      request("payload", "encryptText", { choices: ["publicKey"] }),
      ...answered({ kind: "locked", text: LOCKED }, "locked"),
      ...says(LOCKED),
      closing(),
    ],
  ],
  [
    "a password field's lock across a wait, then an open by its dialog",
    'let s = encryptText("x", password: askPassword("Choose", hint: "h"), publicKey: false, timeLock: false)\nwait 1 s\nsay decryptText(s, default: "none"), instant',
    HELD,
    [
      ...says("Choose"),
      request("x", "encryptText", { phase: "ask", password: null, hint: "h" }),
      ...answered({ kind: "submitted" }, "submitted"),
      request("x", "encryptText", { password: null, hint: "h" }),
      ...answered({ kind: "locked", text: LOCKED }, "locked"),
      ...waited(1000),
      request(LOCKED, "decryptText", { password: null }),
      ...answered({ kind: "ask" }, "ask"),
      request(LOCKED, "decryptText", { phase: "ask", password: null }),
      ...answered({ kind: "submitted" }, "submitted"),
      request(LOCKED, "decryptText", { password: null }),
      ...answered({ kind: "opened", text: "x" }, "opened"),
      ...says("x"),
      closing(),
    ],
  ],
  [
    "a password field, then a computed key whose function says something",
    `function opener {\n  say "key", instant\n  return "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="\n}\nlet s = encryptText("x", ${LOCK})\nsay decryptText(s, password: askPassword("Code?", hint: "hint"), key: opener(), default: "closed"), instant`,
    HELD,
    [
      request("x", "encryptText"),
      ...answered({ kind: "locked", text: LOCKED }, "locked"),
      ...says("Code?", "key"),
      request(LOCKED, "decryptText", { phase: "ask", password: null, hint: "hint", key: KEY }),
      ...answered({ kind: "submitted" }, "submitted"),
      request(LOCKED, "decryptText", { password: null, hint: "hint", key: KEY }),
      ...answered({ kind: "opened", text: "x" }, "opened"),
      ...says("x"),
      closing(),
    ],
  ],
];

/** The row also played plainly and forked at every stop: a dialog cancelled, then one submitted, across waits. */
const EVERY_STOP =
  "an unlock dialog cancelled, in a function after a wait, then the same call's submitted";

test("file conversions and locks whose host fails, refuses, cancels or takes several steps play as V30 says, restored and forked at every stop, and the cancelled dialog's also plainly and forked", async () => {
  const wrong: string[] = [];
  for (const [label, source, answer, lines] of SCRIPTED) {
    const ways = label === EVERY_STOP ? (["-", "RF", "A"] as const) : (["RF"] as const);
    const message = await wrongRow({
      files: `${source}\nexit`,
      plan: compileValidPlan(`${source}\nexit`, OPTIONS),
      fresh: FRESH,
      answer,
      lines,
      ways,
    });
    if (message !== null) wrong.push(`${label}: ${message}`);
  }
  assert.deepEqual(wrong, []);
});

test("a lock's dialog that an expiry block interrupts asks again once the block returns, its count shown, restored and forked at every stop", async () => {
  // The block's return adds one to the step's `resumes` (docs/runtime/VALUES-AND-STORAGE.md); the dialog then asks.
  const source = `timer async 1 s {\n  say "due", instant\n}\nsay encryptText("x", password: true, publicKey: false, timeLock: false), instant\nexit`;
  const asked = { password: null, choices: ["password"] } as const;
  const lines: readonly Expected[] = [
    'request timer timer(roundDurationMs=1000 display="visible")',
    request("x", "encryptText", { ...asked, phase: "ask" }),
    "observe 1000",
    "completed timer finished",
    ...says("due"),
    "resumes 1",
    ...answered({ kind: "submitted" }, "submitted"),
    request("x", "encryptText", asked),
    ...answered({ kind: "locked", text: LOCKED }, "locked"),
    ...says(LOCKED),
    closing(),
  ];
  const operations = [
    { kind: "run" },
    { kind: "observeTime", nowMs: 1000, reports: [] },
    { kind: "run" },
  ] as const;
  assert.equal(
    await wrongRow({ files: source, fresh: FRESH, operations, lines, ways: ["R", "RF"] }),
    null,
  );
});

/** A read or a hash of the stored photo `test-file-1`, answered as the host holds it. */
const READ = [
  'request fileStore operation="read" files=[] references=["test-file-1"]',
  `complete fileStore {"kind":"read","files":["${new PlayHost().fileBytes("test-file-1")}"]}`,
  'completed fileStore completed outcome="read" references=[]',
];
const HASHED = [
  'request fileStore operation="hash" files=[] references=["test-file-1"]',
  `complete fileStore {"kind":"hashed","hashes":["${HASH}"]}`,
  'completed fileStore completed outcome="hashed" references=[]',
];

// "aGVsbG8=" is "hello", no image's bytes: the store's file is `application/octet-stream` (V30 §33). The lock does not
// open, so its default runs: `f()` says, waits and gives `h`.
const CANDIDATE: readonly Expected[] = [
  'request fileStore operation="store" files=[{"type":"application/octet-stream","base64":"aGVsbG8="}] references=[]',
  'complete fileStore {"kind":"stored","references":["test-file-1"]}',
  'completed fileStore completed outcome="stored" references=["test-file-1"]',
  'files ["test-file-1"]',
  request("test-file-1", "decryptFile", { password: null, key: "k" }),
  ...answered({ kind: "notOpened" }, "notOpened"),
  ...says("f"),
  ...inside(1000, ["f", "f()"]),
  ...says("text"),
  exit("exit"),
  EMPTY,
];

test("a lock's default the type core checks, owed after an open that does not open, waits and plays as V30 says, restored and forked at every stop", async () => {
  // V30 §13: a lock that does not open gives the default, evaluated only then; `h`, text, fits it (V30 §18).
  const source =
    'function f {\n  say "f", instant\n  wait 1 s\n  return h\n}\nlet file = fileFromBase64("aGVsbG8=", default: "none")\nsay decryptFile(file, key: "k", default: (f())), instant\nexit';
  const { plan } = compileProject([{ path: "main.tease", source }], OPTIONS);
  assert.ok(plan !== null);
  assert.ok(writeJson(plan).includes('"fallbackCheck"'));
  assert.equal(
    await wrongRow({
      files: source,
      plan,
      fresh: FRESH,
      answer: at(1, { kind: "notOpened" }),
      lines: CANDIDATE,
      ways: ["RF"],
    }),
    null,
  );
});

/**
 * The runtime side's file and lock fixtures, each with the answers of a play of its own tests, and `lock-text` with
 * its dialog cancelled; and the lines of its play.
 */
const FIXTURES: readonly (readonly [string, Answer, readonly Expected[], draws?: number])[] = [
  // Its store fails: the default `""` is no stored file for `hashFile` (TSR059).
  [
    "file-roundtrip",
    at(0, FAILED),
    [
      STORE,
      ...FAILED_STORE,
      warning("TSW019", `fileFromBase64("${PNG}", default: "")`),
      fault("TSR059", "function", "hashFile(picture)"),
    ],
  ],
  [
    "file-roundtrip",
    at(1, FAILED),
    [...stored(), HASHED[0]!, ...FAILED_STORE, fault("TSR085", "function", "hashFile(picture)")],
  ],
  // Every store fails, the photo's with its warning; `"!!"` is no Base64 and gives its default without one; no file is
  // involved in `{ a: 1 }` and in the default `""`.
  [
    "file-json-defaults",
    (action) => (action.kind === "fileStore" && action.operation === "store" ? FAILED : undefined),
    [
      STORE,
      ...FAILED_STORE,
      warning("TSW019", `fileFromBase64("${PNG}", default: "")`),
      ...inside(1000, ["slow", 'slow("late")']),
      ...inside(2000, ["slow", 'slow("bad")']),
      ...says('{"a":1}', '[""]', "late", "bad"),
      exit("exit"),
      EMPTY,
    ],
  ],
  // The note's default reads the file in `digest`'s frame, before its hash.
  [
    "file-contexts",
    HELD,
    [
      ...stored(),
      ...READ,
      READ[0]!,
      stack(["digest", "digest(photo)"]),
      ...READ.slice(1),
      ...HASHED,
      ...says(
        JSON.stringify([
          `data:application/octet-stream;base64,${new PlayHost().fileBytes("test-file-1")}`,
        ]),
      ),
      ...says(new PlayHost().fileBytes("test-file-1"), HASH),
      READ[0]!,
      EMPTY,
      ...READ.slice(1),
      READ[0]!,
      stack(["digest", "digest(photo)"]),
      ...READ.slice(1),
      ...HASHED,
      ...says(
        JSON.stringify([
          `data:application/octet-stream;base64,${new PlayHost().fileBytes("test-file-1")}`,
        ]),
      ),
      ...says(new PlayHost().fileBytes("test-file-1"), HASH),
      exit("exit"),
      EMPTY,
    ],
  ],
  // RECORDED, the next three rows: `random()` of `["a", "b", "c"]` draws once, "a" by seed 7 (V30 §4); no document says
  // which item a draw gives. A lock of `"!!"`, no Base64, gives its default without a step (V30 §13).
  [
    "lock-text",
    at(0, { kind: "failed", reason: "unavailable" }),
    [
      request("a", "encryptText"),
      ...answered({ kind: "failed", reason: "unavailable" }, "failed"),
      fault(
        "TSR086",
        "function",
        'encryptText(["a", "b", "c"].random(), password: "pw", publicKey: false, timeLock: false)',
      ),
    ],
    1,
  ],
  [
    "lock-text",
    at(1, { kind: "notOpened" }),
    [
      request("a", "encryptText"),
      ...answered({ kind: "locked", text: LOCKED }, "locked"),
      request(LOCKED, "decryptText"),
      ...answered({ kind: "notOpened" }, "notOpened"),
      ...dialog(LOCKED, "decryptText", "submitted"),
      request(LOCKED, "decryptText", { password: null }),
      ...answered({ kind: "opened", text: "a" }, "opened"),
      ...inside(1000, ["slow", 'slow("bad")']),
      ...says("closed", "a", "bad"),
      exit("exit"),
      EMPTY,
    ],
    1,
  ],
  [
    "lock-text",
    at(3, { kind: "cancelled" }),
    [
      request("a", "encryptText"),
      ...answered({ kind: "locked", text: LOCKED }, "locked"),
      request(LOCKED, "decryptText"),
      ...answered({ kind: "opened", text: "a" }, "opened"),
      ...dialog(LOCKED, "decryptText", "cancelled"),
      ...inside(1000, ["slow", 'slow("bad")']),
      ...says("a", "none", "bad"),
      exit("exit"),
      EMPTY,
    ],
    1,
  ],
  // A password field asks in the lock's dialog, its question said first (V30 §13); `password: true` offers the
  // password as the dialog's one opener.
  [
    "lock-file",
    HELD,
    [
      ...stored(),
      ...says("Choose"),
      request("test-file-1", "encryptFile", { phase: "ask", password: null, hint: "four letters" }),
      ...answered({ kind: "submitted" }, "submitted"),
      request("test-file-1", "encryptFile", { password: null, hint: "four letters" }),
      'complete lock {"kind":"locked","file":"test-file-2"}',
      'completed lock completed outcome="locked" file="test-file-2"',
      'files ["test-file-1","test-file-2"]',
      request("pick", "encryptText", { phase: "ask", password: null, choices: ["password"] }),
      ...answered({ kind: "submitted" }, "submitted"),
      request("pick", "encryptText", { password: null, choices: ["password"] }),
      ...answered({ kind: "locked", text: LOCKED }, "locked"),
      ...says("Password"),
      request("test-file-2", "decryptFile", { phase: "ask", password: null, hint: null }),
      ...answered({ kind: "submitted" }, "submitted"),
      request("test-file-2", "decryptFile", { password: null, hint: null }),
      'complete lock {"kind":"opened","file":"test-file-3","type":"application/octet-stream"}',
      'completed lock completed outcome="opened" file="test-file-3"',
      'files ["test-file-1","test-file-2","test-file-3"]',
      ...says(LOCKED, "test-file-3"),
      exit("exit"),
    ],
  ],
];

test("each file and lock fixture plays as its lines say on the stage's module, restored and forked at every stop", async () => {
  const wrong: string[] = [];
  for (const [row, [name, answer, lines, draws]] of FIXTURES.entries()) {
    const label = `${name} ${row}`;
    const files = { "main.tease": readFileSync(`${MODULES}/${name}.tease`, "utf8") };
    const message = await wrongRow({
      files,
      plan: waitingPlan(name),
      fresh: FRESH,
      answer,
      lines,
      ...(draws === undefined ? {} : { draws }),
      ways: ["RF"],
    });
    if (message !== null) wrong.push(`${label}: ${message}`);
  }
  assert.deepEqual(wrong, []);
});
