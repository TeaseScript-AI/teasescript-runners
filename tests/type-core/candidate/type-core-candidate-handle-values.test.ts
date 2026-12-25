// A permanent button, a popup and an async timer as a value (#3966), a button and a timer as a statement with a block
// (#3991), and a camera view and a play as a value (#5783): operands, blocks, and a handle's calls by its kind's methods
// (r4-489). Answers: V30 §22, §27, §28, §31, §37 and the owner's order of 2026-12-05 (a type not settled warns and is
// checked as it runs); where a play's blocks read its own name, ruling 113635 on #5783 (#6421's question).

import assert from "node:assert/strict";
import test from "node:test";

import { argumentShapeProblem } from "../../../src/argument-rules.js";
import type { ProjectDiagnostic } from "../../../src/compiler.js";
import { handleMemberMessage, handleMethod } from "../../../src/handle-members.js";
import { listMethod } from "../../../src/list-methods.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { methodArgumentCountMessage } from "../../../src/text-operations.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { spanIn } from "../../helpers/type-core-answer-pairs.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles-publication.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";

const GLOBALS = ["hostValue"];
const LIST: SerializableRuntimeValue = { kind: "list", items: [1] };

/** After the first stop: a click on the first shown permanent button, or this many milliseconds of scene time. */
type Step = "click" | number;

/** A run's said texts and its end: `halted`, `waiting`, or a failure's code at the start of a text. */
interface Ran {
  readonly says: readonly string[];
  readonly end?: "waiting" | { readonly fails: string; readonly at: string };
}

/**
 * A row's answer: a plan, with every warning (`warnings`) or only those listed among others (`warns`), and its run per
 * host value (`hosts`, one run without a host value where absent), each after `steps`; or errors; or a refusal.
 */
type Expected =
  | {
      readonly warnings?: readonly At[];
      readonly warns?: readonly At[];
      readonly hosts?: readonly SerializableRuntimeValue[];
      readonly steps?: readonly Step[];
      readonly runs: readonly Ran[];
    }
  | { readonly errors: readonly At[] }
  | { readonly refused: string; readonly at: string };
/** A diagnostic's code and site, and its sentence where the row states it. */
type At = readonly [code: string, at: string, message?: string];

const done = (...says: string[]): Ran => ({ says });
const fails = (code: string, at: string, ...says: string[]): Ran => ({
  says,
  end: { fails: code, at },
});
const END = 'say "end", instant';
const BUTTON = 'let b = showPermanentButton "Stop" {\n  say "x"\n}\n';

