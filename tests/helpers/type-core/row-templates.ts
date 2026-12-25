import { type SyntaxKind } from "../../../src/type-inference/core/slice-syntax.js";
import { operandRules } from "../../../src/type-inference/core/slice-syntax/operand-rules.js";
import { ASK_OPERANDS } from "./ask-templates.js";

/** A file of a project the guard compiles: its path and its whole source. */
export interface TemplateFile {
  readonly path: string;
  readonly source: string;
}

/** A template: a source, which the guard ends with `exit`, or the files of a project, the first `main.tease`. */
export type Template = string | readonly TemplateFile[];

const main = (source: string): TemplateFile => ({ path: "main.tease", source });
const PART_TYPED: TemplateFile = {
  path: "part.tease",
  source: 'let z: integer = hostValue\nsay "in part"\nexit\n',
};
const PART_NULLABLE: TemplateFile = {
  path: "part.tease",
  source: "let x: integer? = hostValue\nif x != null {\n  let y: integer = x\n}\nexit\n",
};

/*
 * The row guard's templates (#2500, `tests/type-core/type-core-row-guard.test.ts`): for each open row of the candidate
 * route's syntax table (`DISPOSITIONS`), one source per operand and store position of the construct, the host global
 * `hostValue` there, so its value is unknown to both checkers, and one per shape of a call (`sliceCall`'s, with each of
 * its arguments). A row without a position has one source that uses it. Sources are minimal
 * programs inside today's slice; the guard adds the `exit` each script ends with. A template of several files is their
 * list, each file written whole.
 */
