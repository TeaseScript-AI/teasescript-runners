import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";

/**
 * A script and what the moment table answers for the value each named `let` takes: its kinds, with `outside`,
 * `unsettled`, `unasked` or `unmet` beside them, or `not known`, or `nothing`. V30's answer `or not known` stands where
 * the walk may come to know more.
 */
export interface MomentRow {
  readonly claim: string;
  readonly script: string;
  readonly got: Readonly<Record<string, string>>;
  /** What a variable or parameter of the script may ever hold, or a part of it, by its path: `found.element.price`. */
  readonly ever?: Readonly<Record<string, string>>;
  /** Other files, by their names. */
  readonly files?: Readonly<Record<string, string>>;
  /** Why no run can be set against the table: the script has no plan. */
  readonly noPlan?: string;
}

/** The host variables the rows read. */
export const ROW_HOST_VALUES: Readonly<Record<string, SerializableRuntimeValue>> = {
  gift: "from outside",
  gifts: {
    kind: "list",
    items: ["a", "b"].map((value) => ({ kind: "object", properties: [{ name: "v", value }] })),
  },
};

/** A value that a timer's block hands one variable further on each round, more rounds than the walk goes. */
const HANDED = Array.from({ length: 80 }, (_, at) => 80 - at);

/** Where the script stops, and what a block does there (V30 §13). */
const STOPS: readonly MomentRow[] = [
  ...["wait 20 ms", "timer 20 ms", `let m = say "x"`, "timer async hidden 0 ms { }"].map(
    (stop) => ({
      claim: `a block may run at '${stop}'`,
      script: `let n: integer? = 1
timer async hidden 1 ms { n = null }
if n != null {
  ${stop}
  let got = n
}
exit`,
      got: { got: "integer|null" },
    }),
  ),
  // (whether a script waits for a stored value is the list of stops' to say: either answer is right, and the run decides)
  ...['save 1 as "k"', 'delete "k"'].map((write) => ({
    claim: `what is read after '${write}' is what a run brings there, with a block still to come`,
    script: `let n: integer? = 1
timer async hidden 1 ms { n = null }
if n != null {
  ${write}
  let got = n
}
wait 5 ms
let later = n
exit`,
    got: { got: "integer or integer|null", later: "integer|null" },
  })),
  {
    claim: "a test holds until the next stop, and no test shows it afterwards",
    script: `let n: integer? = null
n = 1
timer async hidden 1 ms { n = null }
if n != null {
  let before = n
  wait 20 ms
  let after = n
}
exit`,
    got: { before: "integer", after: "integer|null" },
  },
  {
    claim: "a question asked in a condition ends the test before it",
    script: `let n: integer? = 1
timer async hidden 1 ms { n = null }
if n != null and askBoolean("sure?") { let got = n }
exit`,
    got: { got: "integer|null" },
  },
  {
    claim: "a permanent button's block may run at each later stop",
    script: `let n: integer? = 1
showPermanentButton "Clear" {
  n = null
  let pressed = n
}
let before = n
wait 20 ms
let after = n
exit`,
    got: { pressed: "null", before: "integer", after: "integer|null" },
  },
  {
    claim: "`exit` is no stop: what stands after it reaches no block",
    script: `let goal: integer? = 1
let early = goal
timer async hidden 1 ms { let got = goal }
wait 20 ms
goal = null
exit`,
    got: { got: "integer|unasked" },
  },
  {
    claim: "a block begins with what holds where it can run, not where it is set",
    script: `let level = null
timer async hidden 1 ms { let got = level }
level = 2
wait 20 ms
exit`,
    got: { got: "integer|unasked" },
  },
  {
    claim: "a media block knows the name it is stored under as its own handle",
    script: `let m = playAudio async "beat.mp3" {
  at 1 s { let got = m }
}
wait 4 s
exit`,
    got: { got: "media" },
  },
  {
    claim: "a block that changes one property leaves the others as the script has them",
    script: `let game = { name: null, score: 0, log: { last: null, line: 1 } }
timer(duration: 1 ms, async: true, repeat: true, display: "hidden") {
  game.score += 0.5
  game.log.line = null
}
wait 5 ms
game.name = "Ada"
game.log.last = "b"
wait 5 ms
let got = game.name
let last = game.log.last
let score = game.score
let line = game.log.line
exit`,
    got: { got: "string", last: "string", score: "number", line: "integer|null" },
  },
  {
    claim: "a block that adds to a list in an object leaves the object's other properties",
    script: `let game = { name: null, lines: ["a"] }
timer async hidden 1 ms { game.lines.add(null) }
wait 5 ms
game.name = "Ada"
timer async hidden 1 ms { game.lines.add("b") }
wait 5 ms
let got = game.name
let line = game.lines[0]
exit`,
    noPlan: "the checker does not cover an add to such a list yet",
    got: { got: "string", line: "string|null" },
  },
  {
    claim: "a timer's block that is due at once finds its own handle stored",
    script: `let t: timer? = null
t = timer async hidden 0 s { let got = t }
exit`,
    got: { got: "timer|null" },
  },
  {
    claim: "past the rounds the walk goes, what a call in a block passed is not known",
    script: `function show(x) { timer async hidden 1 ms { let got = x } }
let a0: integer? = null
${HANDED.map((at) => `let a${at}: integer? = 1`).join("\n")}
timer(duration: 1 ms, async: true, repeat: true, display: "hidden") {
${HANDED.map((at) => `  a${at} = a${at - 1}`).join("\n")}
  show(a80)
}
wait 160 ms
exit`,
    got: { got: "not known" },
  },
  {
    claim: "a block due inside a statement begins after the statement's store",
    script: `let n: integer? = 0
let t = timer async hidden 9 s { n = null }
n = [t.pause()].length
let got = n
exit`,
    got: { got: "integer|null" },
  },
  {
    claim: "a block that a block sets may run at a later stop",
    script: `let n: integer? = 1
function later { timer async hidden 1 ms { n = null } }
timer async hidden 1 ms { later() }
if n != null {
  wait 40 ms
  let got = n
}
exit`,
    got: { got: "integer|null" },
  },
  {
    claim:
      "a block of an earlier call keeps that call's parameter and variable while the next one waits (V30 §14)",
    script: `function offer(x, last) {
  let y: integer? = 1
  timer async hidden 1 ms {
    let given = x
    let own = y
  }
  if last {
    wait 5 ms
    exit
  }
  x = null
  y = null
}
offer(1, false)
offer(2, true)
exit`,
    got: { given: "integer|null", own: "integer|null" },
  },
  {
    claim:
      "a block of an earlier round keeps that round's variable, also of one left early (V30 §14)",
    script: `let k = 0
while k < 2 {
  let x: integer? = 1
  timer async hidden 1 ms { let got = x }
  k += 1
  if k == 1 {
    x = null
    continue
  }
  wait 5 ms
  exit
}
exit`,
    got: { got: "integer|null" },
  },
  {
    claim: "a lasting block keeps the variables of the entry into the file that set it (V30 §29)",
    script: `global turn = 0
goto "a.tease"`,
    files: {
      "a.tease": `let x: integer? = 1
timer(duration: 1 ms, async: true, persist: true, display: "hidden") { let got = x }
turn += 1
if turn == 2 {
  wait 5 ms
  exit
}
x = null
goto "a.tease"`,
    },
    got: { got: "integer|null" },
  },
  {
    claim: "a block set in a call from a block reads what that call passed",
    script: `function later(x) { timer async hidden 1 ms { let got = x } }
timer async hidden 3 ms { later(null) }
wait 9 ms
exit`,
    got: { got: "null" },
  },
];

/** A file whose first entry leaves a call of `show` by `leaving`, with a block still to come, and whose second waits for it. */
const leftBy = (leaving: string, rest = ""): string => `global turn = 0
function show(v) {
  timer(duration: 1 ms, async: true, persist: true, display: "hidden") { let see = v }
  if turn == 1 {
    v = null
    ${leaving}
  }
  wait 2 ms
}
turn += 1
show(1)
${rest}end`;