// (each row's answer stated before the route runs)
const ROWS: readonly (readonly [name: string, source: string, expected: Expected])[] = [
  // the values and their handles' methods (V30 §27, §28, §31, §37)
  [
    "a name its block declares",
    `let b = showPermanentButton "Stop" {\n  let n = 2\n  say "n \${n}", instant\n}\nb.remove()\n${END}`,
    { warnings: [], runs: [done("end")] },
  ],
  [
    "a click runs the block",
    `let b = showPermanentButton "Stop", persist: true {\n  say "stopped", instant\n}\nwait 5 s\n${END}`,
    { warnings: [], steps: ["click", 5_000], runs: [done("stopped", "end")] },
  ],
  [
    "a block that removes its own button",
    `let b = showPermanentButton "Once" {\n  b.remove()\n  say "removed", instant\n}\nwait 5 s\n${END}`,
    { warnings: [], steps: ["click", 5_000], runs: [done("removed", "end")] },
  ],
  [
    "a button in a list",
    `let bs = [showPermanentButton "A" {\n  say "a", instant\n}]\nbs[0].remove()\n${END}`,
    { warnings: [], runs: [done("end")] },
  ],
  [
    "a popup's duration, its operands named",
    'let d = showPopup(message: "Hi", buttonText: "OK")\nif d < 5 min {\n  say "fast", instant\n}',
    { warnings: [], runs: [{ says: [], end: "waiting" }] },
  ],
  [
    "a timer's methods",
    `let t = timer async 5 s "T" {\n  say "done", instant\n}\nt.pause()\nt.resume()\nt.stop()\n${END}`,
    { warnings: [], runs: [done("end")] },
  ],
  [
    "a timer without a block",
    `let t = timer async hidden 5 s\nt.stop()\n${END}`,
    { warnings: [], runs: [done("end")] },
  ],
  [
    "a timer's block runs when it expires",
    `let t = timer(duration: 1 s, async: true) {\n  say "tick", instant\n}\nwait 2 s\n${END}`,
    { warnings: [], steps: [2_000], runs: [done("tick", "end")] },
  ],
  [
    "a list a button's block starts empty, adds to and selects from",
    `showPermanentButton "Read" {\n  let out = []\n  out.add(1)\n  say out.first, instant\n}\nwait 5 s\n${END}`,
    { warns: [], steps: ["click", 5_000], runs: [done("1", "end")] },
  ],
  [
    "a message's remove()",
    `let m = say "hello", instant\nm.remove()\n${END}`,
    { warnings: [], runs: [done("hello", "end")] },
  ],
  [
    "a camera view's placement, written through a copy and read",
    `let c = showCamera stage\nlet v = c\nv.placement = "window"\nsay c.placement, instant\n${END}`,
    { warnings: [], runs: [done("window", "end")] },
  ],
  [
    "a play without a block, its handle's methods",
    `let m = playAudio async "a.mp3"\nm.pause()\nm.resume()\nm.stop()\n${END}`,
    { warnings: [], runs: [{ says: [], end: "waiting" }] },
  ],
  [
    "a play with a cue that calls its own handle's method",
    `let m = playAudio async "a.mp3" {\n  at 1 s {\n    m.pause()\n  }\n}\n${END}`,
    { warnings: [], runs: [{ says: [], end: "waiting" }] },
  ],
  // a store into a play's own name in its blocks, and a `let` that types that name or makes it hold more than the
  // play's handle, are #6421's question, refused by name; a block among a function's play's operands captures the
  // function's scope before the name exists, one at a file's top level sees the file's variable (V30 §14)
  [
    "a store into a play's own name in a timer block inside its cue",
    `let m = playAudio async "a.mp3" {\n  at 1 s {\n    timer async 1 s {\n      m = 7\n    }\n  }\n}\n${END}`,
    { refused: "a store into a play's own name inside its block", at: "m = 7" },
  ],
  [
    "a store into an enclosing play's own name in a timer block among an inner play's operands",
    `function pathFor(ticket: timer): string {\n  return "a.mp3"\n}\nlet m = playAudio async "a.mp3" {\n  at 1 s {\n    let n = playAudio async pathFor(timer async 1 s {\n      m = 7\n    })\n  }\n}\n${END}`,
    { refused: "a store into a play's own name inside its block", at: "m = 7" },
  ],
  [
    "a timer block among a play's operands that declares and changes the name the play's let takes",
    `function pathFor(ticket: timer): string {\n  return "a.mp3"\n}\nfunction listen {\n  let song = playAudio async pathFor(timer async 1 s {\n    let song = 0\n    song += 1\n    say "local \${song}", instant\n  })\n}\nlisten()\n${END}`,
    { warnings: [], runs: [{ says: [], end: "waiting" }] },
  ],
  [
    "a play with a cue whose let a later store of null makes optional",
    `let m = playAudio async "a.mp3" {\n  at 1 s {\n    say "cue", instant\n  }\n}\nm = null\n${END}`,
    {
      refused: "a play whose own name may hold more than its handle",
      at: 'playAudio async "a.mp3" {\n  at 1 s {\n    say "cue", instant\n  }\n}',
    },
  ],
  [
    "a play with a cue whose let is written as media, a copy in its cue given another value",
    `let song: media = playAudio async "a.mp3" {\n  at 1 s {\n    let alias = song\n    alias = 2\n  }\n}\n${END}`,
    {
      refused: "a play whose own name has a written type",
      at: 'playAudio async "a.mp3" {\n  at 1 s {\n    let alias = song\n    alias = 2\n  }\n}',
    },
  ],
  [
    "a store into a file variable's name in a cue of a play among the operands of the play it holds",
    `function pathFor(h: media): string {\n  return "a.mp3"\n}\nlet song = ((playAudio async pathFor((playAudio async "b.mp3" {\n  at 2 s {\n    song = 3\n  }\n}))))\n${END}`,
    { errors: [["TSV041", "song = «3»"]] },
  ],
  [
    "a timer through its written parameter",
    `function f(h: timer) {\n  h.stop()\n}\nlet t = timer async 5 s\nf(t)\n${END}`,
    { warnings: [], runs: [done("end")] },
  ],
  // a handle's property of one type that is never `null`, by its kind's table (V30 §22, §27, r4-529)
  [
    "a timer's elapsed added in another timer's block (#6886)",
    `let rounds = []\nlet u = timer async hidden 10 s\nlet t = timer(duration: 1 s, async: true, repeat: true) {\n  rounds.add(u.elapsed)\n}\nwait 3 s\nt.stop()\nsay rounds.length > 1, instant\n${END}`,
    { warnings: [], steps: [3_000], runs: [done("true", "end")] },
  ],
  [
    "a timer's remaining as a play's endAt and repeat (#6829)",
    `let t = timer async hidden 3 s\nlet m = playAudio(file: "a.mp3", async: true, endAt: t.remaining, repeat: t.remaining)\n${END}`,
    { warnings: [], runs: [{ says: [], end: "waiting" }] },
  ],
  [
    "the remaining of a timer written in place as a play's endAt (#6829)",
    `let m = playAudio(file: "a.mp3", async: true, endAt: (timer async hidden 3 s).remaining)\n${END}`,
    { warnings: [], runs: [{ says: [], end: "waiting" }] },
  ],
  [
    "a timer's elapsed through a parameter that may be null, after its check",
    `function f(k: timer?) {\n  if k != null {\n    let d: duration = k.elapsed\n    say d + 1 s, instant\n  }\n}\nf(timer async hidden 5 s)\n${END}`,
    { warnings: [], runs: [done("1 second", "end")] },
  ],
  [
    "a camera view's placement added beside text",
    `let xs = []\nlet c = showCamera\nxs.add(c.placement)\nxs.add("stage")\nsay xs.length, instant\n${END}`,
    { warnings: [], runs: [done("2", "end")] },
  ],
  [
    "media's duration, which may be null, keeps its warning",
    'let m = playAudio async "a.mp3"\nsay m.duration + 1 s, instant',
    { warns: [["TSV043", "m.duration"]], runs: [{ says: [], end: "waiting" }] },
  ],
  [
    "a timer's elapsed through an untyped parameter that also takes an object keeps its check",
    "function f(k) {\n  let d: duration = k.elapsed\n  say d, instant\n}\nf(timer async hidden 5 s)\nf({elapsed: 5})",
    { warns: [["TSV041", "k.elapsed"]], runs: [fails("TSR058", "k.elapsed", "0 seconds")] },
  ],
  [
    "a timer's elapsed through an untyped parameter called with two timers",
    `function f(k) {\n  let d: duration = k.elapsed\n  say d + 1 s, instant\n}\nf(timer async hidden 5 s)\nf(timer async hidden 3 s)\n${END}`,
    { warnings: [], runs: [done("1 second", "1 second", "end")] },
  ],
  [
    "outside data stored into a timer's remaining fails with the handle's own check (V30 §27)",
    `let t = timer async hidden 5 s\nt.remaining = hostValue\n${END}`,
    { warns: [], hosts: [LIST], runs: [fails("TSV041", "t.remaining = hostValue")] },
  ],
  [
    "outside data stored into a timer's remaining through an untyped parameter plans",
    `let t = timer async hidden 5 s\nfunction f(k) {\n  k.remaining = hostValue\n}\nf(t)\n${END}`,
    { warns: [], hosts: [LIST], runs: [fails("TSV041", "k.remaining = hostValue")] },
  ],
  // (r4-549: a right store into an assignable property owes no warning, a wrong one its error)
  [
    "a timer's properties stored through untyped parameters called twice, one of them read first and maybe null",
    `let t = timer(duration: 5 s, async: true, repeat: true)\nfunction f(k, d) {\n  k.remaining = d\n  k.repeatDuration += d\n}\nf(t, 3 s)\nf(t, 7 s)\nsay t.remaining, instant\n${END}`,
    { warnings: [["TSV043", "k.repeatDuration"]], runs: [done("7 seconds", "end")] },
  ],
  [
    "a duration or null added to a timer's repeatDuration keeps the operator's two warnings alone",
    `let t = timer(duration: 5 s, async: true, repeat: true)\nfunction f(k, d) {\n  k.repeatDuration += d\n}\nf(t, 1 s)\nf(t, null)`,
    {
      warnings: [
        ["TSV043", "k.repeatDuration"],
        ["TSV043", "+= «d»"],
      ],
      runs: [fails("TSR009", "k.repeatDuration += d")],
    },
  ],
  [
    "a duration or a number added to a timer's repeatDuration, the number alone reported",
    `let t = timer(duration: 5 s, async: true, repeat: true)\nfunction f(k, d) {\n  k.repeatDuration += d\n}\nf(t, 1 s)\nf(t, 3)`,
    {
      warnings: [
        ["TSV043", "k.repeatDuration"],
        ["TSV041", "+= «d»"],
      ],
      runs: [fails("TSR009", "k.repeatDuration += d")],
    },
  ],
  [
    "a calendar duration added to a timer's remaining, which gives a calendar duration",
    "let t = timer async hidden 5 s\nt.remaining += 1 calendar day",
    { errors: [["TSV041", "1 calendar day"]] },
  ],
  [
    "text added to a timer's repeatDuration, whose own type the operator is not told",
    'let t = timer(duration: 5 s, async: true, repeat: true)\nt.repeatDuration += "x"',
    { errors: [["TSV041", '"x"']] },
  ],
  // (V30 §5: the path is followed after the right side has run, so the test before it proves nothing of the store)
  [
    "a path that led to a timer and leads to an object without the property when the store runs",
    `let box: list = [timer async hidden 5 s, { other: 1 }]\nfunction swap {\n  box.removeFirst()\n  return 1 s\n}\nif box[0] is timer {\n  box[0].remaining = swap()\n}`,
    {
      warns: [["TSV043", "box[0].remaining"]],
      runs: [fails("TSR017", "box[0].remaining = swap()")],
    },
  ],
  [
    "a number no timer takes, stored by such a path into the object it leads to",
    `let box: list = [timer async hidden 5 s, { remaining: 1 }]\nfunction swap {\n  box.removeFirst()\n  return 3\n}\nif box[0] is timer {\n  box[0].remaining = swap()\n}\nsay box[0].remaining, instant`,
    { warns: [["TSV043", "«box[0].remaining» = swap"]], runs: [done("3")] },
  ],
  [
    "a property no timer has, stored by a path that leads to a timer until the right side has run",
    'let box: list = [timer async hidden 5 s]\nfunction swap {\n  box[0] = { text: "Hi" }\n  return "Ho"\n}\nbox[0].text = swap()\nsay box[0].text, instant',
    { warns: [["TSV043", "«box[0].text» = swap"]], runs: [done("Ho")] },
  ],
  [
    "a timer's variable that the right side sets to null",
    "let t = timer async hidden 5 s\nfunction drop {\n  t = null\n  return 1 s\n}\nt.remaining = drop()",
    { warnings: [["TSV043", "t.remaining"]], runs: [fails("TSR003", "t.remaining = drop()")] },
  ],
  [
    "known values a timer's properties cannot hold, in a function nothing calls",
    `let t = timer(duration: 5 s, async: true, repeat: true)\nfunction later {\n  t.display = "bogus"\n  t.repeatDuration = 0 s\n}\n${END}`,
    {
      warnings: [
        ["TSV034", '"bogus"'],
        ["TSV011", "0 s"],
      ],
      runs: [done("end")],
    },
  ],
  [
    "a store through a parameter that also takes an object keeps the member's warning",
    `function f(k) {\n  k.display = "hidden"\n}\nf(timer async hidden 5 s)\nf({ display: "a" })\n${END}`,
    { warns: [["TSV043", "k.display"]], runs: [done("end")] },
  ],
  [
    "text added to a camera view's placement",
    'let v = showCamera\nv.placement += "x"',
    { errors: [["TSV059", '"x"']] },
  ],
  [
    "no text added to a camera view's placement",
    `let v = showCamera\nv.placement += ""\n${END}`,
    { warnings: [], runs: [done("end")] },
  ],
  [
    "text added to a timer's display",
    'let t = timer async hidden 5 s\nt.display += "x"',
    { errors: [["TSV034", '"x"']] },
  ],
  // a member the handles a place holds never have, or only read (V30 §15, §22, §27, r4-577)
  [
    "a missing property that a helper returns",
    `${BUTTON}function name(x) {\n  return x.text\n}\nsay name(b)`,
    {
      errors: [
        [
          "TSV043",
          "x.text",
          `${handleMemberMessage("permanentButton", "text", "read")} Where 'x' may be a message handle, read the property inside 'if x is messageHandle { … }'.`,
        ],
      ],
    },
  ],
  [
    "an object's missing property that a helper returns",
    'function name(x) {\n  return x.text\n}\nsay name({ a: "1" })',
    { errors: [["TSV043", "x.text"]] },
  ],
  [
    "a missing property in a helper that an object with it reaches too",
    `${BUTTON}function show(x) {\n  say x.text, instant\n}\nshow({ text: "Hi" })\nshow(b)`,
    { warns: [["TSV043", "x.text"]], runs: [fails("TSR017", "x.text", "Hi")] },
  ],
  [
    "a missing property in a helper that a handle with it reaches too",
    `${BUTTON}function show(x) {\n  say x.text, instant\n}\nshow(say "Hi", instant)\nshow(b)`,
    { warns: [["TSV043", "x.text"]], runs: [fails("TSR017", "x.text", "Hi", "Hi")] },
  ],
  [
    "a missing property of a parameter whose written type leaves no other handle",
    "function show(x: timer) {\n  say x.text, instant\n}\nshow(timer async hidden 5 s)",
    { errors: [["TSV034", "x.text", handleMemberMessage("timer", "text", "read")]] },
  ],
  [
    "a missing property of an element whose computed place no type test keeps",
    "function show(xs, i) {\n  say xs[i + 1].text, instant\n}\nshow([timer async hidden 5 s, timer async hidden 5 s], 0)",
    { errors: [["TSV034", "xs[i + 1].text", handleMemberMessage("timer", "text", "read")]] },
  ],
  [
    "a property of a camera view alone, whose kind no type test can name",
    "function show(x) {\n  say x.placement, instant\n}\nshow(timer async hidden 5 s)",
    { errors: [["TSV034", "x.placement", handleMemberMessage("timer", "placement", "read")]] },
  ],
  // (its null is a default that the call replaces: no error of every call)
  [
    "a property returned from a parameter with null as its default",
    'function name(x = null) {\n  return x.text\n}\nsay name({ text: "Hi" }), instant',
    {
      refused: "a check or a diagnostic at a function's parameter or result without a written type",
      at: "x.text",
    },
  ],
  [
    "a store of a missing property behind a flag",
    'function mark(x, isLine) {\n  if isLine {\n    x.text = "Ho"\n  }\n}\nmark(timer async hidden 5 s, false)',
    {
      errors: [
        [
          "TSV034",
          "x.text",
          `${handleMemberMessage("timer", "text", "assign")} Where 'x' may be a message handle, set the property inside 'if x is messageHandle { … }'.`,
        ],
      ],
    },
  ],
  [
    "a property behind the type test that error names",
    `function show(x) {\n  if x is messageHandle {\n    say x.text, instant\n  }\n}\nshow(timer async hidden 5 s)\nshow(say "Hi", instant)\n${END}`,
    { warnings: [], runs: [done("Hi", "Hi", "end")] },
  ],
  [
    "a store behind a type test that no call's handle passes",
    `function mark(x) {\n  if x is messageHandle {\n    x.text = "Ho"\n  }\n}\nmark(timer async hidden 5 s)\n${END}`,
    { warns: [], runs: [done("end")] },
  ],
  [
    "a store that a timer does not let a script make, under a test for null",
    "let t = null\nt = timer async hidden 5 s\nif t != null {\n  t.elapsed = 1 s\n}",
    { errors: [["TSV034", "t.elapsed"]] },
  ],
  // (a script that holds a type test, wherever it stands, gets none of these errors, r4-577)
  [
    "a missing property beside a type test in a text",
    `${BUTTON}if hostValue {\n  say b.text, instant\n}\nsay "\${hostValue is integer}", instant`,
    { warns: [["TSV043", "b.text"]], hosts: [false], runs: [done("false")] },
  ],
  [
    "a read past a switch that keeps timers out and a test for null",
    `function show(x) {\n  switch x {\n    case is timer {\n      return\n    }\n  }\n  if x == null {\n    return\n  }\n  say x.text, instant\n}\nshow(timer async hidden 5 s)\n${END}`,
    { warns: [], runs: [done("end")] },
  ],
  [
    "an object's missing property past a loop that keeps objects out",
    'function mark(xs, i) {\n  while xs[i] is not messageHandle {\n    return\n  }\n  xs[i].text = "Ho"\n}\nmark([{ mood: "a" }], 0)',
    {
      refused: "a check or a diagnostic at a function's parameter or result without a written type",
      at: '[{ mood: "a" }]',
    },
  ],
  [
    "a text added to a timer's display where a type test keeps timers out",
    `function mark(x) {\n  if x is object {\n    x.display += "!"\n  }\n}\nmark(timer async hidden 5 s)\n${END}`,
    { warns: [], runs: [done("end")] },
  ],
  [
    "a store through a call's result past a loop that lets only a duration through",
    `let clock = timer async hidden 5 s\nfunction give {\n  return clock\n}\nfunction lengthen(vs) {\n  let i = 0\n  while not (vs[i] is duration and vs[i] > 1 s) {\n    i += 1\n    if i == vs.length {\n      return\n    }\n  }\n  give().remaining = vs[i]\n}\nlengthen(["a", "b"])\n${END}`,
    { warns: [], runs: [done("end")] },
  ],
  [
    "a store into a play's own handle past a loop that lets only a number through",
    `let vs = ["loud", "soft"]\nlet i = 0\nlet m = playAudio async "a.mp3" {\n  at 1 s {\n    while not (vs[i] is number and i < 5) {\n      i += 1\n      if i == vs.length {\n        exit\n      }\n    }\n    m.volume = vs[i]\n  }\n}\n${END}`,
    { warns: [], runs: [{ says: [], end: "waiting" }] },
  ],
  [
    "a button's disabled, which V30 §20 gives it and #1111 builds",
    `${BUTTON}b.disabled = true`,
    { warns: [["TSV043", "b.disabled"]], hosts: [], runs: [] },
  ],
  [
    "a store through a call's result",
    "function give(n) {\n  if n == 1 {\n    return null\n  }\n  return timer async hidden 5 s\n}\ngive(0).elapsed = 1 s",
    { errors: [["TSV034", "give(0).elapsed", handleMemberMessage("timer", "elapsed", "assign")]] },
  ],
  [
    "a store through the result of a call that looks past null for a message",
    'let line = say "Ready?", instant\nfunction find(xs) {\n  let i = 0\n  while xs[i] == null {\n    i += 1\n    if i == xs.length {\n      exit\n    }\n  }\n  return xs[i]\n}\nfind([null, line]).text = "Go!"\nsay line.text, instant',
    { warnings: [], runs: [done("Ready?", "Go!")] },
  ],
  [
    "right stores through the results of calls that hand back two kinds",
    `function pass(y) {\n  return y\n}\nlet line = say "Hi", instant\npass(timer async hidden 5 s).display = "hidden"\npass(line).text = "Ho"\nsay line.text, instant\n${END}`,
    { warnings: [], runs: [done("Hi", "Ho", "end")] },
  ],
  [
    "a store into a play's own handle in its cue",
    'let m = playAudio async "a.mp3" {\n  at 1 s {\n    m.duration = 1 s\n  }\n}',
    { errors: [["TSV037", "m.duration", handleMemberMessage("media", "duration", "assign")]] },
  ],
  [
    "a value a play's own handle does not take in its cue",
    'let m = playAudio async "a.mp3" {\n  at 1 s {\n    m.volume = 4\n  }\n}',
    { errors: [["TSV037", "4"]] },
  ],
  [
    "right stores into a play's own handle in its cue",
    `let m = playAudio async "a.mp3" {\n  at 1 s {\n    m.volume = 0.25\n    m.position += 1 s\n  }\n}\n${END}`,
    { warnings: [], runs: [{ says: [], end: "waiting" }] },
  ],
  [
    "right stores through a call's result in a helper that two calls reach",
    `let clock = timer async hidden 60 s\nfunction give {\n  return clock\n}\nfunction put(v) {\n  give().remaining = v\n}\nput(5 s)\nput(6 s)\n${END}`,
    { warnings: [], runs: [done("end")] },
  ],
  [
    "a volume that may be left out, stored into a play's own handle in its cue",
    `function song(level) {\n  let m = playAudio async "a.mp3" {\n    at 1 s {\n      if level != null {\n        m.volume = level\n      }\n    }\n  }\n}\nsong(null)\nsong(0.5)\n${END}`,
    { warns: [], runs: [{ says: [], end: "waiting" }] },
  ],
  [
    "an index on a handle, read in a helper two calls reach",
    "let t = timer async hidden 5 s\nfunction first(x) {\n  say x[0], instant\n}\nfirst(t)\nfirst(t)",
    { errors: [["TSV043", "x[0]"]] },
  ],
  [
    "an index on a message, stored",
    'let m = say "Hi", instant\nm["text"] = "x"',
    { errors: [["TSV043", 'm["text"]']] },
  ],
  [
    "an index in a helper that a list reaches too",
    `function first(x) {\n  say x[0], instant\n}\nfirst(["a"])\nfirst(timer async hidden 5 s)`,
    { warns: [["TSV043", "x[0]"]], runs: [fails("TSR008", "x[0]", "a")] },
  ],
  // a method or arguments the receiver's kind does not take: its own code and the runtime's sentence (V30 §27, §28)
  [
    "a button's stop()",
    `${BUTTON}b.stop()`,
    { errors: [["TSV043", "b.stop()", handleMemberMessage("permanentButton", "stop", "call")]] },
  ],
  [
    "a timer's remove()",
    'let t = timer async 5 s {\n  say "x"\n}\nt.remove()',
    { errors: [["TSV034", "t.remove()", handleMemberMessage("timer", "remove", "call")]] },
  ],
  [
    "a message's stop()",
    'let m = say "hello", instant\nm.stop()',
    { errors: [["TSV043", "m.stop()"]] },
  ],
  [
    "a button's remove(1)",
    `${BUTTON}b.remove(1)`,
    {
      errors: [
        [
          "TSV020",
          "b.remove(1)",
          argumentShapeProblem("remove", handleMethod("permanentButton", "remove")!.shape, 1, [])!
            .message,
        ],
      ],
    },
  ],
  [
    "a list's remove()",
    "let xs = [1]\nxs.remove()",
    { errors: [["TSV020", "xs.remove()", methodArgumentCountMessage(listMethod("remove")!, 0)]] },
  ],
  [
    "a list's remove(1) stays",
    `let xs = [1]\nxs.remove(1)\n${END}`,
    { warnings: [], runs: [done("end")] },
  ],
  [
    "a written list's remove()",
    "let x: list = hostValue\nx.remove()",
    { errors: [["TSV020", "x.remove()"]] },
  ],
  // a receiver the analysis cannot settle: a warning at the call, and the runtime's check there
  [
    "an outside receiver",
    `hostValue.remove()\n${END}`,
    {
      warns: [["TSV043", "hostValue.remove()"]],
      hosts: [LIST],
      runs: [fails("TSR028", "hostValue.remove()")],
    },
  ],
  [
    "an otherwise of written lists",
    "let x: list? = hostValue\nlet y: list = hostValue\n(x otherwise y).remove()",
    {
      warns: [["TSV020", "(x otherwise y).remove()"]],
      hosts: [LIST],
      runs: [fails("TSR028", "(x otherwise y).remove()")],
    },
  ],
  [
    "a written optional timer's remove(), a timer passed",
    `function f(h: timer?) {\n  h.remove()\n}\nlet t = timer async 5 s\nf(t)\n${END}`,
    { errors: [["TSV034", "h.remove()"]] },
  ],
  // (a receiver that may be null: ADR 0021 rule 1.5's null error at the call, a timer or not)
  [
    "a timer or null, stopped",
    `let h = null\nif hostValue {\n  h = timer async 1 s\n}\nh.stop()\n${END}`,
    { errors: [["TSV043", "h.stop()"]] },
  ],
  [
    "a written optional timer, stopped",
    `function f(h: timer?) {\n  h.stop()\n}\nf(hostValue)\n${END}`,
    { errors: [["TSV043", "h.stop()"]] },
  ],
  [
    "an outside button text",
    `let b = showPermanentButton hostValue {\n  say "x"\n}\n${END}`,
    {
      warns: [],
      hosts: ["Go", LIST],
      runs: [done("end"), fails("TSR021", 'showPermanentButton hostValue {\n  say "x"\n}')],
    },
  ],
  // (an operand of a kind its instruction does not take, refused by name as the statement's is)
  [
    "a timer value's text duration",
    'let t = timer(duration: "x", async: true)',
    { refused: "an operand its instruction does not take", at: '"x"' },
  ],
  [
    "a popup value's list as its button text",
    'let d = showPopup(message: "m", buttonText: [1])',
    { refused: "an operand its instruction does not take", at: "[1]" },
  ],
  [
    "a button value's list as its text",
    'let b = showPermanentButton [1] {\n  say "x"\n}',
    { refused: "an operand its instruction does not take", at: "[1]" },
  ],
  // the blocks: a store into the script's variables, and what a wait lets a block change (V30 §14)
  [
    "a timer block's store of another kind",
    'let n = 1\nlet t = timer async 1 s {\n  n = "x"\n}',
    { errors: [["TSV041", '"x"']] },
  ],
  [
    "a button block's store of another kind",
    'let n = 1\nlet b = showPermanentButton "B" {\n  n = "x"\n}',
    { errors: [["TSV041", '"x"']] },
  ],
  [
    "a timer block that empties a tested variable during a wait",
    'let s = null\nif hostValue {\n  s = "a"\n}\nlet t = timer async 1 s {\n  s = null\n}\nif s != null {\n  wait 2 s\n  say s.uppercase(), instant\n}',
    {
      warns: [["TSV043", "s.uppercase()"]],
      hosts: [true],
      steps: [2_000],
      runs: [fails("TSR016", "s.uppercase()")],
    },
  ],
  [
    "a button block that empties a tested variable during a wait",
    'let s = null\nif hostValue {\n  s = "a"\n}\nlet b = showPermanentButton "B" {\n  s = null\n}\nif s != null {\n  wait 2 s\n  say s.uppercase(), instant\n}',
    {
      warns: [["TSV043", "s.uppercase()"]],
      hosts: [true],
      steps: ["click", 2_000],
      runs: [fails("TSR016", "s.uppercase()")],
    },
  ],
  // the statement forms, their blocks walked as the values' are (#3991)
  [
    "a permanent button statement",
    `showPermanentButton "Stop", persist: true {\n  say "stopped", instant\n}\nwait 5 s\n${END}`,
    { warnings: [], steps: ["click", 5_000], runs: [done("stopped", "end")] },
  ],
  [
    "a timer statement with a block",
    `timer async 1 s {\n  say "tick", instant\n}\nwait 2 s\n${END}`,
    { warnings: [], steps: [2_000], runs: [done("tick", "end")] },
  ],
  [
    "names a statement's block declares",
    `timer async hidden 1 s {\n  let n = 2\n  say "n \${n}", instant\n}\nshowPermanentButton "B" {\n  for i in [3] {\n    say "i \${i}", instant\n  }\n}\nwait 2 s\n${END}`,
    { warnings: [], steps: [2_000], runs: [done("n 2", "end")] },
  ],
  [
    "a name a block in a parameter's default declares",
    `function arm(h: timer = timer async hidden 1 s {\n  timer async hidden 1 s {\n    let n = 2\n    say "n \${n}", instant\n  }\n}) {\n  say "armed", instant\n}\narm()\nwait 3 s\n${END}`,
    { warnings: [], steps: [3_000], runs: [done("armed", "n 2", "end")] },
  ],
  [
    "a timer statement block's store of another kind",
    'let n = 1\ntimer async 1 s {\n  n = "x"\n}',
    { errors: [["TSV041", '"x"']] },
  ],
  [
    "a button statement block that empties a tested variable during a wait",
    'let s = null\nif hostValue {\n  s = "a"\n}\nshowPermanentButton "B" {\n  s = null\n}\nif s != null {\n  wait 2 s\n  say s.uppercase(), instant\n}',
    {
      warns: [["TSV043", "s.uppercase()"]],
      hosts: [true],
      steps: ["click", 2_000],
      runs: [fails("TSR016", "s.uppercase()")],
    },
  ],
];

