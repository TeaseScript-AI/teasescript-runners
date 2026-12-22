import { wholeDuration } from "../../../../src/duration.js";
import type { TraceCase } from "../../../helpers/value-trace/trace-parity.js";

// The value trace's case file's and families' plays (#3027 step 7) that pass in every mode, each played through the
// debug form's emission against the trace the interpreter gave (`expected/value-trace.json`).

export const DECIDED_CASES: readonly TraceCase[] = [
  {
    name: "kinds at default",
    source:
      'let base = 2\nfunction work(a = base + 0, b = a * 2) {\n    return a + b\n}\nlet r = work()\nlet s = work(3)\nsay "r ${r} ${s}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "restore", "pause", "choose"],
  },
  {
    name: "kinds at timerBlock",
    source:
      'let a = 2\nlet t = timer(duration: 1 s, async: true) {\n    let v = a + 1\n    v += a\n    v = v * 2\n    let o = { n: [1] }\n    let d: integer dict = dict{}\n    o.n.add(a)\n    o.n[0] = a\n    d["k"] = v\n    let picked = randomInteger(1..=a)\n    wait 1 s\n    if v > 3 {\n        v = 10\n    } else if v > 1 {\n        v = 11\n    } else {\n        v = 12\n    }\n    let both = v > 1 and a > 1\n    let either = v < 1 or a > 1\n    let maybe: integer? = null\n    let fallback = maybe otherwise a\n    let i = 0\n    while i < a {\n        i += 1\n    }\n    for item in o.n {\n        v += item\n    }\n    repeat 2 {\n        v -= 1\n    }\n    save v as "kept"\n    let loaded = load "kept", default: a\n    let missing = load "absent", default: a + 1\n    showImage "rooms/${a}.jpg"\n    say "v ${v} ${picked} ${both} ${either} ${fallback} ${loaded} ${missing} ${o.n.first}", instant\n}\nwait 3 s\nexit',
  },
  {
    name: "kinds at loop",
    source:
      'for a in [1, 2] {\n    let v = a + 1\n    v += a\n    v = v * 2\n    let o = { n: [1] }\n    let d: integer dict = dict{}\n    o.n.add(a)\n    o.n[0] = a\n    d["k"] = v\n    let picked = randomInteger(1..=a)\n    wait 1 s\n    if v > 3 {\n        v = 10\n    } else if v > 1 {\n        v = 11\n    } else {\n        v = 12\n    }\n    let both = v > 1 and a > 1\n    let either = v < 1 or a > 1\n    let maybe: integer? = null\n    let fallback = maybe otherwise a\n    let i = 0\n    while i < a {\n        i += 1\n    }\n    for item in o.n {\n        v += item\n    }\n    repeat 2 {\n        v -= 1\n    }\n    save v as "kept"\n    let loaded = load "kept", default: a\n    let missing = load "absent", default: a + 1\n    showImage "rooms/${a}.jpg"\n    say "v ${v} ${picked} ${both} ${either} ${fallback} ${loaded} ${missing} ${o.n.first}", instant\n}\nexit',
  },
  {
    name: "today 1: a message explains its interpolated value through a call, its parameters, and a random draw",
    source:
      'let low = 10\nlet factor = 2\nfunction spanksFor(base, times = factor) {\n    return base * times\n}\nlet drawn = randomInteger(low..=30)\nlet spanks = spanksFor(drawn)\nsay "You get ${spanks} spanks"\nexit',
    modes: ["run", "step", "event", "pause"],
  },
  {
    name: "today 2: recursion and same-named variables keep each call's and each block's own variables apart",
    source:
      'function addUp(n) {\n    if n == 0 {\n        return 0\n    }\n    let rest = addUp(n - 1)\n    return n + rest\n}\nfunction title {\n    let n = "three"\n    return n\n}\nlet total = addUp(3)\nlet name = title()\nfor pass in 1..=2 {\n    let step = pass * 10\n    say "${total} ${name} ${step}"\n}\nexit',
    modes: ["run", "step", "event", "pause"],
  },
  {
    name: "today 3: compound, property, index, and collection changes give the whole variable a new version",
    source:
      'let pet = { name: "Bo", tricks: ["sit"] }\nlet extra = "roll"\npet.tricks.add(extra)\npet.tricks[0] = "beg"\nlet count = 1\ncount += pet.tricks.length\nsay "${pet.tricks.first} ${count}"\nexit',
    modes: ["run", "step", "event"],
  },
  {
    name: "today 4: a receiver kept for the rest of its statement is explained by the value it selects",
    source:
      'function pick(value) {\n    return value\n}\nfunction scores {\n    return [10, 20, 30]\n}\nlet best = scores()[pick(1)]\nlet rows = [[0], [5]]\nlet i = 1\nrows[i].add(pick(7))\nlet s = set[[1]]\nlet first = s.first[pick(0)]\nsay "${best} ${first} ${rows.length}"\nexit',
    modes: ["run", "step", "event"],
  },
  {
    name: "today 5: a receiver kept for the rest of its statement is explained by the value it selects",
    source:
      "let rows = [[[0], [5]]]\nfunction pick(value) {\n    return value\n}\nrows[0].random.add(pick(7))\nsay rows, instant\nexit",
    modes: ["run", "step", "event", "pause"],
  },
  {
    name: "today 6: a receiver kept for the rest of its statement is explained by the value it selects",
    source:
      "let rows: (object | integer[][][])[] = [{ random: [[0]] }, [[[2]], [[3]]]]\nfunction pick(value) {\n    return value\n}\nrows[0].random[({ drop: rows.removeFirst(), index: 0 }).index].add(pick(7))\nexit",
    modes: ["run", "step", "event", "pause"],
  },
  {
    name: "today 7: interpolation selection and shuffle record the draws that chose the text",
    source:
      'let deck = ["ace", "king", "queen", "jack"]\ndeck.shuffle()\nlet tools = ["paddle", "cane"]\nsay "${deck.first} with the ${tools}"\nexit',
    modes: ["run", "step", "event", "pause"],
  },
  {
    name: "today 8: reverse gives the list a new version, which the elements read after it come from",
    source: 'let deck = ["ace", "king"]\ndeck.reverse()\nsay "${deck.first}"\nexit',
    modes: ["run", "step", "event"],
  },
  {
    name: "today 9: a repeating timer's random rounds and a block's shared variable stay traceable",
    source:
      'function count {\n    let beats = 0\n    let t = timer(duration: (1..=3) s, async: true, repeat: true) {\n        beats += 1\n    }\n    wait 10 s\n    t.stop()\n    say "beats ${beats}"\n}\ncount()\nexit',
    modes: ["run", "step", "event", "pause"],
  },
  {
    name: "today 10: permanent button blocks assign the variables they share with their function",
    source:
      'function challenge {\n    let stop = false\n    let rounds = 0\n    showPermanentButton "Stop" {\n        stop = true\n    }\n    while not stop {\n        rounds += 1\n        wait 5 s\n    }\n    say "stopped after ${rounds} rounds, ${stop}"\n}\nchallenge()\nexit',
    modes: ["run", "step", "event"],
  },
  {
    name: "today 11: speaker and handle properties are state that every name for them reads",
    source:
      'global author = "Ada"\nspeaker guide {\n    firstName: author\n}\nlet alias = guide\nlet renamed = "Bea"\nalias.firstName = renamed\nlet family = "Jones"\nguide.lastName = family\nlet t = timer async 10 s\nlet changed = 2 s\nt.remaining = changed\nlet beat = 5 s\nt.repeatDuration = beat\nlet same = t\nsame.pause()\nspeaker guide\nsay "${guide.firstName} ${speaker.firstName} ${speaker.firstName.uppercase()} ${t.remaining} ${t.repeatDuration}"\nexit',
    modes: ["run", "step", "event"],
  },
  {
    name: "today 12: a speaker's nested property, read under every name for the speaker",
    source:
      'speaker guide {\n    firstName: "Vera"\n    toys: ["rope"]\n}\nlet other = guide\nspeaker guide\nsay "${guide.toys.last} ${other.toys.last} ${speaker.toys.last} ${guide.firstName}"\nexit',
    modes: ["run", "step", "event"],
  },
  {
    name: "today 15: a derived displayName comes from the speaker's properties",
    source:
      'speaker guide {\n    title: null\n    shortTitle: "Miss"\n    firstName: "Vera"\n}\nlet chosen = "Dr"\nguide.shortTitle = chosen\nsay guide.displayName\nexit',
    modes: ["run", "step", "event"],
  },
  {
    name: "today 16: a copy from a player profile without fields, and a read of a field it lacks",
    source:
      'let mine = "Sam"\nplayer.firstName = mine\nplayer.copyFrom(playerProfile)\nsay "${player.firstName} ${playerProfile.lastName}"\nexit',
    modes: ["run", "step", "event"],
  },
  {
    name: "today 18: answers, loads, and saves explain values",
    source:
      'let name = askText "Name?"\nlet visits = load "visits", default: 0\nsave visits + 1 as "visits"\nsave name as "lost"\nlet again: integer? = load "visits", default: null\nlet kept = load "lost", default: "none"\nsay "${name} ${again} ${kept}"\nexit',
    modes: ["run", "step", "event"],
  },
  {
    name: "today 19: Stage image changes record where they were set",
    source: 'let room = "rooms/hall"\nshowImage "${room}.jpg"\nhideImage\nexit',
    modes: ["run", "step", "event"],
  },
  {
    name: "today 20: a write names the innermost branch decision on whose taken side it ran",
    source:
      'let a = 3\nlet x = 0\nif a > 2 {\n    x = 1\n    if a > 5 {\n        x = 2\n    } else {\n        x = 3\n    }\n}\nx = 4\nif a == 1 { x = 5 } else if a == 3 { x = 6 } else { x = 7 }\nswitch a {\n    case 1 { x = 8 }\n    case 2, 3 { x = 9 }\n    default { x = 10 }\n}\nlet n = 0\nwhile n < 5 {\n    n += 1\n    if n == 2 { break }\n}\nfunction twice(v) {\n    if v > 1 { return v * 2 }\n    let z = 1\n    return z\n}\nif a > 0 { x = twice(a) }\nx = twice(0)\nsay "${x} ${n}"\nexit',
    modes: ["run", "step", "event", "pause"],
  },
  {
    name: "today 21: and, or, and load defaults decide too, and blocks keep their own decisions",
    source:
      'let flag = true\nlet sure = flag and (askText "Really?") == "y"\nlet other = flag or (askText "Never?") == "y"\nlet off = false\nlet either = off or (askText "Other?") == "n"\nlet beats = 0\nif flag {\n    let t = timer(duration: 1 s, async: true, repeat: true) {\n        beats += 1\n    }\n    wait 3 s\n    t.stop()\n}\nsay "${sure} ${other} ${either} ${beats}"\nexit',
    modes: ["run", "step", "event"],
  },
  {
    name: "today 22: an otherwise value is explained by the sides it read, and a fallback that asks decides",
    source:
      'function hide(value) {\n    return value\n}\nlet nickname: string? = hide(null)\nlet saved: string? = hide("Al")\nlet first = saved otherwise nickname\nlet second = nickname otherwise saved\nlet asked = nickname otherwise askText "Name?"\nsay "${first} ${second} ${asked}"\nexit',
    modes: ["run", "step", "event"],
  },
  {
    name: "today 24: a rejected say inside a branch leaves no decision behind",
    // The host's pace, which the compiler cannot know, is negative (V30 §13).
    source: 'let pace = hostPace\nif pace < 0 s {\n    say "${["a", "b"]}", pace\n}\nexit',
    declared: ["hostPace"],
    globals: { hostPace: wholeDuration(-1000) },
    modes: ["run", "step", "event"],
  },
  {
    name: "today 25: a rejected say leaves no output, draw, or link behind",
    source: 'let pace = hostPace\nsay "${["a", "b"]}", pace\nexit',
    declared: ["hostPace"],
    globals: { hostPace: wholeDuration(-1000) },
    modes: ["run", "step", "event"],
  },
  {
    name: "today 26: a message's text is state of its message: aliases share it, an append builds on it, a replacement does not",
    source:
      'let line = say "Waiting", instant\nlet alias = line\nlet first = "!"\nalias.text += first\nlet second = "?"\nline.text += second\nlet fresh = "Ready"\nalias.text = fresh\nsay line.text, instant\nexit',
    modes: ["run", "step", "event"],
  },
  {
    name: "an answer and a choice explain values",
    source:
      'let name = askText "Name?"\nlet pick = askChoice red: "Red", blue: "Blue"\nsay "${name} ${pick}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "attach", "restore"],
  },
  {
    name: "a timer's rounds in catch-up draw and assign",
    source:
      'let beats = 0\nlet t = timer(duration: (1..=3) s, async: true, repeat: true) {\n    beats += randomInteger(1..=2)\n}\nwait 12 s\nt.stop()\nsay "beats ${beats}", instant\nexit',
  },
  {
    name: "a speaker's properties under two names",
    source:
      'speaker guide {\n    firstName: "Ada"\n}\nlet same = guide\nsame.firstName = "Bea"\nspeaker guide\nsay "I am ${guide.firstName}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
  {
    name: "a player profile copy, a field and debugMode",
    source:
      'player.copyFrom(playerProfile)\nlet p = playerProfile.firstName\nlet enabled = debugMode\nsay "${player.firstName} ${p} ${enabled}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
  {
    name: "a waiting function inside a message's text",
    source:
      'function answer {\n    wait 1 s\n    return 7\n}\nlet n = 2\nlet m = say "${n} ${answer()}", instant\nsay m.text, instant\nexit',
    modes: ["run", "step", "event", "stepRun", "attach", "restore"],
  },
  {
    name: "a parameter default that draws",
    source:
      "function pick(n = randomInteger(1..=8)) {\n    return n\n}\nlet result = pick()\nsay result, instant\nexit",
    modes: ["run", "step", "event", "stepRun", "restore", "pause", "choose"],
  },
  {
    name: "a dict's keys as a loop source",
    source:
      'let values = dict{"a": "first", "b": "second"}\nfor key in values {\n    say key, instant\n}\nexit',
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
  {
    name: "a join in place, in a slot, a top-level variable, a global, a property and an index",
    source:
      'global g = [1]\nlet top = [1]\nlet o = { l: [1] }\nlet n = [[1]]\nfunction f {\n    let local = [1]\n    local += [2]\n    return local\n}\ntop += [2]\ng += [2]\no.l += [2]\nn[0] += [2]\nlet r = f()\nsay "${top} ${g} ${o.l} ${n[0]} ${r}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
  {
    name: "a file stored from Base64",
    source:
      'let text = "aGk="\nlet file = fileFromBase64(text, default: null)\nsay "${file}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "attach", "restore"],
  },
  {
    name: "a text locked",
    source:
      'let secret = "A note"\nlet locked = encryptText(secret, password: "p", publicKey: false, timeLock: false)\nsay "${locked}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "attach", "restore"],
  },
  {
    name: "a handle a say shows reads its timed state",
    source:
      "let clock = timer(duration: 5 s, async: true)\nlet alias = clock\nclock.pause()\nsay alias, instant\nexit",
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
  {
    name: "a speaker's derived properties read their sources",
    source:
      'speaker guide {\n    gender: "female"\n    shortTitle: "Miss"\n    firstName: "Lee"\n    hisHer: "their"\n}\nlet changed = "male"\nguide.gender = changed\nlet short = "Dr"\nguide.shortTitle = short\nlet family = "Gray"\nguide.lastName = family\nsay "${guide.heShe}/${guide.title}/${guide.hisHer}/${guide.displayName}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
  {
    name: "a global's declaration and store explain the output",
    source: "global g = 1\ng = 2\nsay g, instant\nexit",
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
  {
    name: "a function's fall-through store to a global",
    source: "global g = 1\nfunction f {\n    g = 2\n}\nf()\nsay g, instant\nexit",
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
  {
    name: "an explicit expiry by `remaining = 0 s` draws the next round",
    source:
      "let t = timer(duration: (1..=3) s, async: true, repeat: true)\nt.remaining = 0 s\nsay 7, instant\nwait 5 s\nexit",
    modes: ["run", "step", "event", "stepRun", "restore", "pause", "choose"],
  },
  {
    name: "a pause of a timer whose due round waits behind a block",
    source:
      "let t = timer async 1 s\ntimer async 5 ms {\n  t.stop()\n  t = timer(duration: (5..=6) ms, async: true, repeat: true)\n}\nwait 10 ms\nt.pause()\nwait 10 ms\nexit",
  },
  {
    name: "selections, natural",
    source:
      'let xs = [[1], [2]]\nxs.random[0] = 9\nsay "${xs[0][0]} ${xs[1][0]}", instant\nlet words = ["a", "b"]\nsay words.random, instant\nsay "${words}", instant\nlet obj = { random: 9 }\nsay obj.random, instant\nexit',
    modes: ["run", "step", "event", "stepRun", "restore", "pause", "choose"],
  },
  {
    name: "an output from prepared text keeps its cause",
    source: "function pace {\n    return 1 s\n}\nlet x = 7\nsay x, pace()\nexit",
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
  {
    name: "a pending slot reference across a wait, traced from attach or from restore",
    source:
      "function pick {\n    wait 1 s\n    return 2\n}\nfunction f {\n    let xs = [1]\n    xs[0] += pick()\n    say xs[0], instant\n}\nf()\nexit",
    modes: ["run", "step", "event", "stepRun", "attach", "restore"],
  },
  {
    name: "a captured and a slot local of one opening share it",
    source:
      "repeat 1 {\n    let held = 7\n    let local = 8\n    timer async 1 s { say held, instant }\n    say local, instant\n    wait 2 s\n}\nexit",
    modes: ["run", "step", "event", "stepRun", "attach", "restore"],
  },
  {
    name: "a data property settles no earlier shuffle",
    source:
      'let xs = [1, 2, 3]\nxs.shuffle()\nlet ys = [4]\nys.shuffle()\nlet obj = { random: 9 }\nsay obj.random, instant\nsay "${xs[0]} ${xs[1]} ${xs[2]}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "restore", "pause", "choose"],
  },
  {
    name: "a mixed opening held by a capture, released, forked or restored into a new trace",
    source:
      "repeat 2 {\n  let held = 7\n  let local = 8\n  timer async 3 s { say held, instant }\n  say local, instant\n  wait 1 s\n  held += 1\n  local += 1\n}\nwait 5 s\nexit",
    modes: ["run", "step", "event", "stepRun", "attach", "restore"],
  },
  {
    name: "two direct draws in one message, natural",
    source:
      'let xs = ["ash", "oak"]\nlet ys = ["jade", "ruby"]\nsay "${xs.random} ${ys.random}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "restore", "pause", "choose"],
  },
  {
    name: "a scope opening handed no record after a restore",
    source:
      'function open(n: integer) {\n  let slot = n + 4\n  timer async 4 s { say n, instant }\n  wait 1 s\n  n += 2\n  slot += 3\n  say "${n} ${slot}", instant\n  if n > 0 {\n    let captured = n\n    let other = slot\n    timer async 3 s { say captured, instant }\n    captured += 1\n    other += 2\n    wait 1 s\n  }\n}\nlet seed = 5\nopen(seed)\nexit',
    modes: ["run", "step", "event", "stepRun", "attach", "restore"],
  },
  {
    name: "`rt.take` reads the delivered interaction",
    source: 'let count = askNumber("How many?")\nsay count, instant\nexit',
    modes: ["run", "step", "event", "stepRun", "attach", "restore"],
  },
  {
    name: "`rt.take` reads the delivered capture",
    source: 'let photo = takePhoto()\nsay photo otherwise "none", instant\nexit',
  },
  {
    name: "a prepared form's question takes its cause",
    source:
      'let quick = askForm "Quick", fields: { on: { value: false, description: "Turn it on" } }, outro: "After", timeout: 2 s, onTimeout: "submit"\nexit',
    modes: ["run", "step", "event", "stepRun", "attach", "restore"],
  },
  {
    name: "a shared short-circuit exit into a placeholder",
    source:
      'let left = false\nlet middle = true\nlet right = true\nsay "test ${(left and middle) and right}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
  {
    name: "a shared short-circuit exit into an otherwise placeholder",
    source:
      'let found: integer? = 3\nlet absent: integer? = null\nsay "value ${(found otherwise absent) otherwise 9}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
  {
    name: "a shared short-circuit exit into a placeholder of a method argument",
    source:
      'let a = true\nlet b = false\nlet c = false\nlet words = ["zero"]\nwords.add("${(a or b) or c}")\nsay "${words.length}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
  {
    name: "a shared short-circuit exit into a placeholder of a speaker declaration",
    source:
      'global a = false\nglobal b = true\nglobal c = true\nspeaker guide { firstName: "Guide ${(a and b) and c}" }\nsay "after", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
  {
    name: "a conversion's lifted default's final store",
    source:
      'function make(n: integer): integer { return n + 1 }\nlet seed = 5\nlet input = "bad"\nlet converted = toInteger(input, default: make(seed))\nsay "converted ${converted}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
  {
    name: "a parse's lifted default's final store",
    source:
      'function make(n: integer): integer { return n + 1 }\nlet seed = 5\nlet input = "{"\nlet p = fromJson(input, files: false, default: {a: 11, b: make(seed)})\nsay "repaired ${p.b}", instant\nexit',
    modes: ["run", "step", "event", "stepRun", "restore"],
  },
];
