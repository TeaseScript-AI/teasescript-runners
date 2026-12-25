/*
 * Programs for the coarse core's flow graph (src/type-inference/core/flow-graph.ts): every statement kind and every
 * expression with its own control flow, with `say` markers before, inside and after each construct. The graph test
 * compares the graph with the lowering's control flow on each; the dominators test checks the dominators of their
 * graphs. The first programs are those of the research model's validator (spike 14's `validate14.mjs`), without the
 * removed `fallback` and with `call` starting files at their top.
 *
 * `hostFlag`, `hostValue` and `hostList` are host globals, values the compiler cannot know, so a condition on one can
 * go either way. Where the graph proves more than the lowering's facts, `refinements` lists each difference, as the
 * test writes it, with the literal fact that explains it.
 */

export const HOST_GLOBALS: readonly string[] = [
  "hostValue",
  "hostFlag",
  "hostText",
  "hostList",
  "hostDict",
];

export interface FlowProgram {
  readonly name: string;
  /** The source of `main.tease`, or every file with `main.tease` first. */
  readonly files: string | readonly { readonly path: string; readonly source: string }[];
  /** The differences from the lowering that a literal fact only the graph uses explains. */
  readonly refinements?: { readonly reason: string; readonly differences: readonly string[] };
  /** Some way of it loops without end, so a run of it stops only at its step limit (the runtime check skips it). */
  readonly endless?: true;
}

const m = (marker: string): string => `say "${marker}"`;