const BASE_TEMPLATES: Readonly<Partial<Record<SyntaxKind, readonly Template[]>>> = {
  letStatement: [
    "let x: integer = hostValue",
    "let x = hostValue",
    "let xs: integer[] = hostValue",
    "let x: integer? = hostValue",
  ],
  // (representative destinations of a store of `hostValue` in a global its start value of literals decided, in its file
  // and in another, also from a global function)
  globalStatement: [
    "global g = 0\ng = hostValue",
    "global g: integer? = null\ng = hostValue",
    "global xs = [1]\nxs[0] = hostValue",
    'global d = dict{ a: 1 }\nd["b"] = hostValue',
    "global o = { n: 1 }\no.n = hostValue",
    [
      main('global g = ""\ngoto "part.tease"\n'),
      { path: "part.tease", source: "g = hostValue\nexit\n" },
    ],
    [
      main("global g = 0\nstore()\nlet z: integer = g\nexit\n"),
      { path: "part.tease", source: "global function store {\n  g = hostValue\n}\nexit\n" },
    ],
  ],
  assignmentStatement: [
    "let x: integer = 1\nx = hostValue",
    "let x = 1\nx = hostValue",
    "let o = {n: 1}\no.n = hostValue",
    "hostValue.n = 1",
    // a store of the same kind into an untyped parameter in its body
    "function put(v) {\n  v = 2\n  say v\n}\nput(1)",
  ],
  ifStatement: [
    'if hostValue == null {\n  say "y"\n} else {\n  say "n"\n}',
    'if hostValue {\n  say "y"\n}',
  ],
  repeatStatement: ['repeat hostValue {\n  say "r"\n}'],
  forStatement: ["for item in hostValue {\n  say item\n}"],
  // (every body leaves its loop, so a run ends)
  whileStatement: [
    "while hostValue != null {\n  let x: integer = hostValue\n  break\n}",
    "let n: integer? = 1\nwhile n != null {\n  n = hostValue\n  break\n}",
    "while true {\n  let x: integer = hostValue\n  exit\n}",
  ],
  switchStatement: [
    'switch hostValue {\n  case 1 {\n    say "one"\n  }\n  default {\n    say "d"\n  }\n}',
    'switch hostValue {\n  case 1, "a" {\n    let x: integer = hostValue\n  }\n}',
    'switch hostValue {\n  case 1..3 {\n    say "r"\n  }\n  case 3.5, true {\n    say "o"\n  }\n}',
    "switch hostValue {\n  case is integer {\n    let x: integer = hostValue\n  }\n  case is not string {\n    let y: string? = hostValue\n  }\n}",
    'switch hostValue {\n  case null {\n    say "n"\n  }\n  default {\n    let x: integer = hostValue\n  }\n}',
    // a known or tested subject and a case of its kind
    'switch 1 {\n  case 2 {\n    say "b"\n  }\n}',
    'let s = "a"\nswitch s {\n  case "b" {\n    say "b"\n  }\n}',
    'let s: integer? = hostValue\nswitch s {\n  case null {\n    say "n"\n  }\n}',
    'let s = 2\nswitch s {\n  case 1..3 {\n    say "r"\n  }\n}',
  ],
  breakStatement: [
    "while true {\n  let x: integer = hostValue\n  break\n}",
    "for item in [1, 2] {\n  let x: integer = hostValue\n  break\n}",
    "repeat 2 {\n  let x: integer = hostValue\n  break\n}",
  ],
  continueStatement: [
    "let n: integer? = 1\nwhile n != null {\n  n = null\n  continue\n}",
    "for item in [1, 2] {\n  let x: integer = hostValue\n  continue\n}",
    "repeat 2 {\n  let x: integer = hostValue\n  continue\n}",
  ],
  expressionStatement: ["toJson(hostValue)"],
  // (the guard ends every source with `exit`, which a script needs; this row's source is that `exit`)
  exitStatement: ['say "a"'],
  identifier: [
    "let x = hostValue",
    // a global's name in another file than its declaration, read and stored there
    [
      main('global g = 0\ng = hostValue\ngoto "part.tease"\n'),
      { path: "part.tease", source: "let z: integer = g\ng = hostValue\nexit\n" },
    ],
  ],
  booleanLiteral: ["let b: boolean = true"],
  nullLiteral: ["let n: integer? = null"],
  numberLiteral: ["let n: number = 1.5"],
  stringLiteral: ['let t: string = "a"', 'let n = 2\nlet t: string = "a ${n} ${"b ${hostValue}"}"'],
  regexLiteral: ["let r = /a+/"],
  listLiteral: ["let xs: integer[] = [1, hostValue]"],
  setLiteral: ["let xs: integer set = set[1, hostValue]"],
  dictLiteral: [
    "let d: integer dict = dict{a: 1, b: hostValue}",
    "let d: integer dict = dict{[hostValue]: 1}",
  ],
  objectLiteral: ["let o = {n: hostValue}"],
  parenthesizedExpression: ["let x: integer = (hostValue)"],
  propertyAccessExpression: ["let o = {n: hostValue}\nlet x: integer = o.n", "let x = hostValue.n"],
  indexExpression: ["let xs = [1, 2]\nlet x = xs[hostValue]", "let x = hostValue[0]"],
  rangeExpression: ["for i in 1..hostValue {\n  say i\n}", "for i in hostValue..3 {\n  say i\n}"],
  // each operand of each operator; `and` and `or` of comparisons, as an unknown operand there is today's error
  binaryExpression: [
    "let x: integer = hostValue otherwise 1",
    "let a: integer? = null\nlet x: integer = a otherwise hostValue",
    "let b = hostValue == null",
    "let b = null != hostValue",
    ...["+", "-", "*", "/", "%", "<", "<=", ">", ">=", "==", "!="].flatMap((operator) => [
      `let x = hostValue ${operator} 2`,
      `let x = 2 ${operator} hostValue`,
    ]),
    "let x: integer = hostValue * 2",
    'let t = "a" + hostValue',
    'let t = "a" + "b"',
    "let xs = [1] + hostValue",
    "let xs = [1] + [2]",
    ...["and", "or"].flatMap((operator) => [
      `let b = hostValue == 1 ${operator} true`,
      `let b = true ${operator} hostValue == 2`,
    ]),
  ],
  unaryExpression: [
    "let x = -hostValue",
    "let x = +hostValue",
    "let b = not hostValue",
    "let x: integer = -hostValue",
  ],
  typeTestExpression: ["let b = hostValue is integer"],
  durationLiteral: [
    "let d = 2 ms\nlet e = 1.5 s\nlet f = 3 min\nlet g = 2 h\nlet h = 1 d\nlet i = 2 w",
    "let c = 2 calendar days\nlet e = 1 calendar week\nlet f = 0.5 calendar years\nlet g = 3 calendar months",
    "let d: duration = 2 s\nwait d",
  ],
  unitExpression: [
    "let d = hostValue s",
    "let c = hostValue calendar months",
    "let n = 2\nlet d = n min",
    "let xs = [2]\nlet d = xs[0] s",
    "let o = {v: 2}\nlet d = o.v ms",
  ],
  angleExpression: [
    "let a = 90 deg",
    "let a = hostValue rad",
    "let n = 45\nlet a = n deg",
    "let n = 1\nlet a = n rad",
  ],
  callExpression: [
    "let xs = [1]\nlet x: integer = xs.get(hostValue, default: 0)",
    "let xs = [1]\nlet x: integer = xs.get(0, default: hostValue)",
    "let n: integer = toInteger(hostValue, default: 0)",
    'let n: integer = toInteger("1", default: hostValue)',
    "let v: integer = fromJson(hostValue, default: 1)",
    'let v: integer = fromJson("bad", default: hostValue)',
    'let v: integer = fromJson("1", default: 1, files: false)',
    "let f = fileFromBase64(hostValue, default: null)",
    'let f = fileFromBase64("YQ==", default: hostValue)',
    'let t = decryptText(hostValue, password: "pw", default: "")',
    'let t = decryptText("x", password: hostValue, default: "")',
    'let t: string = decryptText("x", password: "pw", default: hostValue)',
    'let t = decryptText("x", key: hostValue, default: "")',
    'let f = decryptFile(hostValue, password: "pw", default: null)',
    'let f = decryptFile(hostValue, key: "k", default: null)',
    'let t = "abc"\nlet b = t.contains(hostValue)',
    'let b = hostValue.contains("a")',
    "let xs = [2, 1]\nxs.sort()",
    "let t = toJson(hostValue)",
    // a method that changes nothing, of a value no variable holds, for what it does (only a change there is TSV067)
    'fromJson("[1, 2]", default: [1, 2]).contains(1)',
    // a call of a function the script declares: its argument, also a call of another one, and one of another file
    "function f(x: integer) {\n  return x\n}\nlet n: integer = f(hostValue)",
    "function g(v: integer) {\n  return v\n}\nfunction f(w: integer) {\n  say w\n}\nf(g(hostValue))",
    [
      main('check(hostValue)\nsay "back"\nexit\n'),
      { path: "helpers.tease", source: "global function check(n: integer) {\n  say n\n}\n" },
    ],
    // `get` of a list, and a sort of an untyped parameter two calls give lists of one kind
    "let xs = [1]\nlet x: integer = xs.get(0, default: 0)",
    "function f(v) {\n  v.sort()\n}\nf([2, 1])\nf([3, 4])",
  ],
  // a value stored into a parameter: an argument, by position, in parentheses and by name, a written default, supplied and not, and
  // one holding the host value in a list; an untyped parameter only known values fill, and an untyped default; a store
  // below a written parameter in its body: a property, a nested one, one below an element, one through parentheses
  // into a parameter with a default, and a fallback's
  functionDeclaration: [
    "function f(x: integer) {\n  say x\n}\nf(hostValue)",
    "function f(x: integer) {\n  say x\n}\nf((hostValue))",
    'function f(x: integer, y: string = "a") {\n  say y\n}\nf(y: hostValue, x: 1)',
    "function f(x: integer = hostValue) {\n  say x\n}\nf(1)\nf()",
    "function f(xs: integer?[] = [hostValue, null, 7]) {\n  for x in xs {\n    say x\n  }\n}\nf()",
    'function shown(v) {\n  say v\n}\nshown(1)\nshown("x")',
    "function f(p) {\n  p.n = hostValue\n  say p.n\n}\nf({n: 1})",
    "function f(p: object) {\n  p.n = hostValue\n  say p.n\n}\nf({n: 1})",
    "function f(p: object) {\n  p.a.n = hostValue\n  say p.a.n\n}\nf({a: {n: 1}})",
    "function f(p: object[]) {\n  p[0].n = hostValue\n  say p[0].n\n}\nf([{n: 1}])",
    "function f(p: object = {n: 1}) {\n  (p).n = hostValue\n  say p.n\n}\nf()",
    "function f(p: object) {\n  p.n = null otherwise hostValue\n  say p.n\n}\nf({n: 1})",
    "function f(x: integer = hostValue) {\n  let y: integer = x\n}\nf()",
  ],
  // a value returned into a written result, also a list holding the host value and a bare `return`; an untyped result
  returnStatement: [
    "function f: integer {\n  return hostValue\n}\nsay f()",
    "function f: integer[] {\n  return [hostValue]\n}\nfor x in f() {\n  say x\n}",
    "function f: integer? {\n  if hostValue == null {\n    return\n  }\n  return 1\n}\nsay f()",
    "function f(x) {\n  return x\n}\nlet n: integer = f(hostValue)",
    "function f(v) {\n  if v == null {\n    return 1\n  }\n  return hostValue\n}\nsay f(null)\nsay f(2)",
  ],
  loadExpression: [
    'let n: integer = load "k", default: hostValue',
    "let n = load hostValue, default: 1",
  ],
  // (a list query of each catalog: its result in a written place, its length and a loop; its bound and list
  // positions are `EXPRESSION_OPERANDS`')
  tagQueryExpression: [
    'let r: string[] = findImages(where: ("a" or "b") and not "c")',
    'let r: script[] = findScripts(all: ["a"], none: [], any: ["b"])',
    "let n: integer = findImages().length",
    'for s in findScripts(where: "a" >= 2) {\n  let t: script = s\n}',
  ],
  // the `pass` rows without operands
  speakerSetterStatement: ['speaker player\nsay "a"'],
  stopAudioStatement: ["stopAudio"],
  hideImageStatement: ["hideImage"],
  showCameraStatement: ["showCamera", "showCamera stage"],
  hideCameraStatement: ["hideCamera"],
  // (each form without a block: short and named, blocking and async, a display keyword, a label, a range of units; a
  // zero length, which only a repeating timer's round may not have; a display text no fold knows)
  timerStatement: [
    "timer 0 s",
    'timer async mystery 1 s "Hold"',
    "timer hidden (1..3) s",
    'timer(duration: 1 s, async: true, repeat: true, persist: true, display: "visible", label: "t")',
    'timer(duration: 1 s, display: "vis" + "ible")',
    // (a block, V30 §27)
    "let n = 1\ntimer async 1 s {\n  n = 2\n}",
  ],
  // (each command and form without a block, each option, each at its bound; a compact block and each cue)
  playMediaStatement: [
    'playAudio "a.mp3"',
    'playAudio async repeat "a.mp3"',
    'playVideo "v.mp4"',
    "playVideo async null",
    'playAudio(file: "a.mp3", async: true, repeat: 2 times, startAt: 1 s, endAt: 3 s, volume: 0.5)',
    "playVideo(file: null, repeat: 30 s)",
    'playAudio(file: "a.mp3", volume: 0, startAt: 0 s, repeat: 1 times)',
    'playVideo(file: "v.mp4", volume: 1, endAt: 1 ms, repeat: false)',
    'playAudio(file: "a.mp3", repeat: 1 ms)',
    "playVideo(async: true, file: null, repeat: true)",
    // (a known volume in an arm no value of it enters, which today's checker does not judge)
    "let v: integer = 2\nif v is string {\n  playAudio(volume: v, file: null)\n}",
    'playAudio "a.mp3" {\n  say "end"\n}',
    'playVideo async "v.mp4" {\n  at 1 s {\n    say "c"\n  }\n  beforeEnd 0 s {\n    say "d"\n  }\n  finish {\n    say "f"\n  }\n}',
  ],
  // (no nested form after `skippable`, which reads a following `[` as an element of a name)
  sayStatement: [
    "say skippable hostValue",
    'say "a ${hostValue}"',
    // (a typed default that converts outside data, in the value and in the binding it reads, #4189)
    'say fromJson("broken", default: toInteger("8", default: hostValue))',
    'let m = fromJson("broken", default: toInteger("8", default: hostValue))\nsay m',
    `${declaration("displayName", '"Boss"')}\nsay as boss "a"`,
    'say as player "a"',
    // (the player across a transfer)
    [
      main('say as player "a"\ngoto "part.tease"\n'),
      { path: "part.tease", source: 'say as player "b"\nshowButton as player "Go"\nexit\n' },
    ],
  ],
  // (a typed default that converts outside data, in the message and in the binding it reads, #4189)
  showPopupStatement: [
    'showPopup load "n", default: toInteger("8", default: hostValue)',
    'let m = load "n", default: toInteger("8", default: hostValue)\nshowPopup m',
    'showPopup fromJson("broken", default: toInteger("8", default: hostValue))',
    'let m = fromJson("broken", default: toInteger("8", default: hostValue))\nshowPopup m',
  ],
  showButtonStatement: [
    `${declaration("displayName", '"Boss"')}\nshowButton as boss "Go"`,
    'showButton as player "Go"',
  ],
  // (its value, the message handle, read and changed through its `text`)
  sayExpression: [
    "let m = say skippable hostValue",
    'let m = say "a ${hostValue}"\nm.text += "!"',
    'let m = say as player "a"\nlet t: string = m.text',
  ],
  // (its value, the time the player took, a duration)
  showButtonExpression: ['let d = showButton as player "Go"\nlet e: duration = d'],
  // (its value, a duration; its text, the handle and its block, V30 §27, §28, §31)
  showPopupExpression: ["let d = showPopup hostValue\nlet e: duration = d"],
  // (its value, the text or `null`; its title and prefill, V30 §31)
  importTextExpression: [
    'let t = importText(title: hostValue, prefill: hostValue)\nsay t otherwise "none"',
  ],
  timerExpression: ['let t = timer async hostValue {\n  say "t"\n}\nt.pause()\nt.stop()'],
  // (a camera view and its placement, V30 §22)
  showCameraExpression: ['let c = showCamera stage\nc.placement = "window"'],
  showPermanentButtonExpression: ["let b = showPermanentButton hostValue {\n  b.remove()\n}"],
  showPermanentButtonStatement: ["let n = 1\nshowPermanentButton hostValue {\n  n = 2\n}"],
  // each built-in field (`SPEAKER_FIELD_KINDS`) with the host global where the runtime checks its value, else a literal
  // of a kind it takes; a custom property; a declaration in a block
  speakerDeclaration: [
    ...[
      "displayName",
      "title",
      "shortTitle",
      "firstName",
      "lastName",
      "defaultSaySkippable",
      "presentation",
      "bubble",
      "prose",
      "font",
      "avatar",
      "mood",
    ].map((field) => spoken(declaration(field, "hostValue"))),
    spoken(declaration("color", '"#336699"')),
    spoken(declaration("presentation", '"bubble"')),
    spoken(declaration("bubble", '{background: "#334455"}')),
    spoken(declaration("prose", '{align: "left"}')),
    spoken(declaration("font", '"Georgia"')),
    spoken(declaration("avatar", '"a.jpg"')),
    spoken(declaration("alias", '"pet"')),
    spoken(declaration("gender", '"female"')),
    `if hostValue == null {\n  speaker boss {\n    displayName: "Boss"\n  }\n}\nsay as boss "a"`,
    // a speaker declared in another file speaks in the first; across a transfer, declared in the entry file and used
    // in the target, and declared in the target
    [
      main('say as boss "Hi"\nshowButton as boss "Go"\nexit\n'),
      {
        path: "other.tease",
        source: 'speaker boss {\n  displayName: hostValue\n  color: "#336699"\n}\nexit\n',
      },
    ],
    [
      main('speaker boss {\n  displayName: hostValue\n}\nsay as boss "a"\ngoto "part.tease"\n'),
      { path: "part.tease", source: 'say as boss "b"\nshowButton as boss "Go"\nexit\n' },
    ],
    [
      main('say "a"\ngoto "part.tease"\n'),
      {
        path: "part.tease",
        source:
          'speaker boss {\n  displayName: hostValue\n  color: "#336699"\n}\nsay as boss "b"\nexit\n',
      },
    ],
  ],
  // a transfer by a quoted path, `script(…)`, a computed target and a quoted glob of one file, a typed store of the host
  // global in every file; then a nullable stored before each of the literal forms and a computed one, a variable of the
  // same name used in the target (#2514's file starts: `let`s are per file and globals closed, so nothing nullable
  // crosses a file); the tagged pick is the syntax table's and the family's
  gotoStatement: [
    [main('let n: integer = hostValue\ngoto "part.tease"\n'), PART_TYPED],
    [main('let n: integer = hostValue\ngoto script("part.tease")\n'), PART_TYPED],
    [
      main("let n: string? = hostValue\ngoto script(hostValue)\n"),
      { path: "part.tease", source: 'let z: string = hostValue\nsay "in part"\nexit\n' },
      { path: "third.tease", source: "let w: integer = hostValue\nexit\n" },
    ],
    [
      main('if hostValue == null {\n  goto "part.tease"\n}\nlet n: integer = hostValue\nexit\n'),
      { path: "part.tease", source: "let z: integer? = hostValue\nexit\n" },
    ],
    [main('let n: integer = hostValue\ngoto "p*.tease"\n'), PART_TYPED],
    [
      main('let x: integer? = hostValue\ngoto "part.tease"\n'),
      {
        path: "part.tease",
        source: 'let x: integer? = null\nlet y: integer = x otherwise 1\nsay "in part"\nexit\n',
      },
    ],
    [main('let x: integer? = hostValue\ngoto script("part.tease")\n'), PART_NULLABLE],
    [
      main("let x: integer? = null\ngoto script(hostValue)\n"),
      PART_NULLABLE,
      { path: "third.tease", source: "let x = 1\nlet y: integer = x\nexit\n" },
    ],
    // (a goto of a label back and forward, from the top and from a function, V30 §26)
    "let n = 0\nlabel again\nn = n + 1\nif n < 2 {\n  goto again\n}\nexit\n",
    'function leave {\n  goto done\n}\nleave()\nsay "never"\nlabel done\nexit\n',
  ],
  // (a label reached by its fall-through, V30 §26; the goto row's loop reaches one by a goto back)
  labelStatement: ['let n: integer = hostValue\nlabel top\nsay "${n}"\nexit\n'],
  // (an end at a called file's top and in its function, V30 §30)
  endStatement: [
    [
      main('call "part.tease"\nexit\n'),
      { path: "part.tease", source: "let z: integer = hostValue\nend\n" },
    ],
    [
      main('call "part.tease"\nexit\n'),
      { path: "part.tease", source: 'function stop {\n  end\n}\nstop()\nsay "never"\nend\n' },
    ],
  ],
  // (a call of a file by a quoted path, a glob and `script(…)`, its return after the file's end; V30 §29)
  callFileStatement: [
    [
      main('let n: integer = hostValue\ncall "part.tease"\nexit\n'),
      { path: "part.tease", source: 'say "in part"\nend\n' },
    ],
    [
      main('call script("part.tease")\nsay "back"\nexit\n'),
      { path: "part.tease", source: "end\n" },
    ],
    [main('call "p*.tease"\nexit\n'), { path: "part.tease", source: "end\n" }],
  ],
  // (each ask's kind and form, `as` each speaker kind, no question, and the places an answer goes; its operand positions
  // are `ASK_OPERANDS`')
  interactionExpression: [
    'let r: string = askText "q", hint: "h", prefill: "p"',
    'let r: number = askNumber("q", prefill: 2.5)',
    'let r: integer = askInteger("q", prefill: 2)',
    'let r: date = askDate("q")',
    'let r: time = askTime("q")',
    'let r: datetime = askDateTime("q")',
    'let r: string = askPassword("q", hint: "h")',
    'let r: boolean = askBoolean "q", yesText: "y", noText: "n", prefill: true',
    "let r: integer = askChoice 1, 2, prefill: 2",
    'let r = askChoice back: "Back", [{value: "s", text: "S"}, {text: "C"}]',
    'speaker boss {\n  displayName: "Boss"\n}\nlet r = askText as boss("q")',
    'let r = askInteger as player "q"',
    "let r = askText",
    'say askText("q")',
    'if askBoolean("q") {\n  say "y"\n}',
    'repeat askInteger("q") {\n  say "r"\n}',
    'let r = [1, 2][askInteger("q")]',
    'let r: string = hostValue otherwise askText("q")',
    'let o = {n: 1}\no.n = askInteger("q")',
    'let r = askText(askText("q"))',
    "let r = askChoice 1, 2, prefill: 2",
  ],
};