const sites = (source: string, list: readonly At[]): string[] =>
  list.map(
    ([code, text, message]) =>
      `${code}@${spanIn(source, text).start}:${spanIn(source, text).end}` +
      (message === undefined ? "" : ` ${message}`),
  );
/** Each diagnostic's code and site, with its sentence where `stated`'s entry at its place states one. */
const coded = (diagnostics: readonly ProjectDiagnostic[], stated: readonly At[] = []): string[] =>
  diagnostics.map(
    (d, index) =>
      `${d.code}@${d.span.start.offset}:${d.span.end.offset}` +
      (stated[index]?.[2] === undefined ? "" : ` ${d.message}`),
  );

/** A plan's run with a host value, after `steps`: its said texts, and its end or its failure's code at its start. */
function ran(
  plan: InstructionPlan,
  hostValue: SerializableRuntimeValue | undefined,
  steps: readonly Step[],
): string {
  const { session, events: first } = firstStop(
    plan,
    hostValue === undefined ? {} : { globals: { hostValue } },
  );
  const events = [...first];
  for (const step of steps) {
    if (session.view().status !== "waiting") break;
    if (step === "click") {
      const shown = session.permanentButtonProjection().find((button) => !button.busy);
      assert.ok(shown !== undefined, "a button to click");
      events.push(...session.pressPermanentButton(shown.buttonId).events);
    } else events.push(...session.observeTime(step).events);
    events.push(...session.run().events);
  }
  const says = events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  const failure = events.find((event) => event.kind === "runtimeFailure");
  return JSON.stringify(
    failure?.kind === "runtimeFailure"
      ? { says, fails: `${failure.code}@${failure.span.start.offset}` }
      : { says, end: session.view().status },
  );
}