/** Each call of a function and each entry into a file has its own variables, also of two that live at once (V30 §14, §29). */
const LIVE: readonly MomentRow[] = [
  {
    claim: "an outer call's store says nothing of what an inner one's block holds",
    script: `let turn = 0
function show(v) {
  timer async hidden 1 ms { let see = v }
  turn += 1
  if turn == 2 {
    v = null
    return
  }
  show(2)
  v = 3
  wait 2 ms
}
show(1)
exit`,
    got: { see: "integer|null" },
  },
  {
    claim: "an inner call's argument says nothing of what an outer one's block holds",
    script: `let turn = 0
function show(v) {
  timer async hidden 1 ms { let see = v }
  turn += 1
  if turn == 2 {
    wait 2 ms
    exit
  }
  v = null
  show(2)
}
show(1)
exit`,
    got: { see: "integer|null" },
  },
  {
    claim: "nor does a later call's of what the block of one that an `end` left holds",
    script: `call "a.tease"
call "a.tease"
exit`,
    files: { "a.tease": leftBy("end") },
    got: { see: "integer|null" },
  },
  {
    claim: "nor of what the block of one that a `goto` to a label left holds",
    script: `call "a.tease"
call "a.tease"
exit`,
    files: { "a.tease": leftBy("goto out", "label out\n") },
    got: { see: "integer|null" },
  },
  {
    claim:
      "a file's own variable is after a call as before it, also in a default, though the file was entered again meanwhile",
    script: `global turn = 0
let v = 1
function show(w = v) { let see = w }
turn += 1
if turn == 2 {
  v = null
  end
}
call "a.tease"
show()
exit`,
    files: { "a.tease": 'call "main.tease"\nend' },
    got: { see: "integer" },
  },
  {
    claim: "and a store in it says nothing of what a block of the other entry holds",
    script: `global turn = 0
let v = 1
timer(duration: 1 ms, async: true, persist: true, display: "hidden") { let see = v }
turn += 1
if turn == 2 {
  v = null
  end
}
call "a.tease"
v = 3
wait 2 ms
exit`,
    files: { "a.tease": 'call "main.tease"\nend' },
    got: { see: "integer|null" },
  },
  {
    claim: "nor does the other entry undo what a function of the file stored in it before the call",
    script: `global turn = 0
let v = 1
turn += 1
if turn == 2 { end }
function lose {
  v = null
  call "a.tease"
}
lose()
let see = v
exit`,
    files: { "a.tease": 'call "main.tease"\nend' },
    got: { see: "null" },
  },
  {
    claim: "a parameter that only a block names is known where the function that calls never stops",
    script: `function later(v) { timer async hidden 1 ms { let see = v } }
function scene { later("a") }
scene()
wait 2 ms
exit`,
    got: { see: "string|unasked" },
  },
];

/** `count` names, `x0` and on. */
const names = (count: number): readonly string[] =>
  Array.from({ length: count }, (_, at) => `x${at}`);
const lines = (count: number, line: (at: number) => string): string =>
  Array.from({ length: count }, (_, at) => line(at)).join("\n");
/** Numbers and a last `null`, which `handOn` hands one variable on. */
const inLine = (count: number): string =>
  lines(count, (at) => `let x${at}: integer? = ${at === count - 1 ? "null" : at}`);
const handOn = (count: number): string => lines(count - 1, (at) => `  x${at} = x${at + 1}`);
/** So many that a round for each is more than the walk goes along with. */
const MANY = 96;

/**
 * The shapes in which it gives up (README): how many variables, the functions, what hands the `null` on to `x0`, and how
 * long that takes.
 */
const GIVING_UP: readonly (readonly [string, number, string, string, number])[] = [
  ["a chain of copies in a loop", MANY, "", `repeat 99 {\n${handOn(MANY)}\n}`, 0],
  ...[MANY, 145].map((count): readonly [string, number, string, string, number] => [
    `a ring of ${count} functions`,
    count,
    `let fuel = 0
${lines(
  count,
  (at) => `function r${at} {
  fuel += 1
  ${at < count - 1 ? `x${at} = x${at + 1}` : ""}
  if fuel % ${count + 1} != 0 { r${(at + 1) % count}() }
}`,
)}`,
    lines(count + 2, () => "r0()"),
    0,
  ]),
  [
    "a run of calls in no order",
    97,
    lines(96, (at) => `function r${at} { x${at} = x${at + 1} }`),
    `${lines(198, (at) => `r${(at * 7919 + 13 * (at >> 2)) % 96}()`)}
${lines(96, (at) => `r${95 - at}()`)}`,
    0,
  ],
  [
    "a block that hands on round after round",
    MANY,
    `function hand {\n${handOn(MANY)}\n}`,
    `let t = timer(duration: 1 ms, async: true, repeat: true, display: "hidden") { hand() }
wait 110 ms
t.stop()`,
    110,
  ],
];

/** Where the walk gives up: the answer is "not known", never what it had found by then. */
const LIMITS: readonly MomentRow[] = [
  {
    claim:
      "a variable that a loop still changes after the last round the walk goes along with is not known",
    script: `${inLine(MANY)}
repeat 99 {
${handOn(MANY)}
}
let got = x0
exit`,
    got: { got: "not known" },
  },
  {
    claim: "so is one that blocks still change",
    script: `${inLine(MANY)}
function tick {
${handOn(MANY)}
  timer async hidden 1 ms { tick() }
}
timer async hidden 1 ms { tick() }
wait 200 ms
let got = x0
exit`,
    got: { got: "not known" },
  },
  {
    claim: "and a number that every property widens, one a round",
    script: `let held = { ${names(MANY)
      .map((name, at) => `${name}: ${at === MANY - 1 ? "2.5" : at}`)
      .join(", ")} }
let early = held
repeat 99 {
${names(MANY - 1)
  .map((name, at) => `  held.${name} = held.x${at + 1}`)
  .join("\n")}
}
let got = early.x0
exit`,
    got: { got: "not known" },
  },
  // (what rests on such a variable may not leave out what a run brings: of an earlier call, and of an outer one, V30 §14)
  ...GIVING_UP.map(([shape, count, functions, step, takes]) => ({
    claim: `nor is what an earlier call holds of it known, after ${shape}`,
    script: `${inLine(count)}
${functions}
function hold(v) {
  timer async hidden ${takes + 3} ms { let see = v }
  wait 2 ms
  ${step}
  v = x0
}
hold(1)
hold(1)
exit`,
    got: { see: "not known or integer|null" },
    ever: { v: "integer|null" },
  })),
  {
    claim: "nor what an outer call holds of it, after an inner one",
    script: `${inLine(MANY)}
let k = 0
function hold(v) {
  k += 1
  if k > 1 { return }
  timer async hidden 1 ms { let see = v }
  repeat 99 {
${handOn(MANY)}
  }
  v = x0
  hold(1)
  let after = v
  wait 2 ms
}
hold(1)
exit`,
    got: { see: "not known", after: "not known" },
    ever: { v: "integer|null" },
  },
  {
    claim:
      "but a number below a part that grows is known, whatever another part once took that is not",
    script: `global speaker vera { lines: { mild: ["Well done."] } }
let room = { next: 1, kept: [] }
let card = { hand: { back: vera.lines.mild.first } }
function put(to, held) {
  to.next = held
  let got = to.next[0].next
  card.next = to
}
repeat 3 {
  put(room, [room])
  card.hand.back = card
  room.next = { back: card }
}
exit`,
    got: { got: "integer|object" },
    noPlan: "the checker covers no check at a parameter without a written type yet",
  },
];

/** The methods that change a list in place and that a script may call on what a function gave. */
const CHANGED_COPIES = [
  "remove(1)",
  "removeAt(0)",
  "removeFirst()",
  "removeLast()",
  "sort()",
  "shuffle()",
  "reverse()",
];

/** Defaults whose last node hands on what stood before it: in parentheses, a call read as its argument, a condition. */
const DEFAULTS = ['("x")', 'same("x")', "not on", "on and false", "on or false"];