/**
 * The files a row's one-file sources compile with beside `main.tease`: a transfer's destination, so that a fitting path
 * starts a file other than the one transferring.
 */
const DESTINATIONS: Readonly<Partial<Record<SyntaxKind, readonly TemplateFile[]>>> = {
  gotoStatement: [{ path: "part.tease", source: "exit\n" }],
  callFileStatement: [{ path: "part.tease", source: "end\n" }],
};

/** A source of `row` as the project the guard compiles: `main.tease`, then the row's destinations. */
export const filesOf = (row: SyntaxKind, source: string): readonly TemplateFile[] => [
  main(source),
  ...(DESTINATIONS[row] ?? []),
];

/** The host values a row's runs take beside the domain: for a transfer, the paths of the files it may start. */
export const ROW_HOSTS: Readonly<Partial<Record<SyntaxKind, readonly string[]>>> = {
  gotoStatement: ["part.tease", "third.tease"],
  callFileStatement: ["part.tease"],
};

/** A declaration of the speaker `boss` with one property. */
export function declaration(field: string, value: string): string {
  return `speaker boss {\n  ${field}: ${value}\n}`;
}

/** A declaration followed by a message of its speaker, which reads its fields. */
export function spoken(declared: string): string {
  return `${declared}\nsay as boss "a"`;
}