/**
 * What the route gives `source`, alike in the four modes, as the JSON text `wanted` gives the expected answer in; its
 * plan is played once.
 */
function routed(source: string, expected: Expected): string {
  const files = [{ path: "main.tease", source: `${source}\nexit\n` }];
  const each = HELD_MODES.map((mode) => mode.run(() => publishedRoute(files, GLOBALS)));
  // (a refusal's text names its sentence, not its site)
  const published = (one: (typeof each)[number]) => `${one.text} ${one.at?.start}:${one.at?.end}`;
  if (each.some((one) => published(one) !== published(each[0]!)))
    return "the four modes publish apart";
  const { plan, diagnostics, outside, at } = each[0]!;
  if (plan === "outside")
    return JSON.stringify({ refused: outside, at: `${at!.start}:${at!.end}` });
  if (plan === null) {
    const errors = diagnostics.filter((d) => d.severity === "error");
    return JSON.stringify({ errors: coded(errors, "errors" in expected ? expected.errors : []) });
  }
  if ("errors" in expected || "refused" in expected)
    return JSON.stringify({ plan: coded(diagnostics) });
  const warnings = coded(diagnostics.filter((d) => d.severity !== "error"));
  return JSON.stringify({
    warnings:
      expected.warns === undefined
        ? warnings
        : sites(source, expected.warns).filter((site) => warnings.includes(site)),
    runs: (expected.hosts ?? [undefined]).map((host) => ran(plan, host, expected.steps ?? [])),
  });
}

