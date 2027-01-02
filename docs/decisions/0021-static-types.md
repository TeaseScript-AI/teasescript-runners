# ADR 0021: Static types (enforcement, unions, type tests, and narrowing)

**Status:** Accepted. The object-shape amendment (#3930), its open shape included, is accepted and not yet implemented.
The V30 specification update lands with its build. Not built: #8964, what `fromJson` gives (rule 2.6); #7927, one rule
for data from outside and what the `let` line says of it (rule 1.7), one rule for every copy (rule 1.3), a call that
skips a side of a test, what a followed variable leaves out, and following into calls and between two variables (rule
1.11), a test for a speaker, in a helper, or kept in a variable (rule 5.1), a `default:` under a computed key (rule 6.2),
a warning for a possible `null` or a written union without a test (rules
1.9, 3.5, and 5.6), the value of a `number` where a whole number is needed (rules 1.2 and 2.2), and what became of the
small exceptions of 2026-11-29 (rules 1.5, 1.10, and 1.11), a value that perhaps does not fit though its type does
(rule 1.10), the error at a use of a missing key through a variable, and a misspelled name in a dict that travels
(rule 4.6), and `default: null` without a written type (rule 6.2); #9308, a value from outside in a sentence (rule
1.7); #9359, only the odd part of a save or JSON is lost, and a list that fits no side of a union (rules 2.6 and 6.5);
#9564, a scene that is missing or empty (rules 1.10 and
1.11); #9550, what a timer or button block knows (rules 1.3 and 5.5); and the strict setting with its categories and
levels (rule 1.10).
[ADR 0044](0044-the-rules-of-the-type-checker.md) (owner, 2027-01-01) replaces parts of rules 1.1 to 1.3, 1.5, 1.6, 1.8
to 1.11, 3.5, 5.5 and 5.6 when #7927 builds it; a line stands at each.
**Decision source:** Owner decisions in issues #504 and #536 (dicts) (2026-10-04); §6: Owner decision, 2026-10-07; the
rules for the new type checker (O4): Owner decisions of 2026-10-19 to 2026-10-25; where an integer is required and
what a read of a `number` place gives (rules 1.2, 1.3, and 5.2): Owner decisions of 2026-10-27 (#1173, #1174, and
#1181); a list, set, or dict nested deeper on each turn of a cycle (rule
1.1): Owner decisions of 2026-11-14 (#2764); a division whose left side is a number (rule 1.7): Owner decision of
2026-11-21 (#2982); a check of a value (rule 10): Owner decision of 2026-11-24; an inferred place keeps the type of its
first value, and a mix of types needs a written union (rules 1.1 and 3.4): Owner decision of 2026-11-25; a copy keeps
its source's type, without its strictness and narrowed within a union (rule 1.3): Owner decision of 2026-11-28; written
object shapes (rules 1.2–1.4, 1.7–1.8, 2.6, 3.1, 3.4, 3.6–3.7, 4.2, and 6.4–6.5): Owner decisions of 2026-11-28 and
2026-11-29 (#3930); a shape's name, and `null` stored into a property that may be missing (rules 3.6 and 3.7): Owner
decisions of 2026-12-29 and 2026-12-30 (#3930); an open shape (rules 1.7, 2.6, 3.1, 3.6, 3.8, and 6.5): Owner decisions
of 2026-11-29 (#3930, comments 50560 and 51652); the V30 sweep's open points (rules 1.1, 1.5, 1.10, 2.6, and 7.3): Owner
decisions of 2026-11-29 (#4794); lists of objects and of written shapes read element by element (rules 2.6 and 6.5):
Owner decision of 2026-12-06, which the accepted text extends to sets and dicts (#1239, comment 79808); code that cannot
run (rules 1.2, 1.5, 1.6, 1.8, and 1.11): Owner decisions of 2026-12-20 (#7542, comment 136056; #7492, comment 136369);
a `null` from outside data (rule 1.7): Owner decision of 2026-12-25 (#7927, comment 180579); what `fromJson` gives (rule
2.6): Owner decision of 2026-12-25 (#8964); each call of a function counts by itself, also for halves (rules 1.2 and
1.5): Owner decision of 2026-12-28 (#7927, comment 190793); one rule for data from outside, and a type test that always
answers (rules 1.7, 2.6, and 4.6): Owner decisions of 2026-12-28 (#7927, comments 191025 and 191063); one rule for every
copy, a `default:` under a computed key, and one kind of empty (rules 1.3, 4.6, and 6.2): Owner decisions of 2026-12-29
(#7927, comment 191647); the `let` line says what goes into a variable from outside (rule 1.7): Owner decision of
2026-12-29 (#7927, comment 193764); a value from outside in a sentence (rule 1.7): Owner decision of 2026-12-29 (#9308);
a call skips the side of a test that it can never take (rules 1.6, 1.11, and 5.1): Owner decision of 2026-12-29 (#9344;
#7927, comment 195207); a test for a speaker, and the long form of a test in a helper (rule 5.1): Owner decisions of
2026-12-29 (#9349; #7927, comment 195311); a written union goes along with a copy (rule 1.3), and only the odd part of
data that comes in is lost or replaced (rules 2.6 and 6.5): Owner decisions of 2026-12-29 (#9358; #7927, comment
195417); the compiler follows variables, and as far as that works reliably also into calls and between two variables
that belong together (rules 1.11 and 5.1), and one rule for an error, a warning, and nothing, which a possible `null`, a
written union, and unknown data follow without a test too, and a `number` where a whole number is needed (rules 1.2,
1.7, 1.9, 1.10, 2.2, 2.6, 3.5, 5.6, and 7.4), and the small exceptions of 2026-11-29 (rules 1.5, 1.10, and 1.11): Owner
decisions of 2026-12-29 (#9369); a value that perhaps does not fit, how strict is set, and its categories (rule 1.10), a
list that fits no side of a union (rule 2.6), comparing something missing (rule 4.6), and `default: null` without a
written type (rule 6.2): Owner decisions of 2026-12-30 (#7927, comments 196797 and 197195); what strict is for, and a
scene that is not there yet (rules 1.10 and 1.11): Owner decisions of 2026-12-30 (#9564, comment 200889); what a timer
or button block knows (rule 5.5): Owner decision of 2026-12-30 (#9550, comments 200466 and 200467)

Since #5692 the compiler checks these rules with the new type checker, as V30's transition note says. What stands here
as the compiler coordinator's reading with a comment on #7927 binds that build; today's compiler may answer otherwise.

## Context

V30 accepts inferred and explicit types (§12, §13) and `T?` for values that may be `null` (§18), with the rule "a
variable keeps its declared or inferred type". Nothing enforced that rule, and a value could hold two kinds only
through `T?`. Legacy SexScript packages showed how dynamically typed scripts hide errors on paths their authors never
ran.

The Owner's direction is strict but invisible typing. Beginners never write or check types; the compiler finds every
programming error it can see and explains it in plain language with the concrete fix. Runtime checks cover only values
the compiler cannot know; [ADR 0033](0033-one-place-knows-what-a-value-may-be.md) decision 7 replaces this sentence when
#7927 builds it. Experienced authors may opt into union types, type tests, and narrowing.

In October 2026 the Owner simplified the rules for a new type checker: object properties come from their literal, a
union holds a whole collection only beside `null` (since 2026-11-29 also beside a scalar and, by their assistant's
conclusion, beside another whole collection; [ADR 0029](0029-collection-types.md) decision 1), a fallback has the type
it stands in for, each place keeps the type its earliest value in source order settles, whatever order the checker meets
the code in, and the compiler gives an error only where it can prove one, starting with simple proofs, and otherwise a
warning with a check when the script runs.

The Owner accepted a type that names and checks an object's properties (#3930). A function can check a shaped
argument at the call and type its properties in the body. A shape is closed unless a final `...` opens it, and it
distinguishes a property that may be missing from one that may hold `null` (rules 3.6–3.8).

## Decision

Rule 3.8 is the complete decision about open shapes in this ADR. It draws on rules 3.6–3.7 for checking the presence and
types of the properties an open shape names. Every other question about an open shape or a value of that shape is [not
decided](#not-decided), also where a rule speaks of every shape, object, or type. The rules for closed shapes and
declared `object` still govern those types in a mixed case.

### 1. Every value has one type, and the compiler keeps it

1. A variable, list or set element, dict value, object property, function parameter, and function result each keep one
   type: the written one, or else the type its declaration's start value settles, or else that of the earliest value
   stored into it in source order (rule 1.6). A value in dead code does not count (owner, 2027-01-02; [ADR
   0044](0044-the-rules-of-the-type-checker.md) rule 5). `null`, a value the compiler cannot know, and the elements of
   an empty collection settle nothing; for data from outside, rule 1.7 goes before this. Rule 2 widens an `integer` to a
   `number` where no type is written. Storing a value of another type is a compile error at that store that names the
   line that decided the type and suggests a written union (owner decision, 2026-11-25). The compiler ignores the
   rejected value, so later uses are checked against the decided type and one mistake gives one error. A property that
   reaches a place only through copies of whole objects is checked where the copy meets the place, as a property of an
   object written there is, whether or not anything reads it: with `let xs = [a, b]`, where `a.n` holds a number and
   `b.n` text, the error is at `b`, and after `let c = a` it is at the store `c = b`. Where the other type reaches the
   place only through a cycle of copies that moves an object a level deeper or higher each time, such as `a.inner = a`
   or `a = a.inner`, the property is checked at its first direct read instead, or store (their assistant's reading), and
   the error there names the copy that brought it: following such a cycle would make the compiler's work grow faster
   than the script. So `a = a.inner` after `let a = {n: 1, inner: {n: "text"}}` is an error (owner decision,
   2026-11-29). A list, set, or dict that reaches a place through a cycle of copies, arguments, returns, and stores that
   nests it one level deeper or more on each turn, such as a function that returns its argument in a list and is called
   on its own result, is known one level deeper than what enters the cycle, also where the place's written type leaves
   that level open; below that level, its elements and values are values the compiler cannot know (rule 1.7). The
   decided type holds wherever the place is used, also before the value that decided it, and a read inside an expression
   sees the value at that point of evaluation, as the runtime does.
2. `let x = null` without a type takes the type `T?` of the earliest non-null value stored into it. A different non-null
   type is an error that names both places. This is the ordinary rule applied to the first real value, not a general
   union inference. Storing `null` later, where that store may run (rule 1.11), also makes a place optional: after `let
   count = 1`, `count = null` makes `count` an `integer?`. A value in dead code does not count (owner, 2027-01-02; [ADR
   0044](0044-the-rules-of-the-type-checker.md) rule 5). A variable or parameter without a type annotation (declared by
   `let`, as a loop variable, or as a function parameter) whose type is `integer` is likewise inferred from all its
   assignments that may run: it is a `number` when any of them can store a non-whole number, wherever that assignment
   is. A parameter's assignments also include its argument, or the default where a call leaves it out, for each call by
   itself (rule 1.5). With `let speed = 1` and `speed = speed * 1.5`, `speed` is a `number`; with `let count = 0` and
   `count += 1`, `count` stays an `integer`. The elements and properties inside such a variable widen by the same rule:
   with `let prices = [1, 2]` and `prices.add(2.5)`, `prices` is a `list[number]`, and `hero.score = 2.5` after
   `let hero = { score: 0 }` is valid. A declared type stays strict, such as `integer`, `list[integer]`, or
   `set[integer]`. A read of a `number` place is a `number`, wherever the non-whole value comes from and also before the
   store that brings it, unless a type test narrows it: a copy (`let j = i`), an operation (`i + 1`), and an argument
   (`use(i)`) of it are `number`s. The owner's principle (2026-10-27): an integer becomes a number where needed, once it
   is a number it is no longer an integer, and a copy copies what it is.

   **Where a whole number is needed, the value of a `number` counts and not its type** (owner, 2026-12-29; rule 1.10).
   It replaces the end of their choice of 27 October, that a `number` there is always an error:

   ```text
   repeat 10 / 2 { say "tick" }           // nothing: surely 5
   let n = askInteger "How many?"
   repeat n / 2 { say "tick" }            // a warning, and checked when the script runs: 5 gives 2.5
   repeat floor(n / 2) { say "tick" }     // nothing
   repeat 10 / 4 { say "tick" }           // a compile error: surely 2.5
   ```

   [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 11 makes `repeat n / 2` above an error when #7927 builds it,
   since the player can type 5 (that a count falls under the rule is their assistant's reading).

   Their assistant's readings, not the owner's words:
   - After `coins = floor(coins)`, `repeat coins` gives nothing.
   - It holds for every place that needs a whole number. V30 §12 lists them: the integer-only uses, such as a repeat
     count, a list index, or a range bound in `for`, and a written `integer` place that a value is stored into: a
     variable, parameter, or result with a written `integer` type, an element of a written `list[integer]` or
     `set[integer]`, or a value of a written `dict[string, integer]`. A property that a shape writes `integer` is such a
     place too (rule 3.6).
   - A whole `list[number]` that may hold only whole numbers goes into a `list[integer]` with a warning on normal, is an
     error on strict, and is checked at the store, by this rule and rule 1.10 (told to the owner, 2026-12-30). The
     compiler coordinator has the same for a `set[number]` and a `dict[string, number]`.

   The recorder's readings, not the owner's words:
   - With `let speed = 1` and `speed = speed * 1.5` further on, `let count: integer = speed` between them gives nothing:
     `speed` is a `number` that surely holds 1 there.
   - Not said, so it stays as the compiler has it: a saved value (rule 6.4), and a `default:` or fallback (rule 7.3).

   Not built: #7927; until then the compiler looks at the type there: a `number` is a compile error, or a warning where
   the compiler does not follow which value comes.

   The message names the line that makes the place a `number`; at an integer-only use it suggests `round`, `floor`, or
   `ceil`, or a separate variable for the non-whole value, and a store keeps the suggestions of rule 2.2. Only a type
   test such as `if n is integer` narrows a `number` to `integer` (rules 4–5), never an assignment (rule 5.2). A value
   the compiler cannot know is not rejected (rule 1.7): where an integer is required, it is warned and checked when the
   script runs.
3. An empty list or set takes its element type from the earliest element added or assigned. A list or set literal has
   one element type: integers and numbers together are numbers, and `null` elements make it optional. Elements of
   different types are an error that points to a declared union such as `list[string | number]`, and the earliest
   element's type counts for later uses. The values of a dict follow the same rules. A copy is a new value: `let b = a`
   starts with what `a` holds at that moment, each value with the type it has in `a`: a copy of a `number` place is a
   `number` (rule 1.2), and a copy of a list carries its element type, also where it is empty, whatever gave that type:
   its elements, a written type, a method's table, as `findAll`'s `list[string]`, or the list that it is taken out of.
   After `let rows = [[], [1]]` and `let row = rows[0]`, `row = ["B"]` is an error. Only a list to which nothing gave an
   element type carries none: after `let a = []` and `let b = a`, `b.add(1)` and `a.add("s")` are both valid. This is
   the compiler coordinator's reading (#7927, comment 190465) of V30 §12: "a copy of a `list[integer]` is a list of
   integers, also where it is empty".
   [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 10 replaces it and the first reading below when #7927
   builds it: a copy of something empty has no kind yet, unless the creator wrote the type, which goes along. That
   widens the second reading.
   What that makes of a list taken out of a list, the compiler coordinator reads: what stands in it at that line, where
   the text shows it (#7927, comment 208662, point 3; not answered by the owner).
   Two more readings of the coordinator:
   - The element type that a copy carries is one that a store can have given the list on some way to the copy: in a
     straight line a store before it, in a loop also one later in the loop's body, and in the body of a function or a
     block any store that may run (when #9550 builds rule 5.5, for a block only a store whose value can still stand
     there when the block starts). With `let picks = []` at the top and a function that starts with `let mine = picks`,
     `mine = [1]` there is no error in a call that comes before the first `picks = ["a"]`: the compiler says nothing
     where it can show that `picks` is still empty at every call, and where it is not sure it warns and the script
     checks when it runs (comment 195417, point 3, on the advice of the research for the owner's assistant). In a
     straight line, a type that only comes after the copy does not reach back, also where a function or a block emptied
     the list before the copy (comments 190553, 190719, and 191297, point 2.3).
   - A written union of elements goes along: after `let xs: list[integer | string] = [1]` and `let ys = xs`,
     `ys.add("a")` is valid, and so for a set or a dict (comments 154670 and 184784).

   The copy then widens only by its own stores, also where its source has a written type: the strictness stays with the
   source. A copy of a shaped value, a written one included, is typed by rules 3.6 and 3.7. Rule 1.7 says what a `null`
   from outside data does in a copy.

   **One rule for every copy: it may hold what its source can hold at that point** (owner, 2026-12-29; #7927, comment
   191647). It holds for every `let`, and for a value out of a list, an object, a function, or a loop; V30 §12 names the
   places. The owner's condition was that it is "breder doorgetrokken" (carried through more widely): "En niet alleen
   bij deze functiesituatie" (and not only for this case of a function).
   - **A union that the creator wrote goes along with the copy** (owner, 2026-12-29; #9358): "als je ding eens kopieert
     met een geschreven union, dan kopieer je het mee" (when you copy a thing with a written union, you copy that
     along). After `let reward: integer | string = 1` and `let prize = reward`, `prize = "nothing"` is right, although
     the compiler knows that `reward` holds a whole number there. The rule they had agreed to the night before had "as
     far as the compiler knows it there" behind it; those words were their assistant's, and do not limit a written
     union.
     - The assistant's readings, being reviewed: the union goes along after a test too, as inside `if reward is integer`
       (told to the owner on 2026-12-29); and what the copy holds stays known, as after any store (rule 5.2), so
       `prize + 1` right after the copy needs no new test.
     - Being worked out: how a union goes along through a list, an object, a function's result, or a loop, and whether
       `T?`, short for `T | null` (rule 3.2), counts as one here.
       [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 10 settles the last when #7927 builds it: every written
       type goes along, `T?` too.
   - For a copy of a written union no later line decides what it may hold, and the script does not stop at the copy. The
     compiler still makes up no union (rule 3.4). The copy is a store like any other and keeps the check of the place it
     goes into, and no store further down adds a check there (the compiler coordinator's reading, #7927, comment 193577,
     point 2).
   - Where the source has no written union, the copy has the kind that the compiler knows there. That means by the tests
     and stores that the language names as narrowing (section 5; V30 §13), and by nothing else. The cases in which those
     texts themselves say that a check is kept belong to it: after a test of `xs[0]` and then `xs[1] = null`,
     `let c = xs[0]` has the tested kind (rule 5.5). Another proof, now or in a later version, may take a warning away
     and never changes the kind a copy takes: otherwise a cleverer compiler would refuse a script that was right (the
     compiler coordinator's reading, #7927, comments 191808, point 12, and 192018, point 3; #9211, comment 192360,
     points 2 and 3).
   - What a store or a test showed of a variable ends, for a copy, only where other code can have changed that variable
     since ([ADR 0016](0016-resumable-pending-action-runtime-contract.md#where-other-code-runs) says where other code
     runs). So a button that is not shown yet does nothing to a copy, nor does one that is shown while the script has
     not waited since.
     [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 8 replaces that last part when #7927 builds it: a button
     counts from the line that shows it.
     A button shown before a wait does, and so do a timer of 0 seconds, a called function that stores
     into the variable, and a store further down in a loop that waits. The wording is the research's for the owner's
     assistant (#7927, comment 195417, point 2). It rests on "op dat moment" (at that point) in the rule above. The
     owner was told on 2026-12-29 that a script like this one plays, and did not object:

     ```text
     let basket = []
     say "Welcome"
     let points = basket
     points.add(1)                      // basket is still empty at the copy
     showPermanentButton "Take" { basket.add("apple") }
     ```
   - A copy of a `number` is a `number`, also when it holds 4.0 (rule 1.2).
   - A `default:` names one kind, as a first value does, and a copy takes that kind. A `default: null` names none
     (owner, 2026-12-28; rule 6.2).

   ```text
   let reward: integer | string = "a kiss"
   function show {
       let prize = reward                 // integer | string: the body does not know which
       if prize is integer {
           prize = prize + 1
       }
       say "You get ${prize}"             // You get a kiss
   }
   ```

   They were told what it costs: the line of the copy does not show what it may hold. Not built: #7927; until then a
   copy has the kind that the compiler knows, and where it knows none the first later store decides and the script can
   stop at the copy (V30 §12).

   What follows for a use of such a copy, which the owner was not shown (the compiler coordinator, #9211, comment
   192360, point 6):

   ```text
   let reward: integer | string = load("reward", default: 1)
   showPermanentButton "Kiss" { reward = "a kiss" }
   if reward is integer {
       say "Hi"                           // the button's block may run here
       say reward + 1                     // warning, and checked when the script runs (V30 §13)
       let prize = reward                 // integer | string
       say prize + 1                      // warning too: prize may be text (rules 1.10 and 3.5)
   }
   ```

   By [ADR 0044](0044-the-rules-of-the-type-checker.md) rules 2 and 8 both warnings are errors when #7927 builds them,
   since the player can press Kiss.

   Cases that the owner's words do not name, as the compiler coordinator reads them (#7927):
   - After a test that rules out one member of three, the copy holds one of the two that are left (comment 191605,
     point 1); the third may be stored into it by the assistant's reading above.
   - Where the compiler knows that only `null` can reach the copy, it is as `let x = null` (rule 1.2): after
     `let none: integer? = null` and `let c = none`, the first value other than `null` that is stored into `c` decides
     it (comment 184525). This stands until it is settled whether `T?` goes along.
     [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 10 settles it when #7927 builds it: `c` is an `integer?`
     from the copy on.
   - A union that the language itself makes goes along as a written one does: the value of a loop over an object
     ([ADR 0029](0029-collection-types.md) decision 8) and a form's answers (V30 §20) (comment 191808, point 11).
   - An item of a list literal is a copy too. Where `u` may hold every kind of its `integer | string`, `[1, u]` and
     `[u, 1]` are a `list[integer | string]`; where the compiler knows that `u` is text, they were read as the error
     that `[1, "x"]` is, which is being looked at again with the written union above. Two items with written unions of
     which neither takes the other's values are that error too. `+` and `union` of two lists follow this, as V30 §16 has
     it (comment 191649).
   - An inherited union widens as any copy does: with `let v = u`, `v = 2.5` makes `v` a `number | string`. But it is no
     written type of `v`, so a `default:` or a literal stored there is not read by it (rules 6.2 and 7.3):
     `v = load(key, default: 0)` gives 0 where a computed `key` holds text (comment 191674).
4. An object property behaves like a variable: the object literal declares it once with a start value, or the shape of
   its place declares it, and it keeps a type by rule 1.1 or the type its shape writes (rule 3.6). In an unshaped
   literal, `null` means "not known yet". Objects with different property names may share a place, such as the elements
   of a list, and the properties they share have one type. The compiler keeps, per property, whether it is certainly or
   only maybe present. A store that would add a property is a compile error, except where the shape writes the property
   with `?` (rule 3.7). The error points to the literal or shape, or to a dict for names known only when the script
   runs. A speaker is such an object, which its block declares, the player's too, in `global speaker player { points: 0
   }` (owner, 2026-12-22; [ADR 0032](0032-speakers-as-objects.md) decision 6; not built: #6611). Until then an
   assignment gives `player` a custom property (V30 §37).
5. A function's result type comes from its `return` values that may run (rule 1.11) by rule 1.1, also through a
   recursive call; a return of another type is an error that names both. A `return` in dead code does not count (rule
   1.11). Whether what a function gives back is one place, and so whether a `return` that no call reaches counts, is
   asked of the owner ([V30 §13](../specifications/accepted-syntaxes-v30.md#asked-of-the-owner)). A function that can
   end without returning a value has an optional result; where its written result type has no `null`, that is a compile
   error, on normal and on strict (owner, 2026-12-29; rule 1.10). Annotated parameters and result types, written
   `function f(x: T): R`, are checked. A parameter without an annotation needs no type, also when it has a default: the
   compiler works out once, from the body, what the function requires of it, returns, and changes, and checks every call
   against that. Each call types the parameter from its argument, a `null` argument included, so `shake(0.5)` is valid
   for `function shake(times = 1)`.

   **Each call counts by itself, also for halves** (owner, 2026-12-28): a half in one call makes the parameter a
   `number` in that call only. So with `repeat times {}` in the body, `shake()` and `shake(2)` are right, and only a
   `shake(0.5)` that may run is an error, at the `repeat`, which names the line of that call (that it stands at the
   `repeat` was not shown to them). This is about parameters: a variable still becomes a `number` through a half stored
   anywhere in it (rule 1.2). Not built: #7927; until then a half in one call also brings warnings for the others. The
   build brings this to V30 §11 and §12.

   A default is the value used for an omitted argument, and it is checked
   once, at the function: `function shout(name = null) { say name.length }` is an error at the function also while its
   only call is `shout("Ada")` (owner decision, 2026-11-29). Since 2026-12-29 the owner has it give nothing while every
   call passes a name (rule 1.10; not built: #7927); that a call without one, `shout()`, is then the error is the
   recorder's reading of that rule. Today's check stands apart from every call: only a call that leaves the argument out
   brings the default, and what working it out stores, to the rest of the script. So with
   `function pick(n = change()) { return n }`, where `change` stores 0.5 into `total`, `pick(1)` leaves `total` an
   `integer`. A default does not see the tests around the function: `function f(p: integer = n)` with
   `n: integer | string` gets a warning at the default, and a check when a call leaves `p` out. Both are the compiler
   coordinator's readings (#7927, comments 190980 and 191114, point 4). Where the compiler cannot show that a call fits,
   the value is checked when the script runs.
   For a parameter without an annotation, the runtime check is made at the operation or store that requires the value,
   only when that operation or store executes. The compiler reports one warning at that body site and lists the
   relevant call sites. A later store in the body does not type an argument that the compiler cannot know: with
   `if r is integer { r += 1 }`, a text from outside passes without a warning, as that store never runs for it (the
   compiler coordinator's reading, #7927, comment 183398). Written parameter types retain their argument checks. A
   returned value of unknown type makes the result unknown; the known returned values must still agree.
6. "Earliest" is source order among the stores that may run (rule 1.11): the files in project order, `main.tease` first
   and then the others by path, each from top to bottom, wherever the store is, also in a function body or a timer,
   media, or button block. A value in dead code does not count (owner, 2027-01-02; [ADR
   0044](0044-the-rules-of-the-type-checker.md) rule 5). A declaration's start value comes before every other store into
   its place. Source order, never the order in which the compiler meets the stores, decides, so the result is the same
   for every checking order.

   Two readings of the compiler coordinator (#7927). Where one store takes its values through a parameter, the calls
   count in source order: with `let prize = null` and `function award(what) { prize = what }`, `award("a kiss")`
   decides `prize` as a `string?`, and a later `award(10)` is an error, as it is without the function (comment 189938).
   A test before the store changes that only by the calls that skip the side with the store: those do not count (rule
   1.11). Places that take their values from each other in a circle stay places of their own, each with its own
   earliest store of a known type; where the circle has none, a read of it is a value the compiler cannot know, which
   gets the warning and the check of rule 1.7 and is no data from outside (comment 190464, point 2).
7. A value whose type the compiler cannot know, such as storage under a key without a type (rule 6.2) or host data,
   decides nothing and is not rejected at compile time. When it is stored in a place of known type, it is checked at
   runtime with a source-located error. At a closed shape this check leaves out a key the shape does not name
   (rule 3.6); an open shape keeps it (rule 3.8).
   A place with a written type, or a type decided earlier in the source, still
   rejects at compile time a value none of whose possible types fits, as in `let y: string = x / 4`; where only a later
   value decides the type, the compiler warns and the value is checked when it runs. The same holds for a store whose
   value comes from a function that reads a part of the same place that no earlier value decided, and the warning
   advises a written type on the place, one type or a union. Read directly in the stored value, the part is read as
   it is before the store (rule 1.1). A division whose left side is a number is no such value: it is a `number`
   whatever its right side (rule 2.2), and a right side that turns out to be no number or zero is the operator's error
   at runtime, as before. With `x` a value the compiler cannot know, `n = n / x` after `let n = 2` widens `n` as
   `n = n / 4` does (rule 1.2), and rule 1.2 says what a read of `n` gives wherever a whole number is required. Rule 2.2
   says what a written `integer` place does with the division. `n = x` itself
   stays checked at runtime. Behind a test the type of `x` is known: inside `if x is number`, `n = x` makes `n` a
   `number` (the compiler coordinator's reading, #7927, comment 189872).

   **One rule for data from outside** (owner, 2026-12-28; #7927, comment 191025): JSON, saves, and what the website
   hands over.

   1. **The creator writes what comes,** with a type, a shape, or an object in `default:`. It is checked as it comes in,
      and the compiler knows it from there on.
   2. **The creator does not write it.** The contents stay unknown: anything may be put in and everything may be saved.
      What is put in says nothing about the rest.
   3. **Something unknown is tested with `is` before its use.** Without a test it gets a warning and is checked when the
      script runs (owner, 2026-12-29; rule 1.10), also a name in JSON that nobody wrote (rule 2.6). The compile error of
      2026-11-29 (#4794) and 2026-12-28 was never built.
   4. **On unknown contents, `get` gives its `default:` also when a value of another kind stands there,** with a message
      in debug, as `load` and `fromJson` give now.

   For data that the script itself writes, nothing changes: the compiler works out the type. A `default:` at a `load`
   also says what comes, under a key computed at runtime too (rule 6.2; owner, 2026-12-29).

   **Nothing is rounded by itself:** "Niet automatisch ronden, de creator zet het zelf om" (no automatic rounding, the
   creator converts it themself; owner, 2026-12-28; comment 191063). For 3.7 where the default is whole, `load`,
   `fromJson`, and the new `get` give the default, as the first two do today, and a creator who wants to keep the value
   writes `round(data.get("score", default: 2.0))`. 4.0 counts as whole, and a whole number where the default has a
   fraction is taken as it is. The assistant's wish, not the owner's words: the message in debug names that way.

   ```text
   let data = fromJson(text, default: dict{})
   data["volume"] = 6                         // also when there is text in data
   data["lastUsed"] = "today"                 // and text beside that 6
   if data["score"] is integer {              // false when there is no score (rule 4.6)
       say "Next: ${data["score"] + 1}"       // without the test a warning
   }
   let best = data.get("best", default: 0)    // 0 when there is no best, and when it holds text
   ```

   The owner's reasons: after `data["volume"] = 6` the compiler expected only whole numbers in `data`, "terwijl je
   eigenlijk helemaal niet gezegd hebt. Dat er gehele getallen in komen te staan" (although you never said that whole
   numbers would be in there); and a save and JSON get one rule, "want uiteindelijk is het hetzelfde probleem. Je hebt
   data van buiten" (because in the end it is the same problem: you have data from outside).

   They were told what it costs:
   - whoever writes nothing tests each value they use;
   - a list of the script's own that is put into unknown data is a copy, and that copy is unknown there;
   - where a save brings a half, a shape or `1.0` in the default says that it is a `number`, and what is not said must
     be tested.

   The rule goes back to the owner if the new type checker fails on the three cases on which something
   like it failed in the old one on 27 December 2026.

   Which uses need the test, and get the warning without it, is the compiler coordinator's reading, not the owner's
   words (#7927, comment 192307, point 1; #9211, comment 192360, points 4 and 5):
   - **A use that asks a kind of the value needs the test.** Cases of it, not a closed list: an operator, an index or
     key, a count, the collection of a `for`, a method, a condition, an argument of a built-in, the operand of a command
     that asks a kind, as `wait` asks a duration, and a read or a store of a part where the value must have such parts
     (comments 191808, point 14, 191980, point 3, and 192360, point 5). Point 2's "anything may be put in" speaks of a
     value that is known to be a container, as `data` is in the example (191980, point 3).
   - **No such use, so without a test,** and this list is closed: showing the value, as `say` does, also in a sentence or
     with `join()` (below), saving it, `toJson`, handing it on (a copy, an argument for a parameter without a type, a
     `return`), comparing it with `==` or `!=`, `otherwise` (191808, point 14), and converting it with a built-in of V30
     §13 that turns a value of one kind into another (191980, point 8). `== null` and `!= null` answer as `is null` and
     `is not null` do (rule 4.6). What `==` and `!=` answer beside that, and `otherwise`, is not said here.
   - **A store into a place that has a type is that place's check and no use,** an argument for a parameter with a
     written type included, and so is what a method such as `add` puts into a list with an element type (192370 on
     #9211). With `page` unknown, `f(page)` for `function f(n: integer)` compiles, with the warning and the check at the
     call, as `let n: integer = page` does (192018, point 1). Whether [ADR 0044](0044-the-rules-of-the-type-checker.md)
     rule 4 ends that warning is asked of the owner (V30 §13); until they answer, it stays.

   **A value from outside or from a save may stand in a sentence, `"${…}"`, without a test** (owner, 2026-12-29;
   #9308): "Ja, en laten we ook maar een regel toevoegen dan" (yes, and let us add a rule too then). That rule is
   [ADR 0011](0011-say-string-literals.md#say-x-and-x-show-the-same)'s: a sentence shows what `say` shows. They were
   shown `"Last opened: ${game.rooms.last}."` after a `load`: no test and no warning are needed, and an object, which
   stops the Tease there today, shows as `{ n: 1 }`, with a message for the developer. They were told what it costs: a
   player can read something strange, such as "Hello null." when the website sends no name. The assistant's reading, not
   the owner's words: `join()` follows the same rule. Not built: #9308.

   These lists do not decide the example of `s.volume` in the paragraph on `null` below, to which the owner agreed.
   Beside it:
   - **A store adds no new name to an object from outside.** The owner decided so on 2026-12-25 for what `fromJson` gives
     (rule 2.6; #8964), with "Als je wilt uitbreiden later, dan neem je een dict" (if you want to extend it later, you
     take a dict). That it holds for every object from outside is the reading of the owner's assistant and the compiler
     coordinator (#9267, comments 194725 and 194774).
   - **`d[key]` and `list[i]` stay strict:** a missing key or position stops the run, `otherwise` does not catch it, and
     `get` is for what may be missing (the owner's decisions of 4 and 12 October and 28 December 2026). So one kind of
     empty (rule 4.6) says only what a test answers (the compiler coordinator's ruling on those decisions, #7927, comment
     194354).

   Points 2 and 4, as the compiler coordinator reads them (#7927), not the owner's words:
   - **Point 2:** unknown is a fact of the value, not of the variable that holds it (comment 191396, section 1). What is
     put into unknown contents decides nothing, not even whether a number is whole, wherever the store stands, also
     above the line where the data comes in (comments 191003, point 4, and 191396, section 4).
   - **Point 4:** `get` also gives its `default:` for a `null` that stands there; the owner was asked this twice on
     2026-12-29 and did not answer it (comment 195440). Where the default is a dict or an object, an object or dict
     that stands there is read as the default shows, each field mended as `load` and
     `fromJson` mend it (rule 2.6). An object has no `get`, and the message at such a call says so (comment 191808,
     point 9).

   **The `let` line says what goes into a variable. If it says nothing, a value from outside is unknown and you test it
   with `is`** (owner, 2026-12-29; #7927, comment 193764): "Laten we het maar doen op deze manier, ja" (let us just do
   it this way, yes). Only that one line counts: an `if`, a function, or a later line changes nothing about it. So for a
   value from outside no other store decides the variable's type (rules 1.1 and 1.6). They were shown what happens to
   "gold" from outside:
   - `let points = 0`: a warning beforehand, and the script stops at that store;
   - `let points: integer | string = 0`: it may go in;
   - `let points = null`: it may go in, and stays unknown.

   Their reason: "Het is raar als je de if-statement volgorde aanpast. En dat je dan je code in één keer niet meer werkt
   of wel compiled of niet compiled" (it is strange when you change the order of the `if` statement and your code
   suddenly no longer works, or does or does not compile), and "Goede code hoort gewoon te compilen, ook als de
   volgorde" (good code should simply compile, whatever the order). They were told what it costs: after
   `let points = null` and `points = 0`, a "gold" can still get into a save. They were told too that calculating with it
   without a test would be a compile error; it is now a warning (rule 1.10).

   What a line says:
   - **`let p = given otherwise 0`: a whole number.** The owner settled this on 2026-12-02 (#4217) by their general
     rule: both sides of `otherwise` have the same types, or the variable is a written union that takes both, and what
     the compiler cannot know is checked when the script runs. That a "gold" then stops the script at that line is how
     the assistant read it back to them, and they called the rule clear.
   - `let p = given otherwise null`: nothing. This is the assistant's reading, told to the owner on 2026-12-29.
   - **`let names = []`: a list, and what is in it stays open.** This is the assistant's reading of the owner's
     sentence, on the advice of its research and the prototype swarm's lead, told to the owner on 2026-12-29 and not
     asked. It replaces the reading that `[]` says nothing. By the same reading, which the owner was not told, `dict{}`
     says a dict and `set[]` a set.
   - `[1]` says a list of whole numbers, and something from outside, as in `let points = earned`, says nothing (the
     assistant's reading).
   - In a sum such as `let total = given + 1`, a test of `given` first makes its kind known. What the line says without
     that test, now that it compiles with a warning, is not worked out. A copy follows rule 1.3.

   What a `null` from outside does after `let n = 3`, the paragraph on `null` below says.

   Not built: #7927, with #4794 and #8964. Until then, where the declaration leaves the type open, the earliest later
   store of a known type decides it. The build brings this to V30 §12, §13, §16, §18, §25, and §40.

   A `null` from outside data is no value of another type: a place without a written type takes it. A later use that
   fails on `null` is then checked when the script runs and gets the warning for a value that may be `null`, unless a
   check or `otherwise` stands before it. A written type takes a `null` only where it says so. A creator can so fill a
   missing value from outside with a default: with `h` from outside, whose field `volume` holds `null`, `let s = h` and
   then `if s.volume == null { s.volume = 5 }` gives 5, where by V30 §12's text the 5 decides the place and the `null`
   stops the script at the copy. The owner agreed (2026-12-25, #7927, comment 180579) with "ik vind jouw voorstel van
   hoe jij zegt hoe het zou moeten werken, daar ben ik het mee eens, het akkoord om dit aan te passen" (I agree with
   your proposal of how it should work; agreed to change this), to the proposal "een lege waarde van buiten telt niet
   als een verkeerd soort waarde. Ze mag erin, en de compiler onthoudt dat de plek leeg kan zijn" (an empty value from
   outside does not count as a value of the wrong kind. It may go in, and the compiler remembers that the place can be
   empty).

   This reaches every place without a written type, also one that had a kind before, as in `let n = 3` and then `n = h`:
   the `null` goes in, and `n` can be empty from then on. That is the reading of the prototype swarm's lead and the
   compiler coordinator, not the owner's words; two minutes after they agreed, the owner was told that it holds for this
   example too, and did not object. What the `let` line shows does not change it (#7927, comment 194753). A case that is
   fundamentally different goes back to the owner. Not part of it: a `null` from a `load`, which already passes under a
   computed key, while a literal key asks for a written type until #7927 builds rule 6.2; and any other value, so a text
   still stops at a store into `n` after `let n = 3`. After a store of `null` that the script writes itself, a use
   without a check follows rule 1.9.

   Not built: #7927. The build brings to V30 §12, after "it is checked when it runs.", the first three sentences of this
   decision, with "A `null` in it" for "A `null` from outside data", and with `let n = 3` as an example of such a place.
8. Operations are checked by the same principle: an operator, condition, index, member, or command operand of a known
   type that does not support it is a compile error, because it would fail at runtime. Check all code. A fault, of a
   type or of a known value, proved only in code that cannot run, or only because of it, gives a warning, but for what
   rule 1.11 keeps an error there. It cannot change a running type, error or check. [ADR
   0044](0044-the-rules-of-the-type-checker.md) rule 5 keeps this (owner, 2027-01-02): a wrong kind is an error where
   the line happens never to run, and a warning in dead code. Conditions and the operands of `and`, `or`, and `not` must
   be `true` or `false`; there is no truthiness (the agents' choice; no word of the owner is found). A list index is a
   whole number, and a dict key is any value that a set may hold (owner, 2026-11-28; [ADR
   0029](0029-collection-types.md) decision 3; until #4762 builds it, text); an object, whose properties have fixed
   names, is not indexed. Reading or storing a property that no object in its place has is a compile error that names
   the properties it can have (rule 1.4). A read or store that may reach an object without that property, or an object
   the compiler cannot know, such as stored data or an `object`, is checked when the script runs. A property written
   with `?` in a shape follows rule 3.7. A computed choice object's missing `text`, other property, or `value` or
   `background` that its button cannot use is a compile error where the compiler proves it, and otherwise checked when
   the script runs; a `text` whose known type can never be shown always fails at compile time, because it fails whether
   the property is there or missing. A choice object written in the option is checked as written.
9. A value that may be `null`, used without a check where its non-null type is required, such as `n + 1` with
   `n: integer?`, gets a warning and is checked when the script runs; where it surely is `null`, it is a compile error
   (owner, 2026-12-29; rule 1.10).
   [ADR 0044](0044-the-rules-of-the-type-checker.md) rules 2 and 9 replace this when #7927 builds them: an error where a
   choice of the player leaves it `null`, a warning where the compiler cannot tell, and only a warning where it is
   shown. For a variable that the script empties later, the first is the compiler coordinator's reading (#7927, comment
   208662, point 5).
   Not built: #7927; until then, by the owner's decision of 2026-10-04 on #504, a value
   that surely is `null` is a compile error, and one that may be is mostly a compile error too; rule 1.10 names places
   that only warn. The message names the check around the statement that uses it, as in
   `if n != null { say n + 1 }`, or in words where that code is not proved (#1268). The check narrows the value
   (rule 5.1). Places and operands that accept `null` themselves still take it.

   Accepted (owner, 2026-12-26): the message names that code for the creator's own statement only in a simple situation;
   where it takes complex machinery, it gives a general hint
   ([How far a hint goes](../DIAGNOSTICS.md#how-far-a-hint-goes)). Not built: #8978.
10. **When the script comes to a line, does it go well there?** That one question decides between a compile error, a
    warning, and nothing (owner, 2026-12-29; #9369):

    | | Normal | Strict |
    | --- | --- | --- |
    | Never | error | error |
    | Perhaps, or the compiler cannot tell | warning | error |
    | Always | nothing | nothing |

    A warning goes away when the compiler knows enough, through a test, a type, a union, or a default. What is left is
    checked when the script runs. The owner said of the question "Daar komt het inderdaad op neer. Ja, dat klopt" (that
    is indeed what it comes down to; yes, that is right), and yes to the other two sentences.

    [ADR 0044](0044-the-rules-of-the-type-checker.md) replaces "Perhaps" when #7927 builds it: a choice of the player,
    or chance (their assistant's reading), at which it goes wrong is an error on both settings (rules 2 and 11). What
    the compiler cannot tell stays a warning for a kind or `null`, and an error on strict (rule 12); for a value that is
    not there it is nothing, and the play checks (rule 11). A wrong kind is an error also on a line to which the script
    happens never to come, and a warning in dead code (rule 5); an interrupt counts from the line that starts it (rule
    8).

    - **One rule, so that cases follow from it.** Asked case by case, "van een klein uitzonderingetje wordt in één keer
      een waslijst met uitzonderingen" (one small exception suddenly becomes a laundry list of them). They want fewer
      exceptions, "liever geen" (rather none), and not to be asked again each time where the line lies.
    - **Fewer warnings come from a compiler that knows more:** "omdat hij het wel weet. Niet omdat wij de regels
      veranderen" (because it does know; not because we change the rules). On normal too, enough tests, in a friendly
      way, must take the warnings away; where one stays, they want to know why.
    - **Strict is a setting of the compiler, as TypeScript has one.** Writing a union does not choose it: "Je schrijft
      een union om de typechecker meer informatie te geven" (you write a union to give the type checker more
      information). On strict, enough information has to be given. It is meant for agents and for creators, for whom it
      has to stay pleasant. Where an agent adds tests to satisfy strict, the creator decides what the story does when a
      test fails (owner, 2026-12-29); a to-do comment there is an idea of theirs, not a decision.

    **Four earlier exceptions are gone and follow the rule** (owner, 2026-12-29). Without a test, the first three are a
    warning on normal and an error on strict, chosen over an error on normal too, and for the first two over saying
    nothing:
    - **A value that may be `null`** (rules 1.9 and 5.6): "dan kies ik B" (then I choose B). It replaces their choices
      of 4 October and 24 November, and that of 11 November, whose case, two conditions that exclude each other, stands
      below.
    - **A written union** (rule 3.5) **and unknown data** (rules 1.7, 2.6, and 7.4): "Maar B natuurlijk, ik kies voor B"
      (but B of course, I choose B). It replaces 4 October and 29 November for the union, and 29 November and 28
      December for unknown data.
    - **A `number` where a whole number is needed** (rules 1.2 and 2.2): the value counts, not the type. "Als dat
      eenvoudig te volgen is, dan checkt hij het gewoon. Geeft hij een error of keurt het goed als het duidelijk is. En
      als het onduidelijk is, dan is het een waarschuwing. En in strict is het een error" (if that is easy to follow, it
      simply checks it; it gives an error or approves it when it is clear; and when it is unclear, it is a warning; and
      on strict it is an error). It replaces the end of their choice of 27 October (rule 1.2). A division still gives a
      `number`. Their reason that this is no extra problem: the compiler has to follow variables with their values
      already (rule 1.11).

      [ADR 0044](0044-the-rules-of-the-type-checker.md) rules 2 and 11 leave that warning only where the compiler cannot
      tell when #7927 builds them: where a choice of the player makes it go wrong, each of the three is an error on
      normal too (for a number that is not surely whole, their assistant's reading).

    What surely goes wrong stays an error, with a written union too, such as a text plus 5: "We hebben het alleen over
    de situatie wanneer de compiler het niet zeker weet" (we only mean the situation where the compiler does not know
    for sure).

    **The small exceptions of 2026-11-29 (#4794) are decided too,** but for one part, below (owner, 2026-12-29):
    - **It plays, but the creator surely did not mean it: a warning, on normal and on strict.** So it is for a `case`
      that overlaps an earlier one (V30 §6), the same written key twice in a dict (V30 §40), and a `finish` block on
      sound that repeats for ever (V30 §22), which were errors: "Ik kies gewoon B voor alle drie" (I simply choose B for
      all three). A `case` that is already caught "is eigenlijk hetzelfde als code die nooit draait" (is really the same
      as code that never runs), or at least a little like it. Their assistant's reading: on strict, only a warning that
      the code may go wrong becomes an error, so other warnings of this kind stay warnings too.
      They were told that a creator can then read past it on strict too.
    - **A function that promises a result and can end without one is always an error, on normal and on strict:** "ja
      akkoord, altijd een error in normaal en strict" (yes, agreed, always an error on normal and strict). Whoever comes
      to its end goes wrong there every time, as in `function prize(score: integer): string` with only
      `if score > 5 { return "ring" }`. This stays as it was. A function that promises nothing gives `null` there.

      **The text decides whether the end can be reached** (owner, 2027-01-01; #7927, comment 206820): "Ja van mij mag je
      die eenvoudige variant kiezen" (yes, as far as I am concerned you may choose that simple variant), typed to the
      lead of the prototype swarm, who relayed it. Where the written result takes no `null`, no test is weighed and no
      value is followed: with a second `if score <= 5 { return "nothing" }` it is still an error. This replaces their
      assistant's reading of 2026-12-29, by which such a pair got nothing or a warning. By the lead's record (#9472,
      comment 206818):
      - The end is not reached behind a `return` or an `exit`; an `if` with an `else` of which no side goes on, with
        `else if` too; a `while true` that no `break` leaves; or a call to a function that by this same rule never comes
        back.
      - It is reached after an `if` without `else` or with a side that goes on; a loop, also with a `return` in it; a
        `while true` with a `break`; or a call to a function that only sometimes stops, or to the function itself.
      - A test or a count written as a fixed value, as in `if true` or `repeat 3`, counts as what it is.
      - By the compiler coordinator's reading (#7927, comment 206864) it is also not reached behind a `goto`, an `end`,
        a `switch` with a `default` of which no side goes on, or a loop over a written list that has items and returns
        in its body, as `for x in [1, 2] { return "ring" }`, the same as `repeat 3`: by the text the way does not go on
        there. Everywhere else it is reached, as their record of the decision adds.

      By the lead's record they were shown the rule, which the lead recommended, with examples and the message: "'rank'
      returns integer, but it can end without returning a value. Add an 'else' that returns a value, or a 'return' at
      the end. To allow null, declare the result as 'integer?'." The other rule weighed the tests on the way to the end;
      they saw both rules with examples before their yes (2027-01-01, 01:17 to 01:43). What the rule is for, in the
      compiler coordinator's words: a creator can read it off the script, as in most languages, and the compiler can
      hold it without following values.

      Not the owner's word: in a function that nothing calls it is a warning (rule 1.11), as the lead recommends and the
      compiler coordinator takes. Not built: #7927, for that warning and the `else` in the message.

      Not decided, and asked of the owner (#7927, comment 206864): two cases that give nothing today
      ([r4-511](../specifications/type-inference-accepted-record/contract.md#r4-511)), which stands until they answer.
      - What a test on a type gets at the end of a function, as with `v: integer | string`,
        `if v is integer { return 1 }` and then `if v is string { return 2 }`.
      - Whether a `switch` without a `default` that names every value counts as complete, as with `won: boolean`,
        `case true { return "ring" }` and `case false { return "nothing" }`.
    - **The others follow the rule:** "Dus in principe ben ik het eens met jouw zeven voorstellen" (so in principle I
      agree with your seven proposals).
      - Perhaps: a variable used after a label that a `goto` can reach past its `let` (ADR 0022 §3.4), and a speaker's
        `title` that only one `if` gives (V30 §37).
      - Always, so nothing: `function shout(name = null)` that every call gives a name (rule 1.5), a last line that
        calls a function which always ends the session (V30 §30), and an ask with `allowSkip: skip` where `skip` is
        always `false` (V30 §20).
      - Never: a form that submits itself when its time is up, with a field that has no starting value (V30 §20).
      - Two conditions that belong together, as `if won` that fills `winner` and a second `if won` that uses it, and, by
        their assistant's reading, two that exclude each other (V30 §13): nothing, or a warning "zolang de compiler het
        verband niet ziet" (as long as the compiler does not see the connection). They want the type checker to be
        strong there: "onze typechecker gewoon sterk moet zijn daarvoor". Rule 1.11 says how far it will see it. [ADR
        0044](0044-the-rules-of-the-type-checker.md) rule 3 gives the first nothing, never the warning, when
        #7927 builds it.

    They were told what it costs: a creator can read past a warning, and a player can then get stuck; and most languages
    give an error for the union. For whole numbers: whoever changes a 10 into an 11 can get an error further down, and
    then rightly. With the warning for `null` came three points of their assistant's advice, not the
    owner's words: the message tells what happens in the story, as in "If the player says No at line 2, there is no
    'winner' here and the Tease stops."; it is silent after an ordinary test; and before publishing, the creator sees
    which warnings are still open.

    Not built: #7927. Until then a possible `null` and a written union without a test are mostly compile errors, and so
    is a `number` where a whole number is needed (rule 1.2). Each gets the warning already at some places where the
    compiler does not follow which value comes, such as a `null` that a function may return or a list may hold, a value
    of a dict whose written type is a union, and a `number` from a list as a repeat count; so does a possible `null` at
    a range's end, also a sure one, or as a `load`'s key. Unknown data gets the warning already, but for the cases that
    V30 §18 names; and of the small ones, V30 says at each place what holds today.

    **Where the type is right and the value perhaps not,** as with an index, a key that a dict may lack, or a division
    by zero, the compiler speaks where it can show a play that stops there (owner, 2026-12-30; #7927, comment 196797).
    They were shown this script, in which the player can type 7:

    ```text
    let names = ["Ann", "Bo"]
    let n = askInteger "Which one?"
    say names[n]
    exit
    ```

    | | Normal | Strict |
    | --- | --- | --- |
    | Surely wrong, as `names[5]` | error | error |
    | It can show a play that stops there: the player types 7 | warning | error |
    | It cannot tell, and has no such play | nothing | nothing |
    | Surely right, as `names[1]` | nothing | nothing |

    [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 11 replaces the second row when #7927 builds it: an error on
    normal too. For a value from a save it is a warning on normal, and an error on strict (rule 12).

    - **On strict:** "laten we B doen" (let us do B) and "ik denk dat B de beste keuze is" (I think that B is the best
      choice), between saying nothing and an error until it is proved that all goes well. They were told that something
      can still slip through, that the last option brings many messages on good code, and that
      `if n >= 0 and n < names.length` around the use takes the message away.
    - **The warning on normal is their assistant's reading of their answer, told to them.** They had asked why this was
      for strict only: "als wij weten dat het misgaat, waarom zeggen we dat dan niet?" (if we know that it goes wrong,
      why do we not say so?). When their choice of 2026-11-24, that normal is silent here, was held against it, they
      answered: "We zijn natuurlijk toch bezig om juist die besluiten allemaal gelijk te trekken, zodat het een
      eenduidig systeem wordt in plaats met een ding met uitzonderingen" (we are, after all, bringing just those
      decisions into line, so that it becomes one consistent system instead of a thing with exceptions).
    - **One difference from the rule is left, and they were told so:** without a play to show, the compiler says nothing
      here, where it warns at a type.
    - **In a function it is the same,** as they were told: with `say names[n]` in `function pick(n)`, a call `pick(7)`
      surely goes wrong, so it is an error on both.

    It replaces their choices of 2026-11-24 and 2026-11-29 for an index, a key, and a division (below); the recorder's
    reading is that text that holds a number, which nobody named, stays as it is there. How many messages it gives has
    not been counted, and how the compiler looks for such a play, and what that may cost at a compile, is not settled.
    Not built: #7927.

    **Where the story goes next may still be open, on strict too: a warning** (owner, 2026-12-30). A scene that is
    missing, empty or without an end is no error, also where the compiler is sure that the play stops there; publishing
    is refused while one is left. [ADR 0022](0022-multi-file-scripts.md) §4.5 has it, with what of it is not built.

    **It says what strict is for:** "Want dan zit je op strikt omdat je de types goed wilt hebben" (for then you are on
    strict because you want to have the types right), and not to hear that the story is unfinished: "denk je van ja, dat
    weet ik ook. Ik ben net bezig hem aan te maken" (you think, yes, I know that; I am just making it). "strikt hoef je
    niet per se irritant te betekenen" (strict does not have to mean irritating). Their assistant put it back to them
    as: strict is about whether your code is right, not about whether you are done.

    **Strict stands in the header of `main.tease`, for the whole Tease,** and the Writer's Den shows it as a switch and
    writes the line (owner, 2026-12-30; #7927, comment 196797):

    ```text
    ---
    title: "The well"
    author: "Mistress X"
    check: "strict"
    ---
    ```

    "A is prima" (A is fine), of four places: this one, the Tease's page on the website, a file beside the scripts, and
    each person's own editor. The place was their own idea: it may stand in the metadata, "net als waar de auteur
    benoemd staat en de tags" (as where the author is named, and the tags), and they want the setting in the interface
    of the Writer's Den. The names `check` and `strict` are fine to them "voor nu" (for now); they can be changed later.
    They were told that the line goes along when the files are downloaded; that everybody who may write can change it,
    an agent too, which the Den then shows; that an agent can always ask for a strict check, whatever the header says;
    and that a Tease plays the same on both settings.

    **Under normal and strict stand categories, each on one of four levels: off, info, warning, or error** (owner,
    2026-12-30): "Dus ik kies gewoon optie B" (so I simply choose option B), between normal or strict alone and a level
    for every message. The levels were their own idea, against a script with 4,000 warnings that nobody then acts on:
    they want only the sensible ones shown, "waar een creator wat aan heeft" (that are of use to a creator), with
    defaults that are simply set well and may change once the type checker is strong enough. They were told that what
    surely goes wrong always stays an error, and that the run keeps checking what a creator switches off.
    - **One line for one cause,** as "`total` may be empty, used in 12 places" instead of twelve messages: "is wel
      prettig, ja" (is nice, yes).
    - **The categories are not settled.** They were shown five: may be empty, may be something else, may not be there,
      surely not meant so, and I cannot tell. "Ik heb geen idee of deze vijf categorieën kloppen" (I have no idea
      whether these five categories are right). They want that looked into, and the prototype swarms and the compiler
      coordinator asked.
    - **The levels are tuned later:** "[het] is mijn doel nog niet om die meldingen nu fijn te tunen" (it is not my aim
      yet to fine-tune those messages now). Until then the tables above hold. A thought of theirs, no decision: perhaps
      "I cannot tell" becomes a warning on strict and info on normal.
    - **Not settled either:** how the header writes the categories (they would see all of them simply filled in); how
      the Den shows them; and how messages are presented, which they want grouped so that the important ones stand out
      in a long list, though not for now. To them this whole question of categories has no effect on how the type
      checker is designed. Whether a Tease can be played when only the setting makes something an error was kept for the
      Den and not asked.

    **Five more old exceptions were shown to them, and they have no strong view of them:** "Ik vond op zich die 1 tot en
    met 5 wel prima. Als jouw agents andere ideeën hebben, dan hoor ik het graag" (I found those 1 to 5 fine as such; if
    your agents have other ideas, I would like to hear them). They had not looked closely, and want others to look
    along.
    - `load("level", default: null)` without a written type, tested with `is` before its use: nothing. They decided it
      later that night (rule 6.2).
    - `if n == 2 { say n + 1 }` where `n` may be `null`: nothing, since 2 is no `null`.
    - The same name twice in one object, `{ name: "front", name: "back" }`: a warning, on strict too, as in a dict.
    - Two about a save that does not fit its `load`, and two loads of one key with defaults of another kind. A later
      study found that they were told these wrongly, so both go back to them; until then rules 6.3 and 6.4 stand.

    Not built: #7927.

    **Open since 2026-12-29: a custom property of `player` that only one `if` gives,** the rest of
    `E37-conditional-speaker-field` in #4794, which the owner was not asked: an error today (V30 §37).

    The recorder's reading, not the owner's words: until the owner decides, it stays as the compiler has it now. Another
    accepted sentence that the rule contradicts stands until the owner has decided on it.

    Not built: the strict setting. What follows is about the normal one.

    Valid code compiles unless its analysis exceeds a limit of the compiler: its work limit, its statement nesting, its
    read depth or its value depth (the value depth is a recorded limit, #6874); every other compile error names a
    violation of a syntax or type rule, or a use that surely fails. Where the compiler cannot prove at reasonable cost
    that a written check still holds, or a check is impractical at compile time, the check moves to the runtime, and the
    compiler warns at that place, saying how to let the compiler check it now. The compiler gives an exact answer, an
    error or acceptance without a warning, only where it has a proof, and warns everywhere else, so it never gives a
    false error and never accepts silently: an error means that the code is certainly wrong, and a warning that it may
    go wrong. [ADR 0044](0044-the-rules-of-the-type-checker.md) changes what an error means when #7927 builds it: wrong
    at one choice of the player (rule 2), and not tested where an interrupt may have changed it, also in code that
    always goes well (rule 8). The run also checks the types that the compiler has proved, when #7927 builds [ADR
    0033](0033-one-place-knows-what-a-value-may-be.md) decision 7. A check of a value rather than a type, such as text
    that holds a number and, until #7927 builds what stands above on them, an index within its list or a divisor that is
    not zero, is the exception: it runs when the script runs, and the compiler warns only where the maker can write
    something that lets it check now, such as a `default:` on a conversion (owner decision, 2026-11-24); a test in the
    code around the use does not count (wish W-058; owner decision, 2026-11-29). Whether a `number` is whole is not such
    a check: rule 1.2 says what it gets. A type test elsewhere in the script on the same value can leave the compiler
    without its proof of a known violation; it then gives the warning and the check there, not the error. A run that
    makes a value unfit for a later use is an error only where the run can really happen and the compiler proves it, as
    for `copy.add(3)` after `let backpack = []`, an unconditional `backpack.add("key")`, and `let copy = backpack`. So
    it is where only one answer adds the key, as after `if askChoice "Key?" { backpack.add("key") }`: that it is an
    error is the owner's (2026-10-21). The reason, that the first store into `backpack` in source order is text and the
    copy takes its source's type, is their assistant's, told on 2026-11-29 and not answered. By [ADR
    0044](0044-the-rules-of-the-type-checker.md), when #7927 builds it, an interrupt counts without such a run (rule 8),
    and a type that was worked out no longer goes along with a copy by itself (rule 10). That this copy stays an error,
    since with Yes it holds text, is the compiler coordinator's reading (#7927, comment 208662, point 1). Which cases
    the compiler proves is its quality, not a language rule: the checker starts as a coarse sound core that gives an
    exact answer only where it has a simple proof, and precision rules are added one at a time, each with its own review
    and performance check, so that a warning becomes an error where the code is certainly wrong, or disappears where it
    is certainly fine. If analysis exceeds its configured work limit, compilation ends with a clear refusal and no
    instruction plan. The creator may raise the limit. The message makes clear, in one sentence, that the function it
    names took most of the work, and is not named for a mistake, and advises to raise the limit or to make the function
    simpler; the limit belongs on the editor's settings page (owner, 2026-11-16). Exhaustion publishes no partial
    analysis result.
11. Code that cannot run is compiled and checked on its own: a fault that exists only in it, or only because of it, is a
    warning (rule 1.8), a value the compiler knows to be wrong, such as `wait -5 s` or `"abc".substring(5)`, as much as
    a wrong type; and it changes nothing in the code that runs (owner decision, 2026-12-20, #7542 comment 136056, on the
    sentences of comment 135828 and the prototype's page, comment 135759). [ADR
    0044](0044-the-rules-of-the-type-checker.md) rule 5 keeps this (owner, 2027-01-02): a wrong kind is an error where
    the line happens never to run, and a warning in dead code. The owner wants a creator who writes a side-track of a
    story over days, with nothing calling it yet, to keep playing the main story and hear of the side-track's faults at
    every compile; a fault in a part that is not called must not stop the script from compiling. Only visibly dead code
    counts as dead, and nothing is cleverly inferred, so that the compiler gets finished: clever inference here would
    never end, since it can always be smarter. Since 2026-12-29 two things stand beside it, both below: the side of a
    test that no call can take, by its kind, and what a followed variable leaves out.

    Code cannot run when the compiler shows one of these: it follows an `exit`, `end`, `goto`, `return`, `break`, or
    `continue`, and no `goto`, `call`, or registration that may run leads to it (`return`, `break`, and `continue`:
    owner decision 136369 on #7492, point 3); it is a function that no code that may run calls, or a timer, media, or
    button block that no code that may run registers; it is a file that no `goto` or `call` that may run starts; it
    stands under a constant condition (`if false`, `1 == 2`) or in a `repeat 0`, or where another condition, count, or
    collection leaves it out: the body of `while false`, the `else` of `if true`, the body of `for x in []`, and the
    right side that `false and` or `true or` leaves out (the compiler coordinator's reading, decision 136139 on #7492),
    a comparison (`==`, `!=`, `<`, `<=`, `>`, `>=`) of numbers, texts, booleans, `null`, durations, or angles, with
    signs and arithmetic, included, and the branch or `switch` case that a switch name rules out (the compiler
    coordinator's reading of owner decision 136369, ruling 139041 on #7568). Each counts only when what decides whether
    the code runs is written with literals and switch names alone, with no other name, no call, and no entry of a list
    or dict anywhere in it (owner decision 140125 on #7663, 21 December 2026): the condition of an `if`, `while`, or
    `switch`, the count of a `repeat`, the collection of a `for`, and, for the right side of `and` and `or`, the left
    side. So by that decision, in `if false and askChoice("go") { … }` the call cannot run, and the block still counts
    as code that may run, because its whole condition holds a call. By the decision of 29 December on following
    variables, below, the block does not count either. A switch name is a name declared with a written `true` or
    `false`, by `const` or `global const`, as V30 has them, with no second keyword so that the syntax stays friendly for
    beginners, or by a `let` or a `global` (owner decision 136369 on #7492, point 2; "without `default:`" for a `global`
    is the compiler coordinator's addition, comment 136139 on #7492, told to the owner), that is written nowhere else,
    also not in code that cannot run. A call counts as returning, also of a function that always ends the session (owner
    decision 136369 on #7492, point 1). By [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 3, their assistant's
    reading, what goes well behind such a call at every choice gets no message when #7927 builds it. Since 2026-12-29 no
    ending has to follow such a call (rule 1.10); that code after it still counts as code that may run is the recorder's
    reading, since the owner was not asked about it. All other code may run, but for the side of a test that a call
    skips and what a followed variable leaves out (both below): code behind a parameter that every call passes as
    `false`, a name written a second time, a chain of names, an entry of a list or dict, a stored value, an answer, or a
    host value is checked as code that runs. How far following variables, also into calls, changes this list is being
    worked out; a parameter that every call passes as `false` is such a case. So a word that a call passes rules no
    branch out. With `let form = { name: null, age: null }` and `function answer(field, value) { if field == "age" {
    form.age = value } else { form.name = value } }`, `answer("name", "Ann")` counts at both stores, and `answer("age",
    30)` after it is an error. Asked about such a word on 2026-12-28, the owner leaned to an error and then asked why
    their rule was not applied everywhere alike; that it does not reach a word was their assistant's answer, without a
    yes (#7927, comment 191003, relays it as kept). Their decision of 2026-12-29 on following into calls, below,
    replaces it as far as that works reliably.

    **A call skips the side of a test that what it passes can never take, by its kind** (owner, 2026-12-29; #9344):

    ```text
    let lastReward = null
    function reward(what, reason = null) {
        if reason == null { lastReward = what } else { say "${what} points for ${reason}" }
    }
    reward("a long bath")
    reward(10, "good work")          // a text is never null, so this call skips the first side
    say "Last: ${lastReward}"        // Last: a long bath
    exit
    ```

    What stands in the skipped side counts for nothing from that call, so the 10 does not count for `lastReward` and the
    script is right. A further `reward(10)` is an error, and the message names that call.
    - By this decision only the kind counts, not the value: with `if reason == "good work"`, both sides count for a call
      that passes a text. Following into calls, below, goes further.
    - In doubt, both sides count. A call that passes a text skips the first side of
      `if reason == null and chance(50)`, but not of `if reason == null or chance(50)`.
    - Where the run enters a side that was left out for that call, the compiler was wrong, and the Tease stops
      ([ADR 0033](0033-one-place-knows-what-a-value-may-be.md) decision 7).

    The owner was shown this script and chose this over counting the 10, "Dan vind ik het prima om a definitief te
    maken" (then I am fine with making A final), on one condition: **one logic answers which code runs**, once to say
    that code is dead and once for a case as above, and it is used again everywhere. "Dat het gewoon één systeem is"
    (that it is simply one system); "ik wil liever niet dat het uit elkaar groeit" (I would rather not have it grow
    apart). They expect finding dead code to get better by it, which their assistant relays as: a side that no call can
    take is dead code. If one logic for both does not work out, that goes back to them before anything is built
    otherwise. The rest of this rule stayed as they had decided it: what literals and switch names make dead (20 and 21
    December), and, until later that day (below), that a word that a call passes rules nothing out (28 December).

    They were told that it ends, since the kinds are known at each call already, and what it costs: a later `reward(10)`
    gives its error inside the function, so the message must name the call; passing `"5"` to `if day == 5` by mistake
    can go by without a word, as today (the research's example has one call that passes 5 and another that passes
    `"5"`); and the compiler can be wrong, hence the stop.

    The research for the owner's assistant reads three things in it that were not put to the owner: `is`, `!=`, and
    `case` with a value of another kind count as `== null` and `day == 5` do; it holds outside a function too; and the
    warning of rule 4.5 is for a test that has the same answer in every call. Rule 5.1 says what holds for a test for a
    speaker, in a helper, or kept in a variable.

    Not built: #7927. Until then the script above plays, and so it does with a `reward(10)` before its last `say`.

    **The compiler follows variables in the script** (owner, 2026-12-29; #9369): "Dus mijn optie is B, dat is definitief
    zolang er geen gekke dingen opduiken" (so my option is B, and that is final as long as nothing strange turns up).
    Option B was "in the script, not into a call"; the second half changed that evening (below). Where the build meets
    large problems that nobody foresaw, it comes back to them. Their assistant had put option B to them as following a
    written `true` or `false`; the owner explained what they mean by it: "true en false gebruik ik die in het voorbeeld,
    ja. True en false zijn variabelen. Dus ik ga ervoor uit dat de compiler variabelen volgt. En niet alleen maar true
    en false" (true and false I use in the example, yes. True and false are variables. So I take it that the compiler
    follows variables, and not only true and false). It holds for variables of every type: "Dit werkt met alle dingen
    dan, hè? Met alle types" (this works with all things then, right? With all types), to which their assistant said
    yes. In the example, a wrong kind in a block that so never runs is a warning and no error:

    ```text
    let last = "crawl"
    let ready = false
    if ready { last = 10 }           // a warning: ready is still false here
    ready = true                     // also with this line further on
    say "Ready: ${ready}, last: ${last}"
    exit
    ```

    [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 5 keeps that warning.

    What comes from the player, a save, or outside is not followed.
    By [ADR 0044](0044-the-rules-of-the-type-checker.md) rules 2, 3 and 11, when #7927 builds them, each choice of the
    player is followed, with the answers that an ask can give.
    How far the following goes in the script, as through
    a list or a loop, is being worked out; calculations such as `10 / 2` are part of the question below.

    **Into calls too, and which two variables belong together, as far as it works reliably** (owner, later on
    2026-12-29; #9369). The question was whether three parts go into the core of the new type checker, in the round
    after the reviews of both of its builds, as far as the prototype shows that they work reliably: following values in
    variables and calculations, such as `10 / 2`, following them into calls, and the link between two variables. "Ja,
    dat is goed. Als dat werkt kan dat meegaan" (yes, that is good; if that works, it can go along).

    That following is designed in from the start is the agents' advice, not the owner's requirement (owner, 2027-01-01).
    Where the type checker loses track, "wordt het gewoon een waarschuwing" (it simply becomes a warning), and on strict
    an error (rule 1.10). Their assistant told them that they hear of a part that does not work reliably, and that, if
    each part can be tested and taken out by itself, following values, also into calls, can go in without the link, the
    hardest of the three. [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 3 has no such condition for its two
    scripts; further the checker follows as far as it can, and warns where it cannot.

    - **Into calls.** They were shown this script, with "no message" as its answer where the call is followed:

      ```text
      let age = null
      let name = null
      function answer(field, value) {
          if field == "age" { age = value } else { name = value }
      }
      answer("age", 30)
      answer("name", "Ann")
      if age != null { say "Next year ${age + 1}" }
      exit
      ```

      Their objection to "not into a call" was this one, which was then to be an error, although the 5 never gets into
      `last`:

      ```text
      let last = null
      function give(what, remember) {
          if remember { last = what } else { say "Only now: ${what}" }
      }
      give("crawl", true)
      give(5, false)
      say "Last: ${last}"
      exit
      ```

      "nu ga je bij script 2 kloppende code een error geven. En dat gaat tegen de opdracht in" (now you give an error on
      right code in script 2, and that goes against the assignment). Followed into the call, it plays, as they were told
      with the options.
      [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 6 replaces this when #7927 builds it: `give(5, false)` is
      an error, and `if remember and what is string` mends it. For `answer` above, which passes a word, the compiler
      coordinator reads the same (#7927, comment 208662, point 9; not answered by the owner).
      Where the compiler does not follow the call, `give(5, false)` gets a warning and a check, by
      their assistant's reading of rule 1.10 and of what they repeated that evening: "Dat bij onzekerheid wordt het een
      waarschuwing en wordt het getest in runtime" (that where it is uncertain, it becomes a warning and is tested at
      runtime).
      By [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 6, when #7927 builds it, that call is an error, followed
      or not.
    - **Two variables that belong together.** They were shown this script, where the compiler has to see that `bag` is
      filled when `hasKey` is `true`:

      ```text
      let bag: string? = null
      let hasKey = askChoice "Take the key?"
      if hasKey { bag = "key" }
      say "You go on."
      if hasKey { say bag.length }     // nothing when it sees that, and otherwise a warning
      exit
      ```

      The answer itself stays unknown; what the compiler has to see is that both tests ask the same variable.
      [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 3 gives this script no message, never the warning,
      when #7927 builds it.

    Being worked out: a script in which the call with the 5 comes first and would decide what `last` holds (rule 1.2),
    where the call is not followed.

    With option B they were told:
    - it goes a step beyond "only visibly dead" of 20 December, with a fixed limit;
    - it changes their answer of 21 December (#7663) on `if askChoice("go") and false { … }`: a wrong kind in that block
      becomes a warning;
    - their condition stands: one logic says which code runs. Where this only works with a second one beside it, it goes
      back to them;
    - it brings no new message such as "this is never true".

    The study's reading, on a written `true` or `false`, reviewed and not the owner's words: the compiler follows it
    through a variable and a `return`, until something may have changed the variable. Every `load` counts as outside,
    also after the script's own `save`. The message that code never runs comes only where it comes without this
    decision: at a variable that changes further on, only the fault in the block is told. A test kept in a variable
    (rule 5.1) counts until the variable or the tested value may have changed.

    Not built: #7927. Until then the script with `ready` is an error, and the one with `give` plays.

    The same test, literals and switch names alone, shows which block surely runs: a `repeat` with a literal count of
    one or more, a `for` over a literal collection that is not empty, and the block of `if true` leave no route around
    the block. So `v + 1` is right after `let v = null` and `repeat 2 { v = 1 }`, and gets rule 1.9's warning where the
    2 stands in a variable that the compiler does not know (the compiler coordinator's reading, #7927, comment 191297,
    point 1, from before that warning and before variables were followed).

    Only calls, stores, and returns that may run decide running types, widening, optionality, and checks, in source
    order among them (rule 1.6); where rules 1.1, 1.2, and 1.5–1.7 count a call, store, or return, they count only those
    that may run. [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 5 keeps this (owner, 2027-01-02). So with
    `f(2)`, then `exit`, then `f(0.5)`, and `repeat p {}` in `function f(p)`, `p` stays an `integer`, and `f(0.5)` gets
    a warning that the script stops compiling once that call runs. The warning (V30 §30, `TSV065`) gives one explanation
    per cause, as in "This call is after exit. Moving it before exit would stop compilation. 0.5 reaches 'repeat p' on
    line 2, which needs a whole number." Where the compiler cannot follow a guard, the warning gives what the code needs
    without predicting a failure. The owner's concern, for the design to meet: a big mistake may cause many warnings,
    and the warnings must keep adding value (comment 136056, point 6).

    What stays as it is, and a compile error, also in code that cannot run:
    - written types: one still says what its place holds. In code that cannot run, a value that does not fit it is a
      wrong type like any other and gives a warning, as in `let n: integer = "x"`: the owner agreed to the option that
      makes a fault only in such code a warning, with "Ik denk dat ik gewoon met A-akkoord ga" (I think I will simply
      agree to A; comment 136056 on #7542, point 1). That this covers a value that does not fit its written type is the
      reading of the owner's assistant and the compiler coordinator, not the owner's words (#7927, comment 192307, point
      5). [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 5 keeps it a warning in dead code, by the same reading.
      A written type that the language does not allow, such as `list[integer] | object` (rule 3.4), stays a compile
      error there (the compiler coordinator, #9211, comment 192360, point 1);
    - the start of globals at session start, which sets a `global` declared there too (V30 §12), and other
      declarations, such as a speaker's;
    - storage declarations: a `load` there still declares its key's type (rules 6.2 and 6.3). A save declares nothing,
      so one that does not fit (rule 6.4) is a warning there; [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 5
      keeps that, by the same reading;
    - names, so a misspelled name stays a compile error, and with them the number and names of a call's arguments and,
      until #7927 builds rule 1.10, a property written twice in one object;
    - syntax, with it a regex that does not parse, a `case` value that is invalid or, until #7927 builds rule 1.10, that
      repeats or overlaps an earlier one (V30 §32), and a `from:` pattern that is no path of the package;
    - transfers, but for a `goto` or `call` of a missing file, which is a warning (ADR 0022 §4.5), and with the `from:`
      of a `goto tagged` or `call tagged` that matches no file. When #9564 builds the rest of §4.5, only those stay that
      no new file or label can make right, such as a path that leaves the package.

    The counts, the property, the regex, the `case` value and the pattern are the compiler coordinator's reading
    (decision 142993 on #7728): they are found before anything knows what can run, or no plan can hold them.

    A wrong default in a function that nothing calls, as in
    `function outro(times = "two") { repeat times { say "..." } }`, is a warning like any other fault in code that
    cannot run. This list had the check of a default as a compile error: then the script was refused without a call of
    `outro`, while with `outro(3)` it gets nothing (rule 1.5). It is the reading of the owner's assistant, by this rule,
    told to the owner on 2026-12-30. The compiler warns there already.

    Not built: #7492, the paragraph "Only calls, stores, and returns…" and the words of rules 1.2, 1.5, 1.6, and 1.8
    that name what may run or a fault only because of code that cannot run; and the warning's one explanation per
    cause.
    Not built: #4109, V30 §32's warning for an empty `case` range, such as `5..5`, which is still a compile error, in
    code that runs too.

### 2. Conversions

1. `integer` to `number` is the only implicit type conversion.
2. Literal spelling decides the numeric type: `2` is an `integer`; `2.0`, `.5`, and `1e3` are `number` values.
   Dividing numbers always gives a `number`; a duration divided by a number stays a duration (V30 §35). Storing a
   `number` where an `integer` is required, such as a declared `integer` or an element of a declared `list[integer]`, is
   judged by its value as rule 1.2 says (a value that is whole goes in as it is, which is no conversion), and until #7927
   builds that it is an error. The message suggests `floor(...)`, `round(...)`, `ceil(...)`, or a `number` declaration;
   nothing truncates silently. A
   variable without a type annotation, and its elements and properties, widen instead (rule 1.2).
3. A duration needs a unit, also where a command expects a time: `wait 5`, `timer 10`, `timeout: 30`, `say "x", 3`, and
   a number as a media position are compile errors that name the fix
   ([ADR 0026](0026-unified-time-semantics.md#8-explicit-units-for-time-quantities)).
4. Text and numbers, numbers and booleans, and numbers and durations never convert into each other implicitly. Values
   become visible text only in `${...}` and `say`.
5. A conversion takes its fallback as `default:` (rule 7), never as a positional argument (the latter their assistant's
   choice, 2026-10-19).
6. `fromJson`'s result has an expected type: the written type of the place it lands in directly (rule 7), otherwise its
   default's type, where `[]` leaves the element type open and `null` leaves the value unknown, to be tested with `is`.
   Such a value is not rejected at compile time (rule 1.7), so a use of it without `is` compiles, with a warning and a
   check when the script runs (owner, 2026-12-29; rule 1.10). A default that is a variable with a written type, written
   bare, in parentheses, or as the one argument of a function that only returns its parameter, gives that written type,
   whatever value the variable holds at that line (the argument of a function: their assistant's reading; the owner's
   yes of 2026-12-09 is to rule 6.2, on `load`). An object default, or an expected object type, reads the JSON as that
   object: a missing key, or one whose value has the wrong type, takes that property's value from the default (in debug
   or test mode a developer warning names the key), extra keys are ignored (#8964 replaces this, below) unless the
   destination is declared `object`, where V30 §13 keeps them all, or is an open shape (rule 3.8), nested objects follow
   the same rules, and malformed text or JSON of another kind gives the whole default. In a list, set, or dict whose
   elements or values are read as objects, each of them is read by the same rule, with the first element or value of the
   default, in the default's own order, as the object default at each collection level; one that is no object takes it
   whole, a permitted `null` stays `null`, and where the default has none that can supply a needed repair the whole
   collection takes its default. A property that is `null` in the default and gets no type elsewhere in the script stays
   unknown, tested with `is`. A dict default gives a dict. The default declares the properties the script expects, so
   its uses are checked at compile time and one bad field does not discard the others. A written shape checks the JSON
   against the types it writes, also in nested shapes. A closed shape leaves out keys it does not name. An open shape
   keeps them (rule 3.8). With an object default for the shape, a missing required key or a wrong-typed named key takes
   that property's value from the default, or is left out if the default omits that optional property. A missing
   optional key stays missing, including one treated as missing under rule 3.7. With a non-object default such as
   `null`, data that fails the shape check takes the whole default. The elements of a list of shapes and the values of a
   dict of shapes are read by the same rule as one shape, with the first element or value of the default, in the
   default's own order, as the object default at each collection level; one that is no object takes it whole, a
   permitted `null` stays `null`, and where the default has none that can supply a needed repair the whole collection
   takes its default. A JSON array decodes to a list; where the expected type is a set, the call gives its default (a
   stored set is read by rule 6.5). The ordinary fallback warning rules apply. Accepted and not yet built (owner
   decision, 2026-11-29): where the expected type is a set, the array becomes that set and duplicates are dropped
   without a message. Not built: #4632.

   **In data that comes in, only the odd part is lost or replaced. With a written type and `default: null` it is all or
   nothing** (owner, 2026-12-29; #9358). It is one rule for a list, a set, a dict, an object, and whatever else brings
   data in: "Maar waarom geldt het dan niet echt voor alles?" (but why does it not really hold for everything, then?);
   "Die hoef je niet allemaal apart te gaan benoemen" (you need not name them all one by one). They were shown these
   two, one or the other in a script, for `[12, "DNS", 11]`:

   ```text
   let laps: list[integer] = load("laps", default: [])     // [12, 11]
   let laps: list[integer]? = load("laps", default: null)  // null
   ```

   Where the default has something for that place, that comes instead. They chose this over losing everything, and
   wanted a creator to be able to ask for all or nothing too. `default: null` does that already: "Houden we het zo
   zonder nieuw woord" (let us keep it so, without a new word). They were told what it costs: what follows in a list
   moves up, so day 3 becomes day 2, and a `null` does not show whether something was odd or nothing was saved yet.

   So "the whole default" above holds for a value that is no JSON or of another kind as a whole, and for
   a written type with `default: null`. Being looked at:
   - The assistant's reading, told to the owner on 2026-12-29 and being reviewed: it replaces their choice of 2026-12-06
     (#1239), for lists of objects and of written shapes, that such a list takes its whole default where an element
     needs a repair and the default has none to repair with, as `[]`. The accepted text of that choice covers
     sets and dicts too.
   - Not said: what is lost there, the element or its field; what the default supplies for one plain value in a list, as
     with `default: [7]`; and whether it also changes the owner's decision A on #5087, below.

   **A list that fits neither side of a written union of lists gives the whole default, with a message in Debug**
   (owner, 2026-12-30; #7927, comment 196797). Here either value could be the odd one, and they were told that the type
   checker does not guess:

   ```text
   let answers: list[integer] | list[string] = fromJson("[1, \"two\"]", default: [])  // []
   let answers: list[integer | string] = fromJson("[1, \"two\"]", default: [])        // [1, "two"]
   ```

   "Ik vind A hier wel de beste optie" (I do find A the best option here), over the type that is written first and the
   one that keeps the most. They were told what it costs: the good part is lost too. The second line, for who wants to
   keep both, they call "een slimme" (a clever one), a way in between. For every other list the rule above stays. Their
   assistant's reading, which they were not told: it holds for a set and a dict too.

   Not built: #9359; until then a list, set, or dict with one odd plain value gives its whole default.

   Accepted and not yet built (owner decision, 2026-12-25; #8964): the default shows what the call gives. JSON with
   names in it is an object at every level, also inside a list and with `default: null`, and a dict only where the
   script writes `dict`. Without a written shape no key of the JSON is left out, also one the default does not name,
   and assigning to a key that the object lacks does not add it. A key missing from an object default that names others
   stays a compile error, as today. Where no default or written type names the keys, as with `default: null` or `[]`,
   using one (`s.volume`) without `is` gives warning `TSV043` and a check when the script runs, as for other unknown
   values (rule 1.7, point 3).

   Not built: #6033, the proof of presence under a dict and where the compiler cannot prove which records reach the
   default. There, by the owner's decision A on #5087 (2026-12-08), what #6015 could do stands until #6033 is built:
   JSON missing a property in an element gives the whole default, as before this rule, and a property of the wrong type
   is repaired.

### 3. Type syntax and union types

1. A type is a type name, `list[T]`, `set[T]`, `dict[string, T]` ([ADR 0029](0029-collection-types.md) decisions 1 and
   2), `T?`, a union `A | B`, a shape `{ name: T, … }` (rules 3.6 and 3.8), or a parenthesized type. `?` binds tighter
   than `|`: `list[integer | string]` is a list whose elements are integers or strings, and `integer | list[string]` is
   an integer or a list of strings.
2. `T?` is shorthand for `T | null`.
3. The type names are those of V30 §13. A written type that can hold nothing but `null` is a compile error:
   `let m: null`, a parameter or result `: null`, and `list[null]`. `null` in a union (`string | null`, the same as
   `string?`) and the test `x is null` stay valid (owner decision, 2026-11-21). Not built: #2758.
4. Unions are usable everywhere a type is allowed. A union holds a whole list, set, or dict only beside `null`, a scalar
   type or another whole list, set, or dict, in any type position, also inside another type ([ADR
   0029](0029-collection-types.md) decision 1; that two whole collections may stand in every place is their assistant's
   conclusion, told to the owner on 2026-11-29 without an answer): `list[integer] | list[string]`,
   `list[string] | string`, and `integer | list[string]` are valid, and `object | list[string]` is a compile error
   suggesting `list[object | string]`. An optional collection such as `list[integer]?` stays. The compiler never infers
   a union; mixing types without a declared union stays an error whose message points to the union form (owner decision,
   2026-11-25). Shape-specific union rules are open (rule 3.6).
5. An operation on a union is allowed when every member supports it with a compatible result. Otherwise it gets a
   warning and is checked when the script runs where the value may be of a member that does not, and is a compile error
   where it surely is (owner, 2026-12-29; rule 1.10).
   [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 2 makes it an error too where a choice of the player brings
   such a member, when #7927 builds it.
   Not built: #7927; until then a value that surely is of such a
   member is a compile error, and one that may be is mostly a compile error too; rule 1.10 names places that only warn.
   The message names the test the author needs, for example for `say reward + 1`: `'reward' may be text (string) here.
   Check 'reward' first, as in 'if reward is integer { say reward + 1 }'.`

6. A shape writes an object's property names and their types in braces wherever a type stands, as in `{ text: string,
   points: integer }[]` for a list of shaped objects. It names each property once in any order, with the separators and
   line breaks of an object literal. A property's type may itself be a shape or any other permitted type. `{}` is a
   compile error that suggests `object` (the agents' rule; no word of the owner is found). A shaped place has every
   required property and only the properties its shape names, unless the shape is open (rule 3.8). Each property keeps
   its written type. For a value whose object properties the compiler knows, a literal, store, argument, or result that
   lacks a required property, has the wrong type for a named property after rule 3.7, or, at a closed shape, has or may
   have an unnamed property is a compile error at that boundary. A shaped value fits `object`. A bare `object` or a
   value whose type the compiler cannot know is checked at runtime where it lands in a shaped place. The store leaves
   out unnamed keys at a closed shape and keeps them at an open one, and gives `TSR058`, naming the property, for a
   missing required key or a named one of another type after rule 3.7. `fromJson` and a declared `load` apply their
   default rules (rules 2.6 and 6.5). Rules 1.3 and 3.7 say how a copy is typed. Shape-specific union rules, including
   two shapes in one union (#3930 point 5), are open.

   **A shape gets its name with the word `shape`, without `=`** (owner, 2026-12-29; #3930), and the name stands where a
   type stands:

   ```text
   shape Task { text: string, points: integer }
   let task: Task = { text: "Kneel", points: 2 }
   ```

   The first line only describes what a task looks like; the `let` line makes one. "Ik vind optie B prima" (I think
   option B is fine), of four: `type Task = { … }`, this one, `struct Task { … }`, and `type Task { … }`. They had seen
   `Task` for a variable, for the elements of a list, and for a parameter. They were told that some may think of a
   drawing at the word, and that the capital is a habit that keeps `Task` and `task` apart.

   They were told too that `type` is looked at again if the brainstorm about enums, which is still to come, ends in
   lists of plain words that need a name. What is decided about enums since stands in [ADR 0041](0041-enums.md).

   Open: where a name is seen, in its own file or in others; whether two names for the same properties are one type;
   whether a shape may contain itself; and whether `shape` can still be the name of something else. A name for a shape
   with `?` was shown to them; that the braces also take a final `...` is the recorder's reading.
7. `name?: T` allows the property to be absent. `name: T?` requires the property and allows the value `null`. Reading a
   missing optional property gives `null` with type `T?`. A store of a value of type `T` adds that property when it is
   absent. Outside data that omits it leaves it missing. An outside `null` under that key also counts as missing on
   every route, including a host value, when `T` does not admit `null`. Where the author writes `name?: T?`, the key can
   be absent or present with value `null`, and an outside `null` is kept. Any other wrong-typed named value follows
   rules 2.6, 3.6 and 6.5. An absent property differs from one holding `null` in equality and has no entry in `say`,
   `toJson`, or storage. A copy for which a declared optional property may be present or absent keeps the optional read
   and store rules, as rule 1.3 has it for every copy. A copy of a value with a written shape takes that shape, a
   property that may be missing too (owner, 2027-01-01; [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 10; not
   built: #7927); that this holds where the property is surely missing is a reading. Until then, where the compiler sees
   the copied value lacks that property, the unannotated copy has the properties it sees.

   **A `null` that the script stores goes in where it fits. Where it does not fit and the property may be missing, the
   property goes away** (owner, 2026-12-30; #3930):

   | The shape says | After `room.item = null` |
   | --- | --- |
   | `item?: string` | the property is gone |
   | `item: string?` | `item` holds `null` |
   | `item?: string?` | `item` holds `null` |
   | `item: string` | a compile error |

   With this table before them: "Ja oké, dan doen we optie A. […] Dat lijkt mij het beste" (yes okay, then we do option
   A; that seems best to me). They had asked whether it does not depend on `string?`, and had put this split into words
   themselves before this table. They want it level with `fromJson`, and were told that the same table then holds for a
   `null` from outside. In the first three rows that is what an outside `null` did already, by the rule above. The last
   row differs, as their assistant put right to them eleven minutes after their yes: there an outside `null` is a
   wrong-typed value, for which rules 2.6, 3.6 and 6.5 stay as they are, so the `default:` supplies that property.

   They were told that the player notices no difference between gone and `null`, since
   `room.item otherwise "Nothing here."` reads both the same, and that only a save and JSON show it, as
   `{"title":"Well"}` or `{"title":"Well","item":null}`. By the rule above, `==` and a `say` of the whole object show it
   too (the recorder's addition). They were told what it costs: where a function unexpectedly gives `null`, the item is
   lost without a message; and with two question marks one may expect the property to go away, so an explanation for
   beginners shows one at a time (their assistant's advice).

   They were asked about `room.item = null`, and told that a `null` from a function does the same. That it also holds in
   the object literal, and for `other.item = room.item` when this room has no item, is a reading of their assistant's
   research, which they were not told.
8. A final `...` makes a shape open, as in `{ text: string, ... }`, also in a shape inside another shape or in a list,
   once, at the end (owner, 2026-11-29): it accepts and keeps the properties it does not name, and its named properties
   are checked as in rules 3.6–3.7. A shape without it is closed. The two-variable `for` over an object ([ADR
   0029](0029-collection-types.md) decision 8) also visits the properties an open shape does not name; their values are
   checked with `is` before use. There is no `extraProperties`.

### 4. Type tests

1. `value is T` tests a value against `null` or any type `T` that can follow `let x:`, and `value is not T` is its
   negation. `is` binds like the comparison operators, so `x is integer and x > 3` needs no parentheses. `is` is a
   protected grammar keyword.
2. `x is T` tests whether the value passes the runtime fit check of a store into a place of type `T` (rule 1.7). For a
   shape, it tests the required properties and the types of named properties it finds (rules 3.6–3.7). Unnamed keys do
   not affect the test (explained to the owner on 2026-11-29 as following from their rules; not answered). On success
   the named properties have their shape types and other properties can be read as before. The test itself leaves the
   value unchanged. `is number` is also true for integers. `is integer` means a whole value, including `2.0`, because
   the runtime does not keep the literal spelling. A collection test with an element type checks every element, and `[]
   is list[integer]` is true.
3. Tests work on every value, including values whose type the compiler cannot know. The operand is evaluated once and
   the test has no side effects.
4. A right operand that is not a type is an error that explains that `is` checks a type and `==` compares values.
5. The compiler warns about a test that is provably always true or always false (owner, 2026-10-03), and only then.
   Their assistant reads the rules of [ADR 0044](0044-the-rules-of-the-type-checker.md) so that a test on `null` that
   was not needed gets no message, when #7927 builds them (rule 3, not the owner's words). The same warning covers `==`
   and `!=` with a value that the other side can never hold. Comparing the answer of a compact `askChoice` whose button
   values are all written with a value no button returns is warned by a simple check outside the types, for `switch
   askChoice` and for a variable that only ever holds such answers, with the buttons of all of them, wherever the
   comparison stands (V30 §19).
6. **`is` always answers `true` or `false`** (owner, 2026-12-28; #7927, comment 191025), also where what it tests is
   missing: `s.volume is integer` is `false` when `s` has no `volume`. The owner had assumed so: "Ging ik ervan uit dat
   hij gewoon true of false zou retourneren" (I assumed that it would simply return true or false). The owner's
   assistant applies this to a missing dict key and to an index past the end of a list too, and told the owner so. A
   negative index is missing too, as for `get` (#9157, comment 191549). A property that the compiler knows is nowhere
   on an object of the script's own stays a compile error (rule 1.8), an exception that the owner was not shown. V30 §13
   says which steps answer and what still stops the script.

   **One kind of empty:** `s.volume is null` is `true` also where `volume` is missing (owner, 2026-12-29; #7927, comment
   191647): "één soort leegte is helemaal prima. We houden het lekker bij één soort leegte" (one kind of empty is quite
   fine; let us keep it at one kind). On a dict, `contains` tells a missing key from a `null`. They were shown that
   JavaScript's two kinds are a known annoyance, and that in languages with one kind few ask for the difference, mostly
   for programs that send only changes. `data["score"] == null` goes along: it is `true` where there is no `score`,
   which the owner was told on 2026-12-29 and not asked. That `!= null` answers as `is not null` does is the compiler
   coordinator's (#7927, comment 194354).

   **What is missing counts as empty when it is compared; using it stops the script. `if` and `switch` do the same**
   (owner, 2026-12-30; #7927, comment 197195). To compare is `is`, `==`, `!=`, or `switch`:

   ```text
   let game = fromJson("{}", default: dict{})
   if game["mood"] == "calm" { say "Calm." } else { say "Not calm." }      // Not calm.
   switch game["mood"] {
       case is string { say "There is a mood." }
       default { say "No mood yet." }                                      // No mood yet.
   }
   say game["score"] + 1                                                   // stops: there is no score
   ```

   That the Tease stops at such an `if` they found vague and against their guidelines: "Dat is toch een vals moeten
   liggen?" (surely that should be a false?). On the two forms: "een [switch] en if lijkt best wel vaak op elkaar. Dus
   ik vind wel dat we ze gelijk moeten behandelen" (a switch and an if are often much alike, so I do think that we
   should treat them the same). `if game["met"]` and `if game["score"] > 5` still stop, as they were told when "a test
   never stops" turned out to be too wide; `game["met"] == true` goes on.

   Their yes hung on how people who use other languages experience it. They were told that not everybody finds it
   pleasant, and that the complaint that keeps coming back is a wrong name about which nothing is said; and what it
   costs: where an earlier scene forgot to fill in `mood`, the story goes the wrong way, also with every name spelled
   right, and only Debug shows it. They kept to it, by the same logic as `is`: "Neem aan dat we gewoon diezelfde logica
   behouden" (I take it that we simply keep that same logic).

   **A misspelled name is caught in three places,** which have to be there from the first day, as they were told: "Doen
   ze alle drie maar" (just do all three).
   - **The compiler knows the names,** through a shape or a `default:` with names: an error with a suggestion, "Did you
     mean 'mood'?".
   - **It does not, but the name looks like one used elsewhere,** as `game["moood"]` beside `game["mood"]`: a warning.
     They were told afterwards that this is done with more care, since `day1` and `day2` are both right: a warning only
     where the compiler is sure that the name is filled in nowhere, and otherwise a hint.
   - **While playing in Debug:** a message that there is no `moood` and that there is a `mood`. The story goes on, and a
     player sees nothing of it. The autoplayer can report a name that existed in no play.

   The compiler coordinator worked the first two out (#9434, comment 197406). For a dict of the script's own the compiler
   knows each line that adds a key. One that no line adds is a warning, whether or not a name looks like it (V30 §40). A
   name in the save may be of an older version, so the compiler is never wholly sure: a warning where the two halves miss
   each other, the one name loaded and never saved, the other saved and never loaded, and otherwise a hint that asks (V30
   §25).

   In Debug, `is`, `==`, `!=`, `switch`, `contains`, `get`, and `load` give their message
   ([Debugger](../DEBUGGER.md#playroom-debug), **Log**). Not built: #7927, the compile error at a use of such a key
   through a variable, where the line can run (#9455, comment 198279), and a message about a name in a dict that is a
   parameter, part of another value, or a copy; and the autoplayer's report.

   The assistant reads from the words "gewoon true of false" that `s.a.volume is integer` is `false` also where `a` is a
   text or a number; on 2026-12-29 the owner was told so for a text, and not asked. `s.a.volume is null` is `true`
   there, so that `is not null` means that something is there; a store into `s.a.volume` still stops, as a text takes no
   names (the compiler coordinator's reading, #7927, comment 191808, point 10). Not built: #7927; until then such a
   test stops the script.

### 5. Narrowing

1. After a test, the compiler knows the narrower type in `if`/`else` branches, in the right operand of `and`/`or`, in a
   `while` body, and after an early `return`, `exit`, `break`, or `continue`. `x != null` and `x == null` narrow like
   `x is not null` and `x is null`.

   Where a test stands at one of the places that V30 §13 lists, a call that can never pass it, by the kind of what it
   passes, skips the whole branch, not only the tested value (rule 1.11): in `if value is string { part = value }`, a
   call with a number gives `part` nothing. A `return` in the branch follows V30 §17, by which results may differ where
   the argument's type chooses between them (the compiler coordinator's reading, #7927, comment 192241, point 1).

   **After `if who == vera`, `who` is Vera** (owner, 2026-12-29; #9349). They were shown
   `function award(who) { if who == vera { who.points += 5 } }`, called with `mia`, who has no `points`, and with
   `vera`: "in deze situatie is het heel duidelijk dat alleen Vera die who points kan zijn" (in this situation it is
   very clear that only Vera can be the `who` of `who.points`). They see the logic of dead code in it, so the call with
   `mia` skips the branch by rule 1.11.

   **A test in a helper that returns it, or kept in a variable, counts as in the `if` itself.** The owner's assistant
   put this to them as working in any case, and asked them only about the long form below (2026-12-29; #9349). That the
   same rules then hold as for a test written in the `if` is the compiler coordinator's reading (#7927, comment 195311).
   This plays without a message:

   ```text
   function isTask(what) { return what is string }
   function note(what) {
       if isTask(what) { say "Task: ${what.length}" } else { say "Points: ${what}" }
   }
   note("crawl")
   note(5)                             // skips the first side
   ```

   So it is with `let isTask = what is string` and then `if isTask`. The owner was told that the answer goes along
   through a variable and through `return`, and nowhere else. The compiler follows variables, and, as far as that works
   reliably, into calls and between two variables that belong together, as a flag and what was stored with it (rule
   1.11; owner, 2026-12-29; #9369). Where it does not see that, the use gets the warning (rule 1.10). [ADR
   0044](0044-the-rules-of-the-type-checker.md) rule 3 has no such condition for its two scripts; further the checker
   follows as far as it can, and warns where it cannot.

   **The long form is wanted on a condition, and is not settled:** `if what is string { return true }` and then
   `return false`. The choice was between an error that shows the short form (A) and that it works too (B). They prefer
   B, as the most logical for a creator, "tenzij dat het problemen geeft met implementeren en dat de machinerie erg
   complex wordt, dan wil ik het opnieuw overwegen" (unless it gives problems to implement and the machinery becomes
   very complex; then I want to reconsider). They said B twice and once, before this condition, A; their assistant took
   that as a slip of the speech-to-text and told them that it reads B. A prototype has to show that it can be done
   reliably. Where it is too hard, it becomes the error, and they decide that again. Later that day they were told that
   the long form works by itself where the compiler follows a written `true` or `false` in the script (rule 1.11).

   All this holds for a `switch` as for an `if`, since V30 §32 has it narrow as an `if` chain. That `case vera` is
   meant too is the reading of the owner's assistant, told to the owner on 2026-12-29. Not built: #7927; until then
   `award` with its `if` and `note` with the short helper each play with a needless warning.
2. An assignment narrows the variable to the assigned value's type, but never a `number` to `integer`: directly after
   `let reward: integer | string = 10`, `reward` is known to be an `integer`, and after `let n: number? = null` and
   `n = 1`, `n` is known to be a `number`. Only a type test such as `n is integer` narrows a `number` to `integer`.
   Where a whole number is needed, the value that the compiler knows counts (rule 1.2).
3. Tests can overlap, because an integer is also a number. An `else` branch keeps only what the test provably excludes.
4. A check on a stable path narrows like a check on a variable: a variable followed by properties, fixed indexes or
   keys, or indexes and keys held in plain variables, as in `rooms[i].door.locked`, where each read selects the same
   stored value (V30 §13). A check holds only where every route into the place establishes it. A saved value keeps
   its facts: after `let item = items[i + 1]`, a check of `item` holds even when `items` changes later. A test says
   nothing of another path or of the whole: a test of `page["a"]` does not tell what `page["b"]` holds, nor that `page`
   is a dict, for which there is `page is dict` (the compiler coordinator's reading, #7927, comment 191980, point 4).
5. Unless the compiler proves that the change leaves the checked value in place, as for `xs[0]` after `xs[1] = null`, a
   check is dropped by a change to the value, to any part of its path or to an index or key variable in it, by a change
   of a list or dict in the path, by a write through any reference to the same speaker, and by code that may run and
   change the path: a call, `say`, `wait`, an interaction, a storage write, a timer or media command or property write,
   also through a local that a block shares and assigns (ADR 0024). Inside a `noInterrupts` block (V30 §27), timer,
   media, and button blocks wait until it ends and drop no check. Where the compiler cannot tell what code changes, it
   assumes it may.
   By [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 8, when #7927 builds it, the line that starts a timer or
   media or shows a button drops a check too, on what its block can change.
   A loop's start joins the facts on entry with those at the end of the body until they no longer
   change, and a write in the body drops a fact only when the written value can break it. A function or handler body
   does not inherit the checks of the code around it; V30 §13 says what a use there gets. That changes for a function
   where values are followed into calls (rule 1.11): a use in its body that then surely goes well at every call that may
   run gets nothing (rule 1.10). It is the reading of the compiler coordinator and the owner's assistant of those two
   decisions, not the owner's words. What a constant's declaration shows of its ordinary value is no such check and
   holds there too, as nothing else gives it a value (V30 §12; the compiler coordinator's reading, #7927, comment
   190558, point 2).

   **A timer or button block knows what stands in a variable at the line that starts or shows it, if we can build it**
   (owner, 2026-12-30; #9550). "ik wil het wel graag. Dus als jullie het voor elkaar krijgen om het erin te krijgen, dan
   is dat mooi en dan moeten we de regel aanpassen dat het daar zo hoort" (I would like to have it; so if you manage to
   get it in, that is good, and then we must change the rule to say so). That such a block takes nothing over from the
   code around it was only a technical limit, met in the old type checker, "niet omdat ik het niet wou" (not because I
   did not want it). They were shown this script, which gets a needless message:

   ```text
   let name = null
   name = "Ann"
   showPermanentButton "Greet" {
       say "Hello " + name, instant
   }
   ```

   They were told: the block goes by what holds when the button appears, and by everything that can still change after
   that, so with `name = null` further on the warning stays, and rightly; it is to hold for sound and video too; and
   where it does not work for some cases, the warning stays there.
   [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 8 goes further when #7927 builds it: where the block can find
   the variable empty, also since it is filled only below the line that starts or shows the block, the use is an error
   and not that warning.

   The wording that a prototype gives it, for the build, and not the owner's: a block begins with what its variables
   hold once the line that starts or shows it is done, or with what any store that may run after that line puts there,
   in the script or in a block, its own included. Where the compiler cannot tell whether a store comes later, it counts
   as later (#9550, comment 200704). Not built: #9550; until then nothing of this changes.
6. A use that needs a check is a compile error when the compiler proves it invalid. When some route to it has no check,
   it gets a warning and is checked when the script runs (owner, 2026-12-29; rule 1.10). Not built: #7927; until then
   that is mostly a compile error too (rule 1.10 names places that only warn).
   [ADR 0044](0044-the-rules-of-the-type-checker.md) rules 2 and 8 replace this warning, and the next one for a timer,
   media, or button block, when #7927 builds them: an error where a choice of the player or such a block can bring the
   wrong value.
   A check on every route that the compiler cannot keep, because of a computed index, a possible write by a timer,
   media, or button block or a function in between, gives a compiler warning at that use and a check there when the
   script runs (rule 1.10); this holds for plain variables too. A warning about a timer, media, or button block also
   suggests a `noInterrupts` block (suggestion not built: #1138).

### 6. Storage keys

1. Every `load` has a `default:`, the value to use while the key holds none. A `load` without one is an error that also
   names `default: null`, which says that the value may be missing.
2. A `load` of a key written as one string literal without `${...}`, also in parentheses, reads the stored value as the
   declared type of the variable it starts or is assigned to, as in
   `let level: integer | string = load("level", default: 1)`, or else as the type another load of the key declares, in
   any file, function, or handler, reachable or not, or else as its default's type. A default that is a variable with a
   written type, written bare, in parentheses, or as the one argument of a function that only returns its parameter,
   gives that written type, whatever value the variable holds at that line. A key is declared once: two loads that
   declare different types are an error that names both. With `default: null`, the result is the key's declared type
   made optional; without a declared type for the key, `default: null` is an error that names the fix, until #7927
   builds the next paragraph. A default of a type the compiler cannot know, without a declared type, gives a value of
   unknown type (rule 1.7).

   **`default: null` may stand without a written type** (owner, 2026-12-30; #7927, comment 197195). After
   `let laps = load("laps", default: null)`, `laps` is what was saved, whatever it is, or `null`. It stays unknown until
   it is tested with `is`, as with `fromJson` (rule 1.7). It was their wish to be able to see what a save holds. The
   `default:` itself stays obligatory: "Nee, de default is toch gewoon verplicht" (no, the default is simply obligatory,
   surely), and then "Prima, juist prima doen we dat" (fine, just fine, we do that), over leaving the default out. It
   replaces the half of their choice of 2026-10-07 that `default: null` needs a type. Told with it: a mistyped key gives
   `null`, as if nothing had been saved, so a warning goes with it where nothing in the Tease saves under that key. The
   recorder's reading: where another load gives the key a type, that type still counts. Not built: #7927.

   **A `default:` says what comes also under a key computed at runtime,** such as `"toys.${id}"`, `"toys." + id`, or a
   variable (owner, 2026-12-29; #7927, comment 191647). After `let show = load("${name}.ShowPics", default: true)`,
   `show` is a `boolean`: "Hij leidt toch automatisch af dat show een booleon moet zijn, omdat de default ook een
   booleon is" (it works out by itself that `show` must be a boolean, because the default is one too). They went on with
   a question, "Of heb ik het nou verkeerd onthouden?" ("Or did I remember it wrong?"), and their assistant noted it as
   a yes (2026-12-28). A stored value of another kind gives the default, unless a written union takes it, as under a
   fixed key. With `default: null` the value needs a test first, or its use gets the warning (rule 1.10). A written type
   goes before the default here too: `let pace: number = load(key, default: 0)` gives a stored 3.7, and a default that
   is a variable with a written type gives that type (the compiler coordinator's reading, #7927, comment 191808, on
   findings 5 and 6). Not built: #7927; until then such a `load` gives a value of unknown type.
3. Loads of a key without a declared type agree on its type: of two load types, one accepts every value of the other, as
   `number` does `integer`, or the later load in source order (rule 1.6) is an error that names the earlier one, and its
   file when that is another one. Saves never decide the type.
4. A saved value of known type fits the type of every load of its key, or the save is an error that names the load it
   does not fit. A shape's compile-time fit rule applies (rule 3.6). A key that no load reads is not checked.
   A `default:` under a key computed at runtime types that read alone and binds no `save`: the owner's words in rule 6.2
   are about the value that is read, and types for families of keys are among the alternatives rejected below. This is
   the compiler coordinator's reading, not the owner's words (#7927, comment 191808, point 7).
5. Each `load` checks the stored value against its type when the script runs: stored data can come from an older
   version of the script, a debugging edit, or an import. A value that does not fit is treated as absent for that
   `load`, with a developer warning, and stays stored (V30 §25). Of a value that fits but for a part, only the odd part
   is lost or replaced, and with a written type and `default: null` it is all or nothing (owner, 2026-12-29; rule 2.6;
   not built: #9359). With an object default, `load` works per field, as
   `fromJson` does (rule 2.6): a missing or wrong-typed field takes that field's value from the default, and `TSW016`
   names the field. An undeclared `load` keeps stored properties its default lacks, with reads checked at runtime, so a
   later save keeps them, including when a `fromJson` destination would drop them (rule 2.6; after #8964 only a closed
   shape drops them). A load declared with a shape follows the rules of reading JSON as a shape (rules 2.6, 3.7, and 3.8), using `TSW016` for a field or
   whole-value fallback; a stored list, set, or dict of shapes or objects is read by rule 2.6's rule for a collection,
   and `TSW016` names the element and the field. A
   closed-shaped load leaves out unnamed properties, which therefore do not survive saving the loaded value back. An
   open-shaped load keeps them (rule 3.8). A saved value that the compiler cannot know is checked when the script runs
   against the type every load of its key accepts. This check does not project the value being saved. A later
   closed-shaped load drops unnamed keys (rule 3.6).

   Not built: #6033, the proof of presence under a dict and where the compiler cannot prove which records reach the
   default. There, by the owner's decision A on #5087 (2026-12-08), a property missing from a stored element stays
   missing, as before this rule, and a property of the wrong type is repaired.

### 7. Fallbacks and defaults

1. `a otherwise b` evaluates `a` once and gives it unless it is `null`; then it evaluates and gives `b`, and it does not
   assign to `a`. `b` has the type of `a` without `null`, or is `null`; a non-null `b` removes `null` from the result.
2. Every `default:` follows the same rule: the default of a list or dict `get`, of the conversions, `toRegex`,
   `fromJson`, `fromBase64`, `fileFromBase64`, `decryptText`, `decryptFile`, and `load`. A default types only its
   result, never the list or dict it reads from.
3. A fallback or default of another type is a compile error, also inside `${...}`. A mix is allowed only where the value
   lands directly in a place whose written union holds both: a typed `let`, an assignment to a variable with a written
   type or to an element, entry or property whose type that written type gives, an argument for a parameter with a
   written type, a built-in's included (`xs.add(v)` takes the list's written element type), or a `return` in a function
   with a written result type (#4182). There the written type also reaches the elements of nested list, set, and dict
   literals (their assistant's advice of 2026-10-19; the owner's answer named the option for `load` alone), but not
   through a function without types, an operator such as `+`, or `${...}`. The right side of `+=` and `-=` on a place
   with a written type is read by that type, as `addAll`'s argument is, because the result lands in the place, accepted
   and not yet implemented (owner decision, 2026-11-29; #4182): with `let scores: list[number] = [1]` and the text
   `"[1.5]"` in `t`, `scores += fromJson(t, default: [0])` gives `[1, 1.5]`, and with `let x: number = 1` and the text
   `"1.5"` in `t`, `x += fromJson(t, default: 0)` gives `2.5`. A plain `+` inside an expression stays an operator, and
   where the place has no written type nothing changes. On `let scores: list[integer] = [1]`, this rule takes the
   default and gives `[1, 0]`.
4. A value whose type the compiler cannot know (rule 1.7), passed on as another such value's default, is treated as the
   first is: a warning and a check when the script runs, not a compile error, also where the first can be `null` only
   through its own `default: null` (owner decision, 2026-12-07, #5929). This holds where the second value is a later
   untyped parse or a load under a computed key, a `get` on a list or dict whose element type nothing decides, an
   `otherwise` whose left side has no known type, or a load under a literal key without a declared type. V30 §18 says
   where today's compiler gives it. For data from outside the result stays unknown, and rule 1.7, point 3 gives a use
   without `is` the same warning.

A fallback follows the type rule of an assignment without assigning to its source. A mixed result without a written
union would be an inferred union (rule 3.4).

## Not decided

The owner's decisions on the open shape (#3930, comments 50560 and 51652) leave the following points open.

- Whether `{ ... }` is a shape, and what else is checked of an open shape inside another type (rules 3.1–3.6).
- Whether and how an unnamed property can be read, stored or added directly, including its type, checks and diagnostics
  (rules 1.4, 1.8–1.10 and 5.4–5.6).
- How a copy of a value of an open shape is typed, including its optional properties, and what facts about an
  open shape inference or assignment keeps (rules 1.1–1.7, 3.6–3.7 and 5.2).
- How values of an open shape fit other types, and how fit and diagnostics work at open-shaped boundaries beyond the
  named-property checks (rules 1.1, 1.5, 1.7, 3.5–3.7 and 6.4).
- Whether a type test may target an open shape directly or inside another type, what it tests, and what it establishes
  or narrows (rules 4.1–4.5 and 5.1, 5.3–5.6).
- How a default is typed and used when JSON or stored data is read as an open shape, including whether a missing
  unnamed property comes from an object default and when a whole default is used (rules 2.6 and 6.2–6.5).
- How open shapes affect storage-key declarations and agreement and the types of fallbacks and defaults
  (rules 6.2–6.4 and 7.1–7.3).
- How property operations beyond the named checks and the loop, and equality and output, treat optional and unnamed
  properties of an open shape (rules 1.4, 1.8–1.10, 3.5 and 3.7).

## Consequences

- Scripts that mixed types silently are rejected with messages that name the fix; existing examples are corrected. This
  includes values saved under a storage key that its loads do not accept.
- Beginners keep writing untyped scripts. Types and tests appear only when an author opts into unions or shapes or
  needs to check external data.
- The instruction plan carries type descriptions for the runtime checks and type tests.
- A `color` type is planned as a separate change.
- The O4 rules change what compiles. Rule 1.4 governs errors for a
  store that adds a property. Scripts that rely on a mixed fallback or two kinds in one place need a union inside the
  collection or a written union, which may hold a whole collection ([ADR 0029](0029-collection-types.md) decision 1).
- Where an integer is required, a `number` that may hold a half gets a warning, and one that surely does an error, as
  `repeat times {}` in `function shake(times = 1)` when a call passes `0.5`: the author rounds, keeps the non-whole
  value in a separate variable, or tests with `is integer`.
  [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 11 makes it an error where a choice of the player brings the
  half, when #7927 builds it (of a count, their assistant's reading).

- A written shape makes a missing required or wrong-typed property an error where an author's object meets its shape,
  and a closed one a misspelt property too. A shape applied to outside data checks it at the boundary, and a closed
  one projects it. A script that needs to keep unlisted data across a load and save can use an open shape or `object`.
- The runtime checks need to distinguish a required name from an optional name and a closed shape from an open one and
  from a bare `object`. The syntax and these checks come with the object-shape build (#3930).

## Alternatives considered

- `object { … }` is ambiguous with a block following `is object`. The Owner chose braces alone in a type position.
- Requiring declarations for all shapes would force a separate name for a shape used once. The Owner accepted
  named shapes as a concept alongside inline shapes.
- Open by default would let unlisted properties cross a shaped boundary. The Owner chose closed shapes by default, and
  a final `...` for a shape that keeps them (rule 3.8).
- Rejecting an outside object's extra key would make a newly supplied field break a closed-shaped read. The Owner
  chose to omit extra keys there.
- `type Task = { … }` for a shape's name, as TypeScript and Luau have it: with the `=` it looks as if a task is made
  there. The owner had asked whether `Task` in that line was a list or a variable. `struct Task { … }`: who never
  programmed has to guess the word. `type Task { … }`: `type` says less about what follows. These reasons are their
  assistant's, as told to the owner.
- For `room.item = null` with `item?: string`: an error, after which the whole object has to be built again to leave the
  item out; a command `remove room.item`, one more to learn; and keeping the `null`, in a property that was declared as
  text. These too are their assistant's reasons.
- For a missing optional property, a presence operator or a default in the shape would add a mechanism. A read
  giving `null` uses the existing null check and fallback rules.
- Predicate functions such as `isNumber(x)`: one function per type, and no form for `string?`, `list[integer]`, or
  unions.
- `integer or string` for unions: reads as English, but `|` is the form experienced authors expect, and it is a type
  operator rather than a logical one.
- Implicit number-to-text and number-to-duration conversions: fewer errors, but they hide real mixing.
- Requiring a type for `let x = null` and empty lists: explicit, but it makes beginners write types.
- Keeping an inferred `integer` variable an `integer` after its first value: the plain first-value rule, but
  `let speed = 1` followed by `speed = speed * 1.5` would be an error that beginners do not expect.
- Storage keys of unknown type: no new syntax, but every loaded value needs a test or a runtime check, and a key that
  holds an integer in one place and text in another stays hidden until a player reaches it.
- A key declaration, a typed `save`, or a generic `load`: explicit, but new syntax for what a declared variable already
  shows.
- Saves that decide a key's type: a later save must not change what an earlier load returns.
- Deleting or converting a stored value that does not fit: keeps storage clean, but destroys data that an older version
  of the script saved and an author may still want to migrate.
- Assignment that adds a property, as in JavaScript (the earlier rule 1.4): a misspelt property silently became a new
  one, and an object's type depended on every store anywhere in the project.
- A union inferred for a mixed fallback or default, such as `get` joining its default with the element type (the
  earlier rule 1.3): it hides the mixing that rule 3.4 reports elsewhere.
- Deciding a place by the first store the compiler meets (the earlier rule 1.6): the result depended on the checking
  order, which authors cannot see.
- Required parameter types: they make beginners write types; types at selected boundaries remain the fallback, by a new
  owner decision, if per-function summaries prove too costly.
- An error or a warning for a JSON object default's `null` property: its fix, such as `nick: ""`, would turn "not set"
  into empty text; a shape writes the property's type instead, as `{ nick: string? }` (rule 3.6).
- A compile error for a written check the compiler cannot keep: it rejects valid code for a limit of the compiler. (A
  script whose analysis exceeds a limit of the compiler is refused instead, by the owner's decisions of 2026-11-14, no
  partly checked plan, and 2026-11-16, `TSC012`: rule 1.10.)
- A compile error for code that may go wrong, as mypy gives, on the normal setting (rule 1.10): clear at first sight,
  but a false error confuses beginners most, and an error should always mean that the code is certainly wrong. For a
  possible `null`, a written union, and unknown data without a test, and for a `number` where a whole number is needed,
  the owner weighed that error once more on 2026-12-29 and chose the warning.
  On 2027-01-01 they chose the error where a choice of the player makes it go wrong
  ([ADR 0044](0044-the-rules-of-the-type-checker.md) rules 2 and 11; not built: #7927).
- Exact answers everywhere through an ever more precise analysis: its plan reviews kept finding new blockers of the
  same kinds, so precision comes one rule at a time instead.
- A compile error for a store that reads its own place through a function: it needs another representation, with
  symbolic obligations, and a further design round.
- Checking a property that reaches a place only through copies of whole objects only at its first direct read or store
  (the earlier rule 1.1): a conflict nobody read went unreported, unlike the same objects written in place, and the
  cost it was meant to avoid, copies times properties, does not arise where the copies meet.
- Accepting a `number` where an integer is required (rule 1.2) without a word, with a check when the script runs as in
  Lua: `items[score / 2]` would fail only when `score` is odd, and nobody had said so.
- An error for every `number` where an integer is required, whatever its value (rule 1.2 from 2026-10-27 to 2026-12-29):
  one short rule, divide and then round, under which nothing changes unexpectedly, and most of the typed tools compared
  do it so. But it refuses `repeat 10 / 2`, which always goes well, and it stays an exception to rule 1.10.
- A copy, an operation, or an argument of a `number` place that is an `integer` where only whole numbers can reach that
  read, and the type check kept to the uses this rule listed before (#1181 options 1B and 2B): one rule per place is
  simpler, by the owner's principle in rule 1.2.
- A parameter that is a `number` in every call once one call or the default can bring a half (#1187 option A). This was
  rule 1.5 from 2026-10-27 to 2026-12-28, taken without asking the owner and then marked as their decision. It gave
  parameters and variables one rule, but a right call gets a warning because of another one: "gewoon een heleboel
  zinloze waarschuwingen" ("just a whole lot of pointless warnings"; owner, 2026-12-28).
- A parameter typed from its default, as a `let` is from its start value (the earlier rule 1.5): `shake(0.5)` was an
  error for `function shake(times = 1)`, although an integer becomes a number where that is needed.
- The button values of an `askChoice` in its answer's type, known until the variable changes (the earlier V30 §19
  rule): it carried literal value sets through the type system for one warning.
- An `integer` from `pow` for an `integer` base and a whole exponent of at least 0 that the compiler can see (the
  earlier V30 §13 rule): it needed the exponent's value followed through variables. `pow` returns a `number`, as in
  Java, C#, Swift, Kotlin, and Go, and `round`, `floor`, or `ceil` makes it whole.
- Typing computed keys by prefix, such as `"toys.${id}"`: prefixes overlap, so a family needs its own explicit form.
- A value of unknown type from every load under a computed key (rule 6.2 until 2026-12-29), since typing it by its
  default "gives data the compiler cannot know a fixed type": the same `default:` then says what comes under a fixed key
  and nothing under a computed one.
- For data from outside whose contents the creator does not write, the type of the first later store (rule 1.7 until
  2026-12-28): what came in was judged by a type that the creator never said.
- A store that counts for every call, also for one that can never get there by its kind (rule 1.11 until 2026-12-29):
  the compiler stays a little simpler, but a right script such as `reward` is refused, and its creator has to write two
  functions, one more test, or a union.
- For what may go into a variable from outside, something other than its `let` line (rule 1.7):
  - what the script may already have put in at that line: it hangs on which way the script can take;
  - one kind for the whole script, except where the `let` line takes the outside value: after `let best = null` and
    `best = given`, `if best is integer { … } else { best = 0 }` stops at `best = given`, before the creator's own test;
  - the first line in the file that puts something in, also with the nearer scope first: the order of an `if` and its
    `else`, of two functions, or of two files decides, which the owner rejected;
  - only a written type: after `let points = 0` a text from outside would go in.
- Always requiring a shape for data from outside, which the owner asked about for a save: a script could then no longer
  read JSON whose contents its creator does not know (the assistant's reason, in the proposal that led to rule 1.7).
- Widening an inferred `integer` place to `number` for a value whose own type the compiler cannot know, as in `n = x`
  with `x` from host data: every whole-number use where the read kept the type `number` would get a warning; such a
  store is checked when the script runs (rule 1.7). A division whose left side is a number is not such a value: its
  type is known, and it widens the place.
- A compile error for a value the compiler cannot know against a type that only a later value decides (rule 1.7): exact
  admission against later deciders failed four review rounds of the new type checker, so the forward check was dropped.
- A copy typed from its value alone (owner decision, 2026-11-28, not taken): a copy of a `number` holding a whole
  value would be an `integer`.
- A copy of a written union that has only the kind the compiler knows there (owner decision, 2026-11-28, until
  2026-12-29): `prize = "nothing"` was an error, though the creator had written that a text may be in there (rule 1.3).
- A copy of a written union that the first later store decides, with a warning and a check at the copy (owner decision,
  2026-11-28, until 2026-12-29): what a copy may hold hung on a line further down, which the owner could imagine to be
  confusing.
- An error at such a copy that asks to write the union there (the assistant's advice before rule 1.3): no other language
  was found that gives an error at that line, and it stops a script with nothing wrong in it.
- For one odd value in a save or JSON (rule 2.6), the whole default for a list, or for a list but not for a dict: the
  player loses good data without knowing it, or the two work differently. And a word of its own for all or nothing:
  `default: null` says it already.
- Following only a written `true` or `false` that nothing changes (rule 1.11; option C of 2026-12-29): a mistake in a
  block that never runs stops the script, and the long helper of rule 5.1 needs a rule of its own.