/** What a call, a file and a transfer change for the code after them. */
const RETURNS: readonly MomentRow[] = [
  {
    claim: "a parameter may hold what each of its calls passes",
    script: `function show(p) { let got = p }
show(1)
show("a")
exit`,
    got: { got: "integer|string" },
    ever: { p: "integer|string" },
  },
  {
    claim: "a test the body makes itself holds in it, whatever stood around its call",
    script: `let n: integer? = 1
function show {
  if n != null { let got = n }
}
show()
exit`,
    got: { got: "integer" },
  },
  {
    claim: "what a file's own code stored it knows after a call, too",
    script: `let n: integer? = 1
function maybe {
  if gift == 4 { n = 2 }
}
n = 1
maybe()
let got = n
exit`,
    got: { got: "integer" },
  },
  {
    claim:
      "what a call would pass counts for what the parameter may hold, also after a call that ends the session",
    script: `function show(x) { let got = x }
function stop { exit }
show(1)
stop()
show(null)
exit`,
    got: { got: "integer" },
    ever: { x: "integer|null" },
  },
  {
    claim: "a place with a written type may hold what is written, whatever it holds now",
    script: `let n: integer? = 1
let got = n
exit`,
    got: { got: "integer" },
    ever: { n: "integer|null", got: "integer" },
  },
  {
    claim: "a call takes over what its callee's callee changed",
    script: `let xs = [1, null]
function flip { xs.reverse() }
function outer { flip() }
let before = xs[0]
outer()
let after = xs[0]
exit`,
    got: { before: "integer", after: "integer|null" },
  },
  {
    claim: "a block's `reverse` moves the elements for the code after a stop",
    script: `let xs = [1, null]
timer async hidden 1 ms { xs.reverse() }
wait 20 ms
let got = xs[0]
exit`,
    got: { got: "integer|null" },
  },
  {
    claim: "an `end` in a function goes back to the file's caller",
    script: `global n: integer? = 1
n = 1
call "b.tease"
let got = n
exit`,
    files: {
      "b.tease": `function stop {
  n = null
  end
}
let c = 1
if c == 1 { stop() }
n = 1
end`,
    },
    got: { got: "integer|null" },
  },
  {
    claim: "a file that goes on in another file returns from there",
    script: `global n: integer? = 1
n = 1
call "b.tease"
let got = n
exit`,
    files: {
      "b.tease": `let c = 1
if c == 1 {
  n = null
  goto "c.tease"
}
n = 1
end`,
      "c.tease": `let d = 1
end`,
    },
    got: { got: "integer|null" },
  },
  {
    claim: "a block may end the file that runs when it does",
    script: `global n: integer? = 1
n = 1
call "b.tease"
let got = n
exit`,
    files: {
      "b.tease": `timer async hidden 1 ms {
  n = null
  end
}
wait 20 ms
n = 1
end`,
    },
    got: { got: "integer|null" },
  },
  {
    claim: "a block may end the file that waits, which leaves what that file had stored by then",
    script: `global n: integer? = 1
n = 1
call "b.tease"
let got = n
exit`,
    files: {
      "b.tease": `timer async hidden 1 ms { end }
n = null
wait 20 ms
n = 1
end`,
    },
    got: { got: "integer|null" },
  },
  {
    claim:
      "a file that was left goes on in place of the running one, whose caller it returns to (V30 §29)",
    script: `global n: integer? = 1
call "a.tease"
call "b.tease"
let got = n
exit`,
    files: {
      "a.tease": `let c = 1
timer(duration: 5 ms, async: true, persist: true, display: "hidden") { goto again }
goto over
label again
end
label over
end`,
      "b.tease": `n = null
wait 20 ms
n = 1
end`,
    },
    got: { got: "integer|null" },
  },
  {
    claim: "a function that gives back its argument has taken it all the same (ADR 0021 rule 1.5)",
    script: `function same(x) { return x }
let given = same(2.5)
let got = given
exit`,
    got: { got: "number" },
    ever: { x: "number" },
  },
  {
    claim: "an argument is what its variable holds at the call",
    script: `function same(a) {
  let got = a
  return a
}
let k = null
k = 1
let result = same(k)
exit`,
    got: { got: "integer", result: "integer" },
  },
  {
    claim: "a call that never comes back still gives its parameter its argument",
    script: `function quit(a) {
  let got = a
  exit
}
quit("x")
exit`,
    got: { got: "string" },
  },
  {
    claim: "a recursive function's variables are not the caller's",
    script: `function down(n) {
  let held = n
  if n > 0 { down(n - 1) }
  let got = held
}
down(3)
exit`,
    got: { got: "integer" },
  },
  {
    claim: "a body does not inherit the tests around its call (V30 §13)",
    script: `let n: integer? = 1
function show { let got = n }
if n != null { show() }
exit`,
    got: { got: "integer|unasked" },
  },
  {
    claim:
      "a function that only gives back what it is given holds what each call gives, those too that are read as their argument (r4-452)",
    script: `let l = [3, 1, 2]
${CHANGED_COPIES.map(
  (method, at) => `function f${at}(p) { return p }
let text${at} = f${at}("a")
let r${at} = f${at}(l).${method}`,
).join("\n")}
function ofDict(p) { return p }
let textOfDict = ofDict("a")
let fromDict = ofDict(dict { a: 1 }).remove("a")
function counted(p) { return p }
let text = counted("a")
let count = counted(l).count(3)
function whole(p) {
  let q = p
  return q
}
whole("a")
let last = whole(l).remove(1)
exit`,
    got: {
      text0: "string",
      r0: "null",
      r1: "integer",
      r2: "integer",
      r3: "integer",
      r4: "null",
      r5: "null",
      r6: "string|null",
      fromDict: "integer|null",
      count: "integer",
      q: "string|list",
      last: "null",
    },
  },
  {
    claim: "a block that a function sets reads what each call gave, though none of them comes back",
    script: `function note(value) { }
function over(p) {
  timer async hidden 1 ms { note(p) }
  wait 3 ms
  exit
}
timer async hidden 5 ms { over(null) }
note(1)
if randomInteger(1..2) == 3 { over(null) }
note(null)
over(1)
exit`,
    // (what `note` is given there: a `let` in the block would hide it)
    got: {},
    ever: { p: "integer|null" },
  },
  {
    claim: "a parameter that a call leaves out holds its default, whatever form that has (V30 §13)",
    script: `let on = true
function same(p) { return p }
${DEFAULTS.map(
  (form, at) => `function g${at}(a = ${form}) { return a }
let got${at} = g${at}()`,
).join("\n")}
function relabel(a = ("x")) { return same(a) }
let left = relabel()
let given = relabel(5)
let first = same([1]).removeFirst()
exit`,
    got: {
      got0: "string",
      got1: "string",
      got2: "boolean",
      got3: "boolean",
      got4: "boolean",
      left: "integer|string",
      given: "integer|string",
      first: "integer",
    },
  },
  {
    claim: "a default that every call replaces brings its parameter nothing",
    script: `function show(n = null) {
  let got = n
}
show(1)
show(2)
exit`,
    got: { got: "integer" },
  },
];

/** The collections whose failed test takes no kind away: each as written, a value, and the type tested. */
const COLLECTIONS = [
  { written: "(integer | string)[]", value: `["a"]`, tested: "integer[]", kind: "list" },
  { written: "(integer | string) set", value: `set["a"]`, tested: "integer set", kind: "set" },
  { written: "(integer | string)[][]", value: `[["a"]]`, tested: "integer[][]", kind: "list" },
  {
    written: "integer[] | string[]",
    value: `["a"]`,
    tested: "integer[]",
    kind: "list",
    closed: true,
  },
  {
    written: "(integer | string) dict",
    value: `dict{ a: "a" }`,
    tested: "integer dict",
    kind: "dict",
    read: true,
  },
];

/** Each way to ask it, with the arm that runs where the test fails. */
const FAILING: readonly ((type: string, arm: string) => string)[] = [
  (type, arm) => `if xs is ${type} { k = 2 } else { ${arm} }`,
  (type, arm) => `if xs is not ${type} { ${arm} }`,
  (type, arm) => `if not (xs is ${type}) { ${arm} }`,
  (type, arm) => `switch xs {\n  case is ${type} { k = 2 }\n  default { ${arm} }\n}`,
  (type, arm) => `switch xs {\n  case is not ${type} { ${arm} }\n  default { k = 2 }\n}`,
  (type, arm) => `if xs is ${type} {\n} else if gift != 4 { ${arm} }`,
  (type, arm) => `if xs is not ${type} and gift != 4 { ${arm} }`,
];