/**
 * Sources the guard requires the route to give this compile error and no plan: a `say as` of a name that declares no
 * speaker (TSV005, V30 §37), a speaker's field of a kind it does not take (TSV043, V30 §37), a case value that is no
 * literal and one that overlaps an earlier (TSV047, TSV048, V30 §32), and a function named like a call `sliceCall`
 * reads (TSV001, a protected name, V30 §38), so that no call the route reads as a built-in names a function of the
 * script.
 */
export const COMPILE_ERROR_SOURCES: readonly (readonly [source: string, code: string])[] = [
  ['say as nobody "a"', "TSV005"],
  ['let x = 1\nsay as x "a"', "TSV005"],
  ...[
    ["presentation", "[1]"],
    ["bubble", '"x"'],
    ["prose", '"x"'],
    ["font", "5"],
    ["avatar", "5"],
    ["alias", "5"],
    ["alias", "null"],
    ["gender", "5"],
    ["gender", "null"],
  ].map(([field, value]) => [spoken(declaration(field!, value!)), "TSV043"] as const),
  ['switch 1 {\n  case hostValue {\n    say "h"\n  }\n}', "TSV047"],
  [
    'switch hostValue {\n  case 1 {\n    say "a"\n  }\n  case 0..3 {\n    say "b"\n  }\n}',
    "TSV048",
  ],
  ...[
    "toString",
    "toNumber",
    "toInteger",
    "toBoolean",
    "toDate",
    "toTime",
    "toDateTime",
    "toAbsoluteDateTime",
    "toRegex",
    "toJson",
    "fromJson",
    "fileFromBase64",
    "decryptText",
    "decryptFile",
    "script",
  ].map((name) => [`function ${name}(v) {\n  return v\n}`, "TSV001"] as const),
];

