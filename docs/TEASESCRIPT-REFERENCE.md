# TeaseScript syntax reference

TeaseScript is the language of interactive Teases. A Tease is a set of scripts (`.tease` files) that the Playroom
runs for the player, starting at the top of its main script, `main.tease`. Statements run one at a time: `say` shows
a chat message and waits for its reading time, an ask waits for the answer, `wait` pauses. Timers, media and buttons
can run a block of code that briefly interrupts the script.

This page summarizes all accepted syntax, one construct per entry, with an example and a link to the full rule. New
to TeaseScript? Read [A first script](#a-first-script), then the topics you need.

**Not authoritative.** The [accepted syntax specification V30](specifications/accepted-syntaxes-v30.md) (links marked
§) and the accepted [decisions (ADRs)](decisions/) define TeaseScript; where this page disagrees with them, they win
and this page needs fixing. **Maintenance:** a pull request that accepts, changes or removes syntax, or builds an
accepted construct, updates the affected entries here in the same pull request.

## How to read an entry

- **Syntax** shows the forms, separated by `·`. Placeholders are lowercase words (`value`, `text`, `list`), single
  letters (`t` text, `b` boolean, `c` colour, `n` integer, `v` value) and capitals (`D` a duration, `T` and `R` types).
- **Takes** is what goes in, **Gives** what comes out or happens, **Fails** what the compiler rejects or, when it
  cannot know the value, what fails at runtime; "warns" means the script goes on. Empty fields are left out.
- **Status:** **Implemented** works today. **Partly built** names the part that does not work yet. **Not built** is
  part of the language but rejected by the compiler today. Issue #7581 lists what is not built, and what the owner only
  considers.
- Examples are fragments: they assume a speaker `mistress` and the files they name, and a script needs a reachable
  `exit`. A line such as `// rooms/hall.tease` starts another file; a comment such as `// -1` shows a result.

**Terms.** A *handle* controls something that keeps running: a message, an async timer or media, a permanent button.
A *declared* type is written with `: T`; a *literal* is a value written in the source. *Narrowing*: inside
`if x is integer` or `if x != null`, the compiler treats `x` as that type. *Scene time*, the clock of `wait` and timers,
runs while the Playroom is open, also minimized, and skips the time it is closed. A timer, media or button block
interrupts at a *safe point*:
where the script waits, as for a message, an ask, `wait`, a timer or media, or right after a line that itself starts the
block, as a timer of 0 seconds does; never between two other lines.

## Contents

- [A first script](#a-first-script)
- [Basics](#basics): lines, comments, names, `true`, `false`, `null`
- [Variables and types](#variables-and-types): `let`, `const`, scope, types, shapes, `null`, `otherwise`, `is`,
  conversions
- [Control flow](#control-flow): `if`, loops, `switch`, labels
- [Functions and globals](#functions-and-globals), classes, enums
- [Files, endings and tags](#files-endings-and-tags): `goto` and `call` a file, `end`, `exit`, header, tags
- [Messages and speakers](#messages-and-speakers): `say`, reading time, speakers, the player, gender terms
- [Asking the player](#asking-the-player): asks, `askChoice`, `askForm`, buttons
- [Time](#time): durations, `wait`, timers, dates
- [Numbers and math](#numbers-and-math): operators, ranges, math, angles, randomness
- [Text](#text): strings, `${…}`, text methods, regexes, markup
- [Collections](#collections): objects, copies, lists, sets, dicts, statistics
- [Media and camera](#media-and-camera)
- [Storage and data](#storage-and-data): `save`, `load`, JSON, encryption, stored files
- [Popups and dialogs](#popups-and-dialogs): `showPopup`, `exportText`, `importText`, `notify`
- [Debugging](#debugging)
- [Not TeaseScript](#not-teasescript): habits from other languages, and what to write instead

## A first script

A Tease starts at its main script, `main.tease`, and ends at `exit`. Try it in the
[playground](../README.md#standalone-development-playground).

```tease
global speaker mistress {
    title: "Mistress"
    firstName: "Vera"
}
speaker mistress // the default speaker from here on

let name = askText "What is your name?" // waits for the answer
say "Welcome, ${name}." // waits for its reading time
say "How many rounds?"
let rounds = askChoice 3, 5, 10 // one button each
for roundNumber in 1..=rounds {
    say "Round ${roundNumber}.", 2 s
    wait 1 s
}
save rounds as "lastRounds" // kept for later sessions
exit
```

## Basics

### Lines, blocks and delimiters

`{ }` holds blocks and objects, `( )` groups and calls, `[ ]` makes lists and indexes. A line ends a statement unless it
is unfinished: after `=`, a comma, an operator or `:`, or inside `()`, `[]` or an object literal. Indentation has no
meaning; a short block may stay on one line.

- **Fails:** a semicolon; two statements on one line; code nested more than 64 levels deep, each `if` counting as two
  (`TSC013`, a limit of generated code:
  [`compiler.generator-structure-depth`](RESOURCE-LIMITS.md#retained-poc-policies-and-defaults)).
- **Status:** Implemented · [§1](specifications/accepted-syntaxes-v30.md#1-statement-termination)

```tease
let total = 2 +
    3
if total > 4 { say "Five" }
```

### Comments: `//`, `/* */`

`//` starts a comment that runs to the end of the line; `/* … */` may span lines. Inside a string both are plain text.

- **Status:** Implemented · [§24](specifications/accepted-syntaxes-v30.md#24-comments)

```tease
// A line comment
/* A block
   comment */
```

### Names and keywords

**Syntax:** `[A-Za-z_][A-Za-z0-9_]*`, case-sensitive (`player-score` is a subtraction)

- **Fails:** declaring a keyword, type name or built-in. Keywords: `let const function return if else switch case
  default repeat for in while break continue noInterrupts and or not set true false null speaker say as label goto
  call end exit global enum tagged save load delete is otherwise`. Words such as `async`, `hidden`, `times`, `at`,
  `finish` and `calendar` are special only in their own construct. A keyword can still name a property, an entry of an
  enum or a named argument (`options.default`).
- **Status:** Implemented ·
  [§38](specifications/accepted-syntaxes-v30.md#38-keywords-and-protected-built-ins)

```tease
let options = { default: 1, repeat: 2 }
say options.default
```

### `true`, `false`, `null`

- **Gives:** `boolean` values; `null` is "no value". There is no truthiness: a condition needs a `boolean`.
- **Status:** Implemented · [§2](specifications/accepted-syntaxes-v30.md#2-literal-values)

```tease
let ready = true
let missing = null
```

## Variables and types

### `let` and assignment

**Syntax:** `let name = value` · `let name: T = value` · `name = value` · `+=` · `-=`

- **Gives:** a variable (see [Copies](#copies)). Without a declared type, the first non-null value decides the type
  (`null` leaves it open; `[]`, `set[]` and `dict{}` leave open what is in them); an `integer` variable that any
  assignment gives a fraction is a `number`, also before that assignment, and so are its copies, sums and arguments;
  where an integer is required, a `number` fails, even a whole one. Not built: its value counts there: a surely whole
  one is right, and one that surely is not whole, or that a choice of the player makes not whole, fails, and where the
  compiler cannot tell, it warns (#7927).
- **Fails:** a missing start value; redeclaring a visible name; assigning an undeclared name or another type.
- **Status:** Implemented; storing `null` later makes an inferred variable optional. Not built: another type fails also
  where the line happens never to run, and only warns in dead code, such as the block of `if false` or a function that
  nothing calls (#7927); for a value from outside, only the `let` line decides; after `let points = null` it stays
  unknown, `points = 0` or not (#7927) · [§12](specifications/accepted-syntaxes-v30.md#12-variable-declarations)

```tease
let speed = 1
speed = speed * 1.5
```

### `const`

**Syntax:** `const name = value` · `global const name = value`

- **Gives:** a binding whose ordinary data cannot change at any depth; a `let` copy can. Speakers and handles in it
  stay references to state that can change.
- **Fails:** a write to the name or into its data; a `global const` whose value exists only later.
- **Status:** Implemented · [constants](specifications/accepted-syntaxes-v30.md#constants)

```tease
const settings = { rounds: 3, locked: false }
let own = settings
own.locked = true
say "${settings.locked} ${own.locked}"
```

### Scope

A variable lives in its block and the blocks inside it. Top-level names belong to their file; globals, global
functions and speakers to the whole Tease. A file's function sees that file's names, not its caller's variables.

- **Fails:** names out of scope; redeclaring a visible name.
- **Status:** Implemented · [§14](specifications/accepted-syntaxes-v30.md#14-scope)

```tease
let total = 0
repeat 2 {
    let step = 5
    total += step
}
say total // 10; step is not visible here
```

### Lasting IDs: `name~k3x9m`

**Syntax:** `global name~ID = value` · `global const name~ID = value` · `function name~ID { … }` · `speaker name~ID { … }` ·
at the top level of a file `let name~ID = value` · `const name~ID = value`

The ID stays when a creator renames the thing, so that a save still finds it. The tools are to write it; never make one
up. It stands once, where the name of one of these is made; everywhere else write the name alone. A tag is made in no
script and may have its ID at every use ([Tags and tagged picks](#tags-and-tagged-picks)).

- **Fails:** an ID at a use, a local variable, a parameter or a label; signs other than five digits or small letters
  without `i`, `l`, `o` and `u`; one ID on two things.
- **Status:** Partly built: the compiler reads and checks the IDs, but the Playroom does not play a script that gives one
  to any of these yet (#9512), and a storage key cannot have one (#9513) ·
  [§14](specifications/accepted-syntaxes-v30.md#lasting-ids)

```tease
let score~k3x9m = 0
score += 5
say "You have ${score} points."
```

### Types

**Syntax:** `string` `boolean` `integer` `number` `date` `time` `datetime` `absoluteDateTime` `duration`
`calendarDuration` `angle` `regex` `list` `set` `dict` `object` `range` `speaker` `timer` `media` `messageHandle`
`script` · `list[T]` `set[T]` `dict[string, T]` `T?` `A | B` `list[A | B]`

- **Gives:** a checked variable, parameter or result; `T?` means `T | null`. Values the compiler cannot know, such as
  loaded data or JSON, are checked at runtime when stored.
- **Fails:** unknown type names; another type; the earlier spelling `T[]`, `T set` and `T dict`, whose error writes the
  type anew; a key type other than `string` in a `dict`; an operation that not every type in a union supports (test with
  `is` first); a whole list, set or dict beside `object` or a program-control type (`object | list[string]`).
- **Status:** Implemented. A union may hold a whole list, set or dict beside a scalar or another whole collection
  (`integer | list[integer]`); the type checker takes one only as a `let`'s or a result's own type, of two distinct
  members beside `null`, and refuses the rest yet: collections of different element types, a bare one's being its own
  (#5868); a dict's value union of several types besides `null` that holds a whole collection, and a collection whose
  elements at any depth hold several types (`boolean | dict[string, integer | string]`, #5758); a dict with a value
  union of several types inside a written union with `null` (#5684); and `number` beside a collection, one in a timer's
  or a permanent button's block, and the other positions and widths (#3965). Not built: an operation that only some
  types of a union support fails where a choice of the player brings another type, and warns where the compiler cannot
  tell (#7927) · [§13](specifications/accepted-syntaxes-v30.md#13-explicit-types), [ADR
  0029](decisions/0029-collection-types.md) decisions 1 and 2. Not built: dict keys of other types (#4762)

```tease
let values: list[integer | string] = [1, "two"]
let lookup: dict[string, integer] = dict{ "a": 1 }
let maybe: list[integer]? = null
```

### Shapes: `{ name: T }`, `shape` (not built)

**Syntax:** `shape Name { a: T, b?: T }` · `{ a: T, b?: T }` or `Name` where a type stands · `{ a: T, ... }`

- **Gives:** a type that says which properties an object has. `b?:` may be missing and then reads `null`. `null` stored
  into it takes it away, unless its own type takes `null` (`b?: T?`). A final `...` keeps properties that the shape does
  not name.
- **Fails:** a required property that is missing, or `null` where its type does not take it; a property of another type;
  without `...`, a property that the shape does not name, which data from outside loses instead.
- **Status:** Not built: #3930 · [ADR 0021](decisions/0021-static-types.md) rules 3.6 to 3.8

```tease
shape Task { text: string, note?: string }
let task: Task = { text: "Kneel", note: "Slowly" }
task.note = null // the note is gone
say task.note otherwise "No note."
```

### Null, `T?`, `otherwise`

**Syntax:** `if value != null { }` · `value otherwise fallback`

- **Gives:** inside `if value != null` the value is not `null`. `a otherwise b` gives `a`, or `b` (only evaluated
  then) when `a` is `null`.
- **Fails:** a possibly null value where a value is required; `otherwise` next to any other operator, as in
  `a otherwise b + c` or `a otherwise b == c` (write `(a otherwise b) + c`); a chain of `otherwise` is fine.
  `otherwise` handles `null`, not errors.
- **Status:** Implemented; a fallback of another type needs a declared union, as in
  `let x: integer | string = a otherwise "none"`. Not built: a value that a choice of the player can leave
  `null` fails where a value is required, one that goes well at every choice gets no message, and where the compiler
  cannot tell it warns (#7927; [the rules](specifications/accepted-syntaxes-v30.md#the-rules-of-the-type-checker)) ·
  [§18](specifications/accepted-syntaxes-v30.md#18-null-and-optional-values)

```tease
let score: integer? = load("score", default: null)
if score != null { say score + 1 }
say score otherwise 0
```

### Type tests: `is`, `is not`

**Syntax:** `value is T` · `value is not T`

- **Gives:** a `boolean`, also where the tested property, key or index is missing, which counts as `null`. After
  `if x is T` (also `!= null`, `while`, a `switch` type case or an early `return`), `x` counts as that type: narrowing.
- **Fails:** a value instead of a type (`is "happy"`; use `==`); a property that the script's own object surely lacks; a
  test that is always true or false warns.
- **Status:** Implemented; paths such as `box.door` narrow too ·
  [narrowing](specifications/accepted-syntaxes-v30.md#type-tests-and-narrowing)

```tease
let reward: integer | string = load("reward", default: 0)
if reward is integer { say reward + 1 }
```

### Conversions: `toString`, `toNumber`, `toInteger`, `toBoolean`

- **Gives:** a `string`, `number`, `integer` (cut toward zero) or `boolean` (from `"true"` or `"false"`); with
  `default: v`, the default when the conversion fails.
- **Fails:** without a default, a failure the compiler can prove is a compile error (`toNumber("hello")`,
  `toNumber(true)`), any other failure an error at runtime; `toNumber("hello", default: 0)` gives `0`.
- **Status:** Implemented; the default may also be `null` ·
  [conversion](specifications/accepted-syntaxes-v30.md#type-conversion)

```tease
let amount = toNumber(askText("How many?"), default: 0)
say toInteger(-2.7) // -2
```

## Control flow

### `if`, `else if`, `else`

- **Takes:** a `boolean` (write `count > 0`, not `count`); braces always; parentheses optional.
- **Status:** Implemented · [§7](specifications/accepted-syntaxes-v30.md#7-conditions-and-blocks)

```tease
let score = load("score", default: 0)
if score > 10 { say "High" } else if score > 5 { say "Medium" } else { say "Low" }
```

### Loops: `repeat`, `for`, `while`, `break`, `continue`

**Syntax:** `repeat n { }` · `for item in source { }` · `for key, value in dict { }` · `while condition { }`

- **Takes:** `repeat` a whole count of 0 or more; `for` a list, set, dict (its keys) or whole-number range; both
  evaluated once.
- **Gives:** `for` visits a snapshot. `break` leaves the innermost loop, `continue` starts its next round.
- **Fails:** a negative count; `break` outside a loop. A loop that provably never ends warns.
- **Status:** Implemented. Not built: `for key, value` over a list or an object (#4762) ·
  [§23](specifications/accepted-syntaxes-v30.md#23-loops)

```tease
repeat 3 { say "Again" }
for n in 1..=4 {
    if n == 3 { break }
    say n
}
```

### `switch`

**Syntax:** `switch value { case a, b { } case 1..5 { } case is T { } default { } }`

- **Takes:** literal cases: text, numbers, durations, angles, `true`, `false`, `null`, a speaker, a numeric range;
  or one `is` / `is not` test. `default` is optional and last.
- **Gives:** the first matching case runs; no fall-through. A missing property, key or index counts as `null`. Type
  cases narrow the value.
- **Fails:** computed case values; duplicate or overlapping literal values and ranges.
- **Status:** Implemented; type cases also narrow paths such as `box.answer`. Not built: a duplicate or overlapping case
  only warns (#7927) ·
  [§32](specifications/accepted-syntaxes-v30.md#32-switch-statements)

```tease
let amount = load("amount", default: 2.5)
switch amount {
    case 1..5 { say "Low" }
    case 5, 6 { say "Five or six" }
    default { say "Other" }
}
```

### Labels: `label`, `goto name`

**Syntax:** `label name` · `goto name` (for files, see [Files](#files-goto-file-call-file))

- **Gives:** a jump within the file, abandoning running functions, loops and blocks.
- **Fails:** unknown, duplicate or nested labels; `goto label` inside a global function.
- **Status:** Implemented · [§26](specifications/accepted-syntaxes-v30.md#26-labels-and-goto)

```tease
let count = 0
label again
count += 1
if count < 3 { goto again }
```

## Functions and globals

### `function`, `return`

**Syntax:** `function name { }` · `function name(a, b: T, c: T = default): R { }` · `return value` · `return`

- **Takes:** parameters, optionally typed; those with defaults last, which may use earlier parameters. No `()`
  without parameters.
- **Gives:** a function visible in its own file; it may wait, ask and call itself. `return` alone, or reaching the
  end, gives `null`.
- **Fails:** `()` without parameters; a result that does not fit `R`; today, a function inside another.
- **Status:** Partly built: an untyped parameter takes each call's argument type; where a call gives it a fraction, a
  use in the body that needs a whole number warns and fails when the script runs, not the compile error (#4583), and
  the results of the other calls count as fractions too (#7927). Not built (#7581,
  [ADR 0037](decisions/0037-functions-handed-on-and-kept.md)): pieces of story in braces, `f(1) { won { } lost { } }`,
  for a function that names them, `function f(a, won(), lost())`; and, on the condition named there, `f` without `()` as
  a value, in a list or a `save` too ·
  [§11](specifications/accepted-syntaxes-v30.md#11-function-definitions)

```tease
function add(left: number, right: number = 1): number {
    return left + right
}
say add(2) // 3
```

### Calls

**Syntax:** `name()` · `name(a, b)` · `name(x: a)` · `name(a, y: b)`

- **Takes:** positional arguments, then named ones; name a later parameter to skip a default.
- **Fails:** missing, extra or duplicate arguments; positional after named. `call` is for files, not functions.
- **Status:** Implemented · [§10](specifications/accepted-syntaxes-v30.md#10-function-calls-and-arguments)

```tease
function show(a: integer = 1, b: integer = 2): integer { return a + b }
say show(b: 5) // 6
```

### Globals: `global`, `global function`

**Syntax:** `global function name(…) { }` · `global name = value` · `global name: T = value` ·
`global name = value, default: start`

- **Takes:** for a variable, a start value of literals, earlier globals, simple operators, `load` with a default and
  host values, checked against the global's type when the session starts.
- **Gives:** a function or variable for every file; a global is set before the script starts. With `default: start`,
  `start` is the start value and the line assigns `value`, any expression, each time it runs.
- **Fails:** a name already in use; calls, asks, randomness or local names in a start value; a file's names or
  `goto label` in a global function.
- **Status:** Implemented · [global variables](specifications/accepted-syntaxes-v30.md#global-variables),
  [global functions](specifications/accepted-syntaxes-v30.md#global-functions)

```tease
global level = load("level", default: 1)
global function announce(count) { say "Count: ${count}" }
function record(count: integer) { global attempts = count, default: 0 }
```

### Classes: `class` (not built)

**Syntax:** `class Name(a: T, b: T = v) { let c = v; function f(x) { } }` · `Name(a: 1)` ·
`class Other(a: T) is Name(a) { }` · `also function f(x) { }` · `replace function f(x) { }`

- **Gives:** a thing with its own data and functions, shared under every name instead of copied. Inside, a field goes by
  its bare name, and `self` is the whole thing. `is` takes over all of another class; `also` runs that class's function
  first and then this one, `replace` only this one. A field with a `load` or `loadAndAutosave` goes on in the next
  session, for each thing by itself; the others begin again. `rope.raise` without `()` is a value that remembers its
  thing.
- **Fails:** a value left out that has no start value; a field with a name that is in use there; a function of the other
  class given anew without `also` or `replace`.
- **Status:** Not built: #9459 · [ADR 0036](decisions/0036-what-is-made-from-a-class-is-a-reference.md),
  [ADR 0038](decisions/0038-how-a-class-is-written-and-extended.md)

```tease
class Toy(name: string) {
    let level = 0
    function raise(steps) { level += steps }
}
let rope = Toy("the rope")
rope.raise(1)
say "${rope.name} is at level ${rope.level}."
```

### Enums: `enum`

**Syntax:** `enum Name { a, b }` · `enum Name { a { field: v } }`, each entry on its own line or after a comma ·
`Name.a` · `Name.toObject()` `.toDict()` `.toList()` `.toSet()` · `mine[entry]`

- **Gives:** a fixed list of entries, with data at each where wanted. A variable holds which entry it is, or `null` for
  none yet; its data can be read. `toObject()` and `toDict()` give data of your own that you can change, `toList()` and
  `toSet()` the entries. `"${entry}"` is the entry's name.
  `exercise.next` and `.previous` are the entry after and before it, and `null` past the end.
- **Fails:** changing the data of an entry itself; an entry or a field twice; a field named `next` or `previous`; data
  with a variable, a call other than `script("…")`, a question or a text with `${…}`; a field with another type in
  another entry; an entry that the enum
  does not have; an enum in a block; the enum's name for anything else in the file but a label or a name inside a
  `global function`.
- **Status:** Partly built: the declaration, a read of an entry's data by its name (`Exercise.squats.level`) and
  `toObject()`. Every other use of an enum, also as a type, is an error yet (#9514) ·
  [enums](specifications/accepted-syntaxes-v30.md#enums), [ADR 0041](decisions/0041-enums.md)

```tease
enum Exercise {
    squats { text: "Squats", level: 1 }
    plank { text: "Plank", level: 1 }
}
let mine = Exercise.toObject()
let exercise = askChoice Exercise.toList()
mine[exercise].level += 1
say "${exercise.text}: level ${mine[exercise].level}"
```

## Files, endings and tags

### Files: `goto "file"`, `call "file"`

**Syntax:** `goto "folder/file.tease"` · `call "folder/file.tease"` · `"folder/*.tease"` · `script(path)` ·
`goto (expression)`

- **Takes:** a path from the root of the Tease; all files compile together. `*` matches within one folder.
  `script(path)` is a value that can be stored and compared. A saved one with a lasting ID follows that ID across renames;
  when no file has the ID, a `goto` or `call` to it fails, even where another file has the path. One without an ID goes
  by its path, and fails there when no file has it.
- **Lasting IDs:** `rooms~h2v7d/corner~9c2ex.tease` is `"rooms/corner.tease"` in every script; pictures and sounds alike.
  The check for an ID is of a path written out: the whole quoted path or pattern, without `${…}`, also a speaker's
  `avatar` in its block or set with `=` where the compiler can tell that it is a speaker's. For a picture, sound or
  video, it applies only if the path without the ID names a file in the package. The tools are to write the IDs; never
  make one up, and keep them when you rename a file or folder.
- **Gives:** `goto` continues at the top of the file; `call` returns after its `end`; a glob picks one file at random.
- **Warns:** a file that is not there yet; on strict too. The play stops there with a message that names it.
- **Fails:** a pattern without a file; a missing file in `script(...)`; `goto` to a file of declarations only; a label
  after the path; `call` of the running file; a path with a lasting ID in it; two files with one name; one ID on two
  files or folders.
- **Status:** Implemented. Not built: the first three of these will warn, as a missing file does (#9564) ·
  [§29](specifications/accepted-syntaxes-v30.md#29-script-files-and-paths)

```tease
// main.tease
call "rooms/hall.tease"
let next = script("rooms/end.tease")
goto (next)
// rooms/hall.tease
say "In the hall."
end
```

### Endings: `end`, `exit`

- **Gives:** `end` returns to the calling file; `exit` ends the session from anywhere.
- **Warns:** code that can run past a file's end; no reachable `exit`; on strict too. Such a Tease plays: it stops with a
  message at that file's end, also where a `call` waits, and an endless loop goes on.
- **Fails:** `end` without a caller.
- **Status:** Implemented. Not built: after a call that always ends the session, no `exit` or `end` is needed (#7927) ·
  [§30](specifications/accepted-syntaxes-v30.md#30-script-endings)

```tease
if askChoice "Stop now?" { exit }
```

### File header: `---`

**Syntax:** `---` lines around `title:`, `author:`, `description:`, `version:`, `tags:`, `keywords:`

- **Gives:** metadata; nothing runs. Text fields are literal strings without interpolation; tags may carry numbers.
  `version:` is the Tease's own version, whole numbers with a dot between them and without quotes.
- **Fails:** a header that is not first; unknown or repeated fields; a `version:` outside `main.tease`, or of 0.
  [ADR 0031](decisions/0031-data-across-teases-and-players.md) adds `teaseId:` and `authorId:` to `main.tease`'s header
  when #6350 builds them.
- **Status:** Implemented. Not built: `check: "strict"` in `main.tease`'s header, which makes an error of a warning that
  the compiler cannot tell ([the rules](specifications/accepted-syntaxes-v30.md#the-rules-of-the-type-checker), 12; #7927) ·
  [§41](specifications/accepted-syntaxes-v30.md#file-header)

```tease
---
title: "Strict punishment"
version: 2.0.0
tags: "corner-time", punishment: 4
---
exit
```

### Tags and tagged picks

**Syntax:** `goto tagged q` · `call tagged q, from: "folder/*.tease"` ·
`findScripts(where: q, all: list, none: list, any: list, from: "folder/*.tease")` ·
`findImages(where: q, all: list, none: list, any: list)` · `showImage tagged q` · `takePhoto(tags: ["name: 3"])`; a
query `q` is `"name"` or `"name" >= value`, joined with `and`, `or`, `not`

- **Gives:** a random matching file or image; `findScripts` a `list[script]` and `findImages` a `list[string]`, maybe
  empty. Image tags come from XMP keywords and tagged photos.
  A `showImage tagged` that finds no image clears the Stage, and the script goes on; one that provably matches no
  image gives a compile warning.
- **Lasting IDs:** a tag may have one behind its name at every use, as in `"punishment~a7k2p" > 3`, and then is found by it,
  also under another name; where one of two tags has none, the names count. The tools are to write it; never make one up.
  An ordinary text, as in `let wanted = ["bedroom"]`, shows an ID wherever it is said, so write the tag with its ID in the
  query itself; without one it is found by its name alone.
- **Fails:** invalid tag names; a `goto tagged` or `call tagged` that finds no file, at compile time where that is
  provable; one tag name with two IDs in the Tease.
- **Status:** Partly built: a `goto tagged` or `call tagged` that provably finds no file still compiles and fails when
  it runs (#2720) · [tagged selection](specifications/accepted-syntaxes-v30.md#tagged-selection)

```tease
let pool: list[script] = findScripts(where: "punishment" > 3)
let photos = findImages(where: "bedroom", none: ["outdoor"])
```

## Messages and speakers

### `say`

**Syntax:** `say value` · `say as speaker value` · `say value, pacing` · full order:
`say as speaker mode(options) skippable value, pacing`

- **Takes:** any value; text gets [markup](#message-markup), collections show in code notation.
- **Gives:** a chat message; the next statement waits for its reading time.
- **Status:** Implemented. Not built: `say x` shows the same as `"${x}"`, so one random element of a list and a
  speaker's chat name (#9308) · [§9](specifications/accepted-syntaxes-v30.md#9-commands)

```tease
say "Kneel."
say as mistress "Good."
say [1, 2]
```

### Reading time: `1.5 s`, `instant`, `skippable`

**Syntax:** `say text, D` · `say text, instant` · `say skippable text` · `say unskippable text`

- **Gives:** without pacing, a time from the player's settings; with `D`, exactly `D`; `instant` or `0 s`, none. The
  next statement, also a `wait` or timer, starts after it. A skippable message can be clicked away; the default is the
  speaker's `defaultSaySkippable`, else skippable.
- **Fails:** a number without a unit; a negative or calendar duration; a call that gives nothing, such as
  `music.stop()` below a comma too many.
- **Status:** Implemented · [ADR 0018](decisions/0018-first-standard-library-poc-contract.md#say)

```tease
say "Read this.", 1.5 s
say unskippable "Every word.", 3 s
say "No pause.", instant
```

### Speakers: `speaker`, `say as`

**Syntax:** `global speaker name { field: value }` · `speaker name` · `say as name text` · `speaker.field`

- **Takes:** one field per line (see [Speaker fields](#speaker-fields)); start values as for globals.
- **Gives:** a speaker for the whole Tease, wherever it is declared. `speaker name` alone sets the default speaker in
  every file until changed; with no speaker, the narrator speaks. Inside a message's text, `speaker` is that message's
  speaker.
- **Fails:** reading `speaker` in a message without one.
- **Older form:** `speaker name { … }` without `global` still means the same, but it is going away.
- **Status:** Implemented · [§37](specifications/accepted-syntaxes-v30.md#speaker-declaration-and-say-as)

```tease
global speaker mistress {
    title: "Mistress"
    color: "#9b59b6"
    punishmentPoints: 0
}
speaker mistress
say "I am your ${speaker.title}."
```

### Speaker fields

**Syntax:** `firstName` `lastName` `title` `shortTitle` `displayName` `alias` `gender` `color` `font` `avatar`
`presentation` `bubble` `prose` `defaultSaySkippable` · custom fields

- **Gives:** the chat name is `displayName`, else title, first and last name, else the identifier; an unset
  `displayName` reads as title, first and last name. `title` and `shortTitle` stand in for each other. A custom field is
  declared in the speaker's block, where its start value fixes its type; `player` takes one from its first assignment.
- **Fails:** reading or setting a custom field the speaker's block does not declare; reading a custom field of `player`
  that some path to the read has not set, or a built-in field that no path has set. A built-in field set on only some
  paths is checked at runtime. `alias` is always text. It reads `""` when unset, including on paths that leave it unset.
  A non-text store fails. Use `""` for no alias. Any other built-in field but `color` and `gender` set to a value it
  does not take, such as a list as a name or a number as a font, fails where it is set.
- **Status:** Implemented · [names](specifications/accepted-syntaxes-v30.md#names-titles-and-presentation)

```tease
mistress.shortTitle = "Miss"
mistress.punishmentPoints += 1
```

### Presentation: `bubble`, `prose`

**Syntax:** `say bubble(color: c, background: c, font: f) text` · `say prose(position: t, align: t, …) text` ·
speaker fields `presentation`, `bubble`, `prose`

- **Takes:** `position` and `align` (`"left"`, `"center"`, `"right"`) for prose only; `null` inherits. A speaker's
  `presentation` takes `"bubble"`, `"prose"` or `null`; other text fails with `TSR050` where it is set or stored.
- **Gives:** each option comes from the message, else the speaker's field, else the Playroom's default.
- **Status:** Implemented ·
  [presentation](specifications/accepted-syntaxes-v30.md#message-presentation-defaults-and-overrides)

```tease
say prose(align: "center") "A letter."
```

### Authored colours

- **Takes:** CSS colour names, `#rgb`, `#rrggbb` (also `#rgba` and `#rrggbbaa` when fully opaque), `rgb()`, `rgba()`,
  `hsl()`, `hsla()`, `hwb()`, `lab()`, `lch()`, `oklab()`, `oklch()`.
- **Fails:** a literal `transparent`, alpha below 1 or `var()`. A computed invalid message colour falls back to the
  inherited one.
- **Status:** Implemented · [colours](specifications/accepted-syntaxes-v30.md#authored-colours)

```tease
say bubble(background: "oklch(.5 .1 30)") "Notice."
```

### Updatable messages

**Syntax:** `let line = say text` · `say(text, pacing)` in expressions · `line.text = text` · `line.text += text` ·
`line.remove()`

- **Gives:** a `messageHandle`; a new `text` changes the message in place without reading time; `remove()` deletes it.
- **Fails:** saving or interpolating a handle.
- **Status:** Implemented. Not built: `${line}` shows what `say line` shows (#9308) ·
  [updatable messages](specifications/accepted-syntaxes-v30.md#updatable-messages)

```tease
let count = 0
let strokes = say "Strokes: 0", instant
repeat 3 {
    wait 1 s
    count += 1
    strokes.text = "Strokes: ${count}"
}
```

### The player: `player`, `playerProfile`

**Syntax:** `say as player text` · `player.field = value` · `playerProfile.field` · `player.copyFrom(playerProfile)`

- **Gives:** `player` is a built-in speaker without person fields; `playerProfile` the player's read-only person
  fields, terms and name lists; `copyFrom` copies them into `player`.
- **Fails:** writing `playerProfile`; reading a field the player left empty, at runtime (an `alias` reads `""`).
- **Status:** Partly built: `playerProfile.settings`, `.toys`, `.hardcore` and account data are not built (#7578) ·
  [profile](specifications/accepted-syntaxes-v30.md#reading-the-player-profile)

```tease
player.copyFrom(playerProfile)
say as player "Ready."
```

### Gender terms and name lists

**Syntax:** `gender` · `heShe` `himHer` `hisHer` `himselfHerself` `maleFemale` `manWoman` `boyGirl` · `penisVagina`
`cockPussy` `penisClitoris` `cockClit` `glansClitoris` `ballsLabia` `scrotumVulva` `foreskinClitoralHood`
`chestBreasts` `nippleBreast` `hardWet` · `strokeRub` `strokingRubbing` `wankRub` `wankingRubbing` `strokedRubbed`
`wankedRubbed` `strokerMasturbator` · `petNames` `lovingNames` `degradingNames`

- **Gives:** a term's own value; else, when `gender` is `"male"` or `"female"`, that half of its name (`heShe`:
  `"he"` or `"she"`). `"nonbinary"` gives `heShe` "they", `himHer` "them", `hisHer` "their" and `himselfHerself`
  "themself", and no other term a word. "They" takes "are", also for one person: `"${s.heShe} is waiting"` goes wrong,
  `"${s.heShe} waited"` and `"${s.hisHer} room"` go right. Name lists are `list[string]`; `"${s.petNames}"` picks one at
  random.
- **Fails:** a term with no value and no gender default. A term must be text, and a name list a list of text: another
  value, `null` included, fails where it is set or stored, and so does an element added to a name list that is not text.
- **Status:** Implemented · [gender](specifications/accepted-syntaxes-v30.md#gender-defaults-and-overrides)

```tease
player.gender = "female"
player.heShe = "they"
player.petNames = ["puppy", "toy"]
say "${player.heShe}, my ${player.petNames}"

mistress.gender = "nonbinary"
say "${mistress.heShe} waited in ${mistress.hisHer} room." // they waited in their room.
say "${mistress.heShe} are waiting for you." // they are waiting for you.
```

## Asking the player

### Text, number and date asks

**Syntax:** `askText` `askNumber` `askInteger` `askDate` `askTime` `askDateTime` `askPassword`, each as
`ask… as speaker mode(options) "question", prefill: v, hint: t` or with arguments in parentheses

- **Takes:** every part is optional, but a `bubble` or `prose` mode needs a question. The speaker says the question;
  `hint:` helps inside the field; `prefill:` starts it with an answer (not `askPassword`).
- **Gives:** `string` (not blank), `number`, `integer`, `date`, `time`, `datetime`; `askPassword` the answer's
  SHA-256 hash, never the password.
- **Fails:** `default:` (now `prefill:`). An invalid answer keeps the field open.
- **Status:** Implemented · [§20](specifications/accepted-syntaxes-v30.md#text-input)

```tease
let name = askText "Your name?", prefill: "Ada", hint: "First name"
let count = askInteger("How many?", prefill: 3) + 1
let start = askTime as mistress "When?", prefill: toTime("20:00")
```

### `askChoice`

**Syntax:** `askChoice "yes/no question"` · `askChoice option, option, …, message: "question", prefill: value` ·
`askChoice(…)` · `askChoice as speaker prose …`; an option is a value, `key: "Text"`, `5: "Five"`, `true: "Sure"`,
`{ text: t, value: v, background: c }`, or a list or set

- **Takes:** options in one statement. An option without a key returns itself; `name: "Text"` returns `"name"`; a
  choice object returns its `value`, else its `text`. A list or set gives one button per element. The optional
  `message:`, before or after the options, asks the question; `bubble` or `prose` before the options shows it so.
  Without options the buttons are "Yes" and "No"; the question is then the one text, literal or with `${…}`, or
  `message:`.
- **Gives:** the chosen value with its type, `true` or `false` for Yes and No; mixed types need a declared union.
  `prefill:` marks a button; it never answers by itself.
- **Fails:** no buttons, as an empty list; one option that is no list or set, or of an unclear type (`showButton` is
  one button; `message:` asks a question); nested lists; `bubble` or `prose` without a question; `choose` (now
  `askChoice`).
- **Status:** Partly built: `disabled:` and a dict as buttons are not built (#1111), nor is an entry of an enum or a
  thing of a class as a `value` ([ADR
  0018](decisions/0018-first-standard-library-poc-contract.md#askchoice)) ·
  [§19](specifications/accepted-syntaxes-v30.md#19-choices),
  [questions](specifications/accepted-syntaxes-v30.md#askchoice-questions-askchoices-and-greyed-out-buttons)

```tease
let ready = askChoice "Ready?"
let rounds = askChoice 5, 10, 15, message: "How many rounds?", prefill: 10
let answer = askChoice back: "Back", [{ value: "spank", text: "Spanking" }, { text: "Corner" }]
```

### `askChoices`

**Syntax:** `askChoices option, option, …, message: "question", prefill: list` · `askChoices(…)` ·
`askChoices as speaker prose …`

- **Takes:** the option forms of `askChoice`, each button a toggle; an optional `message:`, before or after them, asks
  the question; `prefill:` is a list of the values to check at the start, or `null` for none.
- **Gives:** the list of the checked buttons' values, in the buttons' order, after Continue; an empty list when none is
  checked. Mixed types need a list declared with a union.
- **Fails:** no buttons; one option that is no list or set (one button is `askChoices ["Rope"]`); a `prefill:` other
  than a list or `null`.
- **Status:** Partly built: `disabled:`, a list of values, and a dict as buttons are not built (#1111) ·
  [several answers](specifications/accepted-syntaxes-v30.md#several-answers-askchoices)

```tease
let toys = askChoices rope: "Rope", cane: "Cane", message: "Which toys?", prefill: ["rope"]
if toys.contains("cane") { say "Get the cane." }
```

### `askForm`

**Syntax:** `askForm "question", fields: fields, hint: t, submit: t, cancel: t, outro: t, timeout: D,
onTimeout: "submit"`

- **Takes:** an object or dict of start values or descriptors `{ value, text, type, options, optional, min, max, hint,
  background, description }`: a `boolean` becomes a toggle, a list a cycle. The question may also be `message:`.
- **Gives:** the answers as a new object (or dict); with `cancel:` or `onTimeout: "cancel"` the result is optional and
  `null` when cancelled.
- **Fails:** invalid fields or options.
- **Status:** Partly built. Not built: `disabled:` on a field or option, and options with values of different kinds or
  `null` (#1111) ·
  [forms](specifications/accepted-syntaxes-v30.md#forms),
  [questions](specifications/accepted-syntaxes-v30.md#askchoice-questions-askchoices-and-greyed-out-buttons)

```tease
let settings = askForm "Settings?", fields: { enabled: false, level: ["Low", "High"] }, cancel: "Back"
```

### `askImage`

**Syntax:** `askImage [as speaker] ("question", hint: t, allowCamera: b, allowFile: b, types: list, mime: list, allowSkip: b)`

- **Gives:** a stored image reference; a `string?` when skipping may be allowed.
- **Fails:** no parentheses; both sources off.
- **Status:** Implemented · [image input](specifications/accepted-syntaxes-v30.md#image-input)

```tease
let picture = askImage("Show me your setup", allowSkip: true) otherwise "images/none.png"
```

### `showButton`

**Syntax:** `showButton "Text"` · `showButton as speaker "Text", background: c, timeout: D` ·
`showButton("Text", D)` · `showButton(text: "Text", timeout: D)` · `let waited = showButton …`

- **Gives:** waits until the player clicks, types the label or presses Space; as a value, the time waited. A timeout
  ends the wait without a message. When the same statement immediately repeats the same label, a last-moment press can
  count on the next beat. A number may change if the label contains a letter and nothing was said between beats. The
  text may be a button object `{ text: t, background: c }`.
- **Fails:** a timeout without a unit or not above 0; a `background:` that is no opaque colour.
- **Status:** Partly built: an option before `text:` in the parentheses is not built (#7574) ·
  [§21](specifications/accepted-syntaxes-v30.md#21-blocking-button)

```tease
let waited = showButton "Continue", timeout: 30 s
```

### Permanent buttons

**Syntax:** `showPermanentButton "Text" { }` · `…, background: c, persist: true, priorityInterrupt: true { }` ·
`let button = showPermanentButton …` · `button.remove()`

- **Takes:** `persist:` and `priorityInterrupt:` must be the literal `true` or `false`.
- **Gives:** a button that stays; a click interrupts at the next safe point, runs the block, then resumes. Without
  `persist: true`, a `goto` (also to a local label) or `end` removes it; a `call` keeps it. `exit` removes all.
  With `priorityInterrupt: true` the block also interrupts the block of a timer, button, sound or video that lacks it.
  The text may be a button object `{ text: t, background: c }`.
- **Fails:** no block; a `background:` that is no opaque colour; `removePermanentButton` (now `button.remove()`).
- **Status:** Partly built: `disabled:` is not built (#1111) ·
  [§28](specifications/accepted-syntaxes-v30.md#28-permanent-buttons),
  [questions](specifications/accepted-syntaxes-v30.md#askchoice-questions-askchoices-and-greyed-out-buttons)

```tease
let count = 0
let button = showPermanentButton "Add" {
    count += 1
}
wait 10 s
button.remove()
```

### Asks that are not built

[`askTyping`](specifications/accepted-syntaxes-v30.md#controlled-typing) (typing under editing limits) · [`askFile`,
`askFiles`, `askFolder`](specifications/accepted-syntaxes-v30.md#file-input) ·
[`askVideo`](specifications/accepted-syntaxes-v30.md#video-input) ·
[`askAudio`](specifications/accepted-syntaxes-v30.md#audio-input) · [`chooseFile()`,
`chooseFolder()`](specifications/accepted-syntaxes-v30.md#33-browser-api-file-folder-and-camera-references) ·
[`invalidMessage:`, `invalidLlmInstruction:`](specifications/accepted-syntaxes-v30.md#invalid-input-handling) on asks.
**Status:** Not built: #7572 (`askTyping`), #7571 (files, folders, video, audio, `chooseFile()`, `chooseFolder()`),
#7573 (`invalidMessage:`, `invalidLlmInstruction:`)

## Time

### Durations: `5 s`, `1 h + 30 min`

**Syntax:** a number and `ms` `s` `min` `h` `d` `w` (or `millisecond(s)` `second(s)` `minute(s)` `hour(s)` `day(s)`
`week(s)`)

- **Takes:** a number, name, call or `(expression)`, a space, then the unit. Every time needs a unit: `wait 1 s`.
- **Gives:** an exact `duration` (a day is 24 hours); dividing two gives a `number`.
- **Fails:** `m` (use `min`); `1 h 30 min` (write `1 h + 30 min`); a bare number; `90s` without a space.
- **Status:** Implemented · [durations](specifications/accepted-syntaxes-v30.md#durations)

```tease
let budget = 1 h + 30 min
let count = 4
let rest = (count / 2) min
say budget / 1 min // 90
```

### `wait`

**Syntax:** `wait D` · `wait (1..3) s`

- **Gives:** a pause without a visible countdown, in scene time; a range draws a whole number of units.
- **Fails:** a negative or calendar duration; a literal `d` or `w` unit warns.
- **Status:** Implemented · [§27](specifications/accepted-syntaxes-v30.md#short-form)

```tease
wait (1..3) s
```

### Timers: `timer`

**Syntax:** `timer D` · `timer async hidden D "label" { }` (`visible`, `mystery`, `hidden`) ·
`timer(duration: D, async: true, display: t, label: t, repeat: true, persist: true, priorityInterrupt: true) { }` ·
handle `.pause()` `.resume()` `.stop()` `.remaining` `.elapsed` `.display` `.label` `.state` `.repeatDuration`

- **Takes:** `async:`, `repeat:`, `persist:` and `priorityInterrupt:` must be the literal `true` or `false`.
- **Gives:** a blocking countdown, or with `async` a handle while the script goes on; the block runs at expiry, each
  round with `repeat`. Without `persist`, a `goto` (also to a local label) or `end` cancels it; a `call` keeps it.
  On the handle, `remaining`, `display` and `repeatDuration` can be set.
  Blocks wait for each other, but one with `priorityInterrupt: true` interrupts one without it.
- **Fails:** an expiry block, `repeat: true`, `persist: true` or `priorityInterrupt: true` without `async: true`;
  `priorityInterrupt: true` without a block.
- **Status:** Implemented · [§27](specifications/accepted-syntaxes-v30.md#named-form),
  [handles](specifications/accepted-syntaxes-v30.md#handles)

```tease
timer 30 s "Hold still"
let beat = timer(duration: (1..=3) s, async: true, display: "mystery", repeat: true)
beat.remaining += 1 s
```

### Timer, media and button blocks

A block runs at a safe point and to its end; then the interrupted work resumes with its remaining time. Blocks wait for
each other, but one with `priorityInterrupt: true` interrupts one without it. A block shares the variables visible where
it was created: changes are seen both ways.
A block of a file's top-level `let t = timer async ...` can read the shared variable `t`: the variable, not a handle of
its own, so after `t` is assigned another timer the block reads that one. In a function or under an `if`, `t` is not
visible in its own block.

- **Fails:** a repeating block that outlasts its period holds the script back (warning).
- **Status:** Implemented · [expiry blocks](specifications/accepted-syntaxes-v30.md#expiry-blocks),
  [shared variables](specifications/accepted-syntaxes-v30.md#variables-in-timer-media-and-button-blocks)

```tease
let done = false
timer async hidden 1 s { done = true }
wait 2 s
say done // true
```

### Time features that are not built

`noInterrupts { }` holds blocks back until its code ends; timer cues (`at`, `beforeEnd`, `finish`) work as for media.
Wall-clock scheduling has no accepted syntax.

**Status:** Not built: #1138 (`noInterrupts`), #7570 (timer cues) ·
[noInterrupts](specifications/accepted-syntaxes-v30.md#nointerrupts-blocks),
[scheduling](specifications/accepted-syntaxes-v30.md#36-scheduling)

### Calendar durations: `1 calendar month`

**Syntax:** a number, `calendar` and `d` `w` `mo` `y` (or `day(s)` `week(s)` `month(s)` `year(s)`) · `.months`
`.days` `.exactOffset`

- **Gives:** a `calendarDuration` for moving dates; a missing day becomes the month's last day.
- **Fails:** `month` without `calendar`; parts of a day or month (`1.5 calendar days`); use as elapsed time (`wait`).
- **Status:** Implemented · [durations](specifications/accepted-syntaxes-v30.md#durations)

```tease
let next = toDate("2026-01-31") + 1 calendar month // 2026-02-28
```

### Dates and times

**Syntax:** `getDate()` `getTime()` `getDateTime()` `getAbsoluteDateTime()` · `toDate(v)` `toTime(v)` `toDateTime(v)`
`toDateTime(date, time)` `toAbsoluteDateTime(v)`, with optional `default:` · `.toAbsoluteDateTime()` `.toDateTime()` ·
`.formatDate()` `.formatTime()` `.formatDateTime()` `.toISO()` `.toSeconds()` `.toMilliseconds()`

- **Takes:** strict ISO text such as `"2026-10-04"`, `"14:30"`, `"2026-10-04T14:30"`, `"2026-10-04T12:30:00Z"`, or a
  matching value (`toDate` of a `datetime`).
- **Gives:** a `date`, `time`, local `datetime`, or `absoluteDateTime` (a moment); getters use the player's clock and
  zone. Values show in the player's local format; `toISO` gives ISO text, `toSeconds` Unix time of a moment.
- **Fails:** other formats fail to convert, including an offset in local text or none in absolute text. With `default:`,
  the call gives the default.
- **Status:** Implemented · [conversion](specifications/accepted-syntaxes-v30.md#construction-and-conversion),
  [display](specifications/accepted-syntaxes-v30.md#display-and-technical-conversion)

```tease
let today = getDate()
let dinner = toDateTime(today, toTime("18:30"))
let deadline = getAbsoluteDateTime() + 2 h
say dinner.formatTime()
```

### Date arithmetic and fields

**Syntax:** `date ± calendarDuration` · `absoluteDateTime ± duration` · `date - date` · comparisons · `.year`
`.month` `.day` `.weekday` `.weekdayNumber` `.weekNumber` `.weekYear` · `.hour` `.minute` `.second` `.millisecond`

- **Gives:** `date - date` a `calendarDuration`; moment minus moment a `duration`. A `date` has the calendar fields, a
  `time` the clock fields, a `datetime` both: integers, except `weekday`, the day's name.
- **Fails:** `datetime + 2 h` (convert to absolute first); `time` arithmetic; ordering different kinds (their `==` is
  false); fields of an `absoluteDateTime` (convert it first).
- **Status:** Implemented · [arithmetic](specifications/accepted-syntaxes-v30.md#arithmetic-and-comparison)

```tease
let tomorrow = getDate() + 1 calendar day
say tomorrow.weekday
```

## Numbers and math

### Numbers: `integer`, `number`

**Syntax:** `5` `05` `-3` (integer) · `2.5` `.5` `5.` `1e6` `2e-4` (number)

- **Gives:** a dot or exponent makes a `number`. An `integer` fits where a `number` is wanted, the only automatic
  conversion. Division always gives a `number`.
- **Fails:** hexadecimal, `NaN`, decimal commas; a `number` where an `integer` is required (round it first).
- **Status:** Implemented · [§3](specifications/accepted-syntaxes-v30.md#3-numeric-types)

```tease
let count: integer = 5
let shares: integer = floor(10 / 4)
```

### Arithmetic and joining: `+ - * / %`, `+=`

- **Takes:** numbers; `+` also joins two texts or two lists. Text, numbers and booleans never convert into each other.
- **Gives:** `%` keeps the dividend's sign; `mod` uses the divisor's sign.
- **Fails:** other operand kinds (`"Score: " + 5`; write `"Score: ${5}"`); a known zero divisor or overflow.
- **Status:** Implemented · [§4](specifications/accepted-syntaxes-v30.md#4-arithmetic-operators)

```tease
let score = 10 * 2
score += 5
say [score / 2, -7 % 3] // [12.5, -1]
let menu = ["Back"] + ["Next"]
```

### Comparison and logic

**Syntax:** `==` `!=` `<` `<=` `>` `>=` · `and` `or` `not`

- **Takes:** booleans for `and`, `or`, `not`; two values of one kind for `<`, `<=`, `>`, `>=`. Collections and objects
  compare by contents.
- **Gives:** a `boolean`. For `==` and `!=`, a missing property, key or index counts as `null`, so
  `game["met"] == true` goes on without a `met`. `and`/`or` skip the right side when the left decides, with a warning
  when it asks or shows something. Precedence, strongest first: `()`;
  `.member`, `[i]`, calls; unary `+ -`; `* / %`; `+ -`; ranges; `otherwise`; comparisons, `is`; `not`; `and`; `or`.
- **Fails:** `&&`, `||`, `!`, `??`; chains such as `1 < x < 5`; something missing in any other use, such as `>` or a bare
  `if game["met"]`.
- **Status:** Implemented · [§5](specifications/accepted-syntaxes-v30.md#5-logical-and-comparison-operators),
  [precedence](specifications/accepted-syntaxes-v30.md#expression-precedence-and-associativity)

```tease
say not 5 == 3 and (true or false) // true
```

### Ranges: `a..b`, `a..=b`

- **Takes:** numbers; `for`, `randomInteger`, `toList` and waits need whole numbers.
- **Gives:** a `range`; `..=` includes the end. A reversed range is empty. `(range).toList()` gives a `list[integer]`.
- **Fails:** chained ranges; fractions where whole numbers are needed.
- **Status:** Implemented · [§6](specifications/accepted-syntaxes-v30.md#6-range-semantics)

```tease
for i in 1..=3 { say i }
let values = (1..=3).toList()
```

### Rounding, `min`, `max`

**Syntax:** `round(x)` `floor(x)` `ceil(x)` · `round(x, decimals: n)` · `min(a, b, …)` `min(list)`
`min(list, by: "property")`, the same for `max`

- **Gives:** `round`, `floor`, `ceil` give an `integer` (`round` takes halves away from zero); with `decimals:` a
  `number`. `min`/`max` take numbers, durations, calendar durations of one family (compared as calendar quantities
  without conversion to days or seconds), angles or one date kind, directly or from an explicitly named `by:` property
  in a list of objects, and keep `integer` when all are.
- **Fails:** mixed kinds or calendar families; `null`; an empty list.
- **Status:** Implemented · [rounding](specifications/accepted-syntaxes-v30.md#type-conversion),
  [decimals](specifications/accepted-syntaxes-v30.md#numeric-functions)

```tease
say [round(-2.5), floor(-2.5), ceil(-2.5)] // [-3, -3, -2]
say round(2.675, decimals: 2) // 2.68
say max(1 s, 500 ms)
```

### Math functions

**Syntax:** `abs(x)` `sign(x)` `sqrt(x)` `pow(x, y)` `mod(x, d)` `clamp(x, low, high)` · `pi` · `exp` `ln` `log10`

- **Gives:** `abs`, `mod`, `clamp` keep `integer` for integers; `sign` gives -1, 0 or 1; the rest give a `number`.
- **Fails:** `sqrt` of a negative, `mod` by 0, `ln` of 0 or less, `low > high`, named arguments.
- **Status:** Implemented; `pow` always gives a `number` · [§13](specifications/accepted-syntaxes-v30.md#numeric-functions)

```tease
say [abs(-2.5), sqrt(9), mod(-1, 3), clamp(12, 0, 10)]
let area: number = pow(3, 2)
```

### Angles: `90 deg`, `sin`

**Syntax:** `90 deg` `pi rad` (also `degree(s)`, `radian(s)`) · `sin` `cos` `tan` · `asin` `acos` `atan`
`atan2(y, x)` · `toDeg` `toRad`

- **Takes:** `sin`, `cos`, `tan`, `toDeg`, `toRad` take an `angle`; the inverse functions take numbers.
- **Gives:** angles add, scale, compare and show in degrees; the inverse functions give angles, the others numbers.
- **Fails:** `sin(30)` without a unit; `90deg` without a space; angle plus number.
- **Status:** Implemented · [§13](specifications/accepted-syntaxes-v30.md#exponentials-logarithms-and-angles)

```tease
let heading = 90 deg
heading += 0.5 rad
say sin(30 deg) // 0.5
```

### Randomness

**Syntax:** `random()` · `chance(percent)` · `randomInteger(range)` · `randomWeighted(dict)` ·
`randomWeighted(list, weight: "property")` · `randomNormal(mean, spread)` `randomBeta(a, b)`
`randomPert(low, likely, high)`

- **Takes:** a percentage 0–100; a whole-number range; weights of at least 0, one above 0.
- **Gives:** `random` a `number` from 0 up to 1; `chance` a `boolean`; `randomWeighted` a key or an element. All
  draws, also `list.random()` and `"${list}"`, come from the session's deterministic random source.
- **Fails:** invalid percentages, ranges or weights; an empty source.
- **Status:** Implemented · [randomness](specifications/accepted-syntaxes-v30.md#randomness),
  [weighted](specifications/accepted-syntaxes-v30.md#weighted-choice),
  [distributions](specifications/accepted-syntaxes-v30.md#random-distributions)

```tease
let die = randomInteger(1..=6)
if chance(25) { say die }
let exercise = randomWeighted(dict{ "squats": 3, "plank": 1 })
```

### Measurement units: `4 cm` (not built)

**Syntax:** a number and a unit of length (`mm cm m km inch ft yard mile`), mass (`g kg oz lb`), volume (`ml l`,
`US cup`, …) or temperature (`Celsius`, `Fahrenheit`) · `value.format(unit: "km", decimals: 1)`

- **Gives:** a measurement in SI units, shown in the player's unit system.
- **Status:** Not built: #7577 · [§3](specifications/accepted-syntaxes-v30.md#unit-values)

## Text

### Strings: `"…"`, `"""…"""`

- **Takes:** `"…"` for one line, `"""…"""` for several. Backticks are ordinary characters.
- **Gives:** a `string`. A block string removes a line break right after the opening `"""`, the line break and
  indentation before a closing `"""` on its own line, and the indentation its lines share.
- **Fails:** a line break inside `"…"`; an unknown escape.
- **Status:** Implemented · [§8](specifications/accepted-syntaxes-v30.md#physical-newlines-inside-strings)

```tease
say """
    First line.
    Second line.
    """
```

### Interpolation and escapes: `${…}`

**Syntax:** `"Hello ${expression}"` · escapes `\\` `\"` `\n` `\r` `\t` `\${`

- **Takes:** text, numbers, booleans, `null`, durations, angles, dates and times, scripts, regexes, or a list of them.
- **Gives:** text. A list picks **one random element** each time; `list.join()` shows all.
- **Fails:** objects, sets and dicts; an empty list.
- **Status:** Implemented. Not built: an object, set, dict, speaker or handle shows too, as in
  `say`, and a value from outside needs no test (#9308) ·
  [§8](specifications/accepted-syntaxes-v30.md#8-strings-and-interpolation)

```tease
let names = ["Ada", "Bo"]
say "Hello ${names}, all: ${names.join()}"
say "Quote: \"hi\"\nNext line"
```

### Text length and search

**Syntax:** `.length` · `.contains(part)` `.startsWith(part)` `.endsWith(part)` · `.indexOf(part)`
`.lastIndexOf(part)` · `.count(part)`

- **Takes:** text; positions count Unicode code points (characters) from 0; search is case-sensitive.
- **Gives:** `indexOf` and `lastIndexOf` give an `integer?`: `null` when not found, never -1.
- **Status:** Implemented · [text operations](specifications/accepted-syntaxes-v30.md#text-operations)

```tease
let text = "banana"
say [text.length, text.count("ana")]
say text.indexOf("x") otherwise -1 // -1
```

### Changing text

**Syntax:** `.substring(start, end)` · `.split(separator)` · `.replace(search, replacement)` · `.trim()`
`.trimStart()` `.trimEnd()` · `.uppercase()` `.lowercase()` `.uppercaseFirst()` · `.reverse()` · `.repeat(n)` ·
`.padStart(length, fill)` `.padEnd(length, fill)`

- **Gives:** a new `string`; text never changes in place. `end` is optional and excluded. `split` gives a `list[string]`
  that keeps empty parts; `replace` replaces every occurrence.
- **Fails:** positions out of range; an empty search text or fill.
- **Status:** Implemented · [text operations](specifications/accepted-syntaxes-v30.md#text-operations)

```tease
say " ada ".trim().uppercaseFirst()
say "red,green".split(",")
say "7".padStart(3, "0") // 007
```

### Regexes: `/pattern/flags`

**Syntax:** `/\d+/` · `/a/i` (flags `i`, `m`, `s`) · type `regex` · `toRegex(text, default: v)`

- **Takes:** RE2 patterns: no back references or lookaround; `\d`, `\w`, `\s` are ASCII (use `\p{Nd}`, `\p{L}`).
  `toRegex` takes pattern text and a `default:` for an invalid one.
- **Gives:** a `regex` value that can be saved and shown, not put in JSON.
- **Fails:** an invalid pattern; the `g` or `u` flag.
- **Status:** Partly built: a `toRegex` default of another type is refused, also where the result goes into a declared
  union that holds both (#5308) · [regexes](specifications/accepted-syntaxes-v30.md#regexes)

```tease
let rule: regex = /\d+/i
let typed = toRegex("\\d+", default: null)
```

### Regex methods

**Syntax:** `.matches(re)` `.contains(re)` · `.find(re)` `.findAll(re)` `.capture(re)` · `.indexOf(re)`
`.lastIndexOf(re)` `.count(re)` · `.split(re)` · `.replace(re, replacement)`

- **Takes:** in a replacement, `$0` is the match, `$1` a group, `$<name>` a named group, `$$` a dollar.
- **Gives:** `matches` tests the whole text; `find` gives the first match or `null`; `findAll` a `list[string]`;
  `capture` the match and its groups, or `null`.
- **Fails:** a missing group in a replacement; a search over the work limit (runtime).
- **Status:** Implemented · [regexes](specifications/accepted-syntaxes-v30.md#regexes)

```tease
say "1234".matches(/\d{4}/)
say "moved 3 times".capture(/moved (\d+) times/)
say "2026-10-14".replace(/(\d+)-(\d+)-(\d+)/, "$3.$2.$1")
```

### Message markup

**Syntax** in `say` text: `*italic*` `**bold**` `~~strike~~` `` `code` `` `[u]…[/u]` · `[color=red]…[/color]`
`[bg=gold]…[/bg]` · `[weight=bold]…[/weight]` (thin, light, normal, medium, semibold, bold, black) ·
`[size=large]…[/size]` (small, normal, large, x-large) · `[label](https://…)`, bare `https://…` · at a line start:
`# ` to `### `, `> `, `- `, `1. `

- **Takes:** the text after interpolation; a span stays on one line.
- **Gives:** formatted chat text; markers do not count toward reading time.
- **A website** is a link in a message, `[label](https://…)`, also with an address the script works out,
  `[label](${address})`; only `http` and `https` addresses become links. The script does not wait for a link: where it
  must, a `showButton` after it does.
- **Fails:** malformed markup stays plain text; a literal invalid colour is a compile error.
- **Status:** Implemented. Not built: GitHub's Markdown as in a GitHub comment, with HTML as plain text, the bracket
  forms above, a picture by address as a link, and a few differences, such as a countdown and blank lines that stay as
  written (#9310) · [ADR 0011](decisions/0011-say-string-literals.md#a-messages-markup-is-githubs-markdown) ·
  [message markup](specifications/message-markup.md)

```tease
say "# Rules\n- **Kneel**\n- [color=red]Do not move[/color]"
say "[Watch this](https://example.com/video)"
```

### Literal text in markup: `escapeMarkup`

**Syntax:** `escapeMarkup(text)` · or a backslash before a marker, written `\\` inside a string

- **Gives:** text shown exactly as typed; interpolated text is otherwise read as markup.
- **Status:** Implemented · [markup helper](specifications/message-markup.md#shared-helper-contracts)

```tease
let typed = "**literal**"
say "You wrote ${escapeMarkup(typed)} and \\*this\\*"
```

## Collections

### Objects: `{ name: value }`

**Syntax:** `{ name: value }` · `object.name` · `object.name = value`

- **Gives:** an object; `==` compares names and values in any order.
- **Fails:** duplicate names; indexing; a property the object does not have.
- **Status:** Implemented; an object keeps exactly its literal's properties ·
  [§15](specifications/accepted-syntaxes-v30.md#15-objects)

```tease
let door = { name: "front", locked: true }
door.locked = false
```

### Copies

Assigning, passing, returning or storing a list, set, dict or object makes a deep copy; speakers and handles stay
shared references.

- **Fails:** changing a value no variable holds, such as `[1, 2][0] = 3`.
- **Status:** Implemented. Not built: a copy starts with what its source holds at that line, something empty has no kind
  yet, and only a type that the creator wrote goes along, a union included; now it takes the kind that the compiler
  knows there, or else the first later store decides and the script can stop at the copy (#7927) ·
  [ADR 0014](decisions/0014-core-runtime-value-semantics.md)

```tease
let original = { items: [1, 2] }
let copied = original
copied.items.add(3)
say original.items // [1, 2]
```

### Lists: `[a, b]`

**Syntax:** `[a, b]` · `list[T]` · `items[i]` · `items[i] = value` · `.length` `.first` `.last` `.random()`

- **Takes:** one element type or a declared union; a zero-based `integer` index.
- **Gives:** an ordered list (at most 1,000,000 elements). Write `items.last`, not `items[items.length - 1]`.
  `items.random()` draws an element again at each use; without its parentheses it is an error.
- **Fails:** mixed types without a union; an index past the end; `first` or `random()` of an empty list; a list, a set, a saved
  value or a typed default whose type nests more than 255 levels, when the checker follows its type (`TSC012`:
  [`compiler.core-value-depth`](RESOURCE-LIMITS.md#coarse-type-core-bounds)).
- **Status:** Implemented · [§16](specifications/accepted-syntaxes-v30.md#16-lists)

```tease
let items = ["key", "map", "rope"]
items[0] = "torch"
say items.last // rope
```

### Changing a list

**Syntax:** `.add(v)` `.addAll(list)` · `.remove(v)` · `.removeAt(i)` `.removeFirst()` `.removeLast()` · `.clear()` ·
`.sort()` `.sort(by: "property", descending: true)` `.shuffle()` `.reverse()`

- **Takes:** `sort` needs one kind: numbers, text, durations, calendar durations of one family, angles or one date
  kind. `by:` sorts objects by that property, its name written in the call; `descending: true`, also without `by:`,
  puts the highest first. Equal ones keep their order.
- **Gives:** changes the list. `remove(v)` removes the first element `==` to `v`; `removeAt`, `removeFirst` and
  `removeLast` return the element, the others `null`.
- **Fails:** a bad index; `removeFirst` or `removeLast` of an empty list; a `by:` property that an object lacks;
  `remove` of a missing value only warns.
- **Status:** Implemented. Not built (#7581): `sort() { key(item) { return … } }` for what is worked out ·
  [§16](specifications/accepted-syntaxes-v30.md#16-lists)

```tease
let tasks = ["wash", "feed", "walk"]
tasks.add("rest")
say tasks.removeFirst() // wash
tasks.sort()
let toys = [{ name: "rope", level: 2 }, { name: "gag", level: 3 }]
toys.sort(by: "level", descending: true)
say toys.first.name // gag
```

### Reading a list

**Syntax:** `.contains(v)` · `.indexOf(v)` `.lastIndexOf(v)` · `.count(v)` · `.get(i, default: v)` · `.take(n)`
`.takeLast(n)` · `.join()` `.join(separator)` · `.toSet()` · `.union(c)` `.intersection(c)` `.difference(c)`

- **Gives:** `indexOf` an `integer?`, `null` when absent; `get` the element, or the default for a missing index; `take`
  a new list; `join` one text, `", "` between by default; the set operations a new list (see [Sets](#sets-seta-b)).
- **Fails:** `join` of values that cannot be shown.
- **Status:** Implemented; the `get` default does not decide the type of an empty list, a default of another type
  needs a declared union, and an index of unknown type that is no whole number fails when the script runs. Not built: on
  unknown data from outside, `get` giving the default also for a value of another kind or a `null` (#7927), and `join`
  showing every value (#9308), and taking a piece that says what each item looks like,
  `join("\n") { line(item, position) { return … } }` (#7581) · [§16](specifications/accepted-syntaxes-v30.md#16-lists)

```tease
let deck = ["ace", "king", "ace"]
say deck.get(5, default: "none") // none
say deck.count("ace")
say deck.take(2).join(" / ")
```

### Sets: `set[a, b]`

**Syntax:** `set[a, b]` · `set[T]` · `.length` `.first` `.last` `.random()` · `.add(v)` `.remove(v)` `.clear()`
`.contains(v)` `.toList()` · `.union(c)` `.intersection(c)` `.difference(c)`

- **Gives:** a set without duplicates (by `==`) in insertion order; `==` between sets ignores order. `union`,
  `intersection` and `difference` accept a list or set and return the kind they are called on, each element once.
- **Fails:** indexing; list-only methods such as `sort`, `get`, `join` and `+`.
- **Status:** Implemented · [ADR 0013](decisions/0013-set-collection.md)

```tease
let names = set["Ada", "Bo", "Ada"]
names.add("Cy")
say names.union(["Di"]).toList()
```

### Dicts: `dict{ key: value }`

**Syntax:** `dict{ name: v, "any key": v, [expression]: v }` · `dict[string, T]` · `d[key]` · `d[key] = v` ·
`.contains(k)` `.remove(k)` `.clear()` `.get(k, default: v)` · `.length` `.keys` `.values` · `for key, value in d`

- **Takes:** text keys; one value type or a declared union.
- **Gives:** a table in insertion order. `remove` returns the value; loops visit a snapshot. Equal computed keys
  known only at runtime keep the later value.
- **Fails:** two identical literal keys; non-text keys; reading or removing a missing key.
- **Warns:** where no line adds the key to the variable's dict: `TSV081` at `is`, `==`, `!=`, `switch`, `contains` and
  `get`, `TSV043` at any other read or at removing it.
- **Status:** Implemented; as for lists, the `get` default does not decide the value type. Not built: a text written as
  a key always quoted, a bare name read as an expression (#4762); `get` on unknown data from outside, as for lists,
  and a warning instead of an error for two identical literal keys (#7927) ·
  [§40](specifications/accepted-syntaxes-v30.md#40-dictionaries)

```tease
let toys = dict{ collar: "leather", "soft cuffs": "wrist" }
toys["collar"] = "steel"
for name, toy in toys { say "${name}: ${toy}" }
say toys.get("gag", default: "none")
```

### Statistics and trends

**Syntax:** `sum(list)` `average(list)` `median(list)` `stddev(list)` · `percentile(list, p)` · each with optional
`by: "property"` · `linearRegression(list)` · `linearRegression(list, x: "property", y: "property")` (or `y:` alone)
· `predict(line, x)`

- **Takes:** numbers or exact durations (`sum` also angles), or objects with `by:`; a percentile from 0 to 100.
  Without `x:`, x is the zero-based index.
- **Gives:** a sum of integers gives an `integer`, other numeric results a `number`; durations stay durations, an
  angle sum is an `angle`. `linearRegression` gives `{ slope, intercept, r2, start }`; `predict` the value at `x`.
- **Fails:** too few values; mixed kinds.
- **Status:** Implemented · [statistics](specifications/accepted-syntaxes-v30.md#statistics),
  [trends](specifications/accepted-syntaxes-v30.md#trends)

```tease
let scores = [12, 15, 11, 18]
say [sum(scores), average(scores), percentile(scores, 25)]
let laps = linearRegression([62 s, 60 s, 59 s])
say predict(laps, 3)
```

## Media and camera

### Stage image: `showImage`, `hideImage`

**Syntax:** `showImage "path"` · `showImage null` · `hideImage` · `showImage tagged …` ([tags](#tags-and-tagged-picks))

- **Gives:** an image until replaced or hidden; `null`, or tags that no image matches, clears it with a warning.
- **Status:** Implemented · [stage image](specifications/accepted-syntaxes-v30.md#stage-image)

```tease
showImage "images/room.jpg"
hideImage
```

### `playAudio`, `playVideo`

**Syntax:** `playAudio "file"` · `playAudio async repeat "file"` · `playAudio(file: f, async: true, repeat: 3 times,
startAt: D, endAt: D, volume: v, priorityInterrupt: true) { }`, the same for `playVideo`

- **Takes:** `async:` and `priorityInterrupt:` must be the literal `true` or `false`; `repeat:` is `true` or `false`, a
  count (`3 times`) or a duration.
- **Gives:** waits for the end; with `async`, gives a [media handle](#media-handles-stopaudio) once the file has
  loaded, while playback continues. A file that fails to load or to play warns and the script goes on.
  With `priorityInterrupt: true` all its blocks also interrupt a block that lacks it.
- **Fails:** invalid ranges or volume (0–1); endless repeat without `async`; `priorityInterrupt: true` without a block.
- **Status:** Partly built: video does not play in the Playroom yet (#7580) ·
  [audio and video](specifications/accepted-syntaxes-v30.md#audio-and-video)

```tease
playAudio "sounds/bell.mp3"
let music = playAudio(file: "music/track.mp3", async: true, repeat: 3 times, volume: 0.5)
```

### Media handles, `stopAudio`

**Syntax:** `.pause()` `.resume()` `.stop()` · `.position` `.remaining` `.duration` `.elapsed` `.volume` `.state` ·
`stopAudio`

- **Gives:** control of async media; `position`, `remaining` and `volume` can be set; `state` is `"running"`,
  `"paused"`, `"finished"` or `"stopped"`. `stopAudio` stops every sound.
- **Fails:** writing read-only fields; most operations on finished media warn and do nothing.
- **Status:** Implemented · [media handles](specifications/accepted-syntaxes-v30.md#media-handles),
  [stopAudio](specifications/accepted-syntaxes-v30.md#stopping-all-audio)

```tease
let music = playAudio async "music.mp3"
music.position += 5 s
music.volume = 0.5
```

### Media cues: `at`, `beforeEnd`, `finish`

**Syntax:** `play… { at D { } beforeEnd D { } finish { } }` · `play… { statements }`

- **Gives:** cue blocks run at those positions in each play-through; a plain block at the end of each play-through;
  `finish` once after natural completion, never after a stop, a replacement or a failed load. Blocks may use their
  media's handle.
- **Fails:** `finish` with endless repeat.
- **Status:** Implemented. Not built: `finish` with endless repeat only warns (#7927) ·
  [cues](specifications/accepted-syntaxes-v30.md#cues)

```tease
let music = playAudio async "music.mp3" {
    at 30 s { music.volume = 0.2 }
    finish { say "Finished" }
}
```

### Camera: `showCamera`, `takePhoto`

**Syntax:** `showCamera` · `showCamera stage` · `view.placement = "window"` · `hideCamera` · `takePhoto()` ·
`takePhoto(tags: list)`

- **Gives:** a live camera view; `takePhoto` captures without asking, from the camera the Playroom opened at the start,
  and gives a stored image reference, or `null` without a camera.
- **Status:** Implemented · [camera view](specifications/accepted-syntaxes-v30.md#camera-view),
  [takePhoto](specifications/accepted-syntaxes-v30.md#33-browser-api-file-folder-and-camera-references)

```tease
let view = showCamera stage
let photo = takePhoto(tags: ["bedroom"])
hideCamera
```

### Layered scene (not built)

**Syntax:** `showBackgroundImage` `showBackgroundColor` `showOverlayImage` `showOverlayVideo` `moveOverlay`
`animateOverlay` `hideOverlay` `showBlur` `hideBlur` `drawRectangle` `drawEllipse` `drawLine` `drawText`
`removeDrawing` `imageSize`

- **Gives:** backgrounds, moving overlays, blur and drawings; several signatures are still open.
- **Status:** Not built: #7575 · [future scene](specifications/accepted-syntaxes-v30.md#future-layered-scene)

## Storage and data

### `save`, `delete`

**Syntax:** `save value as key` · `delete key`

- **Takes:** a text key; plain data: text, numbers, booleans, collections, objects, ranges, durations, angles, dates,
  scripts, regexes, file references.
- **Gives:** a copy kept for this player and Tease; `save null` or `delete` removes it.
- **Fails:** speakers and handles. A failed write keeps the old data and warns. The key `"lastVersion"`, written in
  quotes in a `save`, `delete` or `load`, is a compile error: TeaseScript reserves it for the version of a player's
  save.
- **Status:** Implemented · [§25](specifications/accepted-syntaxes-v30.md#25-persistent-storage-and-keys)

```tease
save { level: 4 } as "progress"
delete "progress"
```

### `load`

**Syntax:** `load(key, default: v)` · `load key, default: v`

- **Gives:** the stored value, or the default (evaluated only then) when the key is missing. For a literal key, a
  stored value of the wrong type also takes the default. With a computed key
  the compiler cannot know the type; the receiving variable checks the value at runtime, which can fail. Into a written
  `object`, every stored property is kept, and a property the object default names takes the default's value when it is
  missing and required, or of the wrong type. In a list, set or dict of objects, the default's first element or value
  supplies each such property. A property that some object the default can give lacks is not required. A dict of
  objects differs from a list or set: in any dict, and where the compiler cannot tell which objects the default holds
  (one changed, chosen or returned by a function), a property missing from a stored element stays missing; one of the
  wrong type is still repaired (#6033).
- **Fails:** no default; `default: null` on a literal key without a declared type.
- **Warns:** `TSV081` for a name that no line saves, beside one that looks like it, that a line saves with a value that
  is surely not `null`, and that no line loads. Where that one is loaded too, it is a hint in the editor.
- **Status:** Implemented. Not built: with a computed key too, the default says what comes, and a stored value of the
  wrong type takes it (#7927); `default: null` without a written type gives what was saved, to be tested with `is`
  (#7927); of a list, set or dict that is wrong only in part, only that part is lost or replaced, while a written type
  with `default: null` stays all or nothing (#9359) ·
  [§25](specifications/accepted-syntaxes-v30.md#25-persistent-storage-and-keys)

```tease
let score = load("score", default: 0)
let nickname: string? = load("nickname", default: null)
```

### `lastVersion` (not built)

**Syntax:** `version: 2.0.0` in the header of `main.tease` · `lastVersion < "2.0.0"` · `save "2.0.0" as "lastVersion"`

- **Gives:** the version of the Tease that the player's save is up to date with, the same for the whole session; for a
  new player the current one. The `save` says that an update is done, from the next session on. In a script without such
  a line, the first `save` does it.
- **Fails:** a copy, as in `let from = lastVersion`; a version above the Tease's own; no `version:` in the header.
- **Status:** Not built: #9524 · [ADR 0043](decisions/0043-the-version-of-a-tease-and-old-saves.md)

```tease
if lastVersion < "2.0.0" {
    let bonus = askChoice "Do you want five points to start with?"
    if bonus { save 5 as "points" } else { save 0 as "points" }
    save "2.0.0" as "lastVersion"
}
```

### JSON and Base64

**Syntax:** `toJson(value)` · `toJson(value, files: false)` · `fromJson(text, default: v)` ·
`fromJson(text, default: v, files: false)` · `toBase64(text)` · `fromBase64(text, default: v)`

- **Gives:** JSON or Base64 text; decoding gives the value, or the default for malformed input. Stored files become
  `data:` URLs unless `files: false`. Into a written `object`, every JSON key is kept, and a property the object default
  names takes the default's value when it is missing and required, or of the wrong type. In a list or dict of objects,
  the default's first element or value supplies each such property. A JSON array decodes to a list; where the expected
  type is a set, the call gives its default. Not built: the array becoming the set (#4632). A property that some object
  the default can give lacks is not required. A dict of objects differs from a list: in any dict, and where the compiler
  cannot tell which objects the default holds, JSON missing a property in an element gives the whole default; a property
  of the wrong type is still repaired (#6033).
- **Fails:** calendar durations, ranges, scripts, regexes and handles in JSON.
- **Status:** Implemented. Not built: contents that the script does not name stay unknown, also after a store, so a use
  without `is` still warns then (#7927); of JSON that is wrong only in part, only that part is lost or replaced, while a
  written type with `default: null` stays all or nothing, and a list that fits neither side of
  `list[integer] | list[string]` gives the whole default (#9359) ·
  [JSON](specifications/accepted-syntaxes-v30.md#json-and-base64)

```tease
let text = toJson({ rounds: 3 })
let tasks: list[string] = fromJson("[\"stand\"]", default: [])
```

### Hashes and encryption

**Syntax:** `hashText(text)` · `hashFile(file)` · `encryptText(text, password: t, publicKey: k, timeLock: moment)` ·
`encryptFile(…)` · `decryptText(text, password: t, key: k, default: v)` · `decryptFile(…)`

- **Takes:** `password:`, `publicKey:` and `timeLock:` are the ways to open the lock: give all three or none, each
  also `true` (the player sets it) or `false` (not used).
- **Gives:** a SHA-256 as 64 hex digits; locked text or a locked file; decrypting gives the original, or the default
  when it does not open.
- **Fails:** only one or two of the three; a missing default.
- **Status:** Implemented; a default of another type needs a declared union ·
  [hashes](specifications/accepted-syntaxes-v30.md#hashes),
  [encryption](specifications/accepted-syntaxes-v30.md#encryption)

```tease
let locked = encryptText("ready", password: "corner", publicKey: false, timeLock: false)
say decryptText(locked, password: "corner", default: "")
```

### Stored files

**Syntax:** `fileFromBase64(text, default: v)` · `fileToBase64(file)`

- **Gives:** a stored file reference (only images are shown), or the default for bad input; the file as Base64.
- **Status:** Implemented; a default of another type needs a declared union ·
  [stored files](specifications/accepted-syntaxes-v30.md#stored-files)

```tease
let file = fileFromBase64("SGVsbG8=", default: null)
```

### Data across players and Teases (not built)

`publishToPlayers` · `loadFromPlayers` · `loadFromTease` · `getTeaseMetadata` (with `sessions`) · `askProfileChange` ·
`getPlayerHistory` · `playerProfile.settings`, `.toys`, `.hardcore`

[ADR 0031](decisions/0031-data-across-teases-and-players.md) replaces `loadFromTease` with `load` and `save` with
`teaseId:` when #6351 builds them, and its decision 6 replaces the data shared between players when #6068 builds it.

**Status:** Not built: #6351 (`load` and `save` with `teaseId:`, `getTeaseMetadata`), #6068 (data shared between
players), #7578 (the profile's data, its changes and the player's history) ·
[shared data](specifications/accepted-syntaxes-v30.md#script-global-and-cross-script-data),
[profile changes](specifications/accepted-syntaxes-v30.md#profile-changes)

## Popups and dialogs

### `showPopup`, `exportText`

**Syntax:** `showPopup message` · `showPopup(message, buttonText: t)` · `exportText(text, title: t, fileName: t)`

- **Gives:** each waits until its action completes. `showPopup` shows a dialog outside the chat and gives the time
  waited; `exportText` offers the text to copy or download.
- **Status:** Implemented; `notify "message"` (a system notification) is not built (#7579) ·
  [§31](specifications/accepted-syntaxes-v30.md#31-popups-and-system-notifications)

```tease
showPopup "Task completed"
exportText(toJson({ rounds: 3 }), title: "Your preset", fileName: "preset.txt")
```

### `importText`

**Syntax:** `importText(title: t, prefill: t)`

- **Gives:** a dialog with an editable text field and Paste, Load file, Import and Cancel; the text, or `null` on
  Cancel (`string?`). Import works only when the field holds text. The title is "Paste or load" by default; the field
  starts with `prefill:`, checked as `askText`'s.
- **Status:** Implemented · [import text](specifications/accepted-syntaxes-v30.md#import-text)

```tease
let notes = importText(title: "Paste your saved notes")
let more = importText(prefill: notes)
```

## Debugging

### `debugMode`, warnings

`debugMode` is a read-only `boolean`, true in a Debug session. A few problems, such as `showImage null` or a media
file that fails to load or to play, continue with a developer warning; other runtime errors stop at their line.

- **Status:** Partly built: replacing a bad value at runtime and continuing is not built (#7576) ·
  [debug mode](specifications/accepted-syntaxes-v30.md#debug-mode),
  [§34](specifications/accepted-syntaxes-v30.md#34-runtime-warnings-and-recoverable-values)

```tease
if debugMode { say "Debug session" }
```

## Not TeaseScript

Rejected or reserved forms ([§39](specifications/accepted-syntaxes-v30.md#39-rejected-and-reserved-syntax)), and
mistakes from other languages; most errors name the replacement.

| Do not write | Write |
| --- | --- |
| `;` | nothing: one statement per line |
| `# note` | `// note` |
| `` `text ${x}` `` | `"text ${x}"` |
| `"Score: " + 5` | `"Score: ${5}"` |
| `if count { }` | `if count > 0 { }` |
| `&&`, `\|\|`, `!`, `??` | `and`, `or`, `not`, `otherwise` |
| `===`, `!==`; `i++`, `i--` | `==`, `!=`; `i += 1`, `i -= 1` |
| `a ~= b` | `a != b` |
| `var` | `let` |
| `elif`; `for (let i = 0; i < 3; i++)` | `else if`; `for i in 0..3` |
| `for i in range(3)` | `for i in 0..3` |
| `print(x)` | `say x` |
| `None`, `nil`, `undefined`; `True`, `False` | `null`; `true`, `false` |
| `1 < x < 5` | `1 < x and x < 5` |
| `set x = 1`, `procedure`, `record` | `x = 1`, `function`, an object literal |
| `function name() { }`, `call name()` | `function name { }`, `name()` |
| `wait 5`, `5 m`, `1 h 30 min`, `sin(30)` | `wait 5 s`, `5 min`, `1 h + 30 min`, `sin(30 deg)` |
| `getDate() + 1 day` | `getDate() + 1 calendar day` |
| `timestamp`, `getTimestamp()` | `absoluteDateTime`, `getAbsoluteDateTime()` |
| `choose`, `removePermanentButton(b)` | `askChoice`, `b.remove()` |
| `default:` on an ask; `load "k"` | `prefill:`; `load("k", default: v)` |
| `fallback`, a label after a file path | ordinary control flow; files start at the top |
| `items[items.length - 1]`; `indexOf(x) == -1` | `items.last`; `indexOf(x) == null` |
| standalone `pause`, `resume`, `stop` | `handle.pause()` and the like |