/** What a test shows of what it tests, and what it does not. */
const TESTS: readonly MomentRow[] = [
  ...COLLECTIONS.flatMap(({ written, value, tested, closed }) =>
    FAILING.map((form) => ({
      claim: `a failed test takes away only the kinds its type holds whole: ${form(tested, "…").replaceAll("\n", " ")}`,
      script: `let xs: ${written} = ${value}
let k: integer? = 1
${form(tested, "k = null")}
let got = k
exit`,
      ...(closed === true ? { noPlan: "the checker does not take the written type yet" } : {}),
      got: { got: "integer|null" },
    })),
  ),
  ...COLLECTIONS.map(({ written, value, tested, kind, read }) => ({
    claim: `what fails to be ${tested} may still be a collection`,
    script: `let xs: ${written} = ${value}
if xs is ${tested} { exit }
let got = xs
exit`,
    ...(read === true ? {} : { noPlan: "the checker does not read a written union yet" }),
    got: { got: kind },
  })),
  ...[
    ["(integer | string)[]", `[1, "a"]`, "integer[] | string[]", "list"],
    ["string[]", `["a"]`, "integer[] | string set", "list"],
    ["string[][]", `[["a"]]`, "(integer[] | string set)[]", "list"],
    ["string dict", `dict{ a: "a" }`, "integer dict | list", "dict"],
  ].map(([written, value, tested, kind]) => ({
    claim: `what fails to be of one of several collection types may still be a collection: ${tested!}`,
    script: `let xs: ${written!} = ${value!}
if xs is not (${tested!}) { let got = xs }
exit`,
    noPlan: "the checker does not take the written type yet",
    got: { got: kind! },
  })),
  {
    claim: "each outcome of a test holds on its own way, and only there",
    script: `let u: integer | string = "a"
if u is integer { let first = u } else { let second = u }
if not (u is integer) { let third = u }
exit`,
    noPlan: "the checker does not read a written union yet",
    got: { first: "integer|unmet", second: "string", third: "string" },
  },
  {
    claim: "`or` shows on its false way what both of its sides show",
    script: `let n: integer? = null
if gift == 4 { n = 5 }
function fill {
  if n == null or n == 0 { n = 100 }
  let got = n
}
fill()
exit`,
    got: { got: "integer" },
  },
  {
    claim: "a test no value passes still leaves its arm to run (ADR 0021 rule 1.11)",
    script: `let q: integer? = 1
q = 1
let n = 4
if n == null { q = null }
let got = q
exit`,
    got: { got: "integer|null" },
  },
  {
    claim: "a test under a key found when the script runs shows nothing of the others",
    script: `let xs: (integer?)[] = [1, null]
let i = 0
if xs[i] != null {
  let tested = xs[i]
  i = 1
  let got = xs[i]
}
exit`,
    got: { tested: "integer or not known", got: "integer|null or not known" },
  },
  {
    claim: "a test shows what outside data is",
    script: `let h = gift
if h is string { let got = h }
let after = h
exit`,
    got: { got: "string", after: "string|null|outside" },
  },
];

