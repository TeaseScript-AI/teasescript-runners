// The scripts `run.mjs` plays beside the repository's own: forms its tests have little of. Reads, stores, joins and calls
// through a path, where a call, an ask, a wait or a change in place stands between the parts of one path or operand; and
// blocks that a store, a method or a start makes due. `runtimeCases` are those that `--runtime` plays too, as the value
// trace takes a case (`TraceCase`): what the runtime reads of an instruction only in a trace or beside stored data.

/** A stored list whose record fits a load's default in its first field alone, so that the load rescues it (#8371). */
const UNFIT = {
  kind: "list",
  items: [
    {
      kind: "object",
      properties: [
        { name: "a", value: 7 },
        { name: "n", value: { kind: "object", properties: [{ name: "x", value: "t" }] } },
        { name: "z", value: "old" },
      ],
    },
  ],
};
const SCORED = "[{ a: 1, n: null, z: 1 }, { a: 2, n: { x: 1 }, z: 1 }]";
const PLAIN = "[{ a: 1, n: null }, { a: 2, n: { x: 1 } }]";

export const runtimeCases = [
  {
    name: "a load's default that runs instructions",
    source: `let a = load "k", default: askInteger("n")
say "\${a}", instant
exit`,
  },
  {
    name: "a rescued load that the variable it goes to refuses",
    edit: { before: 2, key: "k", value: UNFIT },
    source: `wait 1 s
let v = ${SCORED}
v = load("k", default: ${PLAIN})
say "\${v[0].a}", instant
exit`,
  },
  {
    name: "a rescued load that the variable it goes to refuses, after its default ran",
    edit: { before: 2, key: "k", value: UNFIT },
    source: `function late(n) {
  wait 1 s
  return ${PLAIN}
}
wait 1 s
let v = ${SCORED}
v = load("k", default: late(1))
say "\${v[0].a}", instant
exit`,
  },
  {
    name: "a call that supplies its last parameter alone",
    source: `function f(a = 1, b = 2, c = 3) {
  wait 1 s
  say "\${a} \${b} \${c}", instant
}
f(c: 5)
exit`,
  },
  {
    name: "a parameter that takes its default",
    source: `function f(a, b = a + 1) {
  return a * 10 + b
}
say f(3), instant
exit`,
  },
  {
    name: "a blocking timer that resumes past the longest scene time",
    source: `timer async 100 ms { wait 200 ms }
timer 9007199254740990 ms
exit`,
  },
  {
    name: "a sound that is stopped",
    source: `let m = playAudio async "m.mp3"
wait 1 ms
stopAudio
say "\${m.state}", instant
exit`,
  },
];

