// the forms #1241's paste runs pasted (on the head, in full and sampled, and on a mutant offering every form whatever
// fits), each compiled and, where it compiled, analysed: not the paste family's cases (`pasteCases`,
// `tests/helpers/type-core/type-core-paste.ts`) but the programs pasted from them (`paste-clean.json`,
// `paste-mutant.json`, `paste-clean-sample.json`). A form with a compile error was only compiled, without globals.
import { additions, joins } from "./shared/paste-forms.mjs";

export const cases = [
  ["text size at say/t.length", 'let t = "hello"\nsay t.length\nexit\n'],
  ["text size at declaration/t.length", 'let t = "hello"\nlet v = t.length\nsay v\nexit\n'],
  [
    "text size at integer declaration/t.length",
    'let t = "hello"\nlet v: integer = t.length\nexit\n',
  ],
  ["text size at number declaration/t.length", 'let t = "hello"\nlet v: number = t.length\nexit\n'],
  ["text size at sum/t.length", 'let t = "hello"\nsay t.length + 1\nexit\n'],
  ["text size at product/t.length", 'let t = "hello"\nsay 2 * t.length\nexit\n'],
  ["text size at comparison/t.length", 'let t = "hello"\nsay t.length > 2\nexit\n'],
  [
    "text size at integer argument/t.length",
    'let t = "hello"\nfunction count(p: integer) {\n  say p\n}\ncount(t.length)\nexit\n',
  ],
  ["text size at interpolation/t.length", 'let t = "hello"\nsay "${t.length}"\nexit\n'],
  ["text size at count/t.length", 'let t = "hello"\nrepeat t.length {\n  say "x"\n}\nexit\n'],
  [
    "text size at range bound/t.length",
    'let t = "hello"\nfor i in 1..t.length {\n  say i\n}\nexit\n',
  ],
  [
    "text size at untyped argument/t.length",
    'let t = "hello"\nfunction show(p) {\n  say p\n}\nshow(t.length)\nexit\n',
  ],
  [
    "text size at untyped sum argument/t.length",
    'let t = "hello"\nfunction count(p) {\n  return p + 1\n}\nsay count(t.length)\nexit\n',
  ],
  ["text size at divisor/t.length", 'let t = "hello"\nsay 1 / t.length\nexit\n'],
  [
    "text size at interpolation divisor/t.length",
    'let t = "hello"\nsay 1 / toInteger("${t.length}", default: 1)\nexit\n',
  ],
  [
    "nested text size at say/box.label.length",
    'let box = {label: "hello"}\nsay box.label.length\nexit\n',
  ],
  [
    "nested text size at declaration/box.label.length",
    'let box = {label: "hello"}\nlet v = box.label.length\nsay v\nexit\n',
  ],
  [
    "nested text size at integer declaration/box.label.length",
    'let box = {label: "hello"}\nlet v: integer = box.label.length\nexit\n',
  ],
  [
    "nested text size at number declaration/box.label.length",
    'let box = {label: "hello"}\nlet v: number = box.label.length\nexit\n',
  ],
  [
    "nested text size at sum/box.label.length",
    'let box = {label: "hello"}\nsay box.label.length + 1\nexit\n',
  ],
  [
    "nested text size at product/box.label.length",
    'let box = {label: "hello"}\nsay 2 * box.label.length\nexit\n',
  ],
  [
    "nested text size at comparison/box.label.length",
    'let box = {label: "hello"}\nsay box.label.length > 2\nexit\n',
  ],
  [
    "nested text size at integer argument/box.label.length",
    'let box = {label: "hello"}\nfunction count(p: integer) {\n  say p\n}\ncount(box.label.length)\nexit\n',
  ],
  [
    "nested text size at interpolation/box.label.length",
    'let box = {label: "hello"}\nsay "${box.label.length}"\nexit\n',
  ],
  [
    "nested text size at count/box.label.length",
    'let box = {label: "hello"}\nrepeat box.label.length {\n  say "x"\n}\nexit\n',
  ],
  [
    "nested text size at range bound/box.label.length",
    'let box = {label: "hello"}\nfor i in 1..box.label.length {\n  say i\n}\nexit\n',
  ],
  [
    "nested text size at untyped argument/box.label.length",
    'let box = {label: "hello"}\nfunction show(p) {\n  say p\n}\nshow(box.label.length)\nexit\n',
  ],
  [
    "nested text size at untyped sum argument/box.label.length",
    'let box = {label: "hello"}\nfunction count(p) {\n  return p + 1\n}\nsay count(box.label.length)\nexit\n',
  ],
  [
    "nested text size at divisor/box.label.length",
    'let box = {label: "hello"}\nsay 1 / box.label.length\nexit\n',
  ],
  [
    "nested text size at interpolation divisor/box.label.length",
    'let box = {label: "hello"}\nsay 1 / toInteger("${box.label.length}", default: 1)\nexit\n',
  ],
  [
    "element text size at say/items[0].length",
    'let items = ["hello"]\nsay items[0].length\nexit\n',
  ],
  [
    "element text size at declaration/items[0].length",
    'let items = ["hello"]\nlet v = items[0].length\nsay v\nexit\n',
  ],
  [
    "element text size at integer declaration/items[0].length",
    'let items = ["hello"]\nlet v: integer = items[0].length\nexit\n',
  ],
  [
    "element text size at number declaration/items[0].length",
    'let items = ["hello"]\nlet v: number = items[0].length\nexit\n',
  ],
  [
    "element text size at sum/items[0].length",
    'let items = ["hello"]\nsay items[0].length + 1\nexit\n',
  ],
  [
    "element text size at product/items[0].length",
    'let items = ["hello"]\nsay 2 * items[0].length\nexit\n',
  ],
  [
    "element text size at comparison/items[0].length",
    'let items = ["hello"]\nsay items[0].length > 2\nexit\n',
  ],
  [
    "element text size at integer argument/items[0].length",
    'let items = ["hello"]\nfunction count(p: integer) {\n  say p\n}\ncount(items[0].length)\nexit\n',
  ],
  [
    "element text size at interpolation/items[0].length",
    'let items = ["hello"]\nsay "${items[0].length}"\nexit\n',
  ],
  [
    "element text size at count/items[0].length",
    'let items = ["hello"]\nrepeat items[0].length {\n  say "x"\n}\nexit\n',
  ],
  [
    "element text size at range bound/items[0].length",
    'let items = ["hello"]\nfor i in 1..items[0].length {\n  say i\n}\nexit\n',
  ],
  [
    "element text size at untyped argument/items[0].length",
    'let items = ["hello"]\nfunction show(p) {\n  say p\n}\nshow(items[0].length)\nexit\n',
  ],
  [
    "element text size at untyped sum argument/items[0].length",
    'let items = ["hello"]\nfunction count(p) {\n  return p + 1\n}\nsay count(items[0].length)\nexit\n',
  ],
  [
    "element text size at divisor/items[0].length",
    'let items = ["hello"]\nsay 1 / items[0].length\nexit\n',
  ],
  [
    "element text size at interpolation divisor/items[0].length",
    'let items = ["hello"]\nsay 1 / toInteger("${items[0].length}", default: 1)\nexit\n',
  ],
  ["text toUpperCase at say/t.uppercase()", 'let t = "hello"\nsay t.uppercase()\nexit\n'],
  [
    "text toUpperCase at declaration/t.uppercase()",
    'let t = "hello"\nlet v = t.uppercase()\nsay v\nexit\n',
  ],
  [
    "text toUpperCase at string declaration/t.uppercase()",
    'let t = "hello"\nlet v: string = t.uppercase()\nexit\n',
  ],
  [
    "text toUpperCase at text store/t.uppercase()",
    'let t = "hello"\nlet v = "x"\nv = t.uppercase()\nexit\n',
  ],
  [
    "text toUpperCase at text join/t.uppercase()",
    'let t = "hello"\nsay "a" + t.uppercase()\nexit\n',
  ],
  [
    "text toUpperCase at text argument/t.uppercase()",
    'let t = "hello"\nfunction show(p: string) {\n  say p\n}\nshow(t.uppercase())\nexit\n',
  ],
  [
    "text toUpperCase at interpolation/t.uppercase()",
    'let t = "hello"\nsay "${t.uppercase()}"\nexit\n',
  ],
  [
    "text toUpperCase at receiver/t.uppercase()",
    'let t = "hello"\nsay t.uppercase().length\nexit\n',
  ],
  [
    "text toUpperCase at untyped argument/t.uppercase()",
    'let t = "hello"\nfunction show(p) {\n  say p\n}\nshow(t.uppercase())\nexit\n',
  ],
  [
    "text toUpperCase at untyped compound/t.uppercase()",
    'let t = "hello"\nlet v = t.uppercase()\nv += "x"\nsay v\nexit\n',
  ],
  [
    "text toUpperCase at untyped compound argument/t.uppercase()",
    'let t = "hello"\nfunction f(p) {\n  p += "x"\n  say p\n}\nf(t.uppercase())\nexit\n',
  ],
  [
    "text toUpperCase at untyped returned argument/t.uppercase()",
    'let t = "hello"\nfunction id(p) {\n  return p\n}\nlet w: string = id(t.uppercase())\nsay w\nexit\n',
  ],
  [
    "text toUpperCase at interpolation divisor/t.uppercase()",
    'let t = "hello"\nsay 1 / toInteger("${t.uppercase()}", default: 1)\nexit\n',
  ],
  ["text trim at say/t.trim()", 'let t = " hello "\nsay t.trim()\nexit\n'],
  ["text trim at declaration/t.trim()", 'let t = " hello "\nlet v = t.trim()\nsay v\nexit\n'],
  [
    "text trim at string declaration/t.trim()",
    'let t = " hello "\nlet v: string = t.trim()\nexit\n',
  ],
  ["text trim at text store/t.trim()", 'let t = " hello "\nlet v = "x"\nv = t.trim()\nexit\n'],
  ["text trim at text join/t.trim()", 'let t = " hello "\nsay "a" + t.trim()\nexit\n'],
  [
    "text trim at text argument/t.trim()",
    'let t = " hello "\nfunction show(p: string) {\n  say p\n}\nshow(t.trim())\nexit\n',
  ],
  ["text trim at interpolation/t.trim()", 'let t = " hello "\nsay "${t.trim()}"\nexit\n'],
  ["text trim at receiver/t.trim()", 'let t = " hello "\nsay t.trim().length\nexit\n'],
  [
    "text trim at untyped argument/t.trim()",
    'let t = " hello "\nfunction show(p) {\n  say p\n}\nshow(t.trim())\nexit\n',
  ],
  [
    "text trim at untyped returned argument/t.trim()",
    'let t = " hello "\nfunction id(p) {\n  return p\n}\nlet w: string = id(t.trim())\nsay w\nexit\n',
  ],
  [
    "text trim at interpolation divisor/t.trim()",
    'let t = " hello "\nsay 1 / toInteger("${t.trim()}", default: 1)\nexit\n',
  ],
  ["angle degrees at say/toDeg(a)", "let a = 90 deg\nsay toDeg(a)\nexit\n"],
  ["angle degrees at declaration/toDeg(a)", "let a = 90 deg\nlet v = toDeg(a)\nsay v\nexit\n"],
  [
    "angle degrees at number declaration/toDeg(a)",
    "let a = 90 deg\nlet v: number = toDeg(a)\nexit\n",
  ],
  ["angle degrees at sum/toDeg(a)", "let a = 90 deg\nsay toDeg(a) + 1\nexit\n"],
  ["angle degrees at product/toDeg(a)", "let a = 90 deg\nsay 2 * toDeg(a)\nexit\n"],
  ["angle degrees at comparison/toDeg(a)", "let a = 90 deg\nsay toDeg(a) > 2\nexit\n"],
  ["angle degrees at interpolation/toDeg(a)", 'let a = 90 deg\nsay "${toDeg(a)}"\nexit\n'],
  [
    "angle degrees at untyped argument/toDeg(a)",
    "let a = 90 deg\nfunction show(p) {\n  say p\n}\nshow(toDeg(a))\nexit\n",
  ],
  [
    "angle degrees at untyped sum argument/toDeg(a)",
    "let a = 90 deg\nfunction count(p) {\n  return p + 1\n}\nsay count(toDeg(a))\nexit\n",
  ],
  ["angle degrees at divisor/toDeg(a)", "let a = 90 deg\nsay 1 / toDeg(a)\nexit\n"],
  [
    "angle degrees at interpolation divisor/toDeg(a)",
    'let a = 90 deg\nsay 1 / toInteger("${toDeg(a)}", default: 1)\nexit\n',
  ],
  ...joins([
    "say",
    "declaration",
    "string declaration",
    "text store",
    "text join",
    "text argument",
    "interpolation",
    "receiver",
    "untyped argument",
    "untyped returned argument",
    "interpolation divisor",
  ]),
  ...additions((typed) => [
    "say",
    "declaration",
    ...(typed ? [`${typed} declaration`] : []),
    "receiver",
    "untyped argument",
  ]),
  [
    "null element at integer declaration/xs[1] otherwise 0",
    "let xs = [4, null]\nlet v: integer = xs[1] otherwise 0\nexit\n",
  ],
  [
    "null element at sum/(xs[1] otherwise 0)",
    "let xs = [4, null]\nsay (xs[1] otherwise 0) + 1\nexit\n",
  ],
  [
    "null element at product/(xs[1] otherwise 0)",
    "let xs = [4, null]\nsay 2 * (xs[1] otherwise 0)\nexit\n",
  ],
  [
    "null element at comparison/(xs[1] otherwise 0)",
    "let xs = [4, null]\nsay (xs[1] otherwise 0) > 2\nexit\n",
  ],
  [
    "null element at integer argument/xs[1] otherwise 0",
    "let xs = [4, null]\nfunction count(p: integer) {\n  say p\n}\ncount(xs[1] otherwise 0)\nexit\n",
  ],
  [
    "null element at count/xs[1] otherwise 0",
    'let xs = [4, null]\nrepeat xs[1] otherwise 0 {\n  say "x"\n}\nexit\n',
  ],
  [
    'null element\'s length at say/(xs[1] otherwise "")',
    'let xs = ["ab", null]\nsay (xs[1] otherwise "").length\nexit\n',
  ],
  [
    'null element\'s length at integer declaration/(xs[1] otherwise "")',
    'let xs = ["ab", null]\nlet v: integer = (xs[1] otherwise "").length\nexit\n',
  ],
  [
    'null element\'s length at sum/(xs[1] otherwise "")',
    'let xs = ["ab", null]\nsay (xs[1] otherwise "").length + 1\nexit\n',
  ],
  [
    'null element\'s length at integer argument/(xs[1] otherwise "")',
    'let xs = ["ab", null]\nfunction count(p: integer) {\n  say p\n}\ncount((xs[1] otherwise "").length)\nexit\n',
  ],
  [
    'null element\'s length at count/(xs[1] otherwise "")',
    'let xs = ["ab", null]\nrepeat (xs[1] otherwise "").length {\n  say "x"\n}\nexit\n',
  ],
  [
    'null element\'s length at untyped argument/(xs[1] otherwise "")',
    'let xs = ["ab", null]\nfunction show(p) {\n  say p\n}\nshow((xs[1] otherwise "").length)\nexit\n',
  ],
  [
    "3 into duration declaration/3 s",
    'let n = 2\nlet s = "2026-10-28"\nlet p: duration = 3 s\nexit\n',
  ],
  [
    "n + 1 into duration declaration/(n + 1) s",
    'let n = 2\nlet s = "2026-10-28"\nlet p: duration = (n + 1) s\nexit\n',
  ],
  [
    "-3 into duration declaration/(-3) s",
    'let n = 2\nlet s = "2026-10-28"\nlet p: duration = (-3) s\nexit\n',
  ],
  [
    "1.5 into duration declaration/1.5 s",
    'let n = 2\nlet s = "2026-10-28"\nlet p: duration = 1.5 s\nexit\n',
  ],
  [
    "3 into duration assignment/3 s",
    'let n = 2\nlet s = "2026-10-28"\nlet p: duration = 1 s\np = 3 s\nexit\n',
  ],
  [
    "n + 1 into duration assignment/(n + 1) s",
    'let n = 2\nlet s = "2026-10-28"\nlet p: duration = 1 s\np = (n + 1) s\nexit\n',
  ],
  [
    "-3 into duration assignment/(-3) s",
    'let n = 2\nlet s = "2026-10-28"\nlet p: duration = 1 s\np = (-3) s\nexit\n',
  ],
  [
    "1.5 into duration assignment/1.5 s",
    'let n = 2\nlet s = "2026-10-28"\nlet p: duration = 1 s\np = 1.5 s\nexit\n',
  ],
  [
    "3 into property/3 s",
    'let n = 2\nlet s = "2026-10-28"\nlet box = {p: 1 s}\nbox.p = 3 s\nexit\n',
  ],
  [
    "n + 1 into property/(n + 1) s",
    'let n = 2\nlet s = "2026-10-28"\nlet box = {p: 1 s}\nbox.p = (n + 1) s\nexit\n',
  ],
  [
    "-3 into property/(-3) s",
    'let n = 2\nlet s = "2026-10-28"\nlet box = {p: 1 s}\nbox.p = (-3) s\nexit\n',
  ],
  [
    "1.5 into property/1.5 s",
    'let n = 2\nlet s = "2026-10-28"\nlet box = {p: 1 s}\nbox.p = 1.5 s\nexit\n',
  ],
  [
    "3 into duration element/3 s",
    'let n = 2\nlet s = "2026-10-28"\nlet ps: list[duration] = [1 s]\nps.add(3 s)\nexit\n',
  ],
  [
    "n + 1 into duration element/(n + 1) s",
    'let n = 2\nlet s = "2026-10-28"\nlet ps: list[duration] = [1 s]\nps.add((n + 1) s)\nexit\n',
  ],
  [
    "-3 into duration element/(-3) s",
    'let n = 2\nlet s = "2026-10-28"\nlet ps: list[duration] = [1 s]\nps.add((-3) s)\nexit\n',
  ],
  [
    "1.5 into duration element/1.5 s",
    'let n = 2\nlet s = "2026-10-28"\nlet ps: list[duration] = [1 s]\nps.add(1.5 s)\nexit\n',
  ],
  [
    "3 into duration argument/3 s",
    'let n = 2\nlet s = "2026-10-28"\nfunction use(p: duration) {\n  say p\n}\nuse(3 s)\nexit\n',
  ],
  [
    "n + 1 into duration argument/(n + 1) s",
    'let n = 2\nlet s = "2026-10-28"\nfunction use(p: duration) {\n  say p\n}\nuse((n + 1) s)\nexit\n',
  ],
  [
    "-3 into duration argument/(-3) s",
    'let n = 2\nlet s = "2026-10-28"\nfunction use(p: duration) {\n  say p\n}\nuse((-3) s)\nexit\n',
  ],
  [
    "1.5 into duration argument/1.5 s",
    'let n = 2\nlet s = "2026-10-28"\nfunction use(p: duration) {\n  say p\n}\nuse(1.5 s)\nexit\n',
  ],
  [
    "90 into angle declaration/90 deg",
    'let n = 2\nlet s = "2026-10-28"\nlet p: angle = 90 deg\nexit\n',
  ],
  [
    "n into angle declaration/n deg",
    'let n = 2\nlet s = "2026-10-28"\nlet p: angle = n deg\nexit\n',
  ],
  [
    "90 into angle assignment/90 deg",
    'let n = 2\nlet s = "2026-10-28"\nlet p: angle = 1 deg\np = 90 deg\nexit\n',
  ],
  [
    "n into angle assignment/n deg",
    'let n = 2\nlet s = "2026-10-28"\nlet p: angle = 1 deg\np = n deg\nexit\n',
  ],
  [
    "90 into property/90 deg",
    'let n = 2\nlet s = "2026-10-28"\nlet box = {p: 1 deg}\nbox.p = 90 deg\nexit\n',
  ],
  [
    "n into property/n deg",
    'let n = 2\nlet s = "2026-10-28"\nlet box = {p: 1 deg}\nbox.p = n deg\nexit\n',
  ],
  [
    "90 into angle element/90 deg",
    'let n = 2\nlet s = "2026-10-28"\nlet ps: list[angle] = [1 deg]\nps.add(90 deg)\nexit\n',
  ],
  [
    "n into angle element/n deg",
    'let n = 2\nlet s = "2026-10-28"\nlet ps: list[angle] = [1 deg]\nps.add(n deg)\nexit\n',
  ],
  [
    "90 into angle argument/90 deg",
    'let n = 2\nlet s = "2026-10-28"\nfunction use(p: angle) {\n  say p\n}\nuse(90 deg)\nexit\n',
  ],
  [
    "n into angle argument/n deg",
    'let n = 2\nlet s = "2026-10-28"\nfunction use(p: angle) {\n  say p\n}\nuse(n deg)\nexit\n',
  ],
  [
    '"2026-10-28" into date declaration/toDate("2026-10-28")',
    'let n = 2\nlet s = "2026-10-28"\nlet p: date = toDate("2026-10-28")\nexit\n',
  ],
  [
    '"2026-10-28" into date assignment/toDate("2026-10-28")',
    'let n = 2\nlet s = "2026-10-28"\nlet p: date = toDate("2026-01-01")\np = toDate("2026-10-28")\nexit\n',
  ],
  [
    '"2026-10-28" into property/toDate("2026-10-28")',
    'let n = 2\nlet s = "2026-10-28"\nlet box = {p: toDate("2026-01-01")}\nbox.p = toDate("2026-10-28")\nexit\n',
  ],
  [
    '"2026-10-28" into date argument/toDate("2026-10-28")',
    'let n = 2\nlet s = "2026-10-28"\nfunction use(p: date) {\n  say p\n}\nuse(toDate("2026-10-28"))\nexit\n',
  ],
  [
    '"10:30" into time declaration/toTime("10:30")',
    'let n = 2\nlet s = "2026-10-28"\nlet p: time = toTime("10:30")\nexit\n',
  ],
  [
    '"10:30" into time assignment/toTime("10:30")',
    'let n = 2\nlet s = "2026-10-28"\nlet p: time = toTime("10:00")\np = toTime("10:30")\nexit\n',
  ],
  [
    '"10:30" into property/toTime("10:30")',
    'let n = 2\nlet s = "2026-10-28"\nlet box = {p: toTime("10:00")}\nbox.p = toTime("10:30")\nexit\n',
  ],
  [
    '"10:30" into time argument/toTime("10:30")',
    'let n = 2\nlet s = "2026-10-28"\nfunction use(p: time) {\n  say p\n}\nuse(toTime("10:30"))\nexit\n',
  ],
  [
    'n into string declaration/"${n}"',
    'let n = 2\nlet s = "2026-10-28"\nlet p: string = "${n}"\nexit\n',
  ],
  [
    'n into string assignment/"${n}"',
    'let n = 2\nlet s = "2026-10-28"\nlet p: string = "x"\np = "${n}"\nexit\n',
  ],
  [
    'n into property/"${n}"',
    'let n = 2\nlet s = "2026-10-28"\nlet box = {p: "x"}\nbox.p = "${n}"\nexit\n',
  ],
  [
    'n into string argument/"${n}"',
    'let n = 2\nlet s = "2026-10-28"\nfunction use(p: string) {\n  say p\n}\nuse("${n}")\nexit\n',
  ],
  [
    "text size at string declaration/t.length",
    'let t = "hello"\nlet v: string = t.length\nexit\n',
    [],
  ],
  [
    "text size at boolean declaration/t.length",
    'let t = "hello"\nlet v: boolean = t.length\nexit\n',
    [],
  ],
  [
    "text size at list[string] declaration/t.length",
    'let t = "hello"\nlet v: list[string] = t.length\nexit\n',
    [],
  ],
  [
    "text size at list[integer] declaration/t.length",
    'let t = "hello"\nlet v: list[integer] = t.length\nexit\n',
    [],
  ],
  ["text size at text store/t.length", 'let t = "hello"\nlet v = "x"\nv = t.length\nexit\n', []],
  ["text size at text join/t.length", 'let t = "hello"\nsay "a" + t.length\nexit\n', []],
  ["text size at negation/t.length", 'let t = "hello"\nsay not t.length\nexit\n', []],
  ["text size at logic/t.length", 'let t = "hello"\nsay t.length and true\nexit\n', []],
  [
    "text size at text argument/t.length",
    'let t = "hello"\nfunction show(p: string) {\n  say p\n}\nshow(t.length)\nexit\n',
    [],
  ],
  ["text size at condition/t.length", 'let t = "hello"\nif t.length {\n  say "yes"\n}\nexit\n', []],
  ["text size at element/t.length", 'let t = "hello"\nlet ws = [t.length]\nsay ws.length\nexit\n'],
  ["text size at receiver/t.length", 'let t = "hello"\nsay t.length.length\nexit\n', []],
  ["text size at wait/t.length", 'let t = "hello"\nwait t.length\nexit\n', []],
  [
    "text size at iteration/t.length",
    'let t = "hello"\nfor v in t.length {\n  say v\n}\nexit\n',
    [],
  ],
  [
    "text size at object store/t.length",
    'let t = "hello"\nlet o = {n: "x"}\no = t.length\nexit\n',
    [],
  ],
  [
    "text size at untyped variable's trim/t.length",
    'let t = "hello"\nlet v = t.length\nsay v.trim()\nexit\n',
    [],
  ],
  [
    "text size at untyped trim argument/t.length",
    'let t = "hello"\nfunction use(p) {\n  say p.trim()\n}\nuse(t.length)\nexit\n',
  ],
  [
    "text size at untyped compound/t.length",
    'let t = "hello"\nlet v = t.length\nv += "x"\nsay v\nexit\n',
    [],
  ],
  [
    "text size at untyped compound argument/t.length",
    'let t = "hello"\nfunction f(p) {\n  p += "x"\n  say p\n}\nf(t.length)\nexit\n',
  ],
  [
    "text size at fallback/t.length",
    'let t = "hello"\nlet n: integer? = null\nsay n otherwise t.length\nexit\n',
  ],
  [
    "text size at default/t.length",
    'let t = "hello"\nlet ys = ["x"]\nsay ys.get(9, default: t.length)\nexit\n',
  ],
  [
    "text size at untyped returned argument/t.length",
    'let t = "hello"\nfunction id(p) {\n  return p\n}\nlet w: string = id(t.length)\nsay w\nexit\n',
  ],
  ["text size at literal divisor/t.length", 'let t = "hello"\nsay 1 / [t.length][0]\nexit\n'],
  ["text size at property divisor/t.length", 'let t = "hello"\nsay 1 / ({n: t.length}).n\nexit\n'],
  [
    "nested text size at string declaration/box.label.length",
    'let box = {label: "hello"}\nlet v: string = box.label.length\nexit\n',
    [],
  ],
  [
    "nested text size at boolean declaration/box.label.length",
    'let box = {label: "hello"}\nlet v: boolean = box.label.length\nexit\n',
    [],
  ],
  [
    "nested text size at list[string] declaration/box.label.length",
    'let box = {label: "hello"}\nlet v: list[string] = box.label.length\nexit\n',
    [],
  ],
  [
    "nested text size at list[integer] declaration/box.label.length",
    'let box = {label: "hello"}\nlet v: list[integer] = box.label.length\nexit\n',
    [],
  ],
  [
    "nested text size at text store/box.label.length",
    'let box = {label: "hello"}\nlet v = "x"\nv = box.label.length\nexit\n',
    [],
  ],
  [
    "nested text size at text join/box.label.length",
    'let box = {label: "hello"}\nsay "a" + box.label.length\nexit\n',
    [],
  ],
  [
    "nested text size at negation/box.label.length",
    'let box = {label: "hello"}\nsay not box.label.length\nexit\n',
    [],
  ],
  [
    "nested text size at logic/box.label.length",
    'let box = {label: "hello"}\nsay box.label.length and true\nexit\n',
    [],
  ],
  [
    "nested text size at text argument/box.label.length",
    'let box = {label: "hello"}\nfunction show(p: string) {\n  say p\n}\nshow(box.label.length)\nexit\n',
    [],
  ],
  [
    "nested text size at condition/box.label.length",
    'let box = {label: "hello"}\nif box.label.length {\n  say "yes"\n}\nexit\n',
    [],
  ],
  [
    "nested text size at element/box.label.length",
    'let box = {label: "hello"}\nlet ws = [box.label.length]\nsay ws.length\nexit\n',
  ],
  [
    "nested text size at receiver/box.label.length",
    'let box = {label: "hello"}\nsay box.label.length.length\nexit\n',
    [],
  ],
  [
    "nested text size at wait/box.label.length",
    'let box = {label: "hello"}\nwait box.label.length\nexit\n',
    [],
  ],
  [
    "nested text size at iteration/box.label.length",
    'let box = {label: "hello"}\nfor v in box.label.length {\n  say v\n}\nexit\n',
    [],
  ],
  [
    "nested text size at object store/box.label.length",
    'let box = {label: "hello"}\nlet o = {n: "x"}\no = box.label.length\nexit\n',
    [],
  ],
  [
    "nested text size at untyped variable's trim/box.label.length",
    'let box = {label: "hello"}\nlet v = box.label.length\nsay v.trim()\nexit\n',
    [],
  ],
  [
    "nested text size at untyped trim argument/box.label.length",
    'let box = {label: "hello"}\nfunction use(p) {\n  say p.trim()\n}\nuse(box.label.length)\nexit\n',
  ],
  [
    "nested text size at untyped compound/box.label.length",
    'let box = {label: "hello"}\nlet v = box.label.length\nv += "x"\nsay v\nexit\n',
    [],
  ],
  [
    "nested text size at untyped compound argument/box.label.length",
    'let box = {label: "hello"}\nfunction f(p) {\n  p += "x"\n  say p\n}\nf(box.label.length)\nexit\n',
  ],
  [
    "nested text size at fallback/box.label.length",
    'let box = {label: "hello"}\nlet n: integer? = null\nsay n otherwise box.label.length\nexit\n',
  ],
  [
    "nested text size at default/box.label.length",
    'let box = {label: "hello"}\nlet ys = ["x"]\nsay ys.get(9, default: box.label.length)\nexit\n',
  ],
  [
    "nested text size at untyped returned argument/box.label.length",
    'let box = {label: "hello"}\nfunction id(p) {\n  return p\n}\nlet w: string = id(box.label.length)\nsay w\nexit\n',
  ],
  [
    "nested text size at literal divisor/box.label.length",
    'let box = {label: "hello"}\nsay 1 / [box.label.length][0]\nexit\n',
  ],
  [
    "nested text size at property divisor/box.label.length",
    'let box = {label: "hello"}\nsay 1 / ({n: box.label.length}).n\nexit\n',
  ],
  [
    "element text size at string declaration/items[0].length",
    'let items = ["hello"]\nlet v: string = items[0].length\nexit\n',
    [],
  ],
  [
    "element text size at boolean declaration/items[0].length",
    'let items = ["hello"]\nlet v: boolean = items[0].length\nexit\n',
    [],
  ],
  [
    "element text size at list[string] declaration/items[0].length",
    'let items = ["hello"]\nlet v: list[string] = items[0].length\nexit\n',
    [],
  ],
  [
    "element text size at list[integer] declaration/items[0].length",
    'let items = ["hello"]\nlet v: list[integer] = items[0].length\nexit\n',
    [],
  ],
  [
    "element text size at text store/items[0].length",
    'let items = ["hello"]\nlet v = "x"\nv = items[0].length\nexit\n',
    [],
  ],
  [
    "element text size at text join/items[0].length",
    'let items = ["hello"]\nsay "a" + items[0].length\nexit\n',
    [],
  ],
  [
    "element text size at negation/items[0].length",
    'let items = ["hello"]\nsay not items[0].length\nexit\n',
    [],
  ],
  [
    "element text size at logic/items[0].length",
    'let items = ["hello"]\nsay items[0].length and true\nexit\n',
    [],
  ],
  [
    "element text size at text argument/items[0].length",
    'let items = ["hello"]\nfunction show(p: string) {\n  say p\n}\nshow(items[0].length)\nexit\n',
    [],
  ],
  [
    "element text size at condition/items[0].length",
    'let items = ["hello"]\nif items[0].length {\n  say "yes"\n}\nexit\n',
    [],
  ],
  [
    "element text size at element/items[0].length",
    'let items = ["hello"]\nlet ws = [items[0].length]\nsay ws.length\nexit\n',
  ],
  [
    "element text size at receiver/items[0].length",
    'let items = ["hello"]\nsay items[0].length.length\nexit\n',
    [],
  ],
  [
    "element text size at wait/items[0].length",
    'let items = ["hello"]\nwait items[0].length\nexit\n',
    [],
  ],
  [
    "element text size at iteration/items[0].length",
    'let items = ["hello"]\nfor v in items[0].length {\n  say v\n}\nexit\n',
    [],
  ],
  [
    "element text size at object store/items[0].length",
    'let items = ["hello"]\nlet o = {n: "x"}\no = items[0].length\nexit\n',
    [],
  ],
  [
    "element text size at untyped variable's trim/items[0].length",
    'let items = ["hello"]\nlet v = items[0].length\nsay v.trim()\nexit\n',
    [],
  ],
  [
    "element text size at untyped trim argument/items[0].length",
    'let items = ["hello"]\nfunction use(p) {\n  say p.trim()\n}\nuse(items[0].length)\nexit\n',
  ],
  [
    "element text size at untyped compound/items[0].length",
    'let items = ["hello"]\nlet v = items[0].length\nv += "x"\nsay v\nexit\n',
    [],
  ],
  [
    "element text size at untyped compound argument/items[0].length",
    'let items = ["hello"]\nfunction f(p) {\n  p += "x"\n  say p\n}\nf(items[0].length)\nexit\n',
  ],
  [
    "element text size at fallback/items[0].length",
    'let items = ["hello"]\nlet n: integer? = null\nsay n otherwise items[0].length\nexit\n',
  ],
  [
    "element text size at default/items[0].length",
    'let items = ["hello"]\nlet ys = ["x"]\nsay ys.get(9, default: items[0].length)\nexit\n',
  ],
  [
    "element text size at untyped returned argument/items[0].length",
    'let items = ["hello"]\nfunction id(p) {\n  return p\n}\nlet w: string = id(items[0].length)\nsay w\nexit\n',
  ],
  [
    "element text size at literal divisor/items[0].length",
    'let items = ["hello"]\nsay 1 / [items[0].length][0]\nexit\n',
  ],
  [
    "element text size at property divisor/items[0].length",
    'let items = ["hello"]\nsay 1 / ({n: items[0].length}).n\nexit\n',
  ],
  [
    "text toUpperCase at integer declaration/t.uppercase()",
    'let t = "hello"\nlet v: integer = t.uppercase()\nexit\n',
    [],
  ],
  [
    "text toUpperCase at number declaration/t.uppercase()",
    'let t = "hello"\nlet v: number = t.uppercase()\nexit\n',
    [],
  ],
  [
    "text toUpperCase at boolean declaration/t.uppercase()",
    'let t = "hello"\nlet v: boolean = t.uppercase()\nexit\n',
    [],
  ],
  [
    "text toUpperCase at list[string] declaration/t.uppercase()",
    'let t = "hello"\nlet v: list[string] = t.uppercase()\nexit\n',
    [],
  ],
  [
    "text toUpperCase at list[integer] declaration/t.uppercase()",
    'let t = "hello"\nlet v: list[integer] = t.uppercase()\nexit\n',
    [],
  ],
  ["text toUpperCase at sum/t.uppercase()", 'let t = "hello"\nsay t.uppercase() + 1\nexit\n', []],
  [
    "text toUpperCase at product/t.uppercase()",
    'let t = "hello"\nsay 2 * t.uppercase()\nexit\n',
    [],
  ],
  [
    "text toUpperCase at comparison/t.uppercase()",
    'let t = "hello"\nsay t.uppercase() > 2\nexit\n',
    [],
  ],
  [
    "text toUpperCase at negation/t.uppercase()",
    'let t = "hello"\nsay not t.uppercase()\nexit\n',
    [],
  ],
  [
    "text toUpperCase at logic/t.uppercase()",
    'let t = "hello"\nsay t.uppercase() and true\nexit\n',
    [],
  ],
  [
    "text toUpperCase at integer argument/t.uppercase()",
    'let t = "hello"\nfunction count(p: integer) {\n  say p\n}\ncount(t.uppercase())\nexit\n',
    [],
  ],
  [
    "text toUpperCase at condition/t.uppercase()",
    'let t = "hello"\nif t.uppercase() {\n  say "yes"\n}\nexit\n',
    [],
  ],
  [
    "text toUpperCase at element/t.uppercase()",
    'let t = "hello"\nlet ws = [t.uppercase()]\nsay ws.length\nexit\n',
  ],
  [
    "text toUpperCase at count/t.uppercase()",
    'let t = "hello"\nrepeat t.uppercase() {\n  say "x"\n}\nexit\n',
    [],
  ],
  ["text toUpperCase at wait/t.uppercase()", 'let t = "hello"\nwait t.uppercase()\nexit\n', []],
  [
    "text toUpperCase at iteration/t.uppercase()",
    'let t = "hello"\nfor v in t.uppercase() {\n  say v\n}\nexit\n',
    [],
  ],
  [
    "text toUpperCase at range bound/t.uppercase()",
    'let t = "hello"\nfor i in 1..t.uppercase() {\n  say i\n}\nexit\n',
    [],
  ],
  [
    "text toUpperCase at object store/t.uppercase()",
    'let t = "hello"\nlet o = {n: "x"}\no = t.uppercase()\nexit\n',
    [],
  ],
  [
    "text toUpperCase at untyped variable's trim/t.uppercase()",
    'let t = "hello"\nlet v = t.uppercase()\nsay v.trim()\nexit\n',
  ],
  [
    "text toUpperCase at untyped trim argument/t.uppercase()",
    'let t = "hello"\nfunction use(p) {\n  say p.trim()\n}\nuse(t.uppercase())\nexit\n',
  ],
  [
    "text toUpperCase at untyped sum argument/t.uppercase()",
    'let t = "hello"\nfunction count(p) {\n  return p + 1\n}\nsay count(t.uppercase())\nexit\n',
  ],
  [
    "text toUpperCase at fallback/t.uppercase()",
    'let t = "hello"\nlet n: integer? = null\nsay n otherwise t.uppercase()\nexit\n',
  ],
  [
    "text toUpperCase at default/t.uppercase()",
    'let t = "hello"\nlet ys = ["x"]\nsay ys.get(9, default: t.uppercase())\nexit\n',
  ],
  [
    "text toUpperCase at divisor/t.uppercase()",
    'let t = "hello"\nsay 1 / t.uppercase()\nexit\n',
    [],
  ],
  [
    "text toUpperCase at literal divisor/t.uppercase()",
    'let t = "hello"\nsay 1 / [t.uppercase()][0]\nexit\n',
    [],
  ],
  [
    "text toUpperCase at property divisor/t.uppercase()",
    'let t = "hello"\nsay 1 / ({n: t.uppercase()}).n\nexit\n',
    [],
  ],
  [
    "text trim at integer declaration/t.trim()",
    'let t = " hello "\nlet v: integer = t.trim()\nexit\n',
    [],
  ],
  [
    "text trim at number declaration/t.trim()",
    'let t = " hello "\nlet v: number = t.trim()\nexit\n',
    [],
  ],
  [
    "text trim at boolean declaration/t.trim()",
    'let t = " hello "\nlet v: boolean = t.trim()\nexit\n',
    [],
  ],
  [
    "text trim at list[string] declaration/t.trim()",
    'let t = " hello "\nlet v: list[string] = t.trim()\nexit\n',
    [],
  ],
  [
    "text trim at list[integer] declaration/t.trim()",
    'let t = " hello "\nlet v: list[integer] = t.trim()\nexit\n',
    [],
  ],
  ["text trim at sum/t.trim()", 'let t = " hello "\nsay t.trim() + 1\nexit\n', []],
  ["text trim at product/t.trim()", 'let t = " hello "\nsay 2 * t.trim()\nexit\n', []],
  ["text trim at comparison/t.trim()", 'let t = " hello "\nsay t.trim() > 2\nexit\n', []],
  ["text trim at negation/t.trim()", 'let t = " hello "\nsay not t.trim()\nexit\n', []],
  ["text trim at logic/t.trim()", 'let t = " hello "\nsay t.trim() and true\nexit\n', []],
  [
    "text trim at integer argument/t.trim()",
    'let t = " hello "\nfunction count(p: integer) {\n  say p\n}\ncount(t.trim())\nexit\n',
    [],
  ],
  [
    "text trim at condition/t.trim()",
    'let t = " hello "\nif t.trim() {\n  say "yes"\n}\nexit\n',
    [],
  ],
  [
    "text trim at element/t.trim()",
    'let t = " hello "\nlet ws = [t.trim()]\nsay ws.length\nexit\n',
  ],
  ["text trim at count/t.trim()", 'let t = " hello "\nrepeat t.trim() {\n  say "x"\n}\nexit\n', []],
  ["text trim at wait/t.trim()", 'let t = " hello "\nwait t.trim()\nexit\n', []],
  [
    "text trim at iteration/t.trim()",
    'let t = " hello "\nfor v in t.trim() {\n  say v\n}\nexit\n',
    [],
  ],
  [
    "text trim at range bound/t.trim()",
    'let t = " hello "\nfor i in 1..t.trim() {\n  say i\n}\nexit\n',
    [],
  ],
  [
    "text trim at object store/t.trim()",
    'let t = " hello "\nlet o = {n: "x"}\no = t.trim()\nexit\n',
    [],
  ],
  [
    "text trim at untyped variable's trim/t.trim()",
    'let t = " hello "\nlet v = t.trim()\nsay v.trim()\nexit\n',
  ],
  [
    "text trim at untyped trim argument/t.trim()",
    'let t = " hello "\nfunction use(p) {\n  say p.trim()\n}\nuse(t.trim())\nexit\n',
  ],
  [
    "text trim at untyped sum argument/t.trim()",
    'let t = " hello "\nfunction count(p) {\n  return p + 1\n}\nsay count(t.trim())\nexit\n',
  ],
  [
    "text trim at untyped compound/t.trim()",
    'let t = " hello "\nlet v = t.trim()\nv += "x"\nsay v\nexit\n',
  ],
  [
    "text trim at untyped compound argument/t.trim()",
    'let t = " hello "\nfunction f(p) {\n  p += "x"\n  say p\n}\nf(t.trim())\nexit\n',
  ],
  [
    "text trim at fallback/t.trim()",
    'let t = " hello "\nlet n: integer? = null\nsay n otherwise t.trim()\nexit\n',
  ],
  [
    "text trim at default/t.trim()",
    'let t = " hello "\nlet ys = ["x"]\nsay ys.get(9, default: t.trim())\nexit\n',
  ],
  ["text trim at divisor/t.trim()", 'let t = " hello "\nsay 1 / t.trim()\nexit\n', []],
  ["text trim at literal divisor/t.trim()", 'let t = " hello "\nsay 1 / [t.trim()][0]\nexit\n', []],
  [
    "text trim at property divisor/t.trim()",
    'let t = " hello "\nsay 1 / ({n: t.trim()}).n\nexit\n',
    [],
  ],
  [
    "angle degrees at string declaration/toDeg(a)",
    "let a = 90 deg\nlet v: string = toDeg(a)\nexit\n",
    [],
  ],
  [
    "angle degrees at integer declaration/toDeg(a)",
    "let a = 90 deg\nlet v: integer = toDeg(a)\nexit\n",
    [],
  ],
  [
    "angle degrees at boolean declaration/toDeg(a)",
    "let a = 90 deg\nlet v: boolean = toDeg(a)\nexit\n",
    [],
  ],
  [
    "angle degrees at list[string] declaration/toDeg(a)",
    "let a = 90 deg\nlet v: list[string] = toDeg(a)\nexit\n",
    [],
  ],
  [
    "angle degrees at list[integer] declaration/toDeg(a)",
    "let a = 90 deg\nlet v: list[integer] = toDeg(a)\nexit\n",
    [],
  ],
  ["angle degrees at text store/toDeg(a)", 'let a = 90 deg\nlet v = "x"\nv = toDeg(a)\nexit\n', []],
  ["angle degrees at text join/toDeg(a)", 'let a = 90 deg\nsay "a" + toDeg(a)\nexit\n', []],
  ["angle degrees at negation/toDeg(a)", "let a = 90 deg\nsay not toDeg(a)\nexit\n", []],
  ["angle degrees at logic/toDeg(a)", "let a = 90 deg\nsay toDeg(a) and true\nexit\n", []],
  [
    "angle degrees at text argument/toDeg(a)",
    "let a = 90 deg\nfunction show(p: string) {\n  say p\n}\nshow(toDeg(a))\nexit\n",
    [],
  ],
  [
    "angle degrees at integer argument/toDeg(a)",
    "let a = 90 deg\nfunction count(p: integer) {\n  say p\n}\ncount(toDeg(a))\nexit\n",
    [],
  ],
  [
    "angle degrees at condition/toDeg(a)",
    'let a = 90 deg\nif toDeg(a) {\n  say "yes"\n}\nexit\n',
    [],
  ],
  [
    "angle degrees at element/toDeg(a)",
    "let a = 90 deg\nlet ws = [toDeg(a)]\nsay ws.length\nexit\n",
  ],
  ["angle degrees at receiver/toDeg(a)", "let a = 90 deg\nsay toDeg(a).length\nexit\n", []],
  [
    "angle degrees at count/toDeg(a)",
    'let a = 90 deg\nrepeat toDeg(a) {\n  say "x"\n}\nexit\n',
    [],
  ],
  ["angle degrees at wait/toDeg(a)", "let a = 90 deg\nwait toDeg(a)\nexit\n", []],
  [
    "angle degrees at iteration/toDeg(a)",
    "let a = 90 deg\nfor v in toDeg(a) {\n  say v\n}\nexit\n",
    [],
  ],
  [
    "angle degrees at range bound/toDeg(a)",
    "let a = 90 deg\nfor i in 1..toDeg(a) {\n  say i\n}\nexit\n",
    [],
  ],
  [
    "angle degrees at object store/toDeg(a)",
    'let a = 90 deg\nlet o = {n: "x"}\no = toDeg(a)\nexit\n',
    [],
  ],
  [
    "angle degrees at untyped variable's trim/toDeg(a)",
    "let a = 90 deg\nlet v = toDeg(a)\nsay v.trim()\nexit\n",
    [],
  ],
  [
    "angle degrees at untyped trim argument/toDeg(a)",
    "let a = 90 deg\nfunction use(p) {\n  say p.trim()\n}\nuse(toDeg(a))\nexit\n",
  ],
  [
    "angle degrees at untyped compound/toDeg(a)",
    'let a = 90 deg\nlet v = toDeg(a)\nv += "x"\nsay v\nexit\n',
    [],
  ],
  [
    "angle degrees at untyped compound argument/toDeg(a)",
    'let a = 90 deg\nfunction f(p) {\n  p += "x"\n  say p\n}\nf(toDeg(a))\nexit\n',
  ],
  [
    "angle degrees at fallback/toDeg(a)",
    "let a = 90 deg\nlet n: integer? = null\nsay n otherwise toDeg(a)\nexit\n",
  ],
  [
    "angle degrees at default/toDeg(a)",
    'let a = 90 deg\nlet ys = ["x"]\nsay ys.get(9, default: toDeg(a))\nexit\n',
  ],
  [
    "angle degrees at untyped returned argument/toDeg(a)",
    "let a = 90 deg\nfunction id(p) {\n  return p\n}\nlet w: string = id(toDeg(a))\nsay w\nexit\n",
  ],
  ["angle degrees at literal divisor/toDeg(a)", "let a = 90 deg\nsay 1 / [toDeg(a)][0]\nexit\n"],
  [
    "angle degrees at property divisor/toDeg(a)",
    "let a = 90 deg\nsay 1 / ({n: toDeg(a)}).n\nexit\n",
  ],
  ...joins(
    [
      "integer declaration",
      "number declaration",
      "boolean declaration",
      "list[string] declaration",
      "list[integer] declaration",
      "sum",
      "product",
      "comparison",
      "negation",
      "logic",
      "integer argument",
      "condition",
      "element",
      "count",
      "wait",
      "iteration",
      "range bound",
      "object store",
      "untyped variable's trim",
      "untyped trim argument",
      "untyped sum argument",
      "untyped compound",
      "untyped compound argument",
      "fallback",
      "default",
      "divisor",
      "literal divisor",
      "property divisor",
    ],
    true,
  ),
  ...additions(
    () => [
      "string declaration",
      "integer declaration",
      "number declaration",
      "boolean declaration",
      "text store",
      "sum",
      "product",
      "text join",
      "text argument",
      "integer argument",
      "object store",
      "untyped variable's trim",
      "untyped trim argument",
      "untyped sum argument",
      "untyped returned argument",
      "divisor",
    ],
    true,
  ),
];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["node paste.mjs head paste-clean.json", "R/astra-m4-i1241-review/paste-group.sh:5"],
    [
      "node paste.mjs mutant paste-mutant.json full mutant",
      "R/astra-m4-i1241-review/paste-group.sh:12",
    ],
    [
      "node paste.mjs head paste-clean-sample.json sample",
      "R/astra-m4-i1241-review/paste-group.sh:13",
    ],
  ],
  sources: 945,
  sha256: "241df1e0fae69f72b4de9580262ad3242bed39e1ac674cd717fb78f72693f98a",
};