/** What a store, a copy and a change in place leave. */
const VALUES: readonly MomentRow[] = [
  {
    claim: "an argument goes to the parameter it names (V30 §11)",
    script: `function pair(a, b) {
  let first = a
  let second = b
}
pair(b: null, a: 1)
exit`,
    got: { first: "integer", second: "null" },
    ever: { a: "integer", b: "null" },
  },
  {
    claim: "the last elements of a list may be each of its elements",
    script: `let xs = [1, null]
let tail = xs.takeLast(1)
let got = tail[0]
exit`,
    got: { tail: "list", got: "integer|null" },
  },
  {
    claim: "`addAll` widens a list by the elements of the other",
    script: `let xs = [1]
xs.addAll([null])
let got = xs[1]
exit`,
    got: { got: "integer|null" },
  },
  {
    claim: "a form's field is of its written type, and null only where it is optional",
    script: `let details = askForm("Details?", fields: {
  score: { type: "integer", value: 2 },
  impact: { type: "integer", optional: true }
})
let score = details.score
let impact = details.impact
exit`,
    got: { score: "integer", impact: "integer|null" },
  },
  {
    claim: "a test for `integer` proves a number whole",
    script: `let n = 1
if n is integer { let got = n }
n = 2.5
exit`,
    got: { got: "integer" },
  },
  {
    claim: "a number that one way alone proved whole is not whole after the ways join",
    script: `let n = 1
if gift == 4 {
  if n is not integer { exit }
}
let got = n
n = 2.5
exit`,
    got: { got: "number" },
  },
  {
    claim: "the host may change its variable at a stop",
    script: `if gift is string {
  let before = gift
  wait 20 ms
  let got = gift
}
exit`,
    got: { before: "string", got: "null|outside" },
  },
  {
    claim: "outside data in a place with a written type is of that type",
    script: `let s: string? = gift
let got = s
exit`,
    got: { got: "string|null" },
  },
  {
    claim: "an emptied list keeps what it may hold",
    script: `let xs = [1]
xs.clear()
let cleared = xs
let ys = [1]
ys = []
ys.add(4)
let filled = ys.first
exit`,
    got: { cleared: "list", filled: "integer" },
  },
  {
    claim: "a copy of a written union keeps its kinds, and says that none is decided",
    script: `let u: integer | string = 4
if gift != 1 { u = "a" }
let copy = u
let got = copy
exit`,
    noPlan: "the checker does not read a written union yet",
    got: { got: "integer|string|unsettled" },
  },
  {
    claim: "a copied list and its source change apart (V30 §12)",
    script: `let xs: (integer | string)[] = [1]
let ys = xs
ys.add("a")
let got = ys.last
let source = xs.last
exit`,
    noPlan: "the checker does not read a written union yet",
    got: { got: "string", source: "integer" },
  },
  {
    claim:
      "what is stored in a handle is not the variable's: another name changes it too (V30 §12)",
    script: `let music = playAudio async "a.mp3"
music.volume = 1
function quieter(sound) { sound.volume = 0.5 }
quieter(music)
let got = music.volume
exit`,
    got: { got: "not known" },
  },
  {
    claim: "a property of what may be a speaker is not the object's beside it (V30 §37)",
    script: `global speaker ann { mood: null }
function show(who) { let got = who.mood }
show({ mood: 3 })
show(ann)
exit`,
    got: { got: "not known" },
  },
  {
    claim: "a part of what no value passes to, and what a method gives of it, end with the arm too",
    script: `let answer = 5
let size: integer | string | null = null
let up = 1
let first = 1
if answer is string {
  size = answer.length
  up = answer.uppercase()
}
if answer is string[] { first = answer[0] }
let got = size
let word = up
let one = first
exit`,
    noPlan: "the checker does not read a written union yet",
    got: { got: "null", word: "integer", one: "integer" },
  },
  {
    claim: "one variable's number is as wide as all its stores",
    script: `let lives = 3
let a = lives
a = 2.5
let xs = [a]
let got = xs[0]
exit`,
    got: { got: "number" },
  },
  ...[`f("skip")\nf(1)`, `f(1)\nf("skip")`].map((calls) => ({
    claim:
      "a test's own type widens no place where a call brings a value that passes, in whichever order",
    script: `function f(x) {
  if x is number {
    let y = x
    let got = y
  }
}
${calls}
exit`,
    got: { got: "integer" },
  })),
  {
    claim: "an element is as wide as its list",
    script: `let got = [2.5, 1].last
exit`,
    got: { got: "number" },
  },
  {
    claim: "a loop's variable holds what its body stores in it",
    script: `let scores: integer[] = [3, 4]
for v in scores {
  let before = v
  v = v / 2
  let after = v
}
exit`,
    got: { before: "number", after: "number" },
  },
  {
    claim: "a loop over a range or data from outside gives what either holds",
    script: `function each(rounds) {
  for i in rounds { let got = i }
}
each(1..=3)
each(gifts)
exit`,
    got: { got: "integer|null|outside" },
  },
  {
    claim: "`+=` reads its place before its value, and stores the result",
    script: `let xs = [1, 2]
xs[0] += 2.5
let part = xs[0]
let n = 1
function add {
  n = 2.5
  return 1
}
n += add()
let got = n
exit`,
    got: { part: "number", got: "number" },
  },
  {
    claim: "a path is read where it is used, after its key (V30 §5)",
    script: `let rows: (integer?)[] = [1, 2]
timer async hidden 1 ms { rows[0] = null }
function pick {
  wait 20 ms
  return 0
}
let got = rows[pick()]
exit`,
    got: { got: "integer|null" },
  },
  {
    claim: "a part of what a call gives is read from what it gave, whatever its key runs (V30 §5)",
    script: `function menus { return { main: ["tea", "cake"] } }
function pick { return 1 }
let got = menus().main[pick()]
let given = menus().main.get(pick(), default: null)
let written = [[1, 2], [3]][0][pick()]
exit`,
    got: { got: "string", given: "string|null", written: "integer" },
  },
  {
    claim: "a part of what a speaker holds is not known, whatever its key runs (V30 §37)",
    script: `global speaker vera { lines: { mild: ["Well done.", "Good."] } }
function pick { return 1 }
let got = vera.lines.mild[pick()]
let given = vera.lines.mild.get(pick(), default: null)
exit`,
    got: { got: "not known", given: "not known" },
  },
  {
    claim:
      "a part is of the copy that a set or a function gave, not of what its variable holds since (V30 §5)",
    script: `function relay(p) { return p }
let bag = set[[null]]
let ys = [null]
function refill {
  bag = set[[1]]
  ys = [1]
  return 0
}
let picked = bag.first[refill()]
ys = [null]
let relayed = relay(ys)[refill()]
exit`,
    got: { picked: "integer|null", relayed: "integer|null" },
  },
  {
    claim: "a store or a method changes the element its path chose before a later key ran (V30 §5)",
    script: `let ys = [[1]]
let zs = [[[1, null]]]
function grow {
  ys = [[1], [2]]
  zs = [[[1, null]], [[2, null]]]
  return 0
}
ys.last[grow()] = null
let got = ys[0][0]
zs.last[grow()].reverse()
let turned = zs[0][0][0]
exit`,
    got: { got: "integer|null", turned: "integer|null" },
  },
  {
    claim:
      "a store lands in the speaker its path reached, whatever stands in its place since (V30 §5)",
    script: `global speaker ann { lines: [1] }
let ys: list = [ann]
function refresh {
  ys = [{ lines: [null] }]
  return 3
}
ys[0].lines[0] = refresh()
let got = ys[0].lines[0]
exit`,
    got: { got: "integer|null" },
  },
  {
    claim:
      "a path keeps what it chose at each of its keys, also a copy made between two of them (V30 §5)",
    script: `let bags = [[set[[1]]]]
let ys = [[[[1]]]]
function left {
  bags = [[set[[null]]], [set[[2]]]]
  ys = [[[[1], [2]]], [[[3]]]]
  return 0
}
function right {
  bags = [[set[[4]]], [set[[7]]], [set[[8]]]]
  ys = [[[[4], [5], [6]]], [[[7]]], [[[8]]]]
  return 0
}
let picked = bags.last[left()].first[right()]
ys = [[[[1]]]]
ys.last[left()].last[right()] = null
let got = ys[0][0][1][0]
exit`,
    got: { picked: "integer|null", got: "integer|null" },
  },
  {
    claim: "a test by a key says nothing of another file's variable of the same name",
    script: `let x = [1]
let i = 0
let got = x[i]
call "part.tease"
exit`,
    files: {
      "part.tease": `let x = [null]
let i = 0
if x[i] == null { end }
end`,
    },
    got: { got: "integer" },
  },
  {
    claim: "what is made of a value that passes no test ends with the arm",
    script: `let answer = 1
let text = null
let same = null
let many = null
let given = null
if answer is string {
  text = toString(answer)
  same = answer == "a"
  many = [answer]
  given = answer otherwise "no"
}
let got = text
let two = same
let three = many
let four = given
exit`,
    got: { got: "null", two: "null", three: "null", four: "null" },
  },
  {
    claim: "`last` names the element that is last when the path is resolved (V30 §5)",
    script: `let xs = [{ n: 1 }]
function more {
  xs = [{ n: 1 }, { n: 2 }]
  return null
}
xs.last.n = more()
let got = xs[0].n
let other = xs[1].n
let rows = [[null, 1]]
function longer {
  rows = [[null, 1], [3, 1]]
  return 0
}
let part = rows.last[longer()]
exit`,
    got: { got: "integer|null", other: "integer|null", part: "integer|null" },
  },
  {
    claim: "an operator gives nothing of a kind it does not take, whatever comes there later",
    script: `let found = null
let got = 0
for turn in 1..=2 {
  if turn > 1 { got = found + 1 }
  found = 2
}
let score = got
exit`,
    noPlan: "the checker refuses the sum, whose `null` only the first turn holds",
    got: { score: "integer" },
  },
  {
    claim: "what is written is the contract, whatever the body gives (V30 §11)",
    script: `function give(p: integer?): integer? {
  let inside = p
  return 3
}
let got = give(3)
function silent(p): integer? { say p, instant }
let ended = silent(1)
exit`,
    got: { inside: "integer|null", got: "integer|null", ended: "integer|null" },
  },
  {
    claim:
      "a value that a loop puts in one like it is known at every level, also by a loop that walks it",
    script: `let first = null
repeat 4 { first = { label: "card", next: first } }
let at = first
let seen = "none"
while at != null {
  seen = at.label
  at = at.next
}
let word = seen
exit`,
    got: { word: "string" },
    ever: { "first.next.next.next.next.label": "string" },
  },
  {
    claim: "so is a list that a loop adds to a new one, which no other store puts anywhere",
    script: `let tree = []
repeat 20 {
  let next = []
  next.add(tree)
  tree = next
}
exit`,
    got: {},
    ever: { [`tree${".element".repeat(20)}`]: "list" },
    noPlan: "the checker does not cover an add to such a list yet",
  },
  {
    claim:
      "also where it is read from a variable that once took what is not known, which may have been a fraction",
    script: `global speaker vera { lines: { mild: ["Well done."] } }
let first = null
repeat 4 { first = { size: 1, next: first } }
let kept = first
if gift == "x" { kept = vera.lines.mild }
kept = first
let size = kept.next.next.next.size
exit`,
    got: { size: "not known" },
    noPlan: "the checker has no plan for a variable that takes a speaker's lines and an object",
  },
  {
    claim: "and of what came from outside no part is known, however deep in it",
    script: `let tree: object = { next: null }
repeat 4 {
  let extra = gift
  if extra is object {
    extra.back = tree
    tree = { next: extra }
  }
}
let deep = tree.next.back.next.back.next.other
exit`,
    got: { deep: "not known" },
    noPlan: "the checker does not cover a copy cycle that puts a tested part ever deeper yet",
  },
  {
    claim: "a body finds what stands in it untested, however deep, as it does any value (V30 §13)",
    script: `let first = null
repeat 4 { first = { label: "card", next: first } }
function look {
  if first != null and first.next != null and first.next.next != null {
    let word = first.next.next.label
  }
}
look()
exit`,
    got: { word: "string|unasked" },
  },
  {
    claim: "a failed test for a list takes away no list that is deeper than its type",
    script: `let all = []
repeat 4 { all = [all] }
if all is integer[][][] { let same = all } else { let rest = all }
exit`,
    got: { rest: "list" },
  },
  {
    claim: "what was read of a list that a loop built stays known where the script loads it later",
    script: `let head = { value: 1, next: { value: 1, next: null } }
repeat 3 { head = { value: 1, next: head } }
let got = head
let near = got.next.next
let deep = near.next
let far = deep.next
head = load("list", default: head)
exit`,
    got: { got: "object", near: "object", deep: "object|null", far: "object|null" },
    noPlan: "the checker's analysis passes its work limit on such a list yet",
  },
  {
    claim: "also an empty list of it that a later turn of the loop fills",
    script: `let team = load("team", default: null)
team = { members: [] }
repeat 2 {
  let held = team
  team.members.add({ name: "Ann" })
}
exit`,
    got: { held: "object" },
    ever: { "held.members.element": "object" },
    noPlan: "the checker does not cover an add to such a list yet",
  },
  {
    claim: "and what nothing fills is not known, as its elements' type is not",
    script: `let tree = { some: [], next: null }
repeat 3 { tree = { some: [], next: tree } }
for part in tree.next.next.some { let held = part }
tree = load("tree", default: tree)
exit`,
    got: { held: "not known" },
    noPlan: "the checker's analysis passes its work limit on such a list yet",
  },
  {
    claim: "a read fills an empty list with its variable's elements, and with their stores",
    script: `let grid = [[]]
repeat 20 {
  let row = grid
  grid = [[row]]
  grid = [[]]
}
let got = grid
exit`,
    got: { got: "list" },
  },
  {
    claim: "what a store puts in one box of a list that grew stays known through the next box",
    script: `let head = { value: 1, next: { value: 1, next: { value: 1, next: { value: 1, next: null } } } }
repeat 3 { head = { value: 1, next: head } }
head.next.next.next.value = "x"
let got = head.next.next.next.value
head = { value: 1, next: head }
let after = head.next.next.next.next.value
exit`,
    got: { got: "string", after: "string" },
    noPlan: "the checker takes no text in such a part",
  },
  {
    claim:
      "and a number deep in it is a `number` where a variable that takes it has a fraction (V30 §12)",
    script: `let box = { n: 1, more: [] }
repeat 5 { box = { n: 1, more: [box] } }
let other = box
let deep = other.more[0].more[0].n
other = { n: 1, more: [{ n: 1, more: [{ n: 0.5, more: [] }] }] }
exit`,
    got: { deep: "number" },
  },
  {
    claim: "whichever store puts the fraction there",
    script: `let box = { n: 1, in: { n: 1, in: { n: 1, in: null } } }
repeat 3 { box = { n: 1, in: box } }
let early = box
let other = { n: 2.5, in: null }
repeat 3 { other = { n: 2.5, in: other } }
let deep = early.in.in.n
early = other
exit`,
    got: { deep: "number" },
  },
  {
    claim: "also where a fraction is known to come there only after that was read",
    script: `let box = { n: 1, in: { n: 1, in: { n: 1, in: null } } }
let got = box.in.in.n
let size = { n: 1 }
let late = size.n
repeat 3 { box = { n: late, in: box } }
size = { n: 2.5 }
exit`,
    got: { got: "number" },
  },
  {
    claim:
      "also below variables of which each holds the one before, and that grow one after another",
    script: `${lines(12, (at) => `global box${at} = { at: ${at} }`)}
${lines(12, (at) => `timer async hidden 1 ms { box${at} = { in: box${Math.max(0, at - 1)} } }`)}
${lines(12, (at) => `timer async hidden 1 ms { box${at} = { own: box${at}, in: box${Math.max(0, at - 1)} } }`)}
wait 5 ms
let first = box11.own${".in".repeat(12)}
exit`,
    got: { first: "object" },
  },
  {
    claim: "two empty lists of one object each get what their own place ever held",
    script: `let room = { notes: [], visits: [], before: null }
function enter(from) {
  return { notes: [{ of: "me" }], visits: [{ of: 1 }], before: from }
}
room = enter(room)
room = { notes: [], visits: [], before: room }
if room.before != null and room.before.before != null {
  let back = room.before.before
  back.visits.add({ of: 2 })
  let visit = back.visits[0].of
  back.notes.add({ of: "you" })
  let note = back.notes[0].of
}
exit`,
    got: { visit: "integer", note: "string" },
  },
  {
    claim: "what a variable's place takes says nothing of another that the same store filled",
    script: `let room = { size: 1, tags: [], before: { size: 1, tags: [], before: { size: 1, tags: [], before: null } } }
let shown = room
repeat 5 {
  room = { size: 2, tags: [], before: room }
  let size = room.before.before.size
  let tags = room.before.before.tags
  tags.add(1)
  shown = room
  let seen = shown.before.before.size
  shown.before.before.size = 0.5
  shown.before.before.tags.add("seen")
}
exit`,
    got: { size: "integer", seen: "number" },
    ever: { "tags.element": "integer" },
  },
  {
    claim: "nor does a changed copy of it, also where the script keeps that in a history",
    script: `let last = { size: 1, before: { size: 1, before: { size: 1, before: null } } }
let pages = { of: null, back: null }
repeat 5 {
  last = { size: 2, before: last }
  last.before.before.before = null
  let shown = last
  shown.before.before.size = "big"
  pages = { of: shown, back: pages }
}
let size = last.before.before.size
exit`,
    got: { size: "integer" },
    noPlan: "the checker reads no property of a part that an earlier turn made `null`",
  },
  {
    claim: "a test that no value passes yet leaves nothing of its type in what a store put in",
    script: `let card = { note: null }
let history = { before: { before: null } }
repeat 5 {
  if card.note is object {
    history = { card: card, before: history }
    history.before.before.before = null
  }
  card = { note: { text: "Well done" } }
}
let text = history.before.before.card.note.text
exit`,
    got: { text: "string" },
    noPlan: "the checker has no plan for a history of what a test let in yet",
  },
  {
    claim: "each of two things that one helper made is as wide as its own place",
    script: `function garment { return { size: 3, stains: [] } }
function outfit { return { top: garment(), shoes: garment() } }
function person { return { wears: outfit() } }
let scene = { ann: person(), bob: person() }
let spots = scene.ann.wears.shoes.stains.length + scene.bob.wears.shoes.stains.length
let size = scene.ann.wears.shoes.size
scene.bob.wears.shoes.size = 4.5
scene.bob.wears.shoes.stains.add("mud")
scene.ann.wears.shoes.stains.add("wine")
exit`,
    got: { size: "integer" },
  },
  {
    claim:
      "where the walk has one name for a part of both, what only the other took is not known, and never too wide",
    script: `let bike = { laps: 3, pace: 1, tags: [], wins: [] }
let garage = { bike: bike }
let team = { garage: garage }
let race = { red: team, blue: team }
let laps = race.red.garage.bike.laps
let pace = race.blue.garage.bike.pace
let tags = race.red.garage.bike.tags
let wins = race.red.garage.bike.wins
race = {
  red: { garage: { bike: { laps: 2, pace: 1.5, tags: ["new"], wins: [{ at: "May", by: null }] } } },
  blue: { garage: { bike: { laps: 2.5, pace: 1, tags: [2], wins: [{ at: 5, by: gift, of: 1 }] } } }
}
exit`,
    got: { laps: "integer or not known", pace: "integer or not known" },
    ever: {
      "tags.element": "string or not known",
      "wins.element": "object",
      "wins.element.at": "string or not known",
      "wins.element.by": "null or not known",
      "wins.element.of": "not known",
    },
  },
  {
    claim: "nor is what only the other took in a tree that a loop built",
    script: `let near = { n: 1, next: null }
repeat 3 { near = { n: 1, next: near } }
let far = { n: 2.5, next: null }
repeat 3 { far = { n: 2.5, next: far } }
let bike = { log: { n: 1, next: { n: 1, next: { n: 1, next: null } } } }
let garage = { bike: bike }
let team = { garage: garage }
let race = { red: team, blue: team }
let red = race.red.garage.bike.log
let blue = race.blue.garage.bike.log
race = { red: { garage: { bike: { log: near } } }, blue: { garage: { bike: { log: far } } } }
exit`,
    got: { red: "object", blue: "object" },
    ever: { "red.next.next.n": "integer or not known" },
  },
  {
    claim: "nor is what a later line gives the variable that only the other came from",
    script: `let small = { size: 1, tags: [] }
let large = { size: 1, tags: [] }
let near = { bag: small }
let far = { bag: large }
let bike = { log: { bag: { size: 1, tags: [] } } }
let garage = { bike: bike }
let team = { garage: garage }
let race = { red: team, blue: team }
let red = race.red.garage.bike.log
let blue = race.blue.garage.bike.log
race = { red: { garage: { bike: { log: near } } }, blue: { garage: { bike: { log: far } } } }
near = { bag: { size: 2.5, tags: ["new"] } }
far = { bag: { size: 1, tags: [2] } }
exit`,
    got: { red: "object", blue: "object" },
    ever: {
      "blue.bag.size": "integer or not known",
      "red.bag.tags.element": "string or not known",
      "blue.bag.tags.element": "integer or not known",
    },
  },
  {
    claim: "nor does what was read of one part come back to it as what the other took",
    script: `let bike = { laps: 3, pace: 1 }
let garage = { bike: bike }
let team = { garage: garage }
let race = { red: team, blue: team }
let laps = race.red.garage.bike.laps
let pace = race.blue.garage.bike.pace
race = {
  red: { garage: { bike: { laps: 2, pace: 1.5 } } },
  blue: { garage: { bike: { laps: 2.5, pace: 1 } } }
}
race.red.garage.bike.laps = laps
race.blue.garage.bike.pace = pace
exit`,
    got: { laps: "integer or not known", pace: "integer or not known" },
  },
  {
    claim:
      "what a literal gives one of two equal trees stays that one's where a loop builds with both",
    script: `let route = { cost: null, back: null }
repeat 3 { route = { cost: null, back: route } }
let trip = { north: route, south: route }
if gift == "from outside" {
  trip = {
    north: { cost: 2, back: { cost: 2, back: null } },
    south: { cost: 2, back: { cost: 2, back: null } }
  }
}
let page = { trip: trip, prev: null }
repeat 3 {
  page = { trip: trip, prev: page }
  if gift == 4 {
    trip = {
      north: { cost: 2.5, back: { cost: 2.5, back: null } },
      south: { cost: 2, back: { cost: 2, back: null } }
    }
  }
}
let north = page.prev.trip.north
let south = page.prev.trip.south
exit`,
    got: { north: "object", south: "object" },
    ever: { "north.back.cost": "number|null", "south.back.cost": "integer|null" },
  },
  {
    claim: "what a list written in place makes of a part stays out of every other list",
    script: `let bag = { size: 1, tags: [] }
let one = [bag, { size: 1, tags: ["new"] }]
let two = [bag, { size: 2.5, tags: [5] }]
let red = one[0]
let blue = two[0]
exit`,
    got: { red: "object", blue: "object" },
    ever: {
      "red.size": "integer",
      "red.tags.element": "string",
      "blue.size": "number",
      "blue.tags.element": "integer",
    },
  },
  {
    claim: "an empty list that two variables held gets the elements of both",
    script: `let bag = { tags: [] }
let first = { bag: bag }
let second = { from: first }
let got = second.from.bag
first = { bag: { tags: ["old"] } }
second = { from: { bag: { tags: [5, "new"] } } }
exit`,
    got: { got: "object" },
    ever: { "got.tags.element": "integer|string" },
    noPlan: "the checker refuses a list of two kinds",
  },
  {
    claim: "what a script adds to a copy of a tree that a loop built stays out of the tree",
    script: `let tree = { all: [] }
repeat 3 {
  let all = [tree]
  tree = { all: all }
}
let copy = tree
copy.all.add("leaf")
let top = { of: copy, up: null }
repeat 3 { top = { of: copy, up: top } }
let deep = tree.all[0].all
exit`,
    got: { deep: "list" },
    ever: { "deep.element": "object", "top.of.all.element": "string|object" },
    noPlan: "the checker does not cover an add to such a list yet",
  },
  {
    claim: "what a literal wrote keeps the steps that made it where a loop builds with it",
    script: `let card = { next: { rows: [] } }
let made = { rows: [] }
let all = [card]
repeat 3 {
  if all is string[][] { made = { next: made, rows: all } }
  if made.next is object { card = made.next }
}
let first = all[0]
exit`,
    got: { first: "object" },
    ever: { "first.next.rows.element.element": "nothing" },
    noPlan: "the checker does not cover such a copy cycle yet",
  },
  {
    claim: "and what a test let in deep in a tree is still the loop's that built the tree",
    script: `let turn = 0
let card = {}
function join(some, owner) {
  let held = some
  some.owner = owner
  return some
}
repeat 3 {
  if turn == 1 and card.owner {
    if card.owner.owner {
      if card.owner.owner.owner != null { say "deep" }
    }
  }
  if gift != 4 { card = join(card, card) }
  turn = 1
}
exit`,
    got: { held: "object" },
    ever: { "held.owner.owner.owner.owner": "object|null" },
  },
  {
    claim: "a test for a kind alone leaves what stands below as it was",
    script: `let tree = { all: [] }
let none = []
function grow {
  if tree.all is list { tree.all.addAll(none) }
  tree = { all: [tree] }
}
grow()
exit`,
    got: { tree: "object" },
    ever: { "tree.all.element": "object", "tree.all.element.all.element": "nothing" },
    noPlan: "the checker does not cover an add to such a list yet",
  },
  {
    claim:
      "what a test says of the lists in a list is said of them alone where a loop puts it in another",
    script: `let rows = []
repeat 3 {
  if rows is string[][] { rows = [rows] }
}
let got = rows
exit`,
    got: { got: "list" },
    ever: { "got.element.element.element": "string" },
  },
  {
    claim: "in two variables they are apart",
    script: `let bike = { laps: 3, pace: 1 }
let garage = { bike: bike }
let team = { garage: garage }
let red = team
let blue = team
let laps = red.garage.bike.laps
let pace = blue.garage.bike.pace
red = { garage: { bike: { laps: 2, pace: 1.5 } } }
blue = { garage: { bike: { laps: 2.5, pace: 1 } } }
exit`,
    got: { laps: "integer", pace: "integer" },
  },
  {
    claim:
      "a number in what a store put in is not known where its place once took what is not, and known in the like part beside it",
    script: `let bike = { laps: 3 }
let garage = { bike: bike }
let race = { red: garage, blue: garage }
let red = race.red.bike.laps
let blue = race.blue.bike.laps
if race.blue.bike.laps is number { let tested = race.blue.bike.laps }
race.blue.bike.laps = load("laps", default: race.blue.bike.laps)
exit`,
    got: { red: "integer", blue: "not known", tested: "number" },
  },
  {
    claim: "a test starts from what its variable holds, as wide as the place ever is",
    script: `let box = { size: 1 }
let other = 1
if box.size is integer { let whole = box.size } else { other = box.size }
box.size = 2.5
let gold = 5
if gold is number { let twice = gold * 2 }
gold = load("gold", default: gold)
exit`,
    got: { whole: "integer", twice: "number" },
    ever: { other: "number" },
  },
  {
    claim: "and leaves it so, for a list that the script fills after it",
    script: `let bag = { size: 1, more: [] }
if bag.size is integer { let size = bag.size }
bag.more.add("rope")
let first = bag.more[0]
bag = { size: 1, more: [5] }
exit`,
    got: { first: "string" },
    noPlan: "the checker takes no element of such a list yet",
  },
  {
    claim: "and an empty list of which it shows the elements has those from then on",
    script: `let card = { count: 1, names: [] }
if card.names is string[] { let same = card.names }
let names = card.names
card = load("card", default: card)
exit`,
    got: { names: "list" },
    ever: { "names.element": "string" },
  },
  {
    claim: "a part of a variable is as wide as the variable that it came from",
    script: `let lamp = { tags: [], price: 1 }
let shelf = { holds: lamp }
let room = { has: shelf }
shelf = { holds: { tags: ["old"], price: 2.5 } }
room = { has: { holds: { tags: [], price: 3 } } }
let tags = room.has.holds.tags
let price = room.has.holds.price
exit`,
    got: { price: "number" },
    ever: { "tags.element": "string" },
  },
  {
    claim:
      "what a literal writes and a loop then puts in stays apart from what the loop itself wrote",
    script: `let room = { size: 2, from: { from: { size: null } } }
repeat 2 { room.from = { size: room.size, from: room.from } }
repeat 2 { room.from = { from: room.from } }
let size = room.from.from.from.size
exit`,
    got: { size: "integer" },
  },
  {
    claim: "an element that a change came to before there was one is of its place's type (V30 §12)",
    script: `let bag = { items: [] }
if bag.items.length > 0 { bag.items[0].last = "cut" }
let held = bag
bag.items.add({ uses: 1, last: "worn" })
let inn = { rooms: [] }
if inn.rooms.length > 0 { inn.rooms[0].things.add("lamp") }
let plan = inn
inn.rooms.add({ things: ["mat"] })
exit`,
    got: { held: "object", plan: "object" },
    ever: {
      "held.items.element": "object",
      "held.items.element.uses": "integer",
      "held.items.element.last": "string",
      "plan.rooms.element": "object",
      "plan.rooms.element.things.element": "string",
    },
    noPlan: "the checker does not cover an add to such a list yet",
  },
  {
    claim:
      "and what the script puts in one tree stays out of the next one that the same helper builds",
    script: `function grow(n: integer) {
  let kids = []
  if n > 0 { kids.add(grow(n - 1)) }
  return { label: "x", kids: kids }
}
let tree = grow(3)
tree.kids[0].kids.clear()
tree.kids[0].kids.add({ label: 7, kids: [] })
let apart = grow(3).kids[0].label
exit`,
    got: { apart: "string" },
    noPlan: "the checker refuses types that nest so deep",
  },
  {
    claim: "as does what stands in a part that two stores fill, of what one of them alone puts in",
    script: `let left = { n: 1, in: { n: 1, in: { n: 1, in: { n: 1, in: null } } } }
repeat 4 { left = { n: 1, in: left } }
let got = left.in.in.in.n
let right = { n: 2.5, in: null }
repeat 4 { right = { n: 2.5, in: right } }
let both = left
if gift == "tea" { both = right }
let pile = null
repeat 3 { pile = { top: both, rest: pile } }
exit`,
    got: { got: "integer" },
  },
  {
    claim: "`otherwise` gives its right side only where its left is null",
    script: `let u: integer | string | null = null
if gift != 1 { u = 5 }
let got = u otherwise "a"
let outside = gift otherwise 3
let whole = [7, null][1] otherwise gift
exit`,
    noPlan: "the checker does not read a written union yet",
    got: { got: "integer|string", outside: "integer|outside", whole: "null|outside" },
  },
  {
    claim: "a ring of copies goes round until nothing changes",
    script: `let a = 1
let b = 2
let c = 3
let d = null
repeat 5 {
  let t = a
  a = b
  b = c
  c = d
  d = t
}
let got = a
exit`,
    got: { got: "integer|null" },
  },
  {
    claim: "changing a value from outside leaves it from outside",
    script: `let xs = gift
if xs is integer[] {
  xs.clear()
  let got = xs
}
exit`,
    noPlan: "the checker does not follow such a clear yet",
    got: { got: "list" },
  },
  {
    claim: "a load's check is of its default's type, which the value in the default does not say",
    script: `let xs = [5, null]
if xs[1] is number { xs[1] = xs[1] / 2 }
let least = 1
let most = least
let plain = load("a", default: 5)
let named = load("b", default: most)
let part = load("c", default: xs[0])
let first = xs[0]
let copied = load("d", default: first)
least = 1.5
exit`,
    got: {
      plain: "integer",
      named: "number or not known",
      first: "number",
      part: "number|null or not known",
      copied: "number|null or not known",
    },
  },
  {
    claim:
      "a load without a type is checked by what code that cannot run stores too (#7492), else by the type written for its default (V30 §25)",
    script: `save 2.5 as "k"
save 2.5 as "typed"
let debug = false
let d = 1
if debug { d = 0.5 }
let n: number = 1
let inferred = load("k", default: d)
let annotated = load("typed", default: n)
exit`,
    got: { inferred: "number or not known", annotated: "number" },
  },
  {
    claim: "a load's default reads each variable when it comes to it (V30 §5)",
    script: `let x: integer? = 1
function bump {
  x = null
  return 1
}
function show(a, b) {
  let got = b
  return 0
}
x = 1
let v = load("k", default: show(bump(), x))
exit`,
    got: { got: "null" },
  },
  {
    claim: "a number is not known to be whole where its place took what the walk does not know",
    script: `let n = 1
let got = n
let kept = {n: 1, t: "a"}
let text = kept.t
let few = [1]
let one = few[0]
n = load("k", default: [2.5])[0]
kept = load("o", default: [kept])[0]
few = load("f", default: [[2.5]])[0]
exit`,
    got: { got: "not known", text: "string", one: "not known" },
  },
  {
    claim: "what a test that no value passes says of a variable ends with its arm",
    script: `let n = 5
let kept = 2
if n is string {
  let there = n + "a"
  kept = n
}
let got = n
let stored = kept
exit`,
    got: { there: "string|unmet", got: "integer", stored: "integer" },
  },
  ...["f(gift)\nf({ a: 1 })", "f({ a: 1 })\nf(gift)", "f(gift)\nf({ b: 1 })"].map((calls) => ({
    claim:
      "a property of an object of which not all is known is not known, in whichever order it comes",
    script: `function f(o) { let got = o.b }
if gift is object { f(gift) }
${calls}
exit`,
    got: { got: "not known" },
  })),
  {
    claim:
      "`union` gives its receiver's kind, and no join of a list that may be null gives `null` (V30 §16)",
    script: `let mine = ["a"]
let all = mine.union(set["b"])
let other = set["a"].union(mine)
let maybe: string[]? = null
function fill { maybe = ["a"] }
function show {
  let both = maybe.union(["b"])
  let more = maybe + ["b"]
}
fill()
show()
exit`,
    got: { all: "list", other: "set", both: "list", more: "list" },
  },
  ...["[2] + gift", "gift + [2]"].map((join) => ({
    claim: "a list joined with outside data may hold elements from outside",
    script: `let xs = ${join}
let got = xs[0]
exit`,
    noPlan: "the checker does not cover a store of what such a join gives yet",
    got: { xs: "list", got: "integer|null|outside" },
  })),
  {
    claim: "a store into one element of a list from outside says nothing of the others' parts",
    script: `let all = gifts
all[0] = {v: 3}
let kept = all
let got = all[1].v
exit`,
    got: { kept: "null|outside", got: "integer|null|outside" },
  },
  {
    claim: "a store two steps into what may also be no collection, or no object, is not lost",
    script: `function mark(x) {
  let ok = x is list
  if ok {
    x[0][0] = null
    let got = x
  }
}
mark("a")
mark([[1]])
function clear(x) {
  let ok = x is object
  if ok {
    x.a.b = null
    let part = x
  }
}
clear("a")
clear({ a: { b: 1 } })
exit`,
    got: { got: "not known", part: "not known" },
  },
  {
    claim: "what an empty list is joined with from outside is not nothing",
    script: `let xs = [] + gift
let got = xs[0]
exit`,
    noPlan: "the checker does not cover a store of what such a join gives yet",
    got: { got: "null|outside" },
  },
  {
    claim: "a sum of outside data stays from outside where another call gives a number",
    script: `function more(x) {
  let got = x + 1
}
more(1)
more(gift)
exit`,
    noPlan: "the checker does not cover a check at a parameter without a written type yet",
    got: { got: "null|outside" },
  },
  {
    claim:
      "code that cannot run is not known, and gives nothing to code that runs (ADR 0021 rule 1.11)",
    script: `function never(a) {
  let got = a
  return a
}
let z = 1
exit
z = "x"
never(1)`,
    got: { got: "not known", z: "integer" },
    ever: { a: "not known", z: "integer" },
  },
  ...["false", "2 > 4"].map((condition) => ({
    claim: "a store that cannot run does not widen a copy that runs",
    script: `let laps = 2
let xs = [laps]
let at = 0
if ${condition} {
  laps = 2.5
  if xs[at] is string { xs.add("a") }
}
let got = laps
let one = xs[at]
exit
laps = 3.5`,
    got: { got: "integer", one: "integer" },
  })),
  {
    claim: "a store after a call that ends the session may run, so it counts for its place",
    script: `function stop { exit }
let laps = 2
let got = laps
stop()
laps = 2.5
exit`,
    got: { got: "number" },
  },
  {
    claim: "a loop over a dict goes through its keys (V30 §23)",
    script: `let d = dict{ a: 1 }
for k in d { let key = k }
exit`,
    got: { key: "string" },
  },
];

export const MOMENT_ROWS: readonly MomentRow[] = [
  ...STOPS,
  ...LIVE,
  ...LIMITS,
  ...RETURNS,
  ...TESTS,
  ...VALUES,
];