export const cases = {
  "local path, call between": `let a = [[1], [2], [3]]
function f(q) {
  q.add(9)
  return 5
}
let i = 1
a[i] += [f(a[i])]
say a, instant
a[i].add(f(a[0]))
say a, instant
exit`,
  "a function changes the root": `let a = [[1], [2], [3]]
function shift {
  a.removeFirst()
  return 7
}
a[1].add(shift())
say a, instant
a[0] += [shift()]
say a, instant
exit`,
  "a function that waits changes the root": `let a = [[1], [2], [3]]
function shift {
  wait 1 s
  a.removeFirst()
  return 0
}
a[1].add(shift())
say a, instant
say a[shift()], instant
a[shift()][0] = 4
say a, instant
exit`,
  "ask between path and store": `let a = [{ n: [1] }, { n: [2] }]
a[1].n += [askInteger("n")]
say a, instant
a[0].n.add(askInteger("n"))
say a, instant
exit`,
  "waits between paths": `let a = { x: [1, 2], y: { z: [3, 6] } }
a.x.add(4)
wait 1 s
a.y.z += [5]
wait 1 s
say a, instant
say a.y.z[a.x.removeAt(0)], instant
say a.y.z[a.y.z.removeAt(0) - 3], instant
say a, instant
exit`,
  "locals of a function": `function g(items) {
  let local = [[1], [2]]
  local[0].add(items.removeAt(0))
  local[1] += items
  wait 1 s
  local[local[0].removeAt(0)] = [8]
  return local
}
let xs = [1, 2, 3]
say g(xs), instant
say xs, instant
exit`,
  "a loop variable": `for item in [[1], [2]] {
  item.add(3)
  item += [item.removeAt(0)]
  say item, instant
  wait 1 s
}
exit`,
  "calculated roots": `function make {
  return [[1], [2]]
}
let a = [3, 4]
say make()[a.removeAt(0) - 3], instant
say [a, [5]][a.removeAt(0) - 4], instant
say (a otherwise [])[a.length - 0 - a.length], instant
exit`,
  "a dict": `let d = dict{ "a": [1], "b": [2] }
d["a"].add(3)
d["b"] += [d["a"].removeAt(0)]
wait 1 s
say d.get("c", default: [0]), instant
say d.values[0], instant
say d.keys, instant
d["a"] += [d.length]
say d, instant
exit`,
  "operands before a change": `let a = [1, 2, 3]
let b = [a, a.removeAt(0), a]
say b, instant
say "\${a.length} \${a.removeAt(0)} \${a.length}", instant
say min(a[0], a.removeAt(0)), instant
exit`,
  "operands before a change, joined": `let a = [1, 2, 3]
let b = a + [a.removeAt(0)]
say b, instant
let c = a == [a.removeAt(0)]
say c, instant
let e = { x: a, y: a.addAll([4]) }
say a, instant
exit`,
  draws: `let a = [1, 2, 3, 4, 5]
say a.random(), instant
say "\${a}", instant
say randomInteger(1..=100), instant
say chance(50), instant
exit`,
  "draws of a list": `let a = [1, 2, 3, 4, 5]
say a.random() + a.random(), instant
say "\${a} and \${a}", instant
say a, instant
exit`,
  logic: `let a = [1]
let b: list[integer]? = null
let c = b otherwise a
c.add(2)
say a, instant
say c, instant
say a.length > 0 and a[0] == 1 or false, instant
exit`,
  "logic before a change": `let a = [1]
function g(q) {
  q.add(2)
  return true
}
let r: list[boolean | integer] = [a.length == 1 and g(a), a.length]
say r, instant
say a, instant
exit`,
  "a timer paused in a value": `let t = timer async hidden 5 s { say "done", instant }
let xs = [0, t.pause()]
say t.remaining, instant
t.resume()
wait 6 s
say "end", instant
exit`,
  "a timer ended by a store": `let t = timer async hidden 5 s { say "done", instant }
t.remaining = 0 s
say "after", instant
wait 1 s
t.stop()
exit`,
  "a timer ended in a function's return": `let n = [0]
let t = timer async hidden 5 s { n.add(1) }
function z(h) {
  h.remaining = 0 s
  return 3
}
n.add(z(t))
say n, instant
wait 1 s
say n, instant
exit`,
  "a block that reads its new handle": `let n = 0
let d = 0 s
let t = timer async hidden 9 s { }
t = timer async hidden d { say t.remaining, instant
 n += 1 }
say n, instant
wait 1 s
say n, instant
exit`,
  "a block whose handle is a new variable": `let d = 0 s
let t = timer async hidden d { say t.remaining, instant }
say "next", instant
wait 1 s
exit`,
  "stored values": `let n = load("n", default: [1, 2])
n.add(3)
save n as "n"
wait 1 s
let m = load("n", default: [0])
m.add(4)
say n, instant
say m, instant
exit`,
  globals: `global g = [1]
function f {
  g += [2]
  return 3
}
g.add(f())
say g, instant
g[0] += f()
say g, instant
exit`,
  "a speaker": `speaker anna {
  displayName: "Anna"
  items: [[1]]
}
function f(s) {
  s.items += [[5]]
  return 3
}
anna.items[0].add(f(anna))
let alias = anna
alias.items += [[7]]
say anna.items, instant
say as anna "hi", instant
exit`,
  "defaults that call": `let a = [[1]]
function d {
  say "asked", instant
  a += [[6]]
  return [9]
}
let x = a.get(3, default: d())
x.add(1)
let y = a.get(0, default: d())
y.add(2)
say x, instant
say y, instant
say a, instant
let q = load("k", default: d())
q.add(4)
say q, instant
exit`,
  "a conversion's default that calls": `function d {
  say "asked", instant
  return 9
}
say toInteger("x", default: d()), instant
say toInteger("4", default: d()), instant
exit`,
  "stores of an element and a property": `let a = [{ n: 1 }, { n: 2 }]
a[1] = { n: 5 }
a[0].n = 7
let d = dict{ "x": 1 }
d["y"] = 2
d["x"] += 1
say a, instant
say d, instant
exit`,
  "a join whose right side changes the list": `let rows = [[1], [2]]
function rewrite {
  rows[0] = [9]
  return [[3]]
}
rows += rewrite()
say rows, instant
exit`,
  "a join in a function that waits": `function late {
  wait 1 s
  return 5
}
let box = { l: [1] }
let t = timer async hidden 1 s { box.l.add(9) }
box.l += [late()]
say box, instant
exit`,
  "a paused timer that is due": `let t = timer async hidden 2 s { say "done", instant }
t.remaining = 1 s
let left = [t.pause()].length
t.remaining = 0 s
say "after", instant
wait 1 s
exit`,
  "units and ranges": `let n = 2
wait n s
say n + 1, instant
let m = n calendar months
say m, instant
for i in 1..n {
  say i, instant
}
if n is integer {
  say -n, instant
}
exit`,
  "key on a prepared path removes above it": `function z {
  return 0
}
let a = [[1, 2], [3, 4], [5, 6]]
say a[0][z() + a.removeAt(0).length - 2], instant
say a, instant
exit`,
  "key on a prepared name removes": `function z {
  return 0
}
let a = [1, 2, 3, 4]
say a[z() + a.removeAt(0)], instant
say a, instant
exit`,
  "key on a prepared property removes": `function z {
  return 0
}
let o = { rows: [[1, 2], [3, 4]] }
say o.rows[0][z() + o.rows.removeAt(0).length - 2], instant
say o, instant
exit`,
  "deeper key on a prepared path": `function z {
  return 0
}
let a = [[[1], [2]], [[3], [4]]]
say a[0][z()][a.removeAt(0).length - 2], instant
say a[0][z() + 1][0], instant
exit`,
  "reading method on a prepared path, argument removes above it": `function z {
  return 0
}
let a = [[1, 2], [3, 4], [5, 6]]
say a[0].contains(z() + a.removeAt(0)[0]), instant
say a, instant
exit`,
  "get on a prepared path, argument removes above it": `function z {
  return 0
}
let a = [[1, 2], [3, 4], [5, 6]]
say a[0].get(z() + a.removeAt(0).length - 2, default: 9), instant
say a, instant
exit`,
  "changing method on a prepared path, argument removes above it": `function z {
  return 0
}
let a = [[1, 2], [3, 4], [5, 6]]
a[0].add(z() + a.removeAt(0).length)
say a, instant
exit`,
  "method on a deeper prepared path": `function z {
  return 0
}
let o = { rows: [[1, 2], [3, 4]] }
o.rows[0].add(z() + o.rows.removeAt(0).length)
say o, instant
say o.rows[0].contains(z() + o.rows[0].removeAt(0)), instant
exit`,
  "store, key removes above it": `function z {
  return 0
}
let a = [[1, 2], [3, 4], [5, 6]]
a[0][z() + a.removeAt(0).length - 2] = 7
say a, instant
exit`,
  "join of an element, key removes above it": `function z {
  return 0
}
let a = [[1, 2], [3, 4], [5, 6]]
a[0][z() + a.removeAt(0).length - 2] += 7
say a, instant
a[0] += [z() + a.removeAt(0).length]
say a, instant
exit`,
  "join of a property, right side changes it": `function z {
  return 0
}
let o = { n: [1], m: [2] }
o.n += [z() + o.n.removeAt(0)]
say o, instant
o.m += [z(), o.m.length]
say o, instant
exit`,
  "join of a name, right side changes it in place": `function z {
  return 0
}
let a = [1, 2]
a += [z() + a.removeAt(0)]
say a, instant
function f(q) {
  let b = q
  b += [z() + b.removeAt(0), b.length]
  return b
}
say f([4, 5]), instant
exit`,
  "left operand of a plus, right side changes it": `function z {
  return 0
}
let a = [1, 2]
let b = a + [z(), a.removeAt(0)]
say b, instant
say a, instant
exit`,
  "left operand of an equality, right side changes it": `function z {
  return 0
}
let a = [1, 2]
say a == [z() + a.removeAt(0), 2], instant
say a, instant
exit`,
  "left operand of a logic, right side changes it": `function z {
  return 0
}
let o = { ok: true, l: [1] }
function no {
  o.ok = false
  return true
}
say o.ok and no(), instant
let r = [o.ok or no(), o.ok]
say r, instant
exit`,
  "elements before a change": `function z {
  return 0
}
let a = [1, 2]
let b = [a[0], z(), a.removeAt(0), a[0]]
say b, instant
let c = { x: a, y: z(), w: a.removeAt(0), v: a }
say c, instant
exit`,
  "arguments before a change": `function z {
  return 0
}
let a = [3, 1, 2]
function three(x: list[number], y: number, w: list[number]) {
  return "\${x} \${y} \${w}"
}
say three(a, z() + a.removeAt(0), a), instant
say min(a[0], z() + a.removeAt(0)), instant
exit`,
  "template before a change": `function z {
  return 0
}
let a = [3, 1, 2]
say "\${a} \${z()} \${a.removeAt(0)} \${a}", instant
exit`,
  "dict paths": `function z {
  return 0
}
let d = dict{ "a": [1, 2], "b": [3] }
say d["a"][z() + d["a"].removeAt(0) - 1], instant
d["a"].add(z() + d["a"].removeAt(0))
d["b"] += [z() + d["b"].removeAt(0)]
say d, instant
exit`,
  "global paths": `function z {
  return 0
}
global g = [[1, 2], [3, 4], [5, 6]]
say g[0][z() + g.removeAt(0).length - 2], instant
g[0].add(z() + g.removeAt(0).length)
say g, instant
exit`,
  "a failure on a prepared path": `function z {
  return 0
}
let a = [[1, 2], [3, 4]]
say a[0][z() + 7], instant
exit`,
  "a failure in a method on a prepared path": `function z {
  return 0
}
let a = [[1, 2], [3, 4]]
a[0].removeAt(z() + 7)
exit`,
  "a failure in a store on a prepared path": `function z {
  return 0
}
let a = [[1, 2], [3, 4]]
a[0][z() + 7] = 1
exit`,
  "a failure in a join": `function z {
  return 0
}
let a = [[1, 2], [3, 4]]
a[5] += [z()]
exit`,
  "asks in a key": `let a = [[1, 2], [3, 4], [5, 6]]
say a[0][askInteger("n") * 0 + a.removeAt(0).length - 2], instant
a[0].add(askInteger("n") * 0 + a.removeAt(0).length)
say a, instant
exit`,
  "a handle in a function": `let d = 0 s
function go {
  let t = timer async hidden 9 s { }
  t = timer async hidden d { say t.remaining, instant }
  say "in", instant
  wait 1 s
}
go()
exit`,
  "a handle whose duration needs a call": `function z {
  return 0
}
function d {
  return 0 s
}
let t = timer async hidden 9 s { }
t = timer async hidden d() { say t.remaining, instant }
say "next", instant
wait 1 s
exit`,
  "a handle stored in a property": `let d = 0 s
let o = { t: timer async hidden 9 s { } }
o.t = timer async hidden d { say o.t.remaining, instant }
say "next", instant
wait 1 s
exit`,
  "a handle in a join": `let d = 0 s
let l = [timer async hidden 9 s { }]
l += [timer async hidden d { say l.length, instant }]
say "next", instant
wait 1 s
exit`,
  "join of an element's own list, call on the right": `function z {
  return 0
}
let a = [[1], [2]]
a[0] += [z()]
a[z()] += [a[0].length]
say a, instant
exit`,
  "join of a property's own list, removes on the right": `function z {
  return 0
}
let o = { n: [1, 2] }
o.n += [o.n.removeAt(0), z()]
say o, instant
exit`,
  "join of a number element": `function z {
  return 0
}
let a = [1, 2]
a[z()] += a.removeAt(1)
say a, instant
a[0] -= z() + 1
say a, instant
exit`,
  "join in a function on a parameter's part": `function z {
  return 0
}
function f(q) {
  q.n += [z()]
  q.n[0] += q.n.removeAt(1)
  return q
}
say f({ n: [4, 5] }), instant
exit`,
  "a store that draws": `function z {
  return 0
}
let a = [1, 2, 3]
let b = [a.random(), z()]
say b.length, instant
say a.length, instant
exit`,
  "random functions as callees": `say randomInteger(1..=1), instant
let r = [5].random()
say r, instant
exit`,
  "a timer handle's store": `let t = timer async 5 s {
  say "done", instant
}
t.remaining = 0 s
say "after", instant
wait 1 s
exit`,
  "a timer handle's methods": `let t = timer async 5 s {
  say "done", instant
}
t.pause()
t.resume()
say "after", instant
wait 1 s
exit`,
  "fromJson with a default": `let v = fromJson("[1", default: [7])
say v, instant
let w = fromJson("[1, 2]", default: [z()])
say w, instant
function z {
  return 0
}

exit`,
  "get with a default that runs": `function z {
  return 0
}
let a = [[1], [2]]
say a.get(5, default: [z()]), instant
say a.get(1, default: a.removeAt(0)), instant
say a, instant
exit`,
  "get's found entry changed after": `function z {
  return 0
}
let a = [[1], [2]]
let b = a.get(0, default: [z()])
b.add(9)
say a, instant
say b, instant
exit`,
  "late receiver through a path": `function z {
  return 0
}
let a = [[1, 2], [3, 4], [5, 6]]
a[0].add(z() + a.removeAt(0).length)
say a, instant
say a[0].contains(z() + a.removeAt(0).length), instant
exit`,
  "speaker's property read and stored": `speaker mia {
  mood: "calm"
  tags: ["x"]
}
mia.mood = "calm"
mia.tags = ["a"]
mia.mood = "glad"
mia.tags += ["b"]
say "\${mia.mood} \${mia.tags}", instant
exit`,
  "speaker's property default": `speaker mia {
  mood: "calm"
}
speaker mia
say "hello", instant
mia.mood = "x"
say mia.mood, instant
exit`,
  "left of and through a prepared reference": `function z {
  return 0
}
let o = { ok: true }
function no {
  o.ok = false
  return true
}
let r = [o.ok and no(), o.ok, o.ok or no()]
say r, instant
exit`,
  "deferred first key after an extension": `function z {
  return 0
}
let o = { rows: [[1, 2], [3, 4]] }
o.rows[z()][z() + o.rows.removeAt(0).length - 2] += 5
say o, instant
exit`,
};