export const FLOW_PROGRAMS: readonly FlowProgram[] = [
  {
    // (with a timer's and a media's block, which every form that may start one needs)
    name: "every-form-that-stops",
    files: [
      'let t = timer async hidden 9 s { say "T", instant }',
      "timer async hidden 0 s { t.stop() }",
      "let u = timer async hidden hostValue s { t.pause() }",
      "u = timer async hidden 0 s { t.pause() }",
      "timer hidden 1 s",
      "t.remaining = 1 s",
      't.display = "hidden"',
      "t.pause()",
      "(t).resume()",
      'let line = say "hello", 1 s',
      'let quick = say "quick", instant',
      "let photo = takePhoto()",
      "let image = askImage()",
      'let file = fileFromBase64("SGVsbG8=", default: null)',
      'let hash = hashFile("images/room.jpg")',
      'let locked = encryptText("x", password: "p", publicKey: false, timeLock: false)',
      'let text = importText(title: "Notes")',
      'save 4 as "level"',
      'delete "level"',
      'playAudio "sounds/bell.mp3"',
      'let sound = playAudio async "sounds/bell.mp3" { say "F", instant }',
      "sound.volume = 0.5",
      "sound.position = 0 s",
      "stopAudio",
      'playVideo "videos/room.mp4"',
      'showImage "images/room.jpg"',
      "hideImage",
      'let waited = showButton "Go"',
      'showPopup("Look")',
      'exportText("x", title: "Notes", fileName: "notes.txt")',
      'if askBoolean("Ready?") and askInteger("How many?") > 1 { say "A" }',
      "u.stop()",
      'say "Z"',
      "exit",
    ].join("\n"),
  },
  {
    // (a block that an expression makes due begins after what the expression is a part of)
    name: "blocks-due-inside-a-statement",
    files: [
      'function shown(value = [t.pause()].length) { say "${value}", instant }',
      'let t = timer async hidden 9 s { say "T", instant }',
      "let box = {clock: t, inner: {clock: t}, count: 0}",
      "let clocks = [t]",
      'let named = dict{"a": t}',
      "box.clock = timer async hidden 0 s { box.count = 1 }",
      "box.inner.clock = (timer async hidden 0 s { box.count = 1 })",
      "clocks[0] = timer async hidden hostValue s { box.count = 1 }",
      'named["a"] = timer async hidden 0 s { box.count = 1 }',
      "box.count = [t.pause()].length",
      "box.count += [t.resume()].length",
      "let held = [t.pause()].length",
      "shown()",
      "shown([t.resume()].length)",
      'if t.pause() == null and hostFlag { say "A", instant }',
      "while t.pause() != null { break }",
      "switch [t.resume()].length {",
      '  case 1 { say "B", instant }',
      '  default { say "C", instant }',
      "}",
      "exit",
    ].join("\n"),
  },
  {
    // (after the expression that makes the block due come a call, a change of a value, or a loop's first round)
    name: "blocks-due-before-the-statement-is-done",
    files: [
      {
        path: "main.tease",
        source: [
          "function rounded { return round([t.pause()].length) }",
          "function shown(value = round([t.pause()].length)) { box.count = value }",
          "let box = {count: 0}",
          'let t = timer async hidden 9 s { say "T", instant }',
          "let xs = [1, 2]",
          "box.count = round([t.pause()].length)",
          "box.count += round([t.pause()].length)",
          "xs[round([t.pause()].length)] = 3",
          "let held = max(0, [t.pause()].length)",
          "let kept = [t.pause(), xs.add(3)].length",
          "box.count = xs.get([t.pause()].length, default: 0)",
          'box.count = load "count", default: round([t.pause()].length)',
          "rounded()",
          "shown()",
          "shown(round([t.pause()].length))",
          'if round([t.pause()].length) == 1 { say "A", instant }',
          "if t.pause() == null and rounded() == 1 { box.count = 1 }",
          "while round([t.pause()].length) == 2 { box.count = 2 }",
          "repeat [t.pause()].length { if t.resume() == null { box.count = 3 } }",
          "for x in [t.pause(), null] { box.count = 4 }",
          "for n in [1, 2].get([t.pause()].length, default: 0)..=2 { box.count = n }",
          "switch [t.pause(), xs.add(4)].length { case 2 { box.count = 5 } default { box.count = 6 } }",
          'say "${round([t.pause()].length)}", instant',
          'call ([script("a.tease"), script("b.tease")][round([t.pause()].length)])',
          'goto ([script("a.tease"), script("b.tease")][round([t.pause()].length)])',
        ].join("\n"),
      },
      { path: "a.tease", source: "end" },
      { path: "b.tease", source: "end" },
    ],
  },
  {
    // (a value on the way to the statement's end is an instruction of its own, and the block begins after that)
    name: "blocks-due-before-a-later-part",
    files: [
      "function next(value) { return value + 1 }",
      'let t = timer async hidden 9 s { say "T", instant }',
      "global kept = [t.pause()].length, default: 0",
      "let xs = [1, 2]",
      "let n = [t.pause(), xs.add(3)].length + next(xs.length)",
      "n = next([t.pause(), xs.add(3)].length) + [t.resume()].length",
      'n = load "key${[t.pause()].length}", default: next(xs.length)',
      "n = [].get(0, default: [t.pause()].length) + next(xs.length)",
      'let pick = askChoice "a ${[t.pause()].length}", "b ${xs.length}", prefill: "b ${xs.length}"',
      'let sure = askBoolean("Go ${[t.pause()].length}?", yesText: "Yes ${xs.length}")',
      'let form = askForm("Go ${[t.pause()].length}?", fields: {name: "Ada"})',
      'let image = askImage("Pick ${[t.pause()].length}")',
      "let grouped = ([t.pause(), null]) + [next(1)]",
      'showPermanentButton "Go ${[t.pause()].length}" { n = 3 }',
      "let never = false and [t.pause()].length == 1",
      "let first = [1].get(0, default: [true or [t.pause()].length == 1].length)",
      "exit",
    ].join("\n"),
  },
  {
    name: "timer-operands-out-of-order",
    files:
      'let t = timer(display: "hidden", duration: 1 ms, async: true) { say "T", instant }\nexit',
    refinements: {
      reason:
        "the plan keeps operands written out of its own order in temporaries, and loses that the length is above zero",
      differences: [
        "stop main.tease:1 declareBinding 0-82: lowering=boundary graph=none",
        "checker's stop main.tease:1 declareBinding 0-82: lowering=boundary graph=none",
      ],
    },
  },
  {
    // (`kept` gives its argument back, so the checker's view has parentheses for its calls)
    name: "stops-inside-a-call-that-gives-its-argument-back",
    files: [
      "function kept(value) { return value }",
      'let t = timer async hidden 9 s { say "T", instant }',
      "let n = kept([t.pause()].length)",
      'let locked = encryptText("x", password: kept(askPassword("key")), publicKey: false, timeLock: false)',
      'let opened = decryptText("x", password: kept(askPassword "key"), default: (askPassword "spare"))',
      'let keyed = decryptText("x", key: (askPassword "key"), default: "none")',
      "exit",
    ].join("\n"),
  },
  {
    name: "two-ends-on-one-line",
    files: [
      { path: "main.tease", source: 'call "part.tease"\nexit' },
      {
        path: "part.tease",
        source:
          "function stop { if hostFlag { end } else { end } }\ntimer async hidden 1 s { late() }\nwait 2 s\nstop()\nfunction late { end }\nend",
      },
    ],
  },
  {
    name: "if-host",
    files: `${m("A")}\nif hostFlag { ${m("B")} } else { ${m("C")} }\n${m("D")}\nexit`,
  },
  { name: "if-literal-false", files: `${m("A")}\nif false { ${m("B")} }\n${m("C")}\nexit` },
  {
    name: "if-literal-true-else",
    files: `${m("A")}\nif true { ${m("B")} } else { ${m("C")} }\n${m("D")}\nexit`,
  },
  {
    name: "nested-ifs",
    files: `${m("A")}\nif hostFlag { if hostFlag { ${m("B")} }\n ${m("C")} }\n${m("D")}\nexit`,
  },
  { name: "if-ask", files: `${m("A")}\nif askBoolean "Go?" { ${m("B")} }\n${m("C")}\nexit` },
  {
    name: "switch-host",
    files: `${m("A")}\nswitch hostValue { case 1 { ${m("B")} } case 2 { ${m("C")} } default { ${m("D")} } }\n${m("E")}\nexit`,
  },
  {
    name: "switch-literal",
    files: `${m("A")}\nswitch 2 { case 1 { ${m("B")} } case 2 { ${m("C")} } default { ${m("D")} } }\n${m("E")}\nexit`,
  },
  {
    name: "while-host",
    files: `${m("A")}\nwhile hostFlag { ${m("B")}\n if hostFlag { continue }\n ${m("C")}\n if hostFlag { break }\n ${m("D")} }\n${m("E")}\nexit`,
  },
  { name: "while-false", files: `${m("A")}\nwhile false { ${m("B")} }\n${m("C")}\nexit` },
  {
    name: "while-helper",
    files: `function again { ${m("C")}\n return hostFlag }\n${m("A")}\nwhile again() { ${m("B")} }\n${m("E")}\nexit`,
  },
  {
    name: "while-helper-continue",
    files: `function again { ${m("C")}\n return hostFlag }\n${m("A")}\nwhile again() { ${m("B")}\n continue\n ${m("D")} }\n${m("E")}\nexit`,
  },
  {
    name: "repeat-2",
    files: `${m("A")}\nrepeat 2 { ${m("B")}\n if hostFlag { break }\n ${m("C")} }\n${m("D")}\nexit`,
  },
  {
    name: "repeat-2-plain",
    files: `${m("A")}\nrepeat 2 { ${m("B")}\n ${m("C")} }\n${m("D")}\nexit`,
  },
  {
    name: "repeat-1",
    files: `${m("A")}\nrepeat 1 { ${m("B")}\n if hostFlag { continue }\n ${m("C")} }\n${m("D")}\nexit`,
    refinements: {
      reason: "a literal count of one: the body runs once, so the graph has no second round",
      differences: ["reach C->B: lowering=true graph=false"],
    },
  },
  { name: "repeat-0", files: `${m("A")}\nrepeat 0 { ${m("B")} }\n${m("C")}\nexit` },
  {
    name: "repeat-host",
    files: `${m("A")}\nrepeat hostValue { ${m("B")}\n if hostFlag { continue }\n ${m("C")} }\n${m("D")}\nexit`,
  },
  {
    name: "for-list",
    files: `${m("A")}\nfor x in hostList { ${m("B")}\n if hostFlag { break }\n ${m("C")} }\n${m("D")}\nexit`,
  },
  {
    name: "function-return-value",
    files: `function f { ${m("B")}\n if hostFlag { return 1 }\n ${m("C")}\n return 2 }\n${m("A")}\nlet x = f()\n${m("D")}\nexit`,
  },
  {
    name: "function-bare-return",
    files: `function f { ${m("B")}\n if hostFlag { return }\n ${m("C")} }\n${m("A")}\nf()\n${m("D")}\nexit`,
  },
  {
    name: "function-two-calls",
    files: `function f { ${m("B")} }\n${m("A")}\nf()\n${m("C")}\nf()\n${m("D")}\nexit`,
  },
  {
    name: "function-nested-calls",
    files: `function g { ${m("C")} }\nfunction f { ${m("B")}\n g()\n ${m("D")} }\n${m("A")}\nf()\n${m("E")}\nexit`,
  },
  { name: "function-never-called", files: `function f { ${m("B")} }\n${m("A")}\n${m("C")}\nexit` },
  {
    name: "function-exit",
    files: `function f { ${m("B")}\n exit\n ${m("C")} }\n${m("A")}\nf()\n${m("D")}\nexit`,
  },
  {
    name: "dead-suffix",
    files: `${m("A")}\nexit\n${m("B")}\n${m("C")}\nlet x = 1\n${m("D")}\nexit`,
  },
  {
    name: "dead-after-return",
    files: `function f { ${m("B")}\n return 1\n ${m("C")}\n ${m("D")} }\n${m("A")}\nlet x = f()\n${m("E")}\nexit`,
  },
  { name: "goto-label", files: `${m("A")}\ngoto skip\n${m("B")}\nlabel skip\n${m("C")}\nexit` },
  {
    name: "label-fallthrough",
    files: `${m("A")}\nlabel again\n${m("B")}\nif hostFlag { goto again }\n${m("C")}\nexit`,
  },
  {
    name: "and-or-otherwise",
    files: `function f { ${m("B")}\n return true }\nfunction g { ${m("C")}\n return 1 }\n${m("A")}\nlet x = hostFlag and f()\nlet y = false and f()\nlet z = null otherwise g()\nlet w = 1 otherwise g()\n${m("D")}\nexit`,
    refinements: {
      reason:
        "a `null` literal before `otherwise`: the graph always runs its fallback, the type check does not record it",
      differences: ["way main.tease:8 otherwise skip: lowering=true graph=false"],
    },
  },
  {
    name: "lazy-get",
    files: `function f { ${m("B")}\n return 0 }\n${m("A")}\nlet x = hostList.get(0, default: f())\nlet y = [1].get(0, default: f())\nlet z = [].get(0, default: f())\n${m("C")}\nexit`,
    refinements: {
      reason:
        "a `get` on a list literal with a literal index: the graph knows whether its default runs, the lowering's facts do not",
      differences: [
        "way main.tease:5 default runs: lowering=true graph=false",
        "way main.tease:6 default skipped: lowering=true graph=false",
      ],
    },
  },
  {
    name: "parameter-default-supplied",
    files: `function f { ${m("B")}\n return 0 }\nfunction use(n = f()) { ${m("C")}\n return n }\n${m("A")}\nuse(1)\n${m("D")}\nexit`,
    refinements: {
      reason: "every call supplies the argument: the graph never runs the default",
      differences: ["live B: lowering=true graph=false", "reach A->B: lowering=true graph=false"],
    },
  },
  {
    name: "parameter-default-omitted",
    files: `function f { ${m("B")}\n return 0 }\nfunction use(n = f()) { ${m("C")}\n return n }\n${m("A")}\nuse()\n${m("D")}\nexit`,
  },
  {
    name: "parameter-default-mixed",
    files: `function f { ${m("B")}\n return 0 }\nfunction use(n = f()) { ${m("C")}\n return n }\n${m("A")}\nuse()\nuse(1)\n${m("D")}\nexit`,
  },
  {
    name: "button-handler",
    files: `${m("A")}\nshowPermanentButton "Go" { ${m("B")}\n if hostFlag { return }\n ${m("C")} }\n${m("D")}\nwait 1 s\n${m("E")}\nexit`,
  },
  {
    name: "timer-handler-helper",
    files: `function h { ${m("C")} }\n${m("A")}\nlet t = timer(duration: 1 s, async: true) { ${m("B")}\n h() }\n${m("D")}\nwait 2 s\n${m("E")}\nexit`,
  },
  {
    name: "handler-end",
    files: `${m("A")}\nshowPermanentButton "Go" { ${m("B")}\n end\n ${m("C")} }\n${m("D")}\nwait 1 s\nexit`,
  },
  {
    name: "handler-goto",
    files: `${m("A")}\nshowPermanentButton "Go" { ${m("B")}\n goto after\n ${m("C")} }\nwait 1 s\n${m("D")}\nlabel after\n${m("E")}\nexit`,
  },
  {
    name: "media-statement",
    files: `${m("A")}\nplayAudio async "clip.mp3" { ${m("B")} }\n${m("C")}\nwait 1 s\n${m("D")}\nexit`,
  },
  {
    name: "media-expression",
    files: `${m("A")}\nlet clip = playAudio async "clip.mp3" { ${m("B")} }\n${m("C")}\nwait 1 s\n${m("D")}\nexit`,
  },
  {
    name: "media-finish",
    files: `${m("A")}\nlet clip = playAudio async "clip.mp3" { finish { ${m("B")} } }\n${m("C")}\nwait 1 s\n${m("D")}\nexit`,
  },
  {
    name: "media-assignment",
    files: `${m("A")}\nlet clip = null\nclip = (playAudio async "clip.mp3" { ${m("B")} })\n${m("C")}\nwait 1 s\n${m("D")}\nexit`,
  },
  {
    name: "file-call-end",
    files: [
      { path: "main.tease", source: `${m("A")}\ncall "part.tease"\n${m("B")}\nexit` },
      { path: "part.tease", source: `${m("C")}\nif hostFlag { end }\n${m("D")}\nend` },
    ],
  },
  {
    name: "file-goto",
    files: [
      { path: "main.tease", source: `${m("A")}\ngoto "part.tease"\n${m("B")}\nexit` },
      { path: "part.tease", source: `${m("C")}\nexit` },
    ],
  },
  {
    name: "file-goto-from-called",
    files: [
      { path: "main.tease", source: `${m("A")}\ncall "part.tease"\n${m("B")}\nexit` },
      { path: "part.tease", source: `${m("C")}\ngoto "tail.tease"\n${m("D")}` },
      { path: "tail.tease", source: `${m("E")}\nend` },
    ],
  },
  {
    name: "end-in-function-of-called-file",
    files: [
      { path: "main.tease", source: `${m("A")}\ncall "part.tease"\n${m("B")}\nexit` },
      { path: "part.tease", source: `function leave { ${m("C")}\n end }\nleave()\n${m("D")}\nend` },
    ],
  },
  {
    name: "end-in-function-conditional",
    files: [
      { path: "main.tease", source: `${m("A")}\ncall "part.tease"\n${m("B")}\nexit` },
      {
        path: "part.tease",
        source: `function leave { ${m("C")}\n if hostFlag { end }\n ${m("E")} }\nleave()\n${m("D")}\nend`,
      },
    ],
  },
  {
    name: "handler-end-in-called-file",
    files: [
      { path: "main.tease", source: `${m("A")}\ncall "part.tease"\n${m("B")}\nexit` },
      {
        path: "part.tease",
        source: `${m("C")}\nshowPermanentButton "Go" { ${m("D")}\n end\n ${m("F")} }\nwait 1 s\n${m("E")}\nend`,
      },
    ],
  },
  {
    name: "dynamic-call",
    files: [
      {
        path: "main.tease",
        source: `${m("A")}\nlet target = script("part.tease")\ncall (target)\n${m("B")}\nexit`,
      },
      { path: "part.tease", source: `${m("C")}\nend\nlabel late\n${m("D")}\nend` },
    ],
  },
  {
    name: "file-never-entered",
    files: [
      { path: "main.tease", source: `${m("A")}\nexit` },
      { path: "part.tease", source: `${m("B")}\nend` },
    ],
  },
  {
    name: "recursion",
    files: `function f(n: integer) { ${m("B")}\n if n > 0 { f(n - 1) }\n ${m("C")} }\n${m("A")}\nf(2)\n${m("D")}\nexit`,
  },
  {
    name: "glob-call",
    files: [
      { path: "main.tease", source: `${m("A")}\ncall "parts/*.tease"\n${m("B")}\nexit` },
      { path: "parts/one.tease", source: `${m("C")}\nend` },
      { path: "parts/two.tease", source: `${m("D")}\nend` },
    ],
  },
  // Every other statement kind, every expression with control flow of its own or with operands in an order, the
  // literal forms the type check decides, the start values of the session, and the forms of calls and transfers.
  { name: "speaker-start", files: 'say "A"\nspeaker vera { firstName: "Vera" }\nsay "Z"\nexit\n' },
  {
    name: "speaker-set",
    files: 'say "A"\nspeaker vera { firstName: "Vera" }\nspeaker vera\nsay "Z"\nexit\n',
  },
  {
    name: "wait-operand",
    files: 'say "A"\nfunction delay { say "B"\n return 1 s }\nwait delay()\nsay "Z"\nexit\n',
  },
  {
    name: "image-show-hide",
    files: 'say "A"\nshowImage "photo.jpg"\nsay "B"\nhideImage\nsay "Z"\nexit\n',
  },
  { name: "camera-show-hide", files: 'say "A"\nshowCamera\nsay "B"\nhideCamera\nsay "Z"\nexit\n' },
  { name: "popup", files: 'say "A"\nshowPopup "B"\nsay "Z"\nexit\n' },
  {
    name: "export-text",
    files: 'say "A"\nexportText("B", title: "Report", fileName: "report.txt")\nsay "Z"\nexit\n',
  },
  { name: "audio-stop", files: 'say "A"\nstopAudio\nsay "Z"\nexit\n' },
  {
    name: "storage-save-delete",
    files: 'say "A"\nsave "B" as "key"\nsay "C"\ndelete "key"\nsay "Z"\nexit\n',
  },
  {
    name: "binding-assignment",
    files: 'say "A"\nlet n = 1\nsay "B"\nn += 2\nsay "C"\nn = 3\nsay "Z"\nexit\n',
  },
  { name: "global-start", files: 'say "A"\nglobal n = 0\nsay "Z"\nexit\n' },
  {
    name: "global-body-default",
    files:
      'say "A"\nfunction f { say "B"\n let local = 2\n global n = local, default: 0\n say "C" }\nf()\nsay "Z"\nexit\n',
  },
  {
    name: "timer-statement",
    files: 'say "A"\ntimer(duration: 1 s, async: true) { say "B"\n say "C" }\nsay "Z"\nexit\n',
  },
  { name: "timer-blocking", files: 'say "A"\ntimer 1 s\nsay "Z"\nexit\n' },
  { name: "button-statement", files: 'say "A"\nshowButton "B"\nsay "Z"\nexit\n' },
  {
    name: "media-blocking",
    files:
      'say "A"\nplayAudio "clip.mp3" { at 1 s { say "B" }\n beforeEnd 1 s { say "C" }\n finish { say "D" } }\nsay "Z"\nexit\n',
  },
  {
    name: "permanent-button-text-order",
    files:
      'say "A"\nfunction text { say "B"\n return "Go" }\nshowPermanentButton text() { say "C" }\nsay "Z"\nexit\n',
  },
  {
    name: "call-expression",
    files: 'say "A"\nfunction f { say "B"\n return 1 }\nf()\nsay "Z"\nexit\n',
  },
  {
    name: "assignment-index-order",
    files:
      'say "A"\nfunction idx { say "B"\n return 0 }\nfunction value { say "C"\n return 2 }\nlet xs = [1]\nxs[idx()] += value()\nsay "Z"\nexit\n',
  },
  {
    name: "permanent-button-value",
    files: 'say "A"\nlet button = showPermanentButton "Go" { say "B"\n say "C" }\nsay "Z"\nexit\n',
  },
  {
    name: "timer-value",
    files:
      'say "A"\nlet timerHandle = timer(duration: 1 s, async: true) { say "B"\n say "C" }\nsay "Z"\nexit\n',
  },
  {
    name: "timer-no-handler",
    files: 'say "A"\nlet handle = timer(duration: 1 s, async: true)\nsay "Z"\nexit\n',
  },
  { name: "say-value", files: 'say "A"\nlet line = say "B"\nsay "Z"\nexit\n' },
  {
    name: "button-value",
    files: 'say "A"\nlet elapsed = showButton "B", timeout: 1 s\nsay "Z"\nexit\n',
  },
  { name: "popup-value", files: 'say "A"\nlet elapsed = showPopup "B"\nsay "Z"\nexit\n' },
  { name: "camera-value", files: 'say "A"\nlet view = showCamera stage\nsay "Z"\nexit\n' },
  { name: "ask-text", files: 'say "A"\nlet answer = askText "B"\nsay "Z"\nexit\n' },
  {
    name: "ask-form",
    files:
      'say "A"\nlet value = askForm("B", fields: { active: false, count: 1 })\nsay "Z"\nexit\n',
  },
  { name: "ask-choice", files: 'say "A"\nlet value = askChoice "B", "C"\nsay "Z"\nexit\n' },
  { name: "take-photo", files: 'say "A"\nlet photo = takePhoto()\nsay "Z"\nexit\n' },
  {
    name: "held-results",
    files: `${'timer async 1 s { say "T" }'}\nlet photo = takePhoto() otherwise askText("Which?")\nphoto = takePhoto() otherwise "none"\nsave takePhoto() as "photo"\nlet photos: string[] = []\nphotos.add(takePhoto() otherwise takePhoto() otherwise "none")\nsay "photo \${takePhoto()}", instant\nshowImage takePhoto()\nshowPermanentButton toJson({ a: 1 }) { say "B" }\nlet text = decryptText("x", password: "p", default: fileFromBase64("YWJj", default: "none"))\nplayAudio decryptFile(text, password: "p", default: null)\nsay "Z"\nexit\n`,
  },
  {
    name: "lock-password-field",
    files:
      'say "A"\nlet locked = encryptText("text", password: askPassword "B", publicKey: false, timeLock: false)\nsay "C"\nlet opened = decryptText(locked, password: askPassword "D", default: "fallback")\nsay "Z"\nexit\n',
    refinements: {
      reason:
        "a lock call asks for its password itself, and the graph has a stop there: what is written after it may count as changed by a block",
      differences: [
        "stop main.tease@51: lowering=none graph=wait",
        "stop main.tease@154: lowering=none graph=wait",
        "checker's stop main.tease@51: lowering=none graph=wait",
        "checker's stop main.tease@154: lowering=none graph=wait",
      ],
    },
  },
  {
    name: "file-store-hash",
    files:
      'say "A"\nlet file = fileFromBase64("YWJj", default: "fallback")\nlet hash = hashFile(file)\nsay "B"\nlet base64 = fileToBase64(file)\nsay "Z"\nexit\n',
  },
  {
    name: "tag-query-bound",
    files:
      'say "A"\nfunction bound { say "B"\n return 1 }\nlet images = findImages(where: "rating" > bound())\nsay "Z"\nexit\n',
  },
  {
    name: "media-cues",
    files:
      'say "A"\nplayAudio async "clip.mp3" { at 1 s { say "B" }\n beforeEnd 1 s { say "C" }\n finish { say "D" } }\nsay "Z"\nexit\n',
  },
  {
    name: "video-expression",
    files: 'say "A"\nlet clip = playVideo async "clip.mp4" { say "B" }\nsay "Z"\nexit\n',
  },
  {
    name: "timer-nested-handler",
    files:
      'say "A"\ntimer(duration: 1 s, async: true) { say "B"\n showPermanentButton "Go" { say "C" }\n say "D" }\nsay "Z"\nexit\n',
  },
  {
    name: "dict-order",
    files:
      'function f { say "B"\n return 0 }\nfunction key { say "C"\n return "key" }\nfunction obj { say "D"\n return { value: 1 } }\nsay "A"\nlet xs = dict { [key()]: f(), [key()]: f() }\nsay "Z"\nexit\n',
  },
  {
    name: "index-order",
    files:
      'function f { say "B"\n return 0 }\nfunction key { say "C"\n return "key" }\nfunction obj { say "D"\n return { value: 1 } }\nsay "A"\nlet result = [f(), f()][f()]\nsay "Z"\nexit\n',
  },
  {
    name: "method-order",
    files:
      'function f { say "B"\n return 0 }\nfunction key { say "C"\n return "key" }\nfunction obj { say "D"\n return { value: 1 } }\nsay "A"\nlet result = [1].get(f(), default: f())\nsay "Z"\nexit\n',
  },
  {
    name: "string-interpolation",
    files:
      'function f { say "B"\n return 0 }\nfunction key { say "C"\n return "key" }\nfunction obj { say "D"\n return { value: 1 } }\nsay "A"\nsay "B ${f()} C ${f()}"\nsay "Z"\nexit\n',
  },
  {
    name: "say-presentation",
    files:
      'function text { say "B"\n return "value" }\nfunction delay { say "C"\n return 1 s }\nfunction color { say "D"\n return "#112233" }\nfunction flagValue { say "E"\n return false }\nsay "A"\nsay prose(color: color()) text()\nsay "Z"\nexit\n',
  },
  {
    name: "say-pacing",
    files:
      'function text { say "B"\n return "value" }\nfunction delay { say "C"\n return 1 s }\nfunction color { say "D"\n return "#112233" }\nfunction flagValue { say "E"\n return false }\nsay "A"\nsay text(), delay()\nsay "Z"\nexit\n',
  },
  {
    name: "nested-short-circuit",
    files:
      'say "A"\nfunction flag { say "B"\n return true }\nlet k = load "k1", default: false\nlet value = (k and flag()) or flag()\nsay "Z"\nexit\n',
  },
  {
    name: "global-in-dead-block",
    files: 'say "A"\nif false { global n = 1\n say "B" }\nsay n\nsay "Z"\nexit\n',
  },
  {
    name: "global-in-handler",
    files:
      'say "A"\nshowPermanentButton "Go" { say "B"\n global n = 1\n say "C" }\nsay n\nsay "Z"\nexit\n',
  },
  {
    name: "global-cross-file",
    files: [
      { path: "main.tease", source: 'say "A"\nsay n\nsay "Z"\nexit\n' },
      { path: "lib.tease", source: "global n = 2\n" },
    ],
  },
  {
    name: "speaker-cross-file",
    files: [
      { path: "main.tease", source: 'say "A"\nspeaker vera\nsay as vera "B"\nsay "Z"\nexit\n' },
      { path: "lib.tease", source: 'speaker vera { firstName: "Vera" }\n' },
    ],
  },
  {
    name: "global-body-interaction",
    files:
      'say "A"\nfunction f { say "B"\nglobal n = (askInteger "C"), default: 0\nsay "D" }\nf()\nsay "Z"\nexit\n',
  },
  {
    name: "while-true",
    files:
      'let k = load "k1", default: false\nsay "A"\nwhile true { say "B"\n if k { continue }\n say "C"\n break\n say "D" }\nsay "Z"\nexit\n',
    endless: true,
  },
  {
    name: "while-true-no-break",
    files:
      'let k = load "k1", default: false\nif k { exit }\nsay "A"\nwhile true { say "B" }\nsay "Z"\nexit\n',
    endless: true,
  },
  { name: "repeat-constant-zero", files: 'say "A"\nrepeat (1 - 1) { say "B" }\nsay "Z"\nexit\n' },
  { name: "repeat-constant-one", files: 'say "A"\nrepeat +1 { say "B" }\nsay "Z"\nexit\n' },
  {
    name: "condition-not-false",
    files:
      'say "A"\nlet k = load "k1", default: false\nif not false { say "B" } else { say "C" }\nsay "Z"\nexit\n',
  },
  {
    name: "condition-k-and-false",
    files:
      'say "A"\nlet k = load "k1", default: false\nif k and false { say "B" } else { say "C" }\nsay "Z"\nexit\n',
  },
  {
    name: "condition-k-or-true",
    files:
      'say "A"\nlet k = load "k1", default: false\nif k or true { say "B" } else { say "C" }\nsay "Z"\nexit\n',
  },
  {
    name: "repeat-one-continue",
    files: 'say "A"\nrepeat 1 { say "B"\n continue\n say "C" }\nsay "Z"\nexit\n',
  },
  {
    name: "switch-literal-string",
    files:
      'say "A"\nswitch "b" { case "a" { say "B" } case "b" { say "C" } default { say "D" } }\nsay "Z"\nexit\n',
  },
  {
    name: "switch-literal-boolean",
    files:
      'say "A"\nswitch true { case false { say "B" } case true { say "C" } default { say "D" } }\nsay "Z"\nexit\n',
  },
  {
    name: "switch-literal-null",
    files: 'say "A"\nswitch null { case null { say "B" } default { say "D" } }\nsay "Z"\nexit\n',
  },
  {
    name: "switch-every-boolean",
    files:
      'let k = load "k1", default: false\nsay "A"\nswitch k { case true { say "B" } case false { say "C" } }\nsay "Z"\nexit\n',
    refinements: {
      reason:
        "lowering only: the type check reads a boolean subject's two cases as taking every value",
      differences: ["way main.tease:3 case 1 none: lowering=false graph=true"],
    },
  },
  {
    name: "lazy-and-true",
    files:
      'function f { say "B"\n return true }\nlet k = load "k1", default: false\nlet n: integer? = load "n1", default: null\nsay "A"\nlet result = true and f()\nsay "Z"\nexit\n',
  },
  {
    name: "lazy-or-true",
    files:
      'function f { say "B"\n return true }\nlet k = load "k1", default: false\nlet n: integer? = load "n1", default: null\nsay "A"\nlet result = true or f()\nsay "Z"\nexit\n',
  },
  {
    name: "lazy-or-false",
    files:
      'function f { say "B"\n return true }\nlet k = load "k1", default: false\nlet n: integer? = load "n1", default: null\nsay "A"\nlet result = false or f()\nsay "Z"\nexit\n',
  },
  {
    name: "lazy-otherwise-n",
    files:
      'function f { say "B"\n return 2 }\nlet k = load "k1", default: false\nlet n: integer? = load "n1", default: null\nsay "A"\nlet result = n otherwise f()\nsay "Z"\nexit\n',
  },
  {
    name: "lazy-get-dict",
    files:
      'function f { say "B"\n return 2 }\nlet xs = load "xs", default: [1]\nlet i = load "i", default: 0\nsay "A"\nlet result = dict { "a": 1 }.get("z", default: f())\nsay "Z"\nexit\n',
  },
  {
    name: "lazy-get-grouped",
    files:
      'function f { say "B"\n return 2 }\nlet xs = load "xs", default: [1]\nlet i = load "i", default: 0\nsay "A"\nlet result = ([1].get)(0, default: f())\nsay "Z"\nexit\n',
    refinements: {
      reason:
        "a `get` on a list literal with a literal index: the graph knows whether its default runs, the lowering's facts do not",
      differences: [
        "live B: lowering=true graph=false",
        "reach A->B: lowering=true graph=false",
        "way main.tease:6 default runs: lowering=true graph=false",
      ],
    },
  },
  {
    name: "load-default-host",
    files:
      'function f { say "B"\n return 2 }\nsay "A"\nlet result = load "k2", default: f()\nsay "Z"\nexit\n',
  },
  {
    name: "load-default-pure",
    files:
      'function f { say "B"\n return 2 }\nsay "A"\nlet result = load "k2", default: 0\nsay "Z"\nexit\n',
  },
  {
    name: "lazy-call-toNumber",
    files:
      'function f { say "B"\n return 0 }\nlet input = load "input", default: "invalid"\nsay "A"\nlet result = toNumber(input, default: f())\nsay "Z"\nexit\n',
  },
  {
    name: "get-default-pure",
    files:
      'function f { say "B"\n return 0 }\nfunction key { say "C"\n return "key" }\nfunction obj { say "D"\n return { value: 1 } }\nsay "A"\nlet result = [1].get(0, default: 0)\nsay "Z"\nexit\n',
  },
  {
    name: "repeat-helper",
    files:
      'function count { say "B"\n return 2 }\nsay "A"\nrepeat count() { say "C" }\nsay "Z"\nexit\n',
  },
  {
    name: "for-helper",
    files:
      'function items { say "B"\n return [1, 2] }\nsay "A"\nfor x in items() { say "C" }\nsay "Z"\nexit\n',
  },
  {
    name: "handler-in-loop-timer",
    files:
      'say "A"\nrepeat 2 { say "C"\ntimer(duration: 1 s, async: true) { say "B" }\nsay "D" }\nsay "Z"\nexit\n',
  },
  {
    name: "label-backedge",
    files:
      'say "A"\nlet k = load "k1", default: false\nlabel again\nsay "B"\nif k { goto again }\nsay "Z"\nexit\n',
  },
  {
    name: "goto-out-of-loops",
    files:
      'let k = load "k1", default: false\nsay "A"\nrepeat 2 {\n  say "B"\n  repeat 3 {\n    say "C"\n    if k { goto after }\n  }\n  say "D"\n}\nsay "E"\nlabel after\nsay "F"\nexit\n',
  },
  {
    name: "get-negative-index",
    files:
      'function fallback {\n  say "FALLBACK"\n  return 9\n}\nlet result = [1].get(-1, default: fallback())\nsay "AFTER"\nexit\n',
    refinements: {
      reason:
        "a `get` on a list literal with a negative literal index: the list has no such position, so the graph always runs the default, the lowering's facts do not know",
      differences: ["way main.tease:5 default skipped: lowering=true graph=false"],
    },
  },
  {
    name: "uncalled-self-recursion",
    files: 'function spin {\n  say "DEAD"\n  spin()\n}\nsay "A"\nexit\n',
  },
  {
    name: "unentered-files-goto-each-other",
    files: [
      { path: "main.tease", source: 'say "A"\nexit\n' },
      { path: "a.tease", source: 'say "B"\ngoto "b.tease"\n' },
      { path: "b.tease", source: 'say "C"\ngoto "a.tease"\n' },
    ],
  },
  {
    name: "recursion-through-file-goto",
    files: [
      { path: "main.tease", source: 'global depth = 0\ncall "b.tease"\nexit\n' },
      {
        path: "a.tease",
        source:
          'global function visit(n) {\n  say "ENTER"\n  if n < 2 {\n    depth = n + 1\n    call "a.tease"\n  }\n  say "LEAVE"\n}\ngoto "b.tease"\n',
      },
      { path: "b.tease", source: "visit(depth)\nend\n" },
    ],
  },
  {
    name: "goto-label-from-function-exit",
    files: [
      { path: "main.tease", source: 'say "START"\ncall "part.tease"\nsay "AFTER"\nexit\n' },
      {
        path: "part.tease",
        source: 'function f {\n  goto done\n}\nf()\nlabel done\nsay "TARGET"\nexit\n',
      },
    ],
  },
  {
    name: "goto-label-from-function-end",
    files: [
      { path: "main.tease", source: 'say "START"\ncall "part.tease"\nsay "AFTER"\nexit\n' },
      {
        path: "part.tease",
        source: 'function f {\n  goto done\n}\nf()\nlabel done\nsay "TARGET"\nend\n',
      },
    ],
  },
  {
    name: "unregistered-button-in-dead-code",
    files: [
      {
        path: "main.tease",
        source:
          'if false {\n  showPermanentButton "Never" {\n    end\n  }\n}\nsay "START"\ncall "part.tease"\nsay "AFTER"\nexit\n',
      },
      { path: "part.tease", source: 'say "TARGET"\nexit\n' },
    ],
  },
  {
    name: "unregistered-button-in-uncalled-function",
    files: [
      {
        path: "main.tease",
        source:
          'function unused {\n  showPermanentButton "Never" {\n    end\n  }\n}\nsay "START"\ncall "part.tease"\nsay "AFTER"\nexit\n',
      },
      { path: "part.tease", source: 'say "TARGET"\nexit\n' },
    ],
  },
  {
    name: "button-behind-call-that-cannot-return",
    files: [
      { path: "main.tease", source: 'say "START"\ncall "part.tease"\nsay "AFTER"\nexit\n' },
      {
        path: "part.tease",
        source:
          'function stop {\n  exit\n}\nsay "TARGET"\nstop()\nshowPermanentButton "Never" {\n  end\n}\nend\n',
      },
    ],
  },
  {
    name: "button-after-call-of-exiting-file",
    files: [
      {
        path: "main.tease",
        source:
          'say "START"\ncall "part.tease"\nshowPermanentButton "Never" {\n  end\n}\nsay "AFTER"\nexit\n',
      },
      { path: "part.tease", source: 'say "TARGET"\nexit\n' },
    ],
  },
  {
    name: "registering-function-after-call-of-exiting-file",
    files: [
      {
        path: "main.tease",
        source:
          'function reg {\n  showPermanentButton "Never" {\n    end\n  }\n}\nsay "START"\ncall "part.tease"\nreg()\nsay "AFTER"\nexit\n',
      },
      { path: "part.tease", source: 'say "TARGET"\nexit\n' },
    ],
  },
  {
    name: "registering-function-before-call",
    files: [
      {
        path: "main.tease",
        source:
          'function reg {\n  showPermanentButton "Stop" {\n    end\n  }\n}\nsay "START"\nreg()\ncall "part.tease"\nsay "AFTER"\nexit\n',
      },
      { path: "part.tease", source: 'say "TARGET"\nwait 1 s\nexit\n' },
    ],
  },
  {
    name: "parameters-written-order",
    files:
      'function first { say "B"\n return 1 }\nfunction second { say "C"\n return 2 }\nfunction use(a = first(), b = second()) { say "D"\n return a + b }\nsay "A"\nuse(b: second())\nsay "Z"\nexit\n',
  },
  {
    name: "parameter-pure-default",
    files:
      'say "A"\nfunction use(n = 1) { say "B"\n return n }\nuse()\nsay "C"\nuse(2)\nsay "Z"\nexit\n',
  },
  {
    name: "parameter-dead-omitted-site",
    files:
      'say "A"\nfunction value { say "B"\n return 0 }\nfunction use(n = value()) { say "C" }\nuse(1)\nif false { use()\nsay "D" }\nsay "Z"\nexit\n',
  },
  {
    name: "parameter-dead-supplied-site",
    files:
      'say "A"\nfunction value { say "B"\n return 0 }\nfunction use(n = value()) { say "C" }\nuse()\nif false { use(1)\nsay "D" }\nsay "Z"\nexit\n',
  },
  {
    name: "global-function-cross-file",
    files: [
      { path: "main.tease", source: 'say "A"\nhelper()\nsay "Z"\nexit\n' },
      { path: "lib.tease", source: 'global function helper { say "B" }\n' },
    ],
  },
  {
    name: "called-function-end",
    files: [
      { path: "main.tease", source: 'say "A"\ncall "part.tease"\nsay "Z"\nexit\n' },
      {
        path: "part.tease",
        source:
          'function f { say "B"\nend\n say "C" }\nf()\nsay "D"\nend\nlabel after\nsay "E"\nend\n',
      },
    ],
  },
  {
    name: "called-function-exit",
    files: [
      { path: "main.tease", source: 'say "A"\ncall "part.tease"\nsay "Z"\nexit\n' },
      {
        path: "part.tease",
        source:
          'function f { say "B"\nexit\n say "C" }\nf()\nsay "D"\nend\nlabel after\nsay "E"\nend\n',
      },
    ],
  },
  {
    name: "called-function-goto",
    files: [
      { path: "main.tease", source: 'say "A"\ncall "part.tease"\nsay "Z"\nexit\n' },
      {
        path: "part.tease",
        source:
          'function f { say "B"\ngoto after\n say "C" }\nf()\nsay "D"\nend\nlabel after\nsay "E"\nend\n',
      },
    ],
  },
  {
    name: "handler-return",
    files:
      'say "A"\nshowPermanentButton "Go" { say "B"\nreturn\n say "C" }\nwait 1 s\nlabel after\nsay "D"\nsay "Z"\nexit\n',
  },
  {
    name: "handler-exit",
    files:
      'say "A"\nshowPermanentButton "Go" { say "B"\nexit\n say "C" }\nwait 1 s\nlabel after\nsay "D"\nsay "Z"\nexit\n',
  },
  {
    name: "goto-file-top-before-label",
    files: [
      { path: "main.tease", source: 'say "A"\ngoto "part.tease"\nsay "Z"\nexit\n' },
      { path: "part.tease", source: 'say "B"\nlabel start\nsay "C"\nexit\nsay "D"\n' },
    ],
  },
  {
    name: "call-file-top-before-label",
    files: [
      { path: "main.tease", source: 'say "A"\ncall "part.tease"\nsay "Z"\nexit\n' },
      { path: "part.tease", source: 'say "B"\nlabel start\nsay "C"\nend\nsay "D"\n' },
    ],
  },
  {
    name: "goto-glob",
    files: [
      { path: "main.tease", source: 'say "A"\ngoto "parts/*.tease"\nsay "Z"\nexit\n' },
      { path: "parts/one.tease", source: 'say "B"\nexit\n' },
      { path: "parts/two.tease", source: 'say "C"\nexit\n' },
    ],
  },
  {
    name: "goto-glob-segments",
    files: [
      { path: "main.tease", source: 'say "A"\ngoto "parts/*.tease"\nsay "Z"\nexit\n' },
      { path: "parts/one.tease", source: 'say "B"\nexit\n' },
      { path: "parts/deep/two.tease", source: 'say "C"\nexit\n' },
    ],
  },
  {
    name: "goto-glob-declarations",
    files: [
      { path: "main.tease", source: 'say "A"\ngoto "parts/*.tease"\nsay "Z"\nexit\n' },
      { path: "parts/one.tease", source: 'say "B"\nexit\n' },
      { path: "parts/lib.tease", source: 'global function neverCalled { say "C" }\n' },
    ],
  },
  {
    name: "goto-computed",
    files: [
      {
        path: "main.tease",
        source: 'let target = script("part.tease")\nsay "A"\ngoto (target)\nsay "Z"\nexit\n',
      },
      { path: "part.tease", source: 'say "B"\nexit\n' },
    ],
  },
  {
    name: "call-file",
    files: [
      { path: "main.tease", source: 'say "A"\ncall "part.tease"\nsay "Z"\nexit\n' },
      { path: "part.tease", source: 'say "B"\nend\n' },
    ],
  },
  {
    name: "call-glob-segments",
    files: [
      { path: "main.tease", source: 'say "A"\ncall "parts/*.tease"\nsay "Z"\nexit\n' },
      { path: "parts/one.tease", source: 'say "B"\nend\n' },
      { path: "parts/deep/two.tease", source: 'say "C"\nexit\n' },
    ],
  },
  {
    name: "call-glob-declarations",
    files: [
      { path: "main.tease", source: 'say "A"\ncall "parts/*.tease"\nsay "Z"\nexit\n' },
      { path: "parts/one.tease", source: 'say "B"\nend\n' },
      { path: "parts/lib.tease", source: 'global function neverCalled { say "C" }\n' },
    ],
  },
  {
    name: "call-computed",
    files: [
      {
        path: "main.tease",
        source: 'let target = script("part.tease")\nsay "A"\ncall (target)\nsay "Z"\nexit\n',
      },
      { path: "part.tease", source: 'say "B"\nend\n' },
    ],
  },
  {
    name: "nonreturning-function",
    files:
      'say "A"\nlet k = load "k1", default: false\nif k { exit }\nfunction stop { say "B"\n exit\n say "C" }\nstop()\nsay "Z"\nexit\n',
  },
  {
    name: "for-empty",
    files:
      'let xs = load "xs", default: [1, 2]\nsay "A"\nfor x in [] { say "B"\n say "C" }\nsay "Z"\nexit\n',
  },
  {
    name: "for-once",
    files:
      'let xs = load "xs", default: [1, 2]\nsay "A"\nfor x in [1] { say "B"\n say "C" }\nsay "Z"\nexit\n',
    refinements: {
      reason: "a literal list of one element: the body runs once, so the graph has no second round",
      differences: ["reach C->B: lowering=true graph=false"],
    },
  },
  {
    name: "for-literal-range-and-dict",
    files:
      'say "A"\nfor i in 1..=2 { say "B" }\nsay "C"\nfor j in 3..3 { say "D" }\nfor k in dict {} { say "E" }\nfor v in dict { a: 1 } { say "F" }\nsay "G"\nexit\n',
  },
  {
    name: "otherwise-nonnull-210",
    files:
      'say "A"\nfunction fallbackValue { say "B"\n return 0 deg }\nlet value = (1 deg) otherwise fallbackValue()\nsay "Z"\nexit\n',
    refinements: {
      reason:
        "lowering only: the type check knows by its type that an angle is never null; the graph proves it for literals only",
      differences: [
        "live B: lowering=false graph=true",
        "reach A->B: lowering=false graph=true",
        "way main.tease:4 otherwise right: lowering=false graph=true",
      ],
    },
  },
  {
    name: "type-not-and-grouping",
    files:
      'function inspect(n: integer) {\n    say "BEFORE"\n    if not (((n) is string)) { say "THEN" } else { say "ELSE" }\n    say "AFTER"\n}\ninspect(1)\nexit\n',
    refinements: {
      reason:
        "lowering only: the type check rules the way out by the type of the tested variable (narrowing, 3b), not by a literal",
      differences: [
        "dom THEN->AFTER: lowering=true graph=false",
        "live ELSE: lowering=false graph=true",
        "reach BEFORE->ELSE: lowering=false graph=true",
        "way main.tease:3 if else: lowering=false graph=true",
      ],
    },
  },
  {
    name: "may-run-literal-comparison",
    files:
      'say "A"\nif 1 == 2 { say "B" }\nif "x" != "x" { say "C" } else { say "D" }\nwhile 2 == 3 { say "E" }\nif not (1 == 1) or false { say "F" }\nif -2 * 3 > 1 + 1 { say "H" }\nsay "G"\nexit\n',
  },
  {
    name: "may-run-lazy-operand",
    files:
      'function one { say "B"\n return true }\nfunction two { say "C"\n return true }\nfunction three { say "D"\n return true }\nfunction four { say "E"\n return true }\nsay "A"\nlet a = 1 == 2 and one()\nlet b = 1 == 1 and two()\nlet c = 1 == 1 or three()\nlet d = 1 == 2 or four()\nsay "G"\nexit\n',
  },
  {
    name: "may-run-switch-statement",
    files:
      'let off = false\nfunction later { switch off { case true { say "B" } default { say "C" } } }\nsay "A"\nlater()\nsay "D"\nexit\n',
  },
  {
    name: "may-run-switches",
    files:
      'let off = false\nlet on = true\nglobal shared = false\nfunction later { if off { say "B" } }\nsay "A"\nif (off) { say "C" }\nif on { say "D" } else { say "E" }\nwhile shared { say "F" }\nlater()\nsay "G"\nexit\n',
    refinements: {
      reason:
        "ADR 0021 rule 1.11: a switch, a `let` or `global` that starts `true` or `false` and is written nowhere else, decides what may run, also in a function; the lowering rules the top level's ways out by the value its variable holds",
      differences: [
        "reach A->C: lowering=false graph=true",
        "reach A->E: lowering=false graph=true",
        "reach A->F: lowering=false graph=true",
        "live C: lowering=false graph=true",
        "dom D->B: lowering=true graph=false",
        "reach D->F: lowering=false graph=true",
        "dom D->G: lowering=true graph=false",
        "live E: lowering=false graph=true",
        "live F: lowering=false graph=true",
        "way main.tease:6 if then: lowering=false graph=true",
        "way main.tease:7 if else: lowering=false graph=true",
        "way main.tease:8 loop body: lowering=false graph=true",
      ],
    },
  },
  {
    name: "may-run-no-switch",
    files:
      'let again = false\nlet off = false\nglobal kept = true, default: false\nfunction pick(flag) { if flag { say "B" } }\nsay "A"\nif again { say "C" }\nif not off { say "D" } else { say "E" }\nif off and off { say "F" }\nif kept { say "G" }\nif hostFlag { say "H" }\npick(false)\nsay "Z"\nexit\nagain = true\n',
    refinements: {
      reason:
        "lowering only: the type check rules ways out by the values a variable holds, where rule 1.11 counts no switch",
      differences: [
        "reach A->C: lowering=false graph=true",
        "reach A->E: lowering=false graph=true",
        "reach A->F: lowering=false graph=true",
        "live C: lowering=false graph=true",
        "dom D->B: lowering=true graph=false",
        "reach D->F: lowering=false graph=true",
        "dom D->G: lowering=true graph=false",
        "dom D->H: lowering=true graph=false",
        "dom D->Z: lowering=true graph=false",
        "live E: lowering=false graph=true",
        "live F: lowering=false graph=true",
        "dom G->B: lowering=true graph=false",
        "dom G->H: lowering=true graph=false",
        "dom G->Z: lowering=true graph=false",
        "way main.tease:6 if then: lowering=false graph=true",
        "way main.tease:7 if else: lowering=false graph=true",
        "way main.tease:8 if then: lowering=false graph=true",
        "way main.tease:8 and right: lowering=false graph=true",
        "way main.tease:9 if else: lowering=false graph=true",
      ],
    },
  },
];
