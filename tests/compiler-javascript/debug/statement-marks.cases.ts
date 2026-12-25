import type { Statement } from "../../../src/ast.js";
import type { MarkPhase } from "../../../src/compiler/javascript/statement-marks.js";

// The kind × place inventory of the debug form's marks (#4082), stated before any run from ADR 0027 decision 3 and the
// anchors #4082 settles: a `statement` mark's span runs from its earliest to its latest instruction's, a test's is the
// condition's, a loop's header runs up to its body's `{`, and a `switch`'s is its subject's.

/** Where a statement is written: `S` stands for it, each of its lines indented as the place's. */
export const PLACES = {
  root: "S\nexit",
  ifWay: "let c = true\nif c {\n  S\n}\nexit",
  elseWay: 'let c = false\nif c {\n  say "a", instant\n} else {\n  S\n}\nexit',
  whileBody: "let n = 0\nwhile n < 1 {\n  n += 1\n  S\n}\nexit",
  forBody: "for i in [1] {\n  S\n}\nexit",
  repeatBody: "repeat 1 {\n  S\n}\nexit",
  switchCase: "let k = 1\nswitch k {\n  case 1 {\n    S\n  }\n}\nexit",
  switchDefault: "let k = 1\nswitch k {\n  default {\n    S\n  }\n}\nexit",
  functionBody: "f()\nexit\nfunction f {\n  S\n}",
  timerBlock: "timer async 1 s {\n  S\n}\nwait 2 s\nexit",
} as const;
export type Place = keyof typeof PLACES;
// EVIDENCE: `PLACES` is a literal object whose own keys are exactly `Place`.
export const ALL_PLACES = Object.keys(PLACES) as Place[];

/** The marks a place's own statements give, as `Mark`s in source order, around those of its statement. */
export const PLACE_MARKS: Readonly<
  Record<Place, { readonly before: Mark[]; readonly after: Mark[] }>
> = {
  root: { before: [], after: [["statement", "exit"]] },
  ifWay: {
    before: [
      ["statement", "let c = true"],
      ["test", "c", 1],
    ],
    after: [["statement", "exit"]],
  },
  elseWay: {
    before: [
      ["statement", "let c = false"],
      ["test", "c", 1],
      ["statement", 'say "a", instant'],
    ],
    after: [["statement", "exit"]],
  },
  whileBody: {
    before: [
      ["statement", "let n = 0"],
      ["test", "while n < 1 "],
      ["statement", "n += 1"],
    ],
    after: [["statement", "exit"]],
  },
  forBody: {
    before: [
      ["entry", "for i in [1] "],
      ["round", "for i in [1] "],
    ],
    after: [["statement", "exit"]],
  },
  repeatBody: {
    before: [
      ["entry", "repeat 1 "],
      ["round", "repeat 1 "],
    ],
    after: [["statement", "exit"]],
  },
  switchCase: {
    before: [
      ["statement", "let k = 1"],
      ["statement", "k", 1],
    ],
    after: [["statement", "exit"]],
  },
  switchDefault: {
    before: [
      ["statement", "let k = 1"],
      ["statement", "k", 1],
    ],
    after: [["statement", "exit"]],
  },
  functionBody: {
    before: [
      ["statement", "f()"],
      ["statement", "exit"],
    ],
    after: [],
  },
  timerBlock: {
    before: [["statement", "timer async 1 s {\n  S\n}"]],
    after: [
      ["statement", "wait 2 s"],
      ["statement", "exit"],
    ],
  },
};

/**
 * A mark as a fixture states it: its phase, its span's source text and, where that text stands earlier too, which of
 * its occurrences (from 0) after the previous mark's start.
 */
export type Mark = readonly [phase: MarkPhase, text: string, occurrence?: number | undefined];

/**
 * A statement kind's row: its source (`S` of the place), what it needs at the file's top level after the place
 * (`top`), other files, its marks, and the places the language admits it in where that is not every place.
 */
export interface KindRow {
  readonly source: string;
  readonly top?: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly marks: readonly Mark[];
  /** The marks of `top` and of the other files, in that order, after the place's own. */
  readonly topMarks?: readonly Mark[];
  readonly places?: readonly Place[];
  /** Written in `e.tease`, which `main.tease` calls, in place of `main.tease`. */
  readonly called?: boolean;
}

const LOOPS: readonly Place[] = ["whileBody", "forBody", "repeatBody"];
const plain = (source: string, extra: Partial<KindRow> = {}): KindRow => ({
  source,
  marks: [["statement", source]],
  ...extra,
});