/**
 * The operand positions of the commands, by the names their rows cite (`OperandCheck`, `DISPOSITIONS`' `operands`; a
 * `say`'s are its parts), each a source with the host global there: the row guard compares the names with the rows', so
 * a position without a citation, or a citation without a position, fails it.
 */
export const OPERAND_TEMPLATES: Readonly<
  Partial<Record<SyntaxKind, Readonly<Record<string, readonly string[]>>>>
> = {
  showImageStatement: { image: ["showImage hostValue"] },
  openUrlStatement: {
    url: ["openUrl(hostValue)"],
    buttonText: ['openUrl("https://example.com", buttonText: hostValue)'],
    alwaysButton: ['openUrl("https://example.com", alwaysButton: hostValue)'],
  },
  exportTextStatement: {
    text: ["exportText(hostValue)"],
    title: ['exportText("t", title: hostValue)'],
    fileName: ['exportText("t", fileName: hostValue)'],
  },
  showPopupStatement: {
    message: ["showPopup hostValue"],
    buttonText: ['showPopup(message: "m", buttonText: hostValue)'],
  },
  showPopupExpression: {
    message: ["let p = showPopup hostValue"],
    buttonText: ['let p = showPopup(message: "m", buttonText: hostValue)'],
  },
  importTextExpression: {
    title: ["let t = importText(title: hostValue)"],
    prefill: ["let t = importText(prefill: hostValue)"],
  },
  showPermanentButtonStatement: { text: ['showPermanentButton hostValue {\n  say "b"\n}'] },
  showPermanentButtonExpression: {
    text: ['let b = showPermanentButton hostValue {\n  say "b"\n}'],
  },
  waitStatement: {
    duration: ["wait hostValue"],
    amount: ["wait hostValue s", "wait (hostValue) ms"],
  },
  timerStatement: {
    display: ["timer(duration: 1 s, display: hostValue)"],
    duration: ["timer(duration: hostValue)", "timer async hostValue"],
    amount: ["timer(duration: hostValue s)", "timer hostValue min"],
    label: ["timer(duration: 1 s, label: hostValue)", "timer(label: hostValue, duration: 2 ms)"],
  },
  timerExpression: {
    display: ["let t = timer(duration: 1 s, async: true, display: hostValue)"],
    duration: ["let t = timer async hostValue"],
    amount: ["let t = timer async hostValue s"],
    label: ["let t = timer(duration: 1 s, async: true, label: hostValue)"],
  },
  playMediaStatement: {
    file: ["playAudio hostValue", "playVideo async hostValue", "playAudio(file: hostValue)"],
    repeat: ['playAudio(file: "a.mp3", async: true, repeat: hostValue)'],
    startAt: ['playAudio(file: "a.mp3", startAt: hostValue)'],
    endAt: ['playAudio(file: "a.mp3", endAt: hostValue)'],
    volume: ['playAudio(file: "a.mp3", volume: hostValue)'],
  },
  playMediaExpression: {
    file: ["let m = playAudio async hostValue", "let m = playVideo(file: hostValue, async: true)"],
    repeat: ['let m = playAudio(file: "a.mp3", async: true, repeat: hostValue)'],
    startAt: ['let m = playAudio(file: "a.mp3", async: true, startAt: hostValue)'],
    endAt: ['let m = playAudio(file: "a.mp3", async: true, endAt: hostValue)'],
    volume: ['let m = playAudio(file: "a.mp3", async: true, volume: hostValue)'],
  },
  saveStatement: { key: ["save 1 as hostValue"] },
  deleteStatement: { key: ["delete hostValue"] },
  showButtonStatement: {
    label: ["showButton hostValue"],
    background: ['showButton "Go", background: hostValue'],
    timeout: [
      'showButton "Go", timeout: hostValue',
      'showButton "Go", background: "gold", timeout: hostValue',
    ],
  },
  showButtonExpression: {
    label: ["let d = showButton hostValue"],
    background: ['let d = showButton "Go", background: hostValue'],
    timeout: ['let d = showButton "Go", timeout: hostValue'],
  },
  sayStatement: {
    presentation: ['say bubble(color: hostValue) "a"', 'say prose(align: hostValue) "a"'],
    value: ["say hostValue"],
    pacing: ['say "a", hostValue'],
  },
  sayExpression: { pacing: ['let said = say "a", hostValue'] },
  gotoStatement: { target: ["goto (hostValue)"] },
  callFileStatement: { target: ["call (hostValue)"] },
  interactionExpression: ASK_OPERANDS,
};