/** The expected answer, as JSON text. */
function wanted(source: string, expected: Expected): string {
  if ("refused" in expected) {
    const { start, end } = spanIn(source, expected.at);
    return JSON.stringify({ refused: expected.refused, at: `${start}:${end}` });
  }
  if ("errors" in expected) return JSON.stringify({ errors: sites(source, expected.errors) });
  return JSON.stringify({
    warnings: sites(source, expected.warns ?? expected.warnings ?? []),
    runs: expected.runs.map(({ says, end }) =>
      JSON.stringify(
        end === undefined || end === "waiting"
          ? { says, end: end ?? "halted" }
          : { says, fails: `${end.fails}@${spanIn(source, end.at).start}` },
      ),
    ),
  });
}

test("a permanent button, a popup and a timer, as a value and as a statement, plan and run as V30 says, their handles' calls judged by their kinds", () => {
  const failing: string[] = [];
  for (const [name, source, expected] of ROWS) {
    const got = routed(source, expected);
    const want = wanted(source, expected);
    if (got !== want) failing.push(`${name}: ${got}, not ${want}`);
  }
  assert.deepEqual(failing, []);
});

test("a type test in another file keeps a handle's missing member no error (r4-577)", () => {
  const files = [
    { path: "main.tease", source: "let t = timer async hidden 5 s\nsay t.text, instant\nexit\n" },
    { path: "other.tease", source: 'if hostValue is integer {\n  say "a"\n}\nexit\n' },
  ];
  const { plan } = publishedRoute(files, GLOBALS);
  assert.ok(plan !== null && plan !== "outside");
});

