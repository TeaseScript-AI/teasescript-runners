import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";

/**
 * A script and what the moment table answers for the value each named `let` takes: its kinds, with `outside`,
 * `unsettled`, `unasked` or `unmet` beside them, or `not known`, or `nothing`.
 */
export interface MomentRow {
  readonly claim: string;
  readonly script: string;
  readonly got: Readonly<Record<string, string>>;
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
  {
    claim: "a test holds until the next stop, and no test shows it afterwards",
    script: `let n: integer? = gift otherwise null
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
    claim: "a timer's block that is due at once finds its own handle stored",
    script: `let t: timer? = null
t = timer async hidden 0 s { let got = t }
exit`,
    got: { got: "timer|null" },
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
    claim: "a block set in a call from a block reads what that call passed",
    script: `function later(x) { timer async hidden 1 ms { let got = x } }
timer async hidden 3 ms { later(null) }
wait 9 ms
exit`,
    got: { got: "null" },
  },
];

/** What a call, a file and a transfer change for the code after them. */
const RETURNS: readonly MomentRow[] = [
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
  i = 1
  let got = xs[i]
}
exit`,
    got: { got: "not known" },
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
    claim: "one variable's number is as wide as all its stores",
    script: `let lives = 3
let a = lives
a = 2.5
let xs = [a]
let got = xs[0]
exit`,
    got: { got: "number" },
  },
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
    claim: "what is written is the contract, whatever the body gives (V30 §11)",
    script: `function give(p: integer?): integer? {
  let inside = p
  return 3
}
let got = give(3)
exit`,
    got: { inside: "integer|null", got: "integer|null" },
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
let b = null
let c = "x"
repeat 5 {
  let t = a
  a = b
  b = c
  c = t
}
let got = a
exit`,
    got: { got: "integer|string|null" },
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
      named: "number",
      first: "number",
      part: "not known",
      copied: "not known",
    },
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
  ...["f(gift)\nf({ a: 1 })", "f({ a: 1 })\nf(gift)"].map((calls) => ({
    claim:
      "a property of an object of which not all is known is not known, in whichever order it comes",
    script: `function f(o) { let got = o.b }
if gift is object { f(gift) }
${calls}
exit`,
    got: { got: "not known" },
  })),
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
];

export const MOMENT_ROWS: readonly MomentRow[] = [...STOPS, ...RETURNS, ...TESTS, ...VALUES];
