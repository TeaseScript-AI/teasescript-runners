// The values an argument's own rule refuses, where the call shows them, written or folded (#7439; V30 §20, §41), and a
// variable's value, which a run may never bring to its argument.

import test from "node:test";
import { answers, sitedIn } from "../../helpers/type-core/one-answer.js";

const NAME = 'askText("Name?", prefill: p)';

test("a value a call shows and its argument's rule refuses is one error, written there or folded", () => {
  for (const [body, ...errors] of [
    // takePhoto's tags: each bad one written, also beside one the call does not show
    ['takePhoto(tags: ["Bad!", "b", "No!"])', 'TST005 "Bad!"', 'TST005 "No!"'],
    ['takePhoto(tags: set["a: 1", "a: 2"])', 'TST004 "a: 2"'],
    ['let t = "a: 1"\ntakePhoto(tags: [t, "a: 1", "a: 2"])', 'TST004 tags: [t, "a: 1", «"a: 2"»'],
    // askImage's filters: no element, or one it does not take
    ['let p = askImage("Q", types: [])', "TSV043 []"],
    ['let p = askImage("Q", types: ["." + "?"])', 'TSV043 "." + "?"'],
    [
      'let p = askImage("Q", types: null otherwise ["jpg", "gif"])',
      'TSV043 null otherwise ["jpg", "gif"]',
    ],
    // askBooleans' lengths, also of lists whose elements are not known
    ['let s = [true]\nlet r = askBooleans("Q", texts: [], prefill: s)', "TSV043 texts: «[]»"],
    [
      'let t: string[] = []\nlet r = askBooleans("Q", texts: t, prefill: [])',
      "TSV043 prefill: «[]»",
    ],
    [
      'let n = askText("Q")\nlet r = askBooleans("Q", texts: [n, "b"], prefill: [true])',
      "TSV043 [true]",
    ],
    // a blank text prefill, but a literal one, which warns
    ['let r = importText(prefill: " " + " ")', 'TSV039 " " + " "'],
    ['let r = askText("Q", prefill: 1 + 2)', "TSV039 1 + 2"],
    // an askForm without a field
    ['let r = askForm("Q", fields: {})', "TSV043 {}"],
    ['let r = askForm "Q", fields: null otherwise dict {}', "TSV043 null otherwise dict {}"],
    // a timer's display, and a text stored in a handle's property
    ['timer(duration: 1 s, display: "se" + "cret")', 'TSV068 "se" + "cret"'],
    [
      'let w = "stage"\nlet v = showCamera\nv.placement = "left" otherwise w',
      'TSV059 "left" otherwise w',
    ],
    ['let t = timer async 1 s\nt.display += "a" + "b"', 'TSV034 "a" + "b"'],
  ] as const) {
    const source = `${body}\nexit\n`;
    answers(source, {
      plan: false,
      diagnostics: sitedIn(source, ...errors.map((error) => `error ${error}`)),
    });
  }
});

test("a bad value that no run brings to its argument is no error", () => {
  for (const [body, ...warnings] of [
    [`let p = ""\nif p != "" {\n  let r = ${NAME}\n}`],
    // (V30 §27: the timer's block ends the wait and leaves the ask behind)
    [
      `timer async hidden 1 s {\n  goto finished\n}\nlet p = ""\nlet d = "loud"\nlet f = dict {}\nlet v = showCamera\nwait 4 s\nv.placement = d\nlet r = ${NAME}\nlet s = askForm("Q", fields: f)\nlabel finished`,
    ],
    // (V30 §13: text that does not fit gives the default; the run checks what was read)
    [
      'let p = askImage("Q", types: fromJson("[\\"jpg\\", 1]", default: [".png"]))',
      'TSV078 fromJson("[\\"jpg\\", 1]", default: [".png"])',
    ],
  ] as const) {
    const source = `${body}\nexit\n`;
    answers(source, {
      plan: true,
      diagnostics: sitedIn(source, ...warnings.map((warning) => `warning ${warning}`)),
    });
  }
});

test("a property named by a known text gives a weighted choice and a line their kinds as one written in the call", () => {
  const tasks = 'let k = "at"\nlet rows = [{ at: 1, took: 60 s }, { at: 2, took: 50 s }]\n';
  for (const [body, ...errors] of [
    [
      `${tasks}let n: string = randomWeighted(rows, weight: k).at`,
      "TSV041 randomWeighted(rows, weight: k).at",
    ],
    [
      `${tasks}let y = "took"\nlet n: number = linearRegression(rows, x: k, y: y).slope`,
      "TSV041 linearRegression(rows, x: k, y: y).slope",
    ],
  ] as const) {
    const source = `${body}\nexit\n`;
    answers(source, {
      plan: false,
      diagnostics: sitedIn(source, ...errors.map((error) => `error ${error}`)),
    });
  }
});