test("the way out of a last selection's missing member plays as its message gives it (r4-577)", () => {
  for (const [receiver, given] of [
    ["x.first", "[t]"],
    ["x.last", "[t]"],
    ["x.items.last", "{ items: [t] }"],
    ["x[0].first", "[[t]]"],
    ["x[0].last", "[[t]]"],
  ] as const)
    for (const [use, kind] of [
      ["say @.text, instant", "messageHandle"],
      ['@.text = "Hi"', "messageHandle"],
      ["@.volume = 0.3", "media"],
    ] as const) {
      const script = (body: string): string =>
        `let t = timer async hidden 5 s\nfunction show(x) {\n  ${body}\n}\nshow(${given})\n${END}`;
      const wrong = use.replace("@", receiver);
      const files = [{ path: "main.tease", source: `${script(wrong)}\nexit\n` }];
      const message = publishedRoute(files, GLOBALS).diagnostics[0]?.message ?? "";
      const [keep, check] = [`let selected = ${receiver}`, `if selected is ${kind} { … }`];
      assert.ok(message.includes(`'${keep}'`) && message.includes(`'${check}'`), message);
      const followed = script(`${keep}\n  ${check.replace("…", use.replace("@", "selected"))}`);
      const plays: Expected = { warns: [], runs: [done("end")] };
      assert.equal(routed(followed, plays), wanted(followed, plays), followed);
    }
});