/**
 * The text each conversion the slice admits (`sliceCall`'s: a value's, not `toString`) converts: a sample's second
 * origin, `<conversion>(<text>, default: hostValue)`, a value of the conversion's result kind; and a built-in argument's
 * template's fitting text.
 */
export const CONVERSION_INPUTS: Readonly<Record<string, string>> = {
  toNumber: '"2.5"',
  toInteger: '"8"',
  toBoolean: '"true"',
  toDate: '"2027-04-17"',
  toTime: '"14:30"',
  toDateTime: '"2027-04-17T18:00"',
  toAbsoluteDateTime: '"2027-04-17T12:30:00Z"',
};

/**
 * The positions of a built-in's argument and of a unit's amount (`OPERAND_POSITIONS`' expression rows), each with the
 * host global there: no command's, so not the guard's. A conversion's value has a default of its kind, which the host
 * global's second place does not decide.
 */
const EXPRESSION_OPERANDS: Readonly<
  Partial<Record<SyntaxKind, Readonly<Record<string, readonly string[]>>>>
> = {
  callExpression: {
    ...Object.fromEntries(
      Object.entries(CONVERSION_INPUTS).flatMap(([name, text]) => [
        [
          `${name}.value`,
          [`let r = ${name}(hostValue, default: ${name}(${text}, default: hostValue))`],
        ],
        [`${name}.default`, [`let r = ${name}(${text}, default: hostValue)`]],
      ]),
    ),
    "toDateTime.date": ["let r = toDateTime(hostValue, getTime())"],
    "toDateTime.time": ["let r = toDateTime(getDate(), hostValue)"],
    "fromJson.text": ["let r = fromJson(hostValue, default: 0)"],
    "fileFromBase64.text": ["let r = fileFromBase64(hostValue, default: null)"],
    "toRegex.text": ["let r = toRegex(hostValue, default: null)"],
    "toRegex.default": ['let r = toRegex("(", default: hostValue)'],
    "toJson.files": ["let r = toJson([1], files: hostValue)"],
    "fromJson.files": ['let r = fromJson("1", default: 0, files: hostValue)'],
    "decryptText.text": ['let r = decryptText(hostValue, password: "pw", default: "x")'],
    "decryptText.password": ['let r = decryptText("x", password: hostValue, default: "x")'],
    "decryptText.key": ['let r = decryptText("x", key: hostValue, default: "x")'],
    "decryptFile.file": ['let r = decryptFile(hostValue, password: "pw", default: null)'],
    "decryptFile.password": ['let r = decryptFile("x", password: hostValue, default: null)'],
    "decryptFile.key": ['let r = decryptFile("x", key: hostValue, default: null)'],
    "round.value": ["let r = round(hostValue)"],
    "round.decimals": ["let r = round(2.5, decimals: hostValue)"],
    "floor.value": ["let r = floor(hostValue)"],
    "ceil.value": ["let r = ceil(hostValue)"],
    "sqrt.value": ["let r = sqrt(hostValue)"],
    "pow.base": ["let r = pow(hostValue, 2)"],
    "pow.exponent": ["let r = pow(2, hostValue)"],
    "abs.value": ["let r = abs(hostValue)"],
    "mod.value": ["let r = mod(hostValue, 2)"],
    "mod.divisor": ["let r = mod(7, hostValue)"],
    "clamp.value": ["let r = clamp(hostValue, 1, 5)"],
    "clamp.min": ["let r = clamp(3, hostValue, 5)"],
    "clamp.max": ["let r = clamp(3, 1, hostValue)"],
    "min.value": ["let r = min(hostValue, 1)", "let r = min(1, hostValue)"],
    "max.value": ["let r = max(hostValue, 1)", "let r = max(1, hostValue)"],
    "percentile.percentage": ["let r = percentile([1, 2], hostValue)"],
    "takePhoto.tags": ["let r = takePhoto(tags: hostValue)"],
    "randomWeighted.weight": ["let r = randomWeighted([{ w: 1 }], weight: hostValue)"],
    "askImage.message": ["let r = askImage(hostValue)", "let r = askImage(message: hostValue)"],
    "askImage.hint": ['let r = askImage("Q", hint: hostValue)'],
    "askImage.allowCamera": ['let r = askImage("Q", allowCamera: hostValue)'],
    "askImage.allowFile": ['let r = askImage("Q", allowFile: hostValue)'],
    "askImage.allowSkip": ['let r = askImage("Q", allowSkip: hostValue)'],
    "askImage.types": ['let r = askImage("Q", types: hostValue)'],
    "askImage.mime": ['let r = askImage("Q", mime: hostValue)'],
    "ln.value": ["let r = ln(hostValue)"],
    "sin.angle": ["let r = sin(hostValue)"],
    "cos.angle": ["let r = cos(hostValue)"],
    "chance.percent": ["let r = chance(hostValue)"],
    "randomNormal.mean": ["let r = randomNormal(hostValue, 1)"],
    "randomNormal.spread": ["let r = randomNormal(0, hostValue)"],
    "toString.value": ["let r = toString(hostValue)"],
    "toString.default": ["let r = toString(2, default: hostValue)"],
    "toBase64.text": ["let r = toBase64(hostValue)"],
    "randomInteger.range": ["let r = randomInteger(hostValue)"],
    "fromBase64.text": ['let r = fromBase64(hostValue, default: "")'],
    "fromBase64.default": ['let r = fromBase64("dA==", default: hostValue)'],
    "script.path": ["let r = script(hostValue)"],
    "sign.value": ["let r = sign(hostValue)"],
    "exp.value": ["let r = exp(hostValue)"],
    "log10.value": ["let r = log10(hostValue)"],
    "tan.angle": ["let r = tan(hostValue)"],
    "asin.value": ["let r = asin(hostValue)"],
    "acos.value": ["let r = acos(hostValue)"],
    "atan.value": ["let r = atan(hostValue)"],
    "atan2.y": ["let r = atan2(hostValue, 1)"],
    "atan2.x": ["let r = atan2(1, hostValue)"],
    "toDeg.angle": ["let r = toDeg(hostValue)"],
    "toRad.angle": ["let r = toRad(hostValue)"],
    "randomBeta.alpha": ["let r = randomBeta(hostValue, 2)"],
    "randomBeta.beta": ["let r = randomBeta(2, hostValue)"],
    "randomPert.min": ["let r = randomPert(hostValue, 2, 3)"],
    "randomPert.mostLikely": ["let r = randomPert(1, hostValue, 3)"],
    "randomPert.max": ["let r = randomPert(1, 2, hostValue)"],
    "fileToBase64.file": ["let r = fileToBase64(hostValue)"],
    "hashText.text": ["let r = hashText(hostValue)"],
    "hashFile.file": ["let r = hashFile(hostValue)"],
    "escapeMarkup.text": ["let r = escapeMarkup(hostValue)"],
    ...Object.fromEntries(
      ["encryptText", "encryptFile"].flatMap((name) => {
        const openers: Readonly<Record<string, string>> = {
          password: '"p"',
          publicKey: "false",
          timeLock: "false",
        };
        const call = (value: string, at?: string): string =>
          `let r = ${name}(${value}, ${Object.entries(openers)
            .map(([opener, written]) => `${opener}: ${opener === at ? "hostValue" : written}`)
            .join(", ")})`;
        return [
          [name === "encryptText" ? `${name}.text` : `${name}.file`, [call("hostValue")]],
          ...Object.keys(openers).map((opener) => [`${name}.${opener}`, [call('"a"', opener)]]),
        ];
      }),
    ),
  },
  unitExpression: { amount: ["let r = hostValue s"] },
  angleExpression: { amount: ["let r = hostValue deg"] },
  tagQueryExpression: {
    bound: [
      'let r = findImages(where: "a" > hostValue)',
      'let r = findScripts(where: "a" == hostValue)',
    ],
    list: [
      "let r = findImages(all: hostValue)",
      'let r = findScripts(where: "a", none: hostValue)',
    ],
  },
  stringLiteral: { interpolation: ['let r = "a ${hostValue}"'] },
};

