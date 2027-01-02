# ADR 0029: Collection types (`list[T]`, `set[T]` and `dict[K, V]`, keys of any kind, and two-variable loops)

**Status:** Accepted; not yet built. Each part is built in the order of decision 12.
**Decision source:** Owner decisions of 2026-11-29 on #4762, relayed by the owner's assistant (comments 51290, 51324,
51655, 52043, 52501 and 52857); a key may be any value a set may hold: owner decision of 2026-11-28 (#4762); the order
of decision 12: the compiler coordinator's, which the owner left to it and accepted (comment 51290, point 9); a bare
`list`, `set` or `dict` on data from outside (decision 1): owner decision of 2026-12-28 (#7927, comment 191025)

Not built: #4762
Not built: #5868, a union of whole collections with different element types (decision 1)

## Context

Today the element type comes first (`integer[]`, `integer set`, `integer dict`;
[V30 §13](../specifications/accepted-syntaxes-v30.md#13-explicit-types), [ADR 0021](0021-static-types.md) rule 3.1), a
dict's key is always text, written `collar:`, `"soft cuffs":` or `[expr]:` in a literal
([V30 §40](../specifications/accepted-syntaxes-v30.md#40-dictionaries)), and a two-variable `for` takes a dict only
([V30 §23](../specifications/accepted-syntaxes-v30.md#23-loops)). #536 deferred keys other than text. The owner decided
on a proposal that changes all three. The owner's words are quoted where #4762's comments quote them, in their original
Dutch with an English rendering.

## Scope

This record holds the decisions until they are built. V30 and the [TeaseScript reference](../TEASESCRIPT-REFERENCE.md)
describe the language as built until the change that builds each part, which brings that part's accepted text to V30
and updates the other accepted texts it affects (comments 51291 and 51655). How storage, checkpoints and host values
carry a key that is not text is the runtime coordinator's to decide, moves the save's version, and is not decided here.

## Decision

The examples show accepted syntax that does not compile until its part is built.

### 1. Notation

The types a collection holds are written in brackets after the collection: `list[T]`, `set[T]` and `dict[K, V]`. A
union goes inside the brackets, as in `list[integer | string]`. The type names stay `integer` and `string`; there is no
`int` or `str`.

A bare `list`, `set` or `dict` stays valid. It means a list (set, dict) whose contents follow from what goes in, as for
a variable without a type: `let d: list = [1]` holds integers (comment 52857). On data from outside its contents stay
unknown instead, whatever goes in ([ADR 0021](0021-static-types.md) rule 1.7; owner, 2026-12-28). Of the choice of
2026-11-29 the owner said: "Voor mij heb ik 29 november niet echt heel veel nagedacht over hoe het eruit ziet voor data
van buiten" (on 29 November I did not really think much about how it looks for data from outside).

```text
let scores: dict[string, integer] = dict{ "oak": 1 }
let rows: list[dict[string, integer]] = [scores]
let seen: set[integer] = set[1, 2]
```

The old spelling is "meteen fout" ("wrong at once"): a compile error that names the new form, with no transition.

A written union may also hold a scalar and a whole collection, as in `integer | list[integer]`, built under #4795
(comment 52501). A union of two whole collections, as in `list[integer] | set[integer]`, is allowed anywhere, like
`integer | list[integer]` (comment 52857; that it holds anywhere is the assistant's conclusion, told to the owner
without an answer).

### 2. A dict with brackets writes both types

A dict with brackets always writes its key type and its value type, `dict[string, integer]`; there is no `dict[V]` for
text keys (comment 52857). The owner's reason: typing is no argument once the editor has good autocomplete.

### 3. Key types

A key may be any value a set may hold ([V30 §16](../specifications/accepted-syntaxes-v30.md#16-lists)), and `true` and
`false` are keys of their own (2026-11-28). A union of whole collections is allowed as a key type, as in
`dict[list[integer] | set[integer], string]`.

Two keys are the same key by the set rule: keys are equal when `==` says so, so `1` and `1.0` are one key. A dict keeps
its own copy of a key, so a script that later changes the list it used as a key does not change the key (comment
52857).

### 4. Keys in a `dict{}` literal

A string literal used as a key is quoted, as in Python: `dict{ "oak": 1 }`. `true:`, `1:` and a list's literal are those
values as keys, so a key that is not text needs no `[expr]:` slot ("Anders krijg je bij een lijst je dan blokhaken om
blokhaken heen": otherwise a list gets brackets around brackets). A bare name in a `dict{}` literal is an expression, as
in Python (comment 51324). The rule as comment 51376 gives it: a quoted string is a text key; a name reads that name's
value, and an unknown name is a compile error; `true`, `1` and `[1, 2]` are those values; `[key]:` is a list with one
element, where it was the computed slot until now; entries run in source order, each key before its value. A property
name in an object literal and a form's field names stay bare words.

```text
let tree = "birch"
let heights: dict[string, integer] = dict{ "oak": 20, tree: 15 }    // the keys "oak" and "birch"
let answers: dict[boolean, string] = dict{ true: "yes", false: "no" }
let steps: dict[list[integer], string] = dict{ [1, 2]: "pair", [3]: "one" }
```

Scripts and tests that this changes are not counted: "Die importer moet gewoon opnieuw gefixt worden dat dat werkt. Het
interesseert me niet welke scripts daardoor veranderen." (The importer just has to be fixed again so that it works; it
does not matter which scripts change because of it.) The importer writes text keys quoted, and the tests follow.

### 5. Two identical literal keys

Two identical literal keys in a dict literal, as in `dict{ "a": 1, "a": 2 }`, give a warning, on normal and on strict,
and the later value wins (owner, 2026-12-29, in place of 2026-11-29; [ADR 0021](0021-static-types.md) rule 1.10; not
built: #7927). A bare name there is an expression, so equal values from variables are not detected, and the later value
wins when the script runs.

### 6. A key of the wrong type

A key of the wrong type at a read is a compile error, and so is one at a store, `contains` or `remove` (comment 52857).
A key of unknown type, from JSON for example, without a test gives a warning and a check in play, and an error on strict
(owner, 2026-12-29; not built: #7927).

### 7. Weighted dicts and form fields

A weighted dict ([`randomWeighted`](../specifications/accepted-syntaxes-v30.md#weighted-choice)) returns its key as a
copy. An ask form's field names ([Forms](../specifications/accepted-syntaxes-v30.md#forms)) stay text for now.

### 8. The two-variable `for`

A two-variable `for` takes a dict, a list or an object. A list gives each position, from 0, and its element. An object
gives the properties that are present, in the object's order, and the value's type is the union of the properties'
types. This loop also reads the properties an open shape does not name (#3930; comment 51655). An object loop's first
variable is the property's name, a `string` (comment 52857; the assistant's, told to the owner without an answer).

```text
for position, value in [10, 20] { ... }   // 0 and 10, then 1 and 20
for name, value in task { ... }           // each property task has
```

### 9. A loop variable takes no written type

A loop variable takes no written type. In a loop over a list, its type follows from the list; for JSON, the type goes
at `fromJson`, as in `let values: list[integer] = fromJson(saved, default: [])`.

### 10. `toJson`, `fromJson` and keys that are not text

`toJson` refuses a dict with a key that is not text, unless its optional parameter `keysAsText: true` converts such keys
to text, so that the script knows they are stored as text:

- two keys that give the same text stop the export with an error that names both;
- a speaker or a timer as a key is refused even with `keysAsText`, with an error that says why; that other handles are
  too is a reading;
- `fromJson` reads keys back as text.

`keysAsText` writes each key as `${…}` shows it (the assistant's, told to the owner without an answer). `toJson`'s
refusal and its error for two keys with the same text are compile errors where the compiler sees them, under the owner's
rule of 2026-11-29 that a certain play-time error is also a compile error (comment 52857).

```text
let text = toJson(steps, keysAsText: true)    // asks for the list keys as text; two keys with one text stop the export
```

### 11. No built-in `between`

There is no built-in `between`. A list, a dict and an object stay distinct.

### 12. The order of building

In this order: the notation alone, in one change while few pull requests are
open, since it rewrites every use of the old notation; then the loops; then typed keys, together with the runtime's
formats. The importer's change of decision 4 is part of the notation's landing (comment 51324).
Which part of the build brings the `dict{}` literal's new reading of keys (decision 4) is the compiler coordinator's to
decide, in the plan of the notation's build (comment 52857).

## Consequences

- Every use of the old notation in scripts, tests and documents changes with the notation, and the old spelling stops
  compiling.
- The parts' builds correct these texts, each for what it builds: V30
  [§13](../specifications/accepted-syntaxes-v30.md#13-explicit-types),
  [§16](../specifications/accepted-syntaxes-v30.md#16-lists),
  [§23](../specifications/accepted-syntaxes-v30.md#23-loops),
  [§40](../specifications/accepted-syntaxes-v30.md#40-dictionaries),
  [JSON and Base64](../specifications/accepted-syntaxes-v30.md#json-and-base64) and the other type examples; the
  TeaseScript reference; [ADR 0013](0013-set-collection.md)'s `T set`;
  [ADR 0014](0014-core-runtime-value-semantics.md)'s text keys; [ADR 0021](0021-static-types.md) rules 1.8 (a dict key
  is text) and 3.1. Rule 3.4 gains exceptions for written unions that hold a whole collection, beside a scalar (#4795)
  or beside another whole collection (decision 1), and for inferred unions for object loop values (decision 8).

## Alternatives considered

The proposal of #4762 set out:

- a word notation (`list of integer`, `dict from integer to string`), or keeping the list suffix (`integer[]` beside
  `set[integer]`); a temporary alias for the old spelling;
- `dict[V]` as the form for text keys;
- keeping `collar:` as text and the `[expr]:` slot for keys that are not text, with a bare `true:` a compile error;
- `toJson` converting keys to text by itself; for its parameter, `stringifyKeys: true` or `nonTextKeys: "tagged"`.