/**
 * Each operand position of the forms this change opens, given a written value of a kind it does not take (V30 §22,
 * V30 §27, V30 §28, V30 §31): no plan, the route's error or refusal at that operand.
 */
const WRONG_KINDS: readonly (readonly [source: string, operand: string])[] = [
  ["let p = showPopup { a: 1 }", "{ a: 1 }"],
  ['let p = showPopup(message: "m", buttonText: { a: 1 })', "{ a: 1 }"],
  ["showPopup { a: 1 }", "{ a: 1 }"],
  ['showPopup(message: "m", buttonText: { a: 1 })', "{ a: 1 }"],
  ['let b = showPermanentButton { a: 1 } {\n  say "b"\n}', "{ a: 1 }"],
  ['showPermanentButton { a: 1 } {\n  say "b"\n}', "{ a: 1 }"],
  ["let t = timer(duration: 1 s, async: true, display: { a: 1 })", "{ a: 1 }"],
  ['let t = timer async "x"', '"x"'],
  ["let t = timer async toString(1) s", "toString(1)"],
  ["let t = timer(duration: 1 s, async: true, label: { a: 1 })", "{ a: 1 }"],
  ['timer(duration: 1 s, async: true, display: { a: 1 }) {\n  say "t"\n}', "{ a: 1 }"],
  ['timer async "x" {\n  say "t"\n}', '"x"'],
  ['timer async toString(1) s {\n  say "t"\n}', "toString(1)"],
  ['timer(duration: 1 s, async: true, label: { a: 1 }) {\n  say "t"\n}', "{ a: 1 }"],
  ['let m = playAudio(file: "a.mp3", async: true, volume: 2)', "2"],
  [
    'function half {\n  return 2.5\n}\nlet m = playAudio(file: "a.mp3", async: true, repeat: half() times)',
    "half()",
  ],
];

test("a value of a kind an operand of these forms does not take plans nothing, refused or an error at the operand", () => {
  const failing: string[] = [];
  for (const [source, operand] of WRONG_KINDS) {
    const files = [{ path: "main.tease", source: `${source}\nexit\n` }];
    const { plan, diagnostics, at } = publishedRoute(files, GLOBALS);
    const { start, end } = spanIn(source, operand);
    const sites =
      plan === "outside"
        ? [`${at!.start}:${at!.end}`]
        : diagnostics
            .filter((d) => d.severity === "error")
            .map((d) => `${d.span.start.offset}:${d.span.end.offset}`);
    if (plan !== "outside" && plan !== null) failing.push(`${source}: a plan`);
    else if (!sites.includes(`${start}:${end}`)) failing.push(`${source}: at ${sites.join(", ")}`);
  }
  assert.deepEqual(failing, []);
});