/**
 * The positions of a choice object written in place whose value the button returns (`askChoice.returnedText` and
 * `.value`), each with the host global there.
 */
const CHOICE_OBJECT_OPERANDS: Readonly<Record<string, readonly string[]>> = {
  "askChoice.returnedText": ["let r = askChoice {text: hostValue}"],
  "askChoice.value": ['let r = askChoice {text: "t", value: hostValue}'],
};

/**
 * The arguments of `askBooleans` and `askForm` whose kinds `ARGUMENT_KIND_RULES` names: `askBooleans`' texts and cancel
 * and `askForm`'s buttons, each with the host global there, which the form checks as it opens (#5749).
 */
const FORM_ARGUMENT_OPERANDS: Readonly<Record<string, readonly string[]>> = {
  "askBooleans.texts": ['let r = askBooleans("q", texts: hostValue, prefill: [true])'],
  "askBooleans.cancel": [
    'let r = askBooleans("q", texts: ["A"], prefill: [true], cancel: hostValue)',
  ],
  "askForm.submit": ['let r = askForm("q", fields: { n: { type: "text" } }, submit: hostValue)'],
  "askForm.cancel": ['let r = askForm("q", fields: { n: { type: "text" } }, cancel: hostValue)'],
};

/**
 * The positions that hold an unknown (#5691): a cue's position, a date or time prefill, `askForm`'s `onTimeout:` and a
 * field's `optional:` (#5799), each with the host global there, which they refuse.
 */
