import type { Script, Variant } from "./rewording.js";

/*
 * long-comment -- invariant: how these scripts were chosen, and what stands in no script
 * The scripts the reworded compiles run (`rewording.ts`). A decision by a message's words shows only in a script that
 * publishes the message or reaches the reader, so each was chosen for the sentences, codes and refusals it publishes
 * and the readers it reaches of those the lint lists (`tools/oxlint/type-core/check-message-words.mjs`). They are kept
 * below 200 (#8077), so they leave out sentences that would each take a script of their own: there the lint stands
 * alone, as for the listed readers no script reaches: `ownCheck`, `#untypedBecause`, a value past the facts' depth and
 * a stop's reasons (`LIMIT_REASONS`). A new reader gets a script here. No script says what its compile should give, only
 * that rewording must not change it.
 */

interface Row {
  /** `main.tease`, where the script is that file alone. */
  readonly source?: string;
  readonly files?: Script["files"];
  readonly globals?: readonly string[];
  readonly listed?: true;
  /**
   * What each variant changes today (`differences`), and the step of #8077 that ends it. A closed list: it may only
   * shrink, as the test fails for a difference that is gone too.
   */
  readonly held?: { readonly step: string } & Partial<Record<Variant, readonly string[]>>;
}

const ROWS: readonly Row[] = [
  // a refusal answered per call, and one by a chosen check (#7231, #2768), with the route's listings
  {
    source: 'function pair(a, b) {\n  return a + b\n}\nsay pair(1, 2)\nsay pair("x", "y")\nexit\n',
    listed: true,
  },
  {
    source:
      'function announce(old, fresh) {\n  wait 1 ms\n  old = fresh\n  say old, instant\n}\nannounce(0, score)\nannounce("New", badge)\nexit',
    globals: ["score", "badge"],
    listed: true,
  },
  // decided by a message's words, a check's label or an object's identity today
  {
    source:
      'let matrix: integer[][]? = left\nmatrix = null\nlet r = (matrix otherwise [[replacement]])[0][0]\nsay "${r}"\nexit\n',
    globals: ["gate", "replacement", "left"],
    held: { step: "3a", labels: ["another plan"] },
  },
  {
    source:
      "let o = {v: 0}\nfunction fill(w: object) {\n  o = w\n}\nfill(raw)\nsay o.v, instant\nexit\n",
    globals: ["score", "badge", "h", "raw", "out"],
    held: { step: "4", "copied checks": ["lost: main.tease 48-49 TSV041 warning", "another plan"] },
  },
  {
    source:
      'function r(v) {\n  let found = hostValue\n  if v is string {\n    return v + "!"\n  }\n  return v * 2\n}\nsay "${r(2)}"\nfunction take(n: integer) {\n  say "${n}"\n}\ntake(r("a"))\nexit\n',
    globals: ["hostValue"],
    held: {
      step: "5c",
      labels: [
        "refused: no => a check or a diagnostic at a function's parameter or result without a written type at main.tease 91-96",
        "lost: main.tease 161-167 TSV041 error",
        "lost: main.tease 91-96 TSV078 warning creator can act",
      ],
    },
  },
  {
    source: 'let out = hostValue.get(0, default: [1])\nout = [1]\nsay "AFTER"\nexit\n',
    globals: ["hostValue"],
    held: {
      step: "6",
      "one-sided": [
        "lost: main.tease 24-25 TSV043 warning checker lacks a rule",
        "new: main.tease 24-25 TSV043 warning creator can act",
      ],
      marks: [
        "lost: main.tease 24-25 TSV043 warning checker lacks a rule",
        "new: main.tease 24-25 TSV043 warning creator can act",
      ],
      letters: [
        "lost: main.tease 24-25 TSV043 warning checker lacks a rule",
        "new: main.tease 24-25 TSV043 warning creator can act",
      ],
    },
  },
  {
    source: "function f: object {\n  return hostValue\n}\nsay f()\nexit\n",
    globals: ["hostValue"],
    held: {
      step: "5c",
      labels: [
        "refused: a part check of an argument, a default or a returned value at main.tease 30-39 => no",
        "new: main.tease 30-39 TSV041 warning",
        "a plan",
      ],
    },
  },
  // the lexer, the parser, the name pass and the checks after the plan
  { source: "let timer = 5\nsay timer\nexit\n" },
  { source: "function wait() {\n  return 1\n}\nexit\n" },
  { source: 'speaker vera {\n  color: "nocolor"\n}\nsay as vera "Hi"\nexit\n' },
  {
    source:
      'let c = "nocolor"\nspeaker vera {\n  color: "red"\n}\nvera.color = c\nsay as vera "Hi"\nexit\n',
  },
  { source: 'say "abc\nexit\n' },
  { source: "let a = `b`\nexit\n" },
  { source: "let a = 5 $ 4\nexit\n" },
  { source: "let a = 5 /* open\nexit\n" },
  { source: 'say "a \\q b"\nexit\n' },
  { source: 'say "a ${b"\nexit\n' },
  { source: 'if true {\n  say "a"\nexit\n' },
  { source: "let = 5\nexit\n" },
  { source: "let a = \nexit\n" },
  { source: "for (let i = 0; i < 3; i++) {\n  say i\n}\nexit\n" },
  { source: "let a = 1\na++\nexit\n" },
  { source: 'say f"Hi {name}"\nexit\n' },
  { source: "let a = 1 === 2\nexit\n" },
  { source: "let a = [1, 2\nexit\n" },
  { source: "wait 5\nexit\n" },
  { source: 'switch 1 {\n  say "a"\n}\nexit\n' },
  { source: "let a = 1 && 2\nexit\n" },
  { source: "missing = 1\nexit\n" },
  { source: "let a = 1\nlet a = 2\nsay a\nexit\n" },
  { source: "function f(a, a) {\n  return a\n}\nsay f(1, 2)\nexit\n" },
  { source: "break\nexit\n" },
  { source: "return 1\nexit\n" },
  { source: "function f(a) {\n  return a\n}\nsay f()\nsay f(1, 2)\nsay f(b: 1)\nexit\n" },
  { source: "goto nowhere\nexit\n" },
  { source: "function f(a = 1, b) {\n  return b\n}\nsay f(1, 2)\nexit\n" },
  { source: 'exit\nsay "a"\n' },
  { source: "goto later\nlet a = 1\nlabel later\nsay a\nexit\n" },
  { source: 'speaker vera {\n  color: "red"\n}\nsay vera.displayName\nsay vera.mood\nexit\n' },
  { source: "call later\nlabel later\nexit\n" },
  // the type check
  { source: 'let p = askImage("Q", mime: ["image/png", "text/x"])\nexit\n' },
  {
    source:
      "let typed: list = [1]\nlet mid = null\nmid = {f: typed}\nlet root = mid\nroot.q = root\nlet a = root.q\na.f = [hostValue]\nlet seen = a.f\nexit\n",
    globals: ["hostValue"],
  },
  {
    source: 'function f(a, b) {\n  say "in"\n  say a + b\n}\nf("x", "x")\nf(hostValue, 2)\nexit\n',
    globals: ["hostValue"],
  },
  {
    source: "let seed: boolean[] = [true]\nhostValue[0].p = seed otherwise [null]\n\nexit\n",
    globals: ["hostValue"],
  },
  {
    source:
      'let typed:number=1.5\nlet num:integer=1\nlet text:string="x"\nlet root={f:typed,g:num}\nlet foreign={f:hostValue,g:text}\nlet a=root\nlet b=foreign\nlet c=root\nc=[a,b][0]\nb=a\nb={f:hostValue,g:num}\na.f=hostValue\nlet out={p:c}\nexit\n',
    globals: ["hostValue"],
  },
  {
    source:
      "let firstPick = [other,1.5]\nlet options = [incoming,firstPick[0],0]\nrepeat options[0] { say 1, instant }\nexit\n",
    globals: ["other", "incoming"],
  },
  { source: "let xs = dict{a: 1}\nxs.sort()\nsay xs[0] + 1\nexit\n" },
  {
    source:
      'function keep(p) {\n  save p < 1 as "k"\n}\nlet old = load "k", default: 0\nkeep(2)\nexit\n',
  },
  { source: "let on = true\nwhile on { wait 1 s }\nexit\n" },
  { source: 'let n = 1\nsay "x".repeat(n), instant\nn = 2.5\n' },
  {
    source:
      'function read(h: messageHandle): integer {\n  let xs = [h.toSeconds()]\n  return xs.get(0, default: "wrong")\n}\nexit\n',
  },
  {
    source:
      'let keyA = "alpha"\nlet keyB = "beta"\nlet raw = 1\nraw = load(keyA, default: null)\nif askBoolean("Second ingress?") { raw = load(keyB, default: null) }\nif askBoolean("Opaque source?") { raw = player.firstName }\nrepeat raw {}\nlet arbitrary: integer = raw.unlisted\nrepeat arbitrary {}\nexit\n',
  },
  { source: 'switch null {\n  case 1 {\n    say "in"\n  }\n}\nsay "after"\nexit\n' },
  {
    files: [
      {
        path: "main.tease",
        source: 'global function same(v) { return v }\nsay same(1), instant\ngoto "b.tease"\n',
      },
      {
        path: "b.tease",
        source: 'global function same(v) { return v }\nsay same("a"), instant\nexit\n',
      },
    ],
  },
  { source: "function f(v: integer = 1.5) {\n  let w = v\n}\nf()\nexit\n" },
  {
    source: "function half(n) {\n  say n / 2\n}\nhalf(4)\nhalf(hostValue)\n",
    globals: ["hostValue"],
  },
  { source: 'if sin(3) { say "y" }\nexit\n' },
  { source: "let b = importText(prefill: null)\nexit\n" },
  { source: "timer async hidden (5) s { end }\nlet x = 1\nexit\n" },
  {
    source:
      'function put(v) {\nlet xs = []\nfor n in [1, 2] {\nxs.add({label: v})\n}\n}\nfunction relay(w) { put(w) }\nrelay(1)\nrelay("a")\nexit\n',
  },
  {
    files: [
      { path: "main.tease", source: 'goto script("b.tease")\n' },
      {
        path: "b.tease",
        source:
          'global function show(v) {\n  let n: integer = v\n  say "${n}", instant\n}\nshow(1)\nexit\n',
      },
      { path: "c.tease", source: 'show("text")\nexit\n' },
    ],
  },
  { source: 'let xs: (integer | string)[] = [1, "a"]\nxs.sort()\nexit\n' },
  { source: 'let n = 1\nn = 2.5\nlet r = askInteger("q", prefill: n)\nexit\n' },
  {
    source: 'global x: number = fromJson(t, default: 0)\nsay "${x}", instant\nexit\n',
    globals: ["t"],
  },
  {
    source: 'function put(x) {\n  save set{x, 7} as "k"\n}\nput(h)\nsay "REACHED", instant\nexit\n',
    globals: ["h"],
  },
  { source: "wait 1e301 w\nexit\n" },
  { source: "timer hidden (1.5..2.5) s\nexit\n" },
  { source: 'takePhoto(tags: ["a: 1", "a: 2"])\nexit\n' },
  { source: 'let r = fromBase64("dA==")\nexit\n' },
  { source: "for i in 3..-((1)) {\n    say i, instant\n}\nexit\n" },
  { source: "let c = [4] otherwise null\nsay toString(c)\nexit\n" },
  { source: 'let o = {a: 1, a: "b"}\nsay "${o.a}", instant\nexit\n' },
  { source: "playVideo(repeat: 0 s, volume: 2, file: null)\nexit\n" },
  {
    source: "let r: integer | string | null = hostValue\nwhile r {\n  exit\n}\nexit\n",
    globals: ["hostValue"],
  },
  {
    source: "function g(u) {\n  let xs: integer[] = [u]\n  say xs[0] otherwise 0\n}\ng(1)\nexit\n",
  },
  {
    source: 'let open: list = hostValue\nlet xs = [[1].union([2]), ["elm"], open]\nsay xs\nexit\n',
    globals: ["hostValue"],
  },
  {
    source:
      'global list = [1]\nfunction finish(n) {\n  list.add(n)\n  say "${list}", instant\n  exit\n}\nfinish("a")\nexit\n',
  },
  { source: "for k, v in [1] {}\nexit\n" },
  { source: 'takePhoto(tags: ["a", null])\nexit\n' },
  { source: 'let value = [1, 2].take("a")\nexit\n' },
  { source: 'say dict{a: 4, b: 5}["c"] + 1\nexit\n' },
  { source: 'let r = askChoice [5 s], "B"\nsay "got"\nexit\n' },
  { source: 'let joined = set[1]\njoined += ["elm"]\nsay joined\nexit\n' },
  { source: 'let k = timer async hidden 1 s { }\nsave [k] as "k"\nexit\n' },
  { source: 'let u: integer | string = load("k", default: 1)\nsay "${(u * 2)}", instant\nexit\n' },
  {
    source:
      'playAudio async "sound.mp3" { finish {\n let n = 1\n repeat n {}\n n = 1.5\n} }\nexit\n',
  },
  {
    source: 'let d = dict {a: 5}\nlet r: string = askText "Q", prefill: d["a"]\nsay "${r}"\nexit\n',
  },
  {
    source:
      "let xs: integer?[] = [1, null]\nif xs[0] != null {\n  xs.sort()\n  say xs.random\n}\nexit\n",
  },
  {
    source:
      "wait 1 ms\nlet rate = 1\nlet j = [incoming,rate][0]\nfor i in 0..j { say 1, instant }\nrate = 0.5\nexit\n",
    globals: ["incoming"],
  },
  {
    source:
      'let n = 1\nif askBoolean "Clear?" { n = null }\nfunction use { repeat n {} }\nif n != null { use() }\nexit\n',
  },
  { source: "let r: string = toDateTime(getDate(), getTime(), getTime())\nexit\n" },
  {
    source:
      "let typed:list=[1]\nlet root={f:typed,g:typed}\nlet other={f:2,g:typed}\nlet mid=root\nlet holder=[root]\nlet a=[root][0]\na.q=a\nexit\n",
  },
  {
    source:
      'let p = -1\nif p >= 0 {\n    if chance(p) { say "luck", instant }\n    playAudio("a.mp3", async: true, volume: p)\n}\nsay "done", instant\nexit\n',
  },
  { source: "say [].first\nexit\n" },
  { source: "wait 5..(2 + 2) s\nexit\n" },
  { source: "let e = []\nsay e.first\nexit\n" },
  { source: 'goto script("nofile.tease")\n' },
  { source: "let r = toInteger(true)\nexit\n" },
  { source: "let p = askImage(dict{ a: 1 })\nexit\n" },
  { source: 'let d = 0.5 calendar months\nsay "AFTER"\nexit\n' },
  { source: "function f: integer {\n  return\n}\nsay f()\nexit\n" },
  { source: "let n: string = hostValue\nlet r = sqrt(n)\nexit\n", globals: ["hostValue"] },
  { source: 'speaker boss {\n  color: 2\n}\nsay as boss "a"\nexit\n' },
  { source: 'let a = askText("Name?", prefill: "${" "}")\nexit\n' },
  {
    source:
      'let box = null\ntimer async hidden 20 ms {\n    if box != null {\n        box.n = null\n    }\n}\ntimer async hidden 1 ms {\n    box = {n: 1}\n}\nwait 50 ms\nif box != null {\n    say "${box.n + 1}", instant\n}\nexit\n',
  },
  { source: "let xs = dict{a: 1}\nxs.reverse()\nsay xs.first + 1\nexit\n" },
  { source: 'let s = -1 s\nplayVideo(file: "v.mp4", startAt: s)\nexit\n' },
  {
    source: "function f(n) {\n  say n\n  n = 5\n  say n\n}\nf(hostValue)\nexit\n",
    globals: ["hostValue"],
  },
  {
    source: 'let n: date? = hostValue\nlet r = toInteger(n)\nsay "${r}"\nexit\n',
    globals: ["hostValue"],
  },
  { source: "let t = timer 5 s { }\nlet l = [t]\nsay toJson(l), instant\nexit\n" },
  { source: 'let hs = [showCamera]\nfor h in hs {\n  h.stop()\n}\nsay "done"\nexit\n' },
  {
    source: 'let state = load("state")\nsay state.count\nstate.count = 3\nsay state.count\nexit\n',
  },
  {
    source: "let xs: integer[] = [1]\nif hostValue is integer { xs += hostValue }\nsay xs\nexit\n",
    globals: ["hostValue"],
  },
  {
    source:
      "let on = true\nfunction f: integer {\n    if on { return 5 }\n}\nsay f, instant\nexit\n",
  },
  {
    source: 'let n = 2.5\nlet a = askInteger "How many?", prefill: round(n)\nsay "${a}", instant\n',
  },
  {
    source:
      "if hostValue.last is date {\nlet x = hostValue.last.year\nx = hostOther\nsay x\n}\nexit\n",
    globals: ["hostValue", "hostOther"],
  },
  {
    source:
      "let n = 2.0\nlet other = 2.0\nif n is integer {\nlet count = -n\nrepeat count {}\n}\nexit\n",
  },
  {
    source:
      'let n = 1\nlabel again\nrepeat n {}\nn = 1.5\nif askBoolean "Again?" { goto again }\nexit\n',
  },
  {
    source:
      'global speaker vera {\n  displayName: "V"\n}\nvera.alias = hostValue\nsay as vera "hi"\nexit\n',
    globals: ["hostValue"],
  },
  {
    source:
      'function shout(name = null) {\n  say "${name.length}", instant\n}\nshout("Ada")\nexit\nshout()\n',
  },
  { source: 'let r: string = toDateTime(getDate(), "t")\nexit\n' },
  {
    source:
      'let p = "seed"\nlet q = replacement\nif q is string {\np = q\n}\nwhile p is not string {\np = "seed"\n}\nif p is integer {\nlet n = {copy: p}\nsay n.copy\n}\nsay "after"\nexit\n',
    globals: ["replacement"],
  },
  {
    source:
      'let x: integer | string = load("k", default: 1)\nlet q: integer? = 4\nswitch x {\n  case is integer | string { say "i", instant }\n  default { q = null }\n}\nsay q + 1, instant\nexit\n',
  },
  { source: "foo()\nexit\n" },
  { source: "([[1]])[0].add(2)\nexit\n" },
  { source: 'let x="hi"\nx.missing=2\nexit\n' },
  { source: 'let d = 1e308 rad\nsay "AFTER"\nexit\n' },
  { source: 'showButton "Go", timeout: 0 s\nexit\n' },
  { source: "let a = h\nsay [a, 7][1], instant\nexit\n", globals: ["h"] },
  { source: 'let p = askImage("Q", types: ".png")\nexit\n' },
  { source: 'let joined = [1] + ["elm"]\nsay joined\nexit\n' },
  { source: 'let r = toDateTime(toDate("x"), getTime())\nexit\n' },
  { source: 'let p = "a"\np = h\nsay p.repeat(-2), instant\nexit\n', globals: ["h"] },
  { source: 'function f: integer[] {\n  return ["a"]\n}\nlet r = f()\nexit\n' },
  { source: "timer(async: true, duration: (0..3) s, repeat: true)\nexit\n" },
  {
    source: "let xs = hostValue\nxs.clear()\nfor v in xs {\n  say v\n}\nexit\n",
    globals: ["hostValue"],
  },
  { source: "let z = 0\ntimer(async: true, duration: z s, repeat: true)\nexit\n" },
  { source: 'let a = toAbsoluteDateTime("2026-10-04T12:30:00Z")\nsay a.year\nexit\n' },
  { source: 'let a = askForm "Q", fields: {k: 1}, submit: {text: 5}\nsay "got"\nexit\n' },
  { source: "global a = [1, 2]\nglobal g = a.random\nglobal h = { x: a.random }\nexit\n" },
  { source: "function f(v): integer {\n  if v {\n    return 1\n  }\n}\nsay f(false)\nexit\n" },
  { source: 'let s = [1]\nswitch s {\n  case 1..3 {\n    say "in"\n  }\n}\nsay "after"\nexit\n' },
  {
    source: "let xs = hostValue\nif xs is not set {\n  exit\n}\nxs.reverse()\nsay xs[0]\nexit\n",
    globals: ["hostValue"],
  },
  {
    source: "let hi = [2]\nif hostValue is boolean {\n  hi = []\n}\nwait (-1..hi[0]) s\nexit\n",
    globals: ["hostValue"],
  },
  {
    source:
      'let d: {open: integer} | null = null\nlet x = d otherwise hostValue\nsay "REACHED"\nexit\n',
    globals: ["hostValue"],
  },
  {
    source:
      'let x: object[] = []\nx = x + [fromJson(t, default: {n: 1})]\nsay "${x[0].extra}", instant\nexit\n',
    globals: ["t"],
  },
  {
    source:
      'function putIn(a, b) {\n  let x = a\n  x = b\n  say x\n    a = 3\n}\nputIn(1, "a")\nputIn("b", 2)\nexit\n',
  },
  {
    source:
      'let a = askChoice "Play", "Quit"\nif a == "Quit" { exit }\nwhile true {\n  if false { break }\n  wait 1 s\n}\n',
  },
  {
    source:
      'switch hostValue {\n  case 1 {\n    exit\n  }\n  case "a" {\n    exit\n  }\n  default {\n    exit\n  }\n}\nsay "unreached"\n',
    globals: ["hostValue"],
  },
  {
    source:
      'global speaker vera {\n  displayName: "V"\n}\nlet x = 5\nvera.defaultSaySkippable = x\nsay as vera "hi"\nsay "done"\nexit\n',
  },
  {
    source:
      'let h = []\nif hostValue == 7 { h.add(5) }\nlet v = h.get(0, default: hostValue)\nlet ys = [v, "t"]\nsay ys.length\nexit\n',
    globals: ["hostValue"],
  },
  {
    source:
      'let limit: integer = 3\nlet saved = load("k", default: {m: 1})\nlet box = {n: limit, m: 1}\nbox = saved\nsay box.m\nexit\n',
  },
  {
    files: [
      { path: "main.tease", source: 'global level = 1\ngoto tagged "first"\n' },
      { path: "a.tease", source: '---\ntags: [first]\n---\nsay "${level + 1}", instant\nexit\n' },
      { path: "b.tease", source: '---\ntags: [second]\n---\nlevel = "high"\nexit\n' },
    ],
  },
  {
    source:
      'let typed:integer[]=[1]\nlet num:integer=1\nlet text:string="x"\nlet root={f:typed,g:num}\nlet foreign={f:hostValue,g:text}\nlet a=root\nlet b=foreign\nlet c=root\nlet xs=[b]\nxs.add(a)\nc=xs[0]\na.q=b\nc=b\na.q=b\nlet out={p:c}\nexit\n',
    globals: ["hostValue"],
  },
  { source: "wait -1 s\nexit\n" },
  { source: 'say "${[[]]}"\nexit\n' },
  { source: "[1].add(1, 2)\nexit\n" },
  { source: 'let x = "s"\nx.add(1)\nexit\n' },
  { source: 'save [h, 7].take(1) as "k"\nexit\n', globals: ["h"] },
  { source: "let value = escapeMarkup(5)\nexit\n" },
  { source: 'global g = { open: "${1}" }\nexit\n' },
  { source: 'let t = "a" + hostValue\nsay t\nexit\n', globals: ["hostValue"] },
  { source: "let xs = [{n: 3}]\nxs += [null]\nexit\n" },
  { source: 'let n = [1]\nlet d = n s\nsay "AFTER"\nexit\n' },
  { source: "let xs = [9]\nxs = []\nsay xs.last + 1\nexit\n" },
  { source: 'let r = askChoice [/a/], "B"\nsay "got"\nexit\n' },
  { source: "let person = player\nrepeat person.n {}\nexit\n" },
  { source: 'let line = say "A", instant\ndelete line\nexit\n' },
  { source: 'let a = askForm "Q", fields: 5\nsay "got"\nexit\n' },
  { source: "let u: number | object = hostValue\nsay u\nexit\n", globals: ["hostValue"] },
  { source: 'let xs = []\nxs.add(findImages(where: "a"))\nexit\n' },
  { source: 'let u: number | list = hostValue\nsay "${u}"\nexit\n', globals: ["hostValue"] },
  { source: 'speaker boss {\n  title: [1]\n}\nsay as boss "a"\nexit\n' },
  {
    source: 'let n: string = hostValue\nlet d = n deg\nsay "AFTER"\nexit\n',
    globals: ["hostValue"],
  },
  { source: 'let r: integer | string = 0\nr += askChoice "None", 5\nexit\n' },
  {
    source: "let y = [[1, hostValue], [2.5]][0][0]\nsay y, instant\nexit\n",
    globals: ["hostValue"],
  },
  {
    source: 'for y in [h, 7] {\n  save y as "k"\n}\nsay "REACHED", instant\nexit\n',
    globals: ["h"],
  },
  { source: 'global speaker vera {\n  displayName: "V"\n}\nsay "now: ${vera}"\nexit\n' },
  {
    source: 'let out = load("k", default: [1, hostValue])\nout = [1]\nsay "AFTER"\nexit\n',
    globals: ["hostValue"],
  },
  {
    source: 'let r: integer | string = hostValue\nlet q = ["a", r]\nsay "${q[0]}"\nexit\n',
    globals: ["hostValue"],
  },
  { source: 'let i: integer = 1\nlet xs = [i] + [2.5]\nsay "${xs.length}", instant\nexit\n' },
  {
    source: "let xs = hostValue\nxs = [1]\nif xs is list {\nxs.clear()\nsay xs + 1\n}\nexit\n",
    globals: ["hostValue"],
  },
  {
    source: 'let h = hostValue\nplayAudio(repeat: h times, file: "a.mp3")\nsay "done"\nexit\n',
    globals: ["hostValue"],
  },
  {
    source: 'let a: number = 2\nlet x = load("k", default: {n: a})\nsay "${x.n}", instant\nexit\n',
  },
  {
    source:
      'function pair(x) {\n  return [x, 7]\n}\nsave pair(h) as "k"\nsay "REACHED", instant\nexit\n',
    globals: ["h"],
  },
  {
    source:
      'function put(x, y) {\n    x = y\n    say x, instant\n}\nput([1], ["q"])\nput(["p"], [2])\nexit',
  },
  {
    source:
      'let music = playAudio async "a.mp3" {\n  at 1 s {\n    music = null\n  }\n}\nsay "done"\nexit\n',
  },
  {
    source:
      "let n: number = 1\nlet xs: integer[] = []\nxs.add([incoming,n][1])\nsay xs[0], instant\nexit\n",
    globals: ["incoming"],
  },
  {
    source:
      'function put(x) {\n  let ys = [x, 7]\n  save ys as "k"\n}\nput(h)\nsay "REACHED", instant\nexit\n',
    globals: ["h"],
  },
  {
    source:
      'let music: media? = playAudio async "a.mp3" {\n  at 1 s {\n    say "x"\n  }\n}\nsay "done"\nexit\n',
  },
  {
    source:
      'let rows = []\nrows.add({ name: load("who", default: "Ann") })\nsay rows[0].name, instant\nexit\n',
  },
  {
    source:
      'let music = playAudio async "a.mp3" {\n  at 1 s {\n    say "x"\n  }\n}\nsay "done"\nmusic = null\nexit\n',
  },
  {
    source:
      'global speaker vera {\n  displayName: "V"\n}\nlet x = 5\nvera.score = x\nsay as vera "hi"\nsay "done"\nexit\n',
  },
  {
    source:
      'function put(v) {\nlet xs = []\nxs.add({a: v})\nxs.add({a: hostValue})\nxs.add({a: 1})\n}\nput(1)\nput("s")\nexit\n',
    globals: ["hostValue"],
  },
  {
    source:
      'let ys: number[] = []\nif ys is integer[] {\n  let r: integer | boolean = ys.get(9, default: true)\n  say "${r}"\n}\nexit\n',
  },
  {
    source:
      'function show(xs) {\n  say "${xs.first}"\n}\nshow([1])\nlet r = askForm "Q", fields: {first: "a", n: 1}\nlet s: string = r.first\nsay s\nexit\n',
  },
  {
    source:
      'function identity(x) { return x }\nlet w: object? = {n: 1}\nif hostFlag { w = null }\nlet a = {p: w}\nlet b = {p: {n: "text"}}\nlet c = b\nc = identity(a)\nexit\n',
    globals: ["hostFlag"],
  },
];

export const SCRIPTS: readonly (Script & Pick<Row, "held">)[] = ROWS.map(
  ({ source, files, ...row }) => ({
    globals: [],
    ...row,
    files: files ?? [{ path: "main.tease", source: source! }],
  }),
);