/** Every kind of `Statement` (`src/ast.ts`), each once. */
export const KINDS: Readonly<Record<Statement["kind"], KindRow>> = {
  sayStatement: plain('say "s1", instant'),
  showButtonStatement: plain('showButton "Go"'),
  waitStatement: plain("wait 1 s"),
  timerStatement: plain("timer 1 s"),
  showImageStatement: plain('showImage "hall.jpg"'),
  hideImageStatement: plain("hideImage"),
  showCameraStatement: plain("showCamera"),
  hideCameraStatement: plain("hideCamera"),
  showPopupStatement: plain('showPopup "P"'),
  openUrlStatement: plain('openUrl("https://example.com")'),
  exportTextStatement: plain('exportText("x")'),
  // Its one instruction spans the command and its text, not its block (`lowerPermanentButtonTask`).
  showPermanentButtonStatement: {
    source: 'showPermanentButton "Stop" {\n  say "x", instant\n}',
    marks: [
      ["statement", 'showPermanentButton "Stop"'],
      ["statement", 'say "x", instant'],
    ],
  },
  playMediaStatement: plain('playAudio "a.mp3"'),
  stopAudioStatement: plain("stopAudio"),
  saveStatement: plain('save 1 as "a"'),
  deleteStatement: plain('delete "a"'),
  exitStatement: plain("exit"),
  // `end` returns to a file call: TSV070 refuses it where no call can be waiting, as in `main.tease`, so it stands in a
  // called file.
  endStatement: { ...plain("end"), called: true },
  gotoStatement: plain("goto t", { top: "label t\nexit", topMarks: [["statement", "exit"]] }),
  callFileStatement: {
    source: 'call "b.tease"',
    files: { "b.tease": 'say "b", instant\nend' },
    marks: [["statement", 'call "b.tease"']],
    topMarks: [
      ["statement", 'say "b", instant'],
      ["statement", "end"],
    ],
  },
  letStatement: plain("let v = 1"),
  assignmentStatement: {
    source: "let w = 1\nw = 2",
    marks: [
      ["statement", "let w = 1"],
      ["statement", "w = 2"],
    ],
  },
  breakStatement: plain("break", { places: LOOPS }),
  continueStatement: plain("continue", { places: LOOPS }),
  returnStatement: plain("return", { places: ["functionBody"] }),
  expressionStatement: plain("g()", {
    top: 'function g {\n  say "g", instant\n}',
    topMarks: [["statement", 'say "g", instant']],
  }),
  speakerSetterStatement: plain("speaker dom", { top: "speaker dom {}" }),
  ifStatement: {
    source: 'if true {\n  say "y", instant\n}',
    marks: [
      ["test", "true"],
      ["statement", 'say "y", instant'],
    ],
  },
  switchStatement: {
    source: 'switch 2 {\n  case 2 {\n    say "two", instant\n  }\n}',
    marks: [
      ["statement", "2"],
      ["statement", 'say "two", instant'],
    ],
  },
  whileStatement: {
    source: 'while false {\n  say "w", instant\n}',
    marks: [
      ["test", "while false "],
      ["statement", 'say "w", instant'],
    ],
  },
  repeatStatement: {
    source: 'repeat 2 {\n  say "r", instant\n}',
    marks: [
      ["entry", "repeat 2 "],
      ["round", "repeat 2 "],
      ["statement", 'say "r", instant'],
    ],
  },
  forStatement: {
    source: 'for x in [1, 2] {\n  say "f", instant\n}',
    marks: [
      ["entry", "for x in [1, 2] "],
      ["round", "for x in [1, 2] "],
      ["statement", 'say "f", instant'],
    ],
  },
  // Declarations that run nothing where they stand, and a global's start value, which the startup sets: no mark.
  speakerDeclaration: { source: "speaker sd {}", marks: [], places: ["root"] },
  labelStatement: { source: "label l", marks: [], places: ["root"] },
  functionDeclaration: {
    source: 'function h {\n  say "h", instant\n}',
    marks: [["statement", 'say "h", instant']],
    places: ["root"],
  },
  globalStatement: { source: "global gx = 1", marks: [], places: ["root"] },
};

/**
 * A statement whose first instruction, the call, starts after the statement and ends before it: its span still runs
 * from `let` to its end, the earliest and latest of its instructions' (the `declareBinding`'s covers the statement).
 */
export const CALL_IN_LET: KindRow = {
  source: "let v = t() + 1",
  top: "function t {\n  return 1\n}",
  marks: [["statement", "let v = t() + 1"]],
  topMarks: [["statement", "return 1"]],
};

/**
 * A `switch` whose subject runs instructions before its own store: its mark's span is that last store's, the whole
 * subject's, not a part's (`compileSwitch` stores the subject before the first case's block).
 */
export const PREPARED_SWITCH: KindRow = {
  source: 'switch true and ok(1) {\n  case true {\n    say "t", instant\n  }\n}',
  top: "function ok(v) {\n  return v > 0\n}",
  marks: [
    ["statement", "true and ok(1)"],
    ["statement", 'say "t", instant'],
  ],
  topMarks: [["statement", "return v > 0"]],
};

/**
 * The `global` with `default:`: its assignment's one mark, at the start both share. The parser gives that assignment
 * the declaration's span, from `global` to the start value (`src/parser/declarations.ts`).
 */
export const GLOBAL_DEFAULT: KindRow = {
  source: "global gd = 1, default: 0",
  marks: [["statement", "global gd = 1, default: 0"]],
  places: ["root"],
};

/** A `repeat` whose count calls: its `entry` stands before the call, its `round` before the `loopStart`. */
export const PREPARED_REPEAT: KindRow = {
  source: 'repeat f() {\n  say "r", instant\n}',
  top: "function f {\n  return 2\n}",
  marks: [
    ["entry", "repeat f() "],
    ["round", "repeat f() "],
    ["statement", 'say "r", instant'],
  ],
  topMarks: [["statement", "return 2"]],
};