const HELD_OPERANDS = {
  playMediaStatement: {
    at: ['playAudio "a.mp3" {\n  at hostValue {\n    say "c"\n  }\n}'],
    beforeEnd: ['playAudio "a.mp3" {\n  beforeEnd hostValue {\n    say "c"\n  }\n}'],
  },
  playMediaExpression: {
    at: ['let m = playAudio async "a.mp3" {\n  at hostValue {\n    say "c"\n  }\n}'],
    beforeEnd: ['let m = playAudio async "a.mp3" {\n  beforeEnd hostValue {\n    say "c"\n  }\n}'],
  },
  interactionExpression: {
    "askDate.prefill": ['let r = askDate("q", prefill: hostValue)'],
    "askTime.prefill": ['let r = askTime("q", prefill: hostValue)'],
    "askDateTime.prefill": ['let r = askDateTime("q", prefill: hostValue)'],
    "askForm.onTimeout": [
      'let r = askForm("q", fields: { n: { type: "text" } }, timeout: 1 s, onTimeout: hostValue)',
    ],
    "askForm.optional": [
      'let r = askForm("q", fields: { n: { type: "text", optional: hostValue } })',
    ],
  },
} satisfies typeof OPERAND_TEMPLATES;

/**
 * Every operand position the declared positions sample: the guard's (`OPERAND_TEMPLATES`), a choice object's, a form
 * argument's, a held one's, a built-in's argument and a unit's amount.
 */
export const SAMPLED_TEMPLATES: typeof OPERAND_TEMPLATES = {
  ...OPERAND_TEMPLATES,
  ...EXPRESSION_OPERANDS,
  playMediaStatement: {
    ...OPERAND_TEMPLATES.playMediaStatement,
    ...HELD_OPERANDS.playMediaStatement,
  },
  playMediaExpression: {
    ...OPERAND_TEMPLATES.playMediaExpression,
    ...HELD_OPERANDS.playMediaExpression,
  },
  interactionExpression: {
    ...ASK_OPERANDS,
    ...CHOICE_OBJECT_OPERANDS,
    ...FORM_ARGUMENT_OPERANDS,
    ...HELD_OPERANDS.interactionExpression,
  },
};

/**
 * What an operand may hold in place of the host global, each holding it in turn: a load's default, a `get`'s default and
 * a call's argument, so a nested expression of each kind the check result indexes stands at every operand position.
 */
export const NESTED_OPERANDS: readonly string[] = [
  // (none starts with a parenthesis, which some commands read as their own argument list)
  '[load "n", default: hostValue][0]',
  "[hostValue].get(0, default: hostValue)",
  "fromJson(hostValue, default: hostValue)",
];

/** A command's templates: each operand's own, then, at a position without a rule, each with every nested form in place of the host global. */
function operandTemplates(
  row: SyntaxKind,
  operands: Readonly<Record<string, readonly string[]>>,
): string[] {
  return [
    ...Object.values(operands).flat(),
    ...Object.entries(operands).flatMap(([operand, templates]) =>
      operandRules(row)?.[operand] === undefined
        ? templates.flatMap((template) =>
            NESTED_OPERANDS.map((nested) => template.replace("hostValue", nested)),
          )
        : [],
    ),
  ];
}

export const ROW_TEMPLATES: Readonly<Partial<Record<SyntaxKind, readonly Template[]>>> = {
  ...BASE_TEMPLATES,
  ...Object.fromEntries(
    Object.entries(OPERAND_TEMPLATES).map(([row, operands]) => {
      // EVIDENCE: invariant: the templates' keys are AST kinds (`OPERAND_TEMPLATES`' type).
      const kind = row as SyntaxKind;
      return [row, [...(BASE_TEMPLATES[kind] ?? []), ...operandTemplates(kind, operands)]];
    }),
  ),
};
