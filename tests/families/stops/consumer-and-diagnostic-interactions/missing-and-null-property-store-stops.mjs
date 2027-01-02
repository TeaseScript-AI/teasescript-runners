// storemissing, storenull and related fixed cases; #1165 (`cases.mjs`).
export const cases = Object.entries({
  storemissing: "let original = {kept:1}\nlet mirror = original\nmirror.absent = hostValue\nexit",
  storenull: "let blank: object? = null\nlet mirror = blank\nmirror.field = hostValue\nexit",
  builtin:
    'let seed: string? = "ok"\nlet box = {seed:seed}\nlet mirror = box\nsay mirror.seed.startsWith(hostValue)\nexit',

  literal: "let ratio: integer = 2.75\nlet need: boolean = hostValue\nexit",
  written: "let count: integer = 7\ncount = hostValue\nrepeat count {}\nexit",
  decided: "let level = 7\nlevel = hostValue\nrepeat level {}\nexit",
  copy: "let base: list[number] = [1.25]\nlet cache = base\nsay cache.get(hostOther, default: hostValue)\nexit",
  lazy: "let base: list[integer] = [7]\nlet bundle = {rows:base}\nlet copy = bundle\nlet again = copy\nsay again.rows.get(hostOther, default: hostValue)\nexit",
  nullonly:
    "let empty = null\nlet pack = {choice:empty}\nlet clone = pack\nsay clone.choice otherwise hostValue\nexit",
  nullchain:
    "let optional: number? = null\nlet first = {choice:optional}\nlet second = first\nlet third = second\nsay third.choice otherwise hostValue\noptional = 1.25\nexit",
  nullget:
    "let optional: list[number?] = [null]\nlet pack = {choices:optional}\nlet clone = pack\nsay clone.choices.get(hostOther, default: hostValue)\noptional = [1.25]\nexit",
  mixedget:
    "let optional: list[number?] = [null,1.25]\nlet pack = {choices:optional}\nlet clone = pack\nsay clone.choices.get(hostOther, default: hostValue)\nexit",
  union:
    'let variant: integer | string = "one"\nlet bundle = {choice:variant}\nlet alias = bundle\nsay alias.choice otherwise hostValue\nvariant = 3\nexit',
  empty:
    "let samples: list[number] = []\nlet pack = {samples:samples}\nlet clone = pack\nsay clone.samples.first\nexit",
  dict: 'let lookup: dict[string, number] = dict{"key":1.25}\nlet first = lookup\nlet second = first\nsay second.get("missing", default: hostValue)\nexit',
  conversion:
    "let seed: integer? = null\nlet pack = {seed:seed}\nlet copy = pack\nsay toInteger(hostValue, default: copy.seed)\nseed = 4\nexit",
  parse:
    "let seed: integer? = null\nlet pack = {seed:seed}\nlet copy = pack\nlet parsed: integer? = fromJson(hostValue, default: copy.seed, files: false)\nsay parsed\nseed = 4\nexit",
  load: 'let seed: integer? = null\nlet pack = {seed:seed}\nlet copy = pack\nlet saved: integer? = load("astra-review-absent", default: copy.seed)\nsay saved\nseed = 4\nexit',
  fixed:
    "let count: integer? = 2\nlet pack = {count:count}\nlet copy = pack\nrepeat copy.count {}\nlet target: integer = hostValue\nexit",
  index:
    "let entries: list[integer] = [5,8]\nlet pack = {rows:entries}\nlet clone = pack\nsay clone.rows.get(hostOther, default: 0)\nexit",
  method:
    "let entries: list[integer] = [5]\nlet pack = {rows:entries}\nlet clone = pack\nclone.rows.add(hostValue)\nsay clone.rows.count\nexit",
  parameters:
    "function echo(input: integer?) {\n let pack = {input:input}\n let twin = pack\n say twin.input otherwise hostValue\n}\necho(null)\necho(7)\nexit",
  result:
    "function fetch(input: integer?) { return {item:input} }\nlet pack = fetch(null)\nlet twin = pack\nsay twin.item otherwise hostValue\nexit",
  cycle:
    "let one = {next:{value:3}}\nlet two = one.next\none = two\nlet copied = one\nsay copied.value otherwise hostValue\nexit",
  operator:
    'let amount: integer | string = 2\nlet pack = {amount:amount}\nlet twin = pack\nsay twin.amount + hostValue\namount = "late"\nexit',
  typedrecord:
    'let incoming = fromJson(hostValue, default: {rows:[{total:0}], title:"unset"}, files:false)\nsay incoming.rows.get(0, default:{total:0}).total\nsay incoming.title\nexit',
}).map(([name, source]) => [`case/${name}`, source]);
export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'node sweep.mjs "$PWD/wt" <case> all, and <case> quick, for each of its cases',
      "R/astra-m4-s8b-r3-evidence/launch-all.sh, launch-quick.sh",
    ],
  ],
  sources: 26,
  sha256: "7e56ef2b4888f3509c9659d68b2fb2329ce5299dd5afe6d939ae320d3d386e8a",
};
