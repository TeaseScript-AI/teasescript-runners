# The accepted record: contract

Part of [the type inference's accepted record](README.md): what a key's contract holds and how a read answers: value
kinds, operations, projections, presence of properties, narrowing and guards.

## Rules of the design's tables

### section-2-f12

**A read below an element step follows the literal's own structure only.**

**Rule.** An element read (`xs.first`, `xs.last`, `xs.random()`, `xs[i]`, `d[key]`, and a path through them) projects
through the element step over the literal's own structure only:

- an element that is a literal contributes its own kind (`[1.5, 2.5].first` is a definite number;
  `[{v: 1}, {v: 2}].first.v` a definite integer);
- an element that is a read (a copy, an alias) is not followed below its own kinds: a path below it takes the
  contract's answer.

Admission still reads the literal's own elements as deciders, so `let xs = [1, 2]; xs.add("bad")` errs.

**Reason.** Projecting k copies at k demanded paths was a k × k product on a linear source. Sharing the copies'
snapshots needs a proof the handler model cannot give cheaply. The loss is a warning where k snapshots inside a literal
would have proved a kind.

**Source.** Checkpoint 9's design, §2's operation table (F12), as amended by revision 4.7, 2026-10-23.

### section-3-2-guarded

**A guarded read's items are marked, so no consumer errs on them.**

**Rule.** A read is guarded when it lies inside a branch whose condition tests the read's path (`!= null`, `== null`,
`is T`, `is not T`, a comparison), or after a branch that tests it and always leaves (`if n is not integer { exit }`).
Its items carry the mark `guarded`, every kind possible, so no consumer errs on them. The mark travels with the value
through copies, literals, projections, arithmetic, argument bindings and function results, and through a written
parameter or result too: a written type fixes the kinds a value may have, but never removes its mark or raises its
certainty.

The way out past a `while`'s false condition is no such branch, though its condition's falsity is a narrowing
definition there as a branch's test is, so a read past a loop that no `break` leaves takes it (V30 §13, #3978).
Branches that meet guard no read after them: that proof answers no read. Where every part of a read's proof holds at
the read (each live way into a join's, a `while` falsity's, a test's around it) and allows only kinds a whole-value
store or a `consume` use takes, that use owes no warning, check or error of the value's kinds; its other checks stay
(#4440, `provedFits`).
Where no part holds, the whole store of the read's location that reaches it alone carries one where its value runs no
code: a scalar literal's own kinds, a text only without an interpolation, or the proof of the tested binding's read it
copies, at the copy. A place whose kinds hold a `number` takes none, since an assignment never narrows a `number` to
`integer`. The exception is a `let` with no written type that is its binding's only indexed definition, definitions in
code no run reaches counted too: it takes its start value's type (V30 §12, §13; #4545, `provedThrough`). The read's
binding is one some test names or one a whole store copies a tested binding into, so a literal stored into such a
copy counts though no test names it.

A conversion's value (V30 §13) is classed by the kinds that may reach it: an `otherwise`'s left side's kinds but `null`,
and its right side's only where the left side may be `null`; a read that takes one exact store's (`reachingStore`), that
store's value's; a guarded read's, its place's written type where that covers each of its items, else the kinds stay
open; each cut to the parts of the read's proof that hold. Beside a `default:` whose kinds are proved of the result
type, a value whose kinds are closed plans; beside any other `default:` the value keeps the base's decision. A
`toInteger` or `toNumber` default's kind is the one its type writes, as its items say `integer` of every whole value: a
number literal's, with its sign and parentheses; a whole variable's or parameter's written `integer` or `number`; a
call's written result of either; any other is not proved (#5124, decision 61009). Without a default, where none
converts it errs (TSV043); where only some do it plans only where one of those is proved to reach it: by a domain of
one kind, a call's written result, outside data a store's check let in, or a route that brings it. Any other value
keeps the base's rules (#4960, report 55345). A conversion's result beside a `default:` whose kinds the analysis
cannot know is the result kind, with `null` only where the conversion's default may be `null` (`toRegex`): its runtime
check takes nothing else as a default (`fitsDefault`), so the default carries no check of its own, which would let
`null` through (ADR 0021 rule 7.1). For a conversion whose runtime check admits only its result type, a selected host
`null` default stops there with TSR058, as today (#4189, ruling 66346; #3791). A written `default: null` stays V30
§13's own rule. `fromBase64`'s takes any value.

**Reason.** Without the mark, guard dependence was lost through function results and after early exits, and valid
guarded code got false errors. With `function relay(x: number) { return x }` and a guarded argument,
`let whole: integer = relay(n)` under `if n is integer` warns, never errs.

**Source.** Checkpoint 9's design, §3.2, from the blind model check of revision 4.6 (Astra, Sol), 2026-10-23; a use's
proof, #4440's plan (ruling 45188); a store's, #4545's plan (ruling 47203) and final review (ruling 47631); a
conversion's outside default, #4189's plan (decision 66107) and ruling 66346.

**Bounded by:** V30 §12 and ADR 0021 rule 1.10 make a `number` where a whole number is required a compile error also
where the variable stands in a comparison or after an early exit, and for the `relay` example above, whose result has
its parameter's written `number`: the warning there is a known deviation (#3079). V30 §12 also decides the place that
a copy of a tested outside value lands in, so a later store of outside data into it is checked: leaving that place
undecided is a known deviation (#4611). The language text holds for both, and this entry is authority for neither
outcome.

**Changed by [r4-403](#r4-403)** for the narrowing a read takes: it is the nearest one at the read's own node, and a
definition after that narrowing's entry that reaches the read answers it instead.

**Changed by [r4-462](#r4-462)** for a store of a value a type test proved: on the paths r4-462 names, the receiving
place takes the proved kind.

**Changed by [r4-579](admission.md#r4-579)** for "any other value" of its last case: one that may be text plans with a
warning, without a `default:`.

## Rules of the port's designs

### section-diagnostic-sites

**A diagnostic names the source expression that owes the check.**

**Rule.** A receiving or store diagnostic names the value expression that owes the check; a copy's or a projection's
conflict is sited as [r4.154](admission.md#r4-154) and its revision state. An operator diagnostic names each operand
that offends on its own, or the operation once where only the operands together or a row's value predicate fail. A
member diagnostic names the member access, its receiver included; ADR 0021's error for a store of a property the
literal lacks keeps its exception at that literal. A count or an index diagnostic names its expression inside
parentheses.

**Reason.** A whole statement's site, or the spelling outside the parentheses, points at code that does not owe the
check.

**Source.** The research design table §3.4, the owner's site choice D2 in the port plan §5 (2026-10-25), and the
message work's site alignment. The comments that cited "S3 §3.4" meant this table rule; the S3 design has no such
subsection.

**Bounded by:** this records where a diagnostic is sited, not a code, sentence or severity. The later entries on guarded
reads, stores and qualified captures keep their exact scopes.

## Revisions

### r4-129

**A stored stable-path read takes its narrowing where it holds.**

**Rule.** A read of a stable path inside a stored value takes its narrowing where it holds: a nearer definition after G
supersedes it, and one before G is filtered. N5's preserving stores solve as one solver component starting from every
store preserving, and publish only when stable; the events module has no separate evaluator. A loop-local test takes its
input from the key's contract. A lost fact reruns only the nodes above its store, the union per location and loop, and
the readers of each changed node.

**Reason.** The preserving-store answer is published only after the joint solver component stabilises, replacing the
events module's separate evaluator.

**Source.** S10 part 2b, merged PR #1228, 2026-10-28.

### r4-162

**A site fact not proved gives words, never a code form.**

**Rule.** The facts a fix's validity predicate reads are three-valued: proved, disproved, or not proved. A code form is
offered only where every site fact is proved at the site. A fact that is not proved is never read as holding; the fix is
given in words.

**Reason.** Ten review rounds each found a new path by which a value reaches a site (an inline literal's element, an
interpolation's result), and each lost fact let an invalid form be offered. With three values, a path the traversal does
not follow can only under-offer, never offer an invalid form.

**Source.** The lead's ruling on Codex round 10 of PR #1296 (#1241), 2026-10-28.

### r4-171

**A type suggestion is a type at the type position.**

**Rule.** A suggested type is proved as a form at the type position, so `(integer | string)[]` must parse there. The
message names the type ("declare it with the type '(integer | string)[]'"), never a whole declaration carrying the
author's start value.

**Reason.** V30 §13's example suggested, until #4795 made that union valid, `(integer | string)[]` for
`let h: integer | string[] = 1`, but a declaration with that start value does not compile. The start value is the
author's own and keeps its own behaviour.

**Source.** The lead's ruling on Codex round 5 of PR #1273 (#1268), 2026-10-28.

### r4-215

**An unrestricted written domain's `unknown` carries the opaque reason.**

**Rule.** A value read from an unrestricted written domain (a `list` element, say) is `unknown` with the opaque reason,
set at the one producer, `keyContract`. Every consumer then owes its receiving check by its existing rules.

**Reason.** The domain's `unknown` had no reason, so every consumer that owes a check only for opaque or external items
owed nothing. `let xs: list = [hostValue, 4]`, `let carrier = [xs]` and `let result: integer = carrier[0][0]` printed
`"bad"` with no diagnostic and no check (#1501). The opaque reason is true for an internal value ("known only when the
script runs"); external would invent provenance. One bit at one producer was chosen over teaching every consumer to
recognise a reasonless unknown, which would need a marker carried through merges, copies and finishing.

**Source.** The lead's decision on #1501, after Sol's design round 1, 2026-10-30.

### r4-249

**A filtered property fold stays outside the ordinary complete memo.**

**Rule.** Classify sparse-property eligibility in `prefixLevels`' existing charged entry loop before any sparse list
exists: a whole, unguarded, ingress-free closed object literal whose holder marks nothing. Typed and open values inside
keep their ordinary path, and unproved prefixes and deeper paths fall back. A filtered fold neither reads nor writes
`groupsAt`'s memo; retain the complete memo for recursive fallback, let the existing contract demand own the
filtered answer and use existing prefix, path and property identities.

**Reason.** Isolating filtered and ordinary folds preserves the complete memo for recursive fallback and avoids the
parent/deeper cache defect exposed by the first prototype.

**Source.** The lead's build decision after Sol prototype round 2 for #1456, 2026-11-01.

**Bounded by:** Merged PR #1549 (2026-11-02) applies one predicate to every prefix entry, requiring at least two whole
closed objects and excluding projections, copied keys, elements, cells, guards and ingress, with nonmarking holders and
level membership when sharing. It answers one-step properties through a per-pass property index, choosing the earliest
literal writer for F11 `missing` and the first-stored alike group when sharing; it was first built only after property
reads had spent more than the prefix's size.

**Changed by [r4-450](#r4-450)** for its property index: it answers deeper reads too, and is built once the folds its
reads would save reach its construction cost.

### r4-277

**A value's kinds keep their written spelling where one spelling covers them.**

**Rule.** An item made from a written type carries its spelling (the written kinds in written order). Only the producers
where a written type becomes items set it. Marks form a lattice, joined by `mergePair`: unmarked, then one spelling,
then mixed. One rule, `inItsOrder`, orders every list of kinds:

- the written spelling, where exactly one spelling covers every concrete kind in the list;
- the table order otherwise.

One list is outside the rule: a warning's `fits` stays in fixed table order.

The spelling survives every transport where items are compared, replayed or restored.

**Reason.** Four review rounds each found a sibling of one family: a list of kinds put in table order where a written
spelling had to be kept, or the reverse. Ordering at publication could not tell the two classes apart, because the
publication sites read both. A mark carried from the producer can.

**Source.** The lead's ruling on PR #1558's design for #1398, after Codex round 5, 2026-11-02.

**Changed by [r4-300](#r4-300)** for `null`, `unknown` and `empty`: a spelling need not cover them, and in the table
order `unknown` and `empty` stand last.

### r4-300

**Canonical kind order exempts null, unknown and empty from spelling coverage.**

**Changes [r4-277](#r4-277)** for `null`, `unknown` and `empty`: a spelling need not cover them, and in the table order
`unknown` and `empty` stand last.

**Rule.** This extends [r4.277](#r4-277): use the written spelling where exactly one spelling covers every kind except
`null`, `unknown` and `empty`; otherwise use the value-kinds table order, then `unknown`, then `empty`. Written-type
items, their copies, a type test's written type and the stores' syntax by one carry `spelling`; `joinSpelling` is
commutative and associative, with `MIXED` absorbing. Apply the idempotent `inItsOrder` when making lists in merges,
stopped answers, finishing reads and compositions, and again at publication; fixed tables such as a warning's `fits` and
lists carrying no spelling keep table order. Include spelling in `itemsSignature` and in the values' narrowing mark,
read once per form; append it in `classed` only where `readClass` supplied none, so no class charges it twice.
`annotationTags` walks each written type once per form and pass; sorting at most one item per kind is bounded by the
entries already charged and has no separate charge.

**Reason.** First-discovery order made answers, suggestions, checks and decided types depend on consumer order, solver
order and sharing.

**Source.** Merged PR #1558 for #1398 and #1299, including the repair after Codex round 10, 2026-11-02.

### r4-386

**Non-own object reads need a solver-managed objects query before fold integration.**

**Rule.** Keep [r4.371](sharing.md#r4-371)'s declined fold until its integration is proved; integrate with one shared
absence scan per members, q and lacking class, retaining `absenceClass` for the own-object class. The missing writer
equals the unshared join's, provenance work is shared and no decision stop moves. The fold integration must be linear in
each of #1736's four families.

**Reason.** Folds through non-own reads need the missing and absence facts, without a change to the unshared missing
writer or the asking decision's stop.

**Source.** The lead's rulings on Sol's design for #1747, 2026-11-05.

**Changed by [r4-562](#r4-562)** for the objects query: it is gone, and the fold needs none of its own.

### r4-396

**A pushed projection read solves a finite producer graph from empty sets.**

**Rule.** Below a key entry's writing edge in a copy cycle through a projection, or a store's writing edge whose value
is such a binding's property-read chain, join the leaves reached over the contract's finite producer graph. Nodes are
binding positions, with one root per whole-copy cycle, literal-index nodes and leaves; `Sum(node, step)` is the least
solution from empty sets and cycles close only through producer edges. A pushed read is an ordinary `pr|` or `pv|`
demand forgotten at any stop, and the graph is shared work under [r4.349](solver-and-work.md#r4-349). Otherwise use the
native reader: exclude written bindings, guarded or marked copies or host reads, ingress, cursors, wrappers, alias
layers, selection, index or member steps, collection elements, host data at an element step, values stepped below a push
and stops on held places. Every settled slot and publication equals the native reader on finite controls in all four
modes.

**Reason.** The finite producer graph lets a whole-copy ring read through a projection reach consumers instead of
exhausting setup.

**Source.** Merged PR #1768 for #1655 under the lead's accepted [r4.385](sharing.md#r4-385) design, 2026-11-05.

**Bounded by:** [r4.432](sharing.md#r4-432) extends pushed reads through marking routes using compiled mark states.

### r4-403

**Read the nearest narrowing at the read node and retain ingress provenance.**

**Changes [section-3-2-guarded](#section-3-2-guarded)** for the narrowing a read takes: it is the nearest one at the
read's own node, and a definition after that narrowing's entry that reaches the read answers it instead.

**Rule.** This changes [section-3-2-guarded](#section-3-2-guarded): each read takes its nearest narrowing G at its own
node, and a definition after G's entry that reaches the read answers it. A consumer's descendant demand takes the G of
its whole path through one charged walk to the nearest narrowing, for consumers only, leaving alias-class answers
unchanged. `fromExternal` travels through value-keeping `marksOf` transfers, is dropped by `computedMarks` results and
is attached by `entered` at ingress as to an external unknown. Both C9 predicates use `isExternal || fromExternal`, and
a stopped ingress read keeps its provenance.

**Reason.** A type test proves a kind, never an ingress; a reaching assignment after the test must not be hidden by the
earlier narrowing.

**Source.** The lead's ruling (a), applied by merged PR #1770, 2026-11-05.

**Changed by [r4-462](#r4-462)** for contract and admission queries: they read the nearest narrowing's proof of a stored
value too.

### r4-444

**Route certificates prove producers conservatively and refuse unavailable arm evidence.**

**Rule.** AD-1's `#valueProduces` certifies a read by what the producer's value holds: a literal, any default, lookup,
parse, void exit or written type; a never-selected fallback certifies nothing. Null that another callable or handler may
store and a use tested against the same producer stay warning cases. Answer whole-copy descendants by value rather than
one route per field; a called function's written union proves itself at its use, with C1's copy rule applied at a store.
One decision of the route's tests alone decides the closed tested-producer set: N1 tests under and/or/not, uses in
guarded arms, later conjuncts and uses after passed statements with no intervening label. A guard held inside a loop or
switch does not propagate past it; a `while` whose false condition proves the test and that no `break` leaves can pass.
An unproved exit kind or arm shape counts as not tested, including the under-offers of a loop holding a guard and a
guard followed by a label. Promote through the certificate only where no live arm of an admitted callable is infeasible
by entry narrowing; a stopped decision, nonexternal `unknown` or empty answer is unavailable and blocks promotion, while
external `unknown` is an answer. U5's word comes from the failing event, naming a collection's invalidation `member`. A
use's own producer is a call, a `load`, an `otherwise` or a selection read at the use, unless a condition around the use
tests it; a stable read without element steps is answered by its definition's stored value; any other read (an element
step, a reference member) keeps its warning. Where the program holds an arm no run is proved to enter, a route promotes
only between a writer and a use in the session's first file's top level with nothing on their chains that a run might
not pass, and only by a certificate its own value proves: a literal, a scalar copy of one, an `otherwise` selected by
its left side's own witness, or a `load` whose literal default a run selects.

**Reason.** Per-arm and per-callable guards failed under whole copies, nesting and transitively reached callables; the
program default prevents those false required-check errors. An unavailable stopped input cannot justify promotion to an
error.

**Source.** Merged PR #1937, including the lead's F2 rulings and the final three-outcome `#infeasible`
repair, 2026-11-07; the program default's fence from merged PR #2270 (#1938 cut A).

**Changed by [r4-451](#r4-451)** for a `null` that reaches a use through an entry (a loop's head, a label, a file's
start, a block body's start): the use gets the required check there too.

**Changed by [r4-460](#r4-460)** for a `null` that a written type lets in: where no route is found, the written type
certifies it at an external store or a parameter's entry, for a use on a straight run from there.

**Changed by [r4-461](#r4-461)** for code no run reaches: a variable's own store of `null`, or of a host value its
written type certifies, routes that `null` to a use after it on a straight run.

**Changed by [r4-473](#r4-473)** for a `while` that a `break` leaves: it closes a direct name's routes where every live
way out proves the name not `null`.

**Changed by [r4-496](#r4-496)** for the certificate by "any default, lookup, parse": a literal `default: null` beside
no known kind certifies nothing.

**Changed by [r4-558](#r4-558)** for an operand at a position the route plans past with `TSV078`: it gets the same
decision where a possible `null` alone keeps it out.

### r4-450

**Read closed-object property descendants from holders and pay for indexing by saved folds.**

**Changes [r4-249](#r4-249)** for its property index: it answers deeper reads too, and is built once the folds its reads
would save reach its construction cost.

**Rule.** `propertyItems` accepts a rest starting with a property unless any step is `SELECTED_VALUE` or
`SELECTED_TEXT`; selection paths read every entry separately. Otherwise fold only that property's holders at any depth;
keep the fold once per path below a deeper read inside the property index, never in `groupsAt`'s memo. Below a
property every source holds, and wherever holders cover every source the levels path answers; the equivalence lasts for
the pass's property index. For `landed`, index each copy path's copies by the first step past their strips taken by
their sources' seeds; prove a source only when `landedOwn` answers from its seeds alone, and take every other copy for
every step. Change #1456's pay rule as applied in [r4.249](#r4-249): build the index once the folds its reads would save
reach its construction cost, counting names once and holders once per name with integers. Per counter, permit only the
declared terms: once-per-prefix, source-linear pay bookkeeping, exactly the sources' name count added to unshared
`structureSteps` and under 1.5 times the baseline on that counter for `shared-past`'s quadratic case; plus pre-pay folds
on `none-below` and `none-at`.

**Reason.** A nonholder's read below is F11 `missing`, and fold keys hold the root's property names; seed-only proof
makes excluding a landed copy fail closed.

**Source.** The lead's design rulings 1–6, applied by merged PR #2064 for #1948 and #1585, 2026-11-08.

### r4-451

**A `null` that reaches a use through an entry is the use's required check.**

**Changes [r4-444](#r4-444)** for a `null` that reaches a use through an entry (a loop's head, a label, a file's start,
a block body's start): the use gets the required check there too.

**Rule.** This bounds [r4-444](#r4-444): beside its forward route, AD-1 promotes a `null` item reaching a use through an
entry. An entry reads a route as the forward rule does, a route of the program's
flow (ADR 0021 rules 5.5 and 5.6): a value the compiler knows, such as a loop's count or list held in a variable,
removes no route. Entries: a loop's head (from its live predecessors in its body, none for a `for` over a one-element
literal), a label (its live `goto`s and its fall-through), a file's start (from a literal
`goto "f"` or `goto script("f")`; a glob, a computed target or a jump from block code is none), and a block body's
start, which carries a `null` item with no writer and names the registering statement. A segment is unchecked only when no
statement on it holds the key's root name in a test position (`==`, `!=`, `is`, `is not`, `and`, `or`, `not` operands;
an `if` or `while` condition; a `switch` subject or case value), stores or binds it, or hands it to a call (its
arguments or receiver; for a key owned outside the segment's activation, any call of an author function or a file's
`call`). Passed compound statements count in every part, entered ones by their header. Per key, the jumps in its
certified `null` stores' stretches (to the first later statement holding the name in that block or one around it; no
other jump can be seeded) are tried as seeds in source order and propagated once per entry; the use takes its innermost
nearest carrying entry, then its body's start. Many keys over many jumps cost their product (the gated known product
in `docs/RESOURCE-LIMITS.md`); loops nested k deep cost jumps × depth, which the nesting limit bounds.
Inside a block body the forward route admits the body's own definitions. In a program the route rule's default holds
(R2.2), only a loop's or a label's entry T is taken, and only where a run is proved to reach T and then the store, the
jump and the use: a label in the top level of the file the session starts in, or a loop that stands where a route may
promote, with nothing before it that a route may not pass; each of the three standing after T (its boundary none or
T's label, no arm on its chain that no run is proved to enter, no loop's body but T's own), with no such statement
before it in its blocks, counted after T in T's block. A statement inside an arm proved never entered marks no
statement above that arm there. A seed alone carries; nothing is carried on through a further jump. Kept as warnings:
written-union members, X7, block-reachable foreground uses, under the program default every other entry route, and
copies whose source's `null` arrives through an entry.

**Reason.** The text's error (V30 §13) for a value an earlier round, a label, a file transfer or a block body brings;
closing a segment on any held name keeps every give-up a warning, never a false error.

**Source.** The lead's HEAD 0 rulings R27 to R35 for #2497 pull request 1, 2026-11-12; R52 to R56 for pull request 2
(R2.2), 2026-11-12.

**Bounded by:** V30 §13 keeps the compile error for a use that has no check on some route, also where the name stands
in an unrelated test on the segment or the value arrives through a copy: the warning there is a known deviation
(#3854). The language text holds.

**Changed by [r4-460](#r4-460)** for a `null` that a written type lets in: the store that certifies it is a forward
route's candidate, never a seed of an entry.

### r4-452

**Read a call of an identity function as its argument in parentheses.**

**Rule.** An identity function has exactly one parameter, with no type and no default, no result type, and a body that
is exactly `return` of that parameter. The analysis reads a call as `(argument)`, keeping the call's span, where its
callee is a plain name that the project declares as exactly one function, that function is an identity function visible
from the call's file (global, or the file's own), no parameter or variable of the enclosing function has the name, and
the call has one positional argument. A call that stands in a place slot (a store's receiver chain, the receiver of a
method that changes it, read through any parentheses on the way) stays a call: its result is a copy. The analysis reads
a view of the syntax built before the collector; the front
end and the plan read the source, and each syntax node that crosses between them is translated. A call read as its
argument is no function result: a guarded argument's mark ([section-3-2-guarded](#section-3-2-guarded)) travels as
through parentheses. A narrowing holds across such a call as across `(argument)`. Rule 1.2's widening of the parameter
by the function's other calls is not modelled: the call gives what `(argument)` gives, the class #1173 holds for copies.

**Reason.** One result shared by every call merged unrelated arguments: on the converted packages it gave false
warnings and errors and ran past the work allowance. ADR 0021 rule 5.5 drops a check across a call because a call may
run code that changes the path; an identity call runs its argument and nothing else.

**Source.** The lead's rulings R22 to R26 on #2493's plan (AST view; the predicate; the widening a named gap; narrowing
kept), R34 (a guarded argument's mark through such a call), R41, R42, R45 and R49 (a call in a place slot stays a call,
parentheses read through; a test is no place slot), applied by #2493's pull request, 2026-11-12; the refusal of a test
of the call's result, the coordinator's ruling that #4001 built, 2026-11-23.

**Bounded by:** V30 §11 widens a parameter by every call of its function, which the view does not model: a known
deviation (#3856). The language text holds.

**Changed by [r4-519](#r4-519)** for a method call whose callee stands in parentheses: the view reads it as the direct
method call.

**Changed by [r4-520](#r4-520)** for a test of an identity call's result: the route takes it, and reads the test from
the source, where a call proves nothing.

### r4-455

**Cut a cycle that nests a list, set or dict deeper on each turn one level below what enters it.**

**Rule.** ADR 0021 rule 1.1's nesting cycle. An element level is a list's or a set's element or a dict's value. The
routes of a pass's places, each weighted by the element levels a value gains along it: a list literal's element and an
`add` +1; a copy, an argument, a return, a read and a call's result 0; a store through a path its element steps; a
projection or an operation the element steps it stands below in its operand (the carrier kinds, each given a route or
none in one table; a choice's answer none). The routes are the stores the contract reads: a store in code no run reaches
is one, and a place with a written type takes its routes, its written levels its own depth, so no cut lands inside them.
A strongly connected component holding a cycle of positive weight is cut at `M + 1`, `M` the deepest element level
entering it from outside: the level a value brings by itself (a written or literal type's, a kind's declared elements',
a dict's `keys`', at least 0 for an expression's value), an earlier component's known level, a growing one's at its cut.
Property routes are followed by name: a component that grows with names ignored is solved again by property name. Places
that plain copies of weight zero join in both directions count as one place there, so a property stored into one of them
is held by all. Only a cycle that grows by name is cut; a route through two property steps or more has no position and
is never cut. A key below its place's cut depth answers an opaque unknown (rule 1.7) before any demand is made. The
index is built on the first key with two element steps, once per pass, as a shared build.

**Reason.** Under F20 and F21 a function that wraps its argument in a list and is called on its own result has types
without end: the candidate route asked ever deeper paths (1.35 million units at two calls) and ended with TSV076 or a
slice refusal. A recursive function that fills a written `dict` with its own result nests the same way below the
`dict`'s written level, where the contract reads the stores: below an open element, and below a closed one where the
store has a runtime check (#2771, #2814). The cut depends on the graph alone, never on the order anything is asked in.

**Source.** The owner's decisions of 2026-11-14 on rule 1.1, among them its clause for a written type that leaves a
level open, and the lead's rulings on #2764's plan (rule B, the cut at `M + 1`, property routes by name, the carrier
table's routes) and of 2026-11-14 (the index routes the stores the contract reads), applied by #2764's pull request.

### r4-457

**An item's word that its reasons can give is its reasons' word, on every kind.**

**Rule.** Where an item of any kind carries one of the four words reasons give (`unmodelled`, `missing`,
`deferred-parameter`, `unknown`) and its reasons hold one of their bits (external, opaque, deferred, missing), its word
is its reasons' (`reasonContext`: external first, then opaque, deferred, missing). One helper states it
(`reasonsWord`), and every merge (`mergeItems`) and both reads that put a word on their items (`contractRead`, the
narrowed read) apply it; an item made fresh takes its word from its reasons, and a copy keeps reasons and word
together. A condition's word (X1 to X7), A7's `later`, B1's and D4's `budget` and no word stay as `CONTEXT_WORDS`'
order gives them.

**Reason.** A merge keeps the first word in `CONTEXT_WORDS`' order, which ranks these four otherwise than the reasons
do, so a word a merge kept could outlive the reasons that gave it. Round a solver component that replaces each member's
answer, the old word and the one the grown reasons give then alternate and the component never settles: #2486's ring on
an unknown (a pass-through helper updated from itself), and #2765's on a list an operator made from an unknown whose
reasons grew late (SubChallenges stopped at 30 M units with 538,240 such flips). Decided by the reasons alone, the word
changes only as they grow, at most once per reason. The monotone oracle asserts the rule over every item of every
finished answer and member run it hears, and of both reads.

**Source.** #2486's word rule (PR #2496, the lead's ruling R16(a), which stated it for the unknown), and merged
PR #2845 for #2765, 2026-11-15, which extends it to every kind.

### r4-458

**Read a written parameter in its body by its written type, as far as it spells.**

**Rule.** This bounds `F22`. Inside a function's body, a read of a parameter whose written type is spelled at every part
(a scalar, a nullable, a list's elements, an object's written properties) is answered by that type, narrowed only by the
body's own flow, never by the function's calls or its default. Where the written type leaves a part open (an `object`'s
members, the elements of a `list` without an element type, `unknown`, a named type), the parameter's reads are answered
by its transfers, as a whole. The calls and the default stay the parameter's definitions: they are checked against the
written type as transfers, and a default's `null` still proves a use's required check ([r4-444](#r4-444)); only a body
read's nearest-definition search skips them. `F22`'s evaluation snapshot thus answers a body read only for a parameter
whose written type has an open part; #2887 measures answering that remainder as known only when the script runs.
Meanwhile such a parameter's reads carry the transfer mark at every path, as a parameter without a written type does,
and on the candidate route a diagnostic that depends on a marked answer is answered per call, else over all calls
where its rule admits that answer, else declines the program (#2768). An implementation limit, not a language rule: a
written type more than eight steps deep counts as not spelling every part, so a parameter of a completely written but
deeper nested-list type is answered by its transfers as a whole too; main's route bounds a written `let` the same way.

**Reason.** ADR 0021 rule 1.1 keeps a function parameter's written type, and rule 1.8 names a use of a parameter
against its written type. The snapshot answer read a written `integer?` as its calls' non-null value, which dropped the
legacy checker's error at a use as non-null and its fix, and gave an unused-fallback warning there.

**Source.** The coordinator's rulings of 2026-11-15 on #2806: after round 9's classification (probe jobs 1115120115b2cb,
111512044676f4, 11151204471148; the built form's jobs 11151225023c1b and 11151241561471), and on the 91 programs the route
rejected where today's checker plans (job 1115130634b3b8: rule 1.8 asks a run-time check below a written `object`, so
the route's error there is declined).

### r4-460

**A written type that holds `null` certifies its `null` at an external store and at a parameter's entry.**

**Changes [r4-444](#r4-444)** for a `null` that a written type lets in: where no route is found, the written type
certifies it at an external store or a parameter's entry, for a use on a straight run from there.

**Changes [r4-451](#r4-451)** for a `null` that a written type lets in: the store that certifies it is a forward route's
candidate, never a seed of an entry.

**Rule.** This bounds [r4-444](#r4-444) and [r4-451](#r4-451). Where the route query finds no route to a use of a stable
path's `null`, it asks again with a written type's certificate of `null` at a whole store of a variable or a parameter
whose written type holds `null`, in one of two modes. The host mode: the stored value is a host global's read, or a read
of its properties, and the use stands on the program's straight run from its start. The parameter mode, outside a
program the route rule's default holds: the store is a parameter's argument or default, whose forward route reaches only
its own function's uses, since the body reads the parameter by its written type ([r4-458](#r4-458)), and the use stands
on the straight run from that parameter's own binding, where its value first exists, so each later parameter's default
the calls take lies on the run. Neither mode holds where a block may be registered before the use, since its code may
run at a `wait` or an interaction on the run. A straight run is the chain of nodes from its start where each next node
is the only live successor of the one before: no branch, loop, `otherwise`,
`and`/`or`, block's registration or call of a function or file lies on it. Such a store is a forward route's candidate,
as a stored `null` literal is, and never a seed of a way in, so a store that reaches a use on a straight run stands
before the use there. A use whose read is external data asks the route for that `null` where the read's own variable is
written with `null` and the use is a store, an argument or a return into a place of a written type that holds no `null`
where the value lands, checked there and not below it at its elements or properties (not one a store decided), or a
count, operator, condition, key, argument, iterable, member or selection, and what it takes holds no `null`. Every other
external value or copy stored certifies nothing this way.

**Reason.** The store checks the external value against the written type, which lets `null` through (ADR 0021 rule 1.7),
so the place may hold `null` after it. A use needs a check of that value on every route to it (rules 1.9 and 5.6, and
rule 1.10's closing sentence that the required-check rules stay): a runtime type check of another place fed from the
same external value is not one. The straight run keeps the certificate to routes on which no check of the value stands
that the compiler could miss, and the warning, with its check, everywhere else (rules 1.10 and 5.6). A written parameter
used in code no run reaches has no live argument or default and keeps rule 1.8's warning.
[ADR 0021](../../decisions/0021-static-types.md) rule 1.11 says which code cannot run, and rule 1.8 makes a fault there a
warning; that this entry's code no run reaches becomes code that cannot run comes when #7492 builds what decides running
types.

**Source.** ADR 0021 rules 1.9 (`docs/decisions/0021-static-types.md`, lines 122–125), 1.10 (lines 140–141), 5.6
(lines 231–235) and 1.8 (lines 111–112); #2888, where the gap was found.

**Bounded by:** ADR 0021 rule 1.9 gives the compile error at a `T?` parameter's unchecked use anywhere in its
function's body, not only on the straight run from its binding, since the body holds no check for the compiler to
lose: the warning inside a branch or a loop is a known deviation (#3855). The language text holds.

**Changed by [r4-461](#r4-461)** for code no run reaches: the straight run starts at the variable's nearest definition
before the use.

### r4-461

**In code no run reaches, a variable's own store of `null` before its use routes that `null`.**

**Changes [r4-444](#r4-444)** for code no run reaches: a variable's own store of `null`, or of a host value its written
type certifies, routes that `null` to a use after it on a straight run.

**Changes [r4-460](#r4-460)** for code no run reaches: the straight run starts at the variable's nearest definition
before the use.

**Rule.** This bounds [r4-444](#r4-444) and [r4-460](#r4-460) in code no run reaches. A use there of a variable's `null`
has a route from the variable's nearest definition before it on a straight run in that code, where that definition is a
whole store, by a declaration or an assignment, of a `null` literal or of external data in r4-460's host mode, and no
check of the needed form stands between them. Going back from the use, each node of that run is the only predecessor of
the next, by an edge that is not dead, in its region, not live, and has the next as its only successor by such an edge;
so no label, loop, branch, call, block's registration or start of the unreached code lies between the store and the use.
There is no such route in a program that holds a block (a timer's, a media's or a permanent button's, reached or not).

**What it proves, and what it does not.** This proves the error where the unreached code's own run stores the `null`.
[ADR 0021](../../decisions/0021-static-types.md) rules 1.8 and 1.11 make this error a warning in code that cannot run.
Not yet proved (#2920), each still a warning with its check and not recorded here as accepted behaviour: a use whose
variable is stored only in code a run reaches; a use behind a branch, a loop or a label in the unreached code; and any
use in a program that holds a block, which may run at a `wait` or an interaction between the store and the use and test,
replace or bypass the value there (telling where a block may run is a step of its own). A parameter or a result with no
such store keeps rule 1.8's warning; a use a check guards owes nothing (rule 1.10).

**Reason.** Code no run reaches is still type-checked (rule 1.8), and its intrinsic errors stay errors with flow facts
dropped (AD-3). A store on the same straight run before the use reaches it on every run through that code, with no way
in between, so the reasoning of r4-460's straight run holds without a fact from code a run reaches.

**Source.** ADR 0021 rules 1.8 (`docs/decisions/0021-static-types.md`, lines 113–116), 1.9 (lines 126–129), 1.10 (lines
145–146) and 5.6 (lines 231–235); AD-3 (README's glossary); #2920.

### r4-462

**A stored value can contribute the kind a test establishes of the value at its evaluation site.**

**Changes [section-3-2-guarded](#section-3-2-guarded)** for a store of a value a type test proved: on the paths r4-462
names, the receiving place takes the proved kind.

**Changes [r4-403](#r4-403)** for contract and admission queries: they read the nearest narrowing's proof of a stored
value too.

**Rule.** This revises [section-3-2-guarded](#section-3-2-guarded) and extends [r4-403](#r4-403) to contract and
admission queries. The candidate carries the proof through the ordinary property copy, literal and loop paths described
here:

- a whole copy of the tested value, by a declaration or a later property store, into a place that is no parameter or
  result and that whole copies do not lead into a cycle of copies;
- a read of a tested property path below such a copy, or below a list or record literal that holds the tested value
  taken from a binding or a property, including through a receiving selection;
- a read of a tested path through fixed or held indexes and keys (#4006), carried back along whole copies, repeated or
  after a write to a sibling (#4031), a list's element, a dict's last entry of the key with no computed key after it
  or a record's field at a fixed selector or a held one whose stores reaching its read are one index or key literal
  on every live way (#4030), each way of a join that stores a proved value, and a later whole store (#4028), where it
  completes the receiving place's unknown; a store on an arm that exits counts as reaching the read, so the proof is
  not carried past it and the later store is not checked, at head as at base, and neither past a `repeat` after such
  an arm or one holding `exit`, `break` or `continue` (#4904);
- a `for` loop's variable over a tested list, which takes the tested element type (#3946's loop binding);
- a call's value only on the single-site, nonrecursive route, where every call that reaches it carries the proof; a
  written destination keeps its own contract.

A test of a call's result proves no kind (V30 §13: a call is no path). A null test or a negative test proves no kind
either. Each leaves the kinds the type test of the path around it proved, filtering them: after
`s is number?`, `s != null` removes `null`; on the paths above, so does each such test still holding at a read the
proof passes on the chain the query walks. On the #4006 transport path a proof decides only where what it carries at
the read is one family (ADR 0021 rule 2.1) and holds no `null`, and so does a selection's own proof (`a[0]`, `a["k"]`
under its own test); any other proves nothing. A binding's own read keeps its proof, an optional one included. Two
families settle no one kind (V30 §12), and a null test the chain misses (an `and`'s earlier operand, a test naming a
held selector later reassigned its value, #4903; a compound fact, #3977) may leave the value only `null`, which
settles none.
A copied written domain keeps ADR 0021 rule 1.3; a copy of an unwritten place that inherits one takes the one scalar
kind its own read's test gives where the domain admits it, before a union's member, at the read itself, a record
literal's named cell and an element through its path; a proof carried to that read along copies decides nothing
there, and an inherited optional with a later outside store keeps #4712's answer (#4136). At a read of a written
place, a proved kind the written type lacks proves nothing: no run passes the ingress check with it.

V30 §12's source order governs: the declaration's start, or the first settling store, decides an unwritten path. A still
unknown value or an empty element supplies no deciding kind, and r4-377's external values decide nothing while their
type remains unknown. A proved store into a place without a written type widens its kind by ADR 0021 rule 2, as a
literal of that kind does, for the store's own check: a `number` proof into a place an `integer` decided needs no check.
That `number` proof does not yet widen the place for later reads (#4849). A read a null test leaves only `null`, alone
or with the tests around it, is known `null` (V30 §13): its store makes an unwritten place optional (ADR 0021 rule 1.2)
and, as `null`, decides no kind (#4917). After an assignment under such a chain of null tests, a read whose items name
their kinds is what it holds there (ADR 0021 rule 5.2): its store copies that member, and a later store of outside data
is checked against it (#4951). A read whose items hold an `unknown` keeps the answer it had before, so a `null` its
source admits still reaches the copy. Not yet: an untyped replacement can leave the destination optional, so a later
outside `null` still passes (#4712); a read that holds an `integer` where its place holds `number` keeps the answer it
had before (#5060); a read after a join of such assignments (#5040), a test that leaves a non-null outcome or an `or`
with another test (#5041), a fixed index or a property proved through a whole-object copy (#5042), a store with no test
(#4712), and a typed read's integer (#4397).

A guard whose proof cannot be kept, as at a written type, keeps the applicable use warning and check. Ingress, presence
and current-value certainty stay separate: a proved kind of outside data still owes its ingress boundary. A place's
answer at a path is every entry's raw store view, a proved entry's proofs answering for that entry alone, so a read
takes the type a proved copy decides for a place that also holds an untested one only through that place's checks. On
the paths above, the receiving contract checks a later store of outside data and rejects a value proved incompatible
there. The place's decision is taken in source order on the evaluated copy operand: a store of outside data takes the
kind its operand, or a record literal's named cell holding it, carries on those paths. Where an evaluated copy lands a
tested path (a whole copy, a property path's copy, a property store or a record literal's named cell, a selection
written on a record literal read through its cell, found by the literal's own key for it, and that cell's own cells,
and on through each further such copy), a later store of another proved kind is refused where it stands, and each
store of outside data, an earlier one included, is checked where it lands, read or not (#4007, #3986, #4029). Not
followed, keeping `main`'s answer: a copy out of a collection's element or an index's selection (#5037), through
`otherwise` or a `load`'s default (#5038); a property `length`, `first`, `last` or `random()`,
`element` after a selected cell, or a step's name in a selected cell's destination path (#5054); and a literal's
selection through an unwritten `let`'s sole initializer (#5058). Along one walk from a test's path,
discovery declines by name, at the closing store, where the same steps are put before the path at the same place on
two turns in a row within one strongly connected group of bindings; everything else it walks to its end and admits.
Which finite chains that declines depends on where the walks start; #5027 holds the witnesses. A read takes the checked
type a test's scalar proof decides for a root with one live initializer, its receiving check owed where the operand is
still unknown; a root with two live stores or more is read as [r4-487](#r4-487) says (#4956). Where a
store first decided the place outside those paths, a later store whose own operand carries a proof of another kind is
checked as the script runs, not refused (#4945).

**What it proves, and what it does not.** Each of the following still gives the guarded answer, sometimes with a
presence requirement or a candidate refusal, so its later store gets no runtime type check from the tested kind (one
its written type gives stays); none of it is recorded here as accepted behaviour:

- a place that whole copies lead into a cycle of copies (#4078);
- an untyped parameter's or result's own place, a default and a result summary (#2768, with #3868 and #3856
  part 1);
- a store into a fixed or held selection of a tested value's copy (#4848);
- two whole copies under nested tests of a number and a text, in either order: the later store's refusal stands at the
  earlier store (#4957);
- a tested cell after a write into another cell of its list or dict (#4886);
- a held selector reassigned its current value, set alike on both arms of a join that stores the copy on one arm,
  or stored from a copy or a constant expression, and an entry before a computed key that folds to another (#4904);
- a fact common to an `or`'s routes, an `and`'s false outcome or a compound `not` (#3977);
- an object's field named like a `length`, a dict's `values` or `keys` or a declared member, read where its receiver may
  be a value that has that member (#9652);
- a tested place that inherits a wider written type, reached through a second copy, a single list, set or dict cell, a
  loop variable or an `otherwise` (#5248);
- a copy of a written place under a test, which takes the written type (#3980).

**Reason.** V30 §§12–13 and ADR 0021 rules 1.1, 1.3 and 5.1 give a place that a tested outside value decides the tested
type, and its later outside store owes a check. Without the contribution that place stayed undecided, and the store went
unchecked.

**Source.** The design rounds (comments 33323 and 35319) and #4001's plan rounds 1 to 5b, with the coordinator's
rulings of 2026-11-23; the
receiving decision, #4006's design report 53475 with rulings 54759 and 55271 (2026-11-30); the inherited copy, #4136's
decisions 64697 and 64723 (2026-12-02).

**Changed by [r4-520](#r4-520)** for a test of an identity call's result: the route no longer declines it.

**Changed by [r4-465](solver-and-work.md#r4-465)** for a guard whose proof cannot be kept: inside a cycle it stands only
where the open solve keeps the store's proof.

### r4-463

**A call of a method whose result is fixed gives one value of its kind, whatever its receiver, a reference included.**

**Rule.** This bounds F19a (an access through a speaker or a handle is opaque and owes its own member check) for a call
of a method of the closed list `FIXED_RESULTS` of the method categories, each held to its contracts by `tablesResult`:
the call's result is one fresh value of the method's kind, with no item of its receiver, also where the receiver may be
a speaker, a handle or another reference. The receiver keeps its own obligations: its member check (a warning with the
runtime's check where it may lack the method) and its null check. Every other access through a reference stays opaque by
F19a.

**Reason.** A call that returns gives its contract's kind: a receiver without the method fails at the call (TSR016),
so no value of another kind comes from it. Leaving the result opaque warned at a use that no successful call reaches,
where the same use of a constant-kind call errs.

**Source.** #3963 (the date and time methods, design round 1's option C, coordinator 2026-11-23) and #3968 (text's
and the collections' methods; the coordinator's ruling of 2026-11-23: a new entry that names F19a, its row unedited).

**Changed by [r4-577](#r4-577)** for an access through a receiver that holds handles alone, in a script without a type
test: a member that its one kind of handle does not have, a store into a property that kind only lets a script read, and
an index are errors and no longer opaque.

### r4-466

**Judge a use of a parameter without a written type, directly or through calls, against each call's own argument.**

**Rule.** F20 and F21 describe conservative value offers for analysis; a multi-call offer alone does not establish a
requirement of a parameter without a written type, or a runtime restriction of its argument. A use of the parameter
itself is judged against each call's own argument, and against the default once, where all of these hold: the use is a
condition, a `repeat` count, an operand of a two-operand operator or comparison (not unary minus) whose other operand is
a number, text, boolean or null literal or a read of a variable or of outside data, each of whose kinds the operator
takes beside some kind, or another such parameter when neither has a default, every call binds both to definite
arguments, and the ordered product of their kinds over all calls (each kind of the left beside each kind of the right)
has only operator rows that do not decide by value, or a value stored whole into a variable or a result whose written
type is one kind, or passed whole as an argument to a parameter whose written type is one kind; the function's body
does not assign to the parameter, and its body-requirement walk reaches no store
into a parameter (a value of the parameter's reads stored into another parameter included: a parameter assigned in the
body is #2768's); and each of its arguments and its default is a
number, text, boolean or null literal or a read of a variable or of outside data, which the analysis answers as definite
or as purely outside data, a variable's read joined with the variable's written type or every kind stored into it (any
other argument leaves the parameter as F21 offers it), or a read of another such parameter outside every guard region
of a test of it (a branch the test guards, an `and`'s or `or`'s right operand: a relay, through any number of calls and
recursion), which stands for that parameter's own arguments and its default, where that parameter is so judged and its
default is known. A read in such a region leaves the parameter it reaches as F21 offers it; one a test proves by the
flow alone, as after a loop that leaves only once the test holds, relays, and the use's warning names its call too (both
#2768's). Each call's kinds are then judged against the operator's rows or the use's kinds: a call whose every kind
the use takes fits; a call the compiler cannot know keeps its check at the use, where the use's own warning stands,
which then lists those calls (a relaying call among them where the parameter it relays holds such a value). Where
every call fits or is unknown and the default fits, the use is so judged, wherever it stands in the body; a compile
error the use itself proves (a type a guard gives it there) is not given way, and the use keeps F21's offer. Any other
call (one none or only some of whose kinds the use takes, an operator row that decides by value), and a default that
does not fit or that the compiler cannot know, leaves
the use as F21 offers it; V30's compile error at such a call is derived only for a store, below (#4367). Two
parameters whose calls each bind a pair that fits, but whose product holds a pair with no such row (`f(1, 2)` beside
`f("x", "y")` under `+`), keep F21's offer too, unless the function is answered per call (below). A use so judged gives
way only for itself: a
store into
the parameter (its argument or default) loses its check only where every use of the parameter is so judged or takes any
value, or passes it whole to another such parameter whose own store loses its check so. Every other use keeps F21's
offer.

**Per call.** A function whose declaration holds the refusal of a check or diagnostic at a place without a written type
or of a diagnostic taken from its transfers is answered per call, on its own or else through what holds its one source
call, and so on up: a function, or at the top level the root statement holding the call. Such a refusal outside every
function is answered at the outermost root `let`, assignment, `if`, `say` or expression statement holding it, through a
loop's body; a statement inside one that is not so answered keeps F21's offer (#2768). The climb ends at a function
whose own vectors passed: its callers would copy its closure again with the same facts. A function that a passing
copy of a function or a root statement publishes is answered in that copy alone, its owner decided before any copy
is analysed. The function or statement
answered and each author function it calls, and theirs, are copied together: a callee whose one source call stands in a
published copy is published with it; a callee with several source calls is held by its result in each analysis where
none of its calls widens a formal, none that never runs is left unchecked (below), its demanded tuples of kinds are no
more than its calls and are told apart by one formal (that formal's kind, or its omission, differs
between every two), and its own analysis for that call's tuple of kinds, which holds no such result, gives one scalar
kind with no error or refusal; any other keeps F21's offer. Each is called once in the copies, and each copied function: is
in no cycle of calls and no block's reach; calls only copied functions; only reads, copies into a local stored once,
returns and applies operators, comparisons, logical operators, unary signs, type tests, interpolations and `say` to
scalar values of its own places, and any other operation or type but a speaker only where none of its places can depend
on the call (joined to a formal through the function's constraints); has its written formals `integer`, `number`,
`string` or `boolean` without a default, and at most one default, a literal or an earlier formal's read; has its calls
outside a default, a loop's head and a block; and every call of it the flow makes is one the source's call inventory
holds (`src/type-inference/core/region/README.md`). A statement answered passes on the same uses, that exception aside,
over its own places, the copied functions' parameters and results, and the root `let`s of a written scalar type it reads
or stores, each declared again with its written type, none in a block and its calls outside a loop's head. Of the
function answered, each actual of an unwritten formal it reads is a number, text, boolean or null literal, or proves its
source type at its own occurrence where its answer there agrees (rulings 50673 and 52099; a bare read's integer answer
within a number type too) and each read inside it answers its own source type, each answer one scalar kind, definite,
with no reason, outside data or failed test, an identity call read as its argument; an actual that does neither may
keep F21's offer. A source type takes no kind from a type test (#7214): a literal's; an interpolation's, where each
interpolated expression proves one; a group's, that of what it holds; a unary `-`'s, arithmetic's or an ordered
comparison's by the operator rows over proved operands; a written scalar's; or an unwritten binding's or formal's whose
initializer, stores, arguments and default are each proved and agree (an integer beside a number agreeing as a
number), its contract's one kind where it has one, which may refuse it and never supplies one; a loop variable, a call,
an index, a property and a cycle prove none (ruling 50673's producer rows). The answers are the program's at the root;
inside a function, for a callee of
several source calls, those of each analysis of the copies that hold the call, its shared callees' results unknown,
where an analysis in which the actual's own answer has no value adds none, though one whose arm a test of another
variable rules out still adds its own, and one in which only a read inside the actual has none proves nothing; either
may refuse the function (#4777) (a callee's one call is answered in its caller's copy); a
call that never runs proves only its literals (#7492), and where a call that runs has an actual of an unwritten formal
it reads that is no literal, one whose tuple no analysis of the function holds keeps F21's offer: none checks it (#7492,
ruling 52417). Its distinct
tuples of kinds, omissions included, one in each
of its caller's analyses, and the obligations its default adds stay within its calls and default, none omitting a
formal whose
facts are made numbers. The copies are analysed together once per distinct tuple of the facts' kinds, a formal's
`integer` facts made numbers where any of its contributors is a number (V30 §12); a statement's once. Where every
analysis gives the same checks, each the base's or another answer's where that one has one at that node, and no
diagnostic or refusal inside a published copy, nor an error or refusal past them, the checks are published beside the
others, each at its own declaration or statement, and the refusals lifted; where they differ, or one parts from the
base's, or no request answers it, the program takes the answer over all calls (#2768, V30 "Valid code") where each
refusal's rule admits it: a diagnostic whose check is the runtime's at its use, or a store's against a written type or
one no marked value decided, or an error, which offends in every call's kinds, but at a returned value itself, which a
test of a parameter may choose per call; no check at an argument, a default or a returned value of outside data that
the place itself owes (ADR 0021 rule 1.5, #2512), with the run-checked warning there unless a use's published warning
names that call, which then carries the record. A `load`'s default reached through a parameter without a written type
stays refused (#5863), as does any other refusal. A default no call takes is not checked against its
function (#4556); a function copied into its owner's request takes the owner's call alone, and checks its default only
where that call omits the argument.

**A store per call.** A store `place = value` stands in a function's own code where it runs whenever the function is
entered, or unless the function is left before it (the path proof of [r4-541](#r4-541), #7944; below, "surely runs" is
either of the two), or in the branch of such an `if` whose whole
condition is `name is T`, `T` one of `integer`, `number`, `string` and `boolean`, not negated, after only `let`s,
assignments, `say`s, `wait`s, `save`s and `hideImage`s in that branch whose expressions are all of the kinds in the
source's `PLAIN` (#7414, #7978). A store that cannot run (ADR 0021 rule 1.11) counts as none here. The tested name is
the function's parameter
without a written type no store goes into, an untyped `let name = p` that surely runs and no store goes into, or the
parameter stored into once, by a whole `name = p` that surely runs before the `if`; `p`, grouped or not, a parameter
without a written type no store goes into. The place is an untyped `let` in scope that surely runs, from a read of
the function's parameter without a written type, no store going into that parameter; or that parameter
itself, or a part `p[i]` of its list, its call deciding its type whatever else it stores. A `let` that starts as the
literal `null`, and a place whose start is `null` in a call, take the type of the first store into them, where a
parameter no store goes into gives its value and every store into the place that may run is one that surely runs
(V30 §12, #7978). The value is a read of such a
parameter no store goes into; a number, text, boolean or `null` literal, or a list literal of such; or, in the branch,
a read of the tested name, `p`'s value there. A store in the branch is judged only in a call whose own facts, `p`'s
among them in one request, prove the branch runs: `p`'s kind passes `is T`, the kind each call binds below (an
argument's source type, whatever literal, read, operator, comparison or relay gave it; a left-out one's default's,
computed or not), a number literal by its value (`2.0` is whole, `0.5` not; a computed number has no such value, so it
passes `is number` alone); a call whose fact for `p` is not known, or does not pass, gets no error (one from outside
data may get the check below). A store in any other arm, or under any other test, keeps the base's answer.
Then each call that may run, outside a block, directly or
through calls that each surely run in their function and pass the parameters on unchanged, binds each parameter's
kind: an argument's source type (above), a list literal's from its elements' kinds where they agree (an integer beside
a number a number, a list's level by level; an empty list none, #7015), a left-out one's default's.
Where those kinds give the place one type (a part: its list's element type) and the value one V30 §12 does not admit
beside it (a `null` start, a stored `null` and an integer beside a number are admitted, in a list's elements too), the
outermost call of the chain that binds one of them from its own argument gets the store's compile error (`TSV041`),
naming the parameters, the store's line and a list by its elements, unless the store's value has an error already.
Where the function may be left before the store or before a call of the chain, the store gets the warning and the check
below instead, in a tested branch too; a store that check does not take (a part or a list) keeps the error where only
`let`s, assignments, `say`s and `wait`s of variables, literals and operators stand before it and before each such call
at the top of their functions, and gets none elsewhere (ruling 158644 on #8042), nor in a script that r4-540's chosen
check answers (ruling 159390).
Where a chain is not followed (a call in a block, one that calls itself or that the path proof does not answer, a
parameter passed on that a store goes into, a fact not proved, an argument that binds no parameter or one
twice), a store of a name into a name as written outside a tested branch, whose place's contract holds definite scalar
families alone (beside the unknown a parameter of several calls defers) and whose value may hold a kind one of them
does not take (not the parameter that decides the place, which fits it in every call), and which has no check or error
at its value, gets one warning (`TSV041`, naming the calls' lines) and, before it runs, the check its old value chooses
(r4-540's lowering, #7352): a matched pair reached so gets the warning too, the compiler not telling it apart. A value
of outside data may be of any kind; its place's families are then those every call's deciding value proves as a fact of
r4-541's rows, and where one proves none the answer stays as it was (#7944). In a
tested branch, a store of `p`'s value into such a place gets the same warning and check where a call the relation
follows brings `p` a value the checker answers as outside data alone (some kind unknown for that reason alone, every
other `null`; a copy of a host global so too) and `is T` lets through a type one of the place's families does not take;
a value the checker knows, or has not worked out, or that a test narrows, and a chain not followed, keep its answer
(#7414). Any other call, chain or form, the list part of #7352 among them (the lowering's chosen check takes a name
stored into a name), gives no error and leaves the answer as it was (#7245). This judgement spends the analysis's work
limit as every step does: past it the script is refused ([r4-459](stops-and-finishing.md#r4-459), #7643).

**Reason.** V30 §11 and ADR 0021 rule 1.5: the requirement comes from the body, and each call types the parameter from
its own argument; a parameter the body never stores into holds one of its calls' arguments or its default at every use,
and a read of it passed on holds one of those too.

**Source.** The owner's decisions of 2026-11-15 and 2026-11-25; the coordinator's rulings on #2686's first pull request
(comments 41968 and 42077, of plan rounds 7 and 8, and comments 42387 and 42531 on #4389), and on its second (comment
43056 on #2686, of plan round 1, and comment 43276 on #4435, of its final review); for a store per call, the decision
128515 on #7245, and its next rows (#7454; the brief of 19 December, rulings 133128 and, for #7414's store under
a type test, 133357 on #7454); for a store in a tested branch, the design report 133964 and decision 133971 on #7414,
and ruling 134372 on #7494 (its facts, the allowance); for its check, decision 134518 and ruling 134666 on #7414.

**Bounded by:** [r4-452](#r4-452): an identity call is read as its argument.

### r4-467

**A message's `text`, read off a receiver whose decided kinds hold a message handle, is text.**

**Rule.** This bounds F19a for one member: a read of `text` gives `string` where the receiver decision of
[r4-44](solver-and-work.md#r4-44), on the receiver's completed kinds, finds message handles and no other reference kind,
and a say value's own `text` (`say("A").text`) gives `string`; a read or a `=` or `+=` store of a message's `text` owes
no member check for that kind. A `text` read straight off outside data a type test narrows to a message handle keeps
its outside-data answer, since no decision is held at a host key; a copy of it into a variable is the typed read. Every
other member of a message handle and every access through another reference stay opaque by F19a, but for the
properties [r4-529](#r4-529) types; a call on one is
[r4-489](#r4-489)'s.

**Reason.** V30 §37: a message handle's "one property, `text`, reads the message's current text and changes it in
place", and "Reading it gives the text as written, with its markup and after `${...}`".

**Source.** #3104 (plan rounds 1 and 2; the coordinator's acceptance of 2026-11-27).

**Changed by [r4-524](admission.md#r4-524)** for stores: a value not shown to be text is judged as a store into a
written `string` place.

**Changed by [r4-577](#r4-577)** for an access through a receiver that holds handles alone, in a script without a type
test: a member that its one kind of handle does not have, a store into a property that kind only lets a script read, and
an index are errors and no longer opaque.

### r4-468

**A removal's holder takes its receiver's written element type.**

**Rule.** A holder of the element removed by a list's `removeAt`, `removeFirst` or `removeLast`, or by a dict's
`remove(key)`, takes the receiver's written element type, as a selection's holder does, since the removal surely gives
that element or fails (`chooses`). A list's or a set's `remove(value)` gives `null`. The removed value itself stays
possible, as before; making it as certain as the element waits under #4615. Where the receiver's written type leaves
the element open, the holder is typed as its value, by its selection twin's own rule ([r4-472](admission.md#r4-472)).
For `remove(key)` the proof needs a receiver answer that is not empty and holds only dicts; a written receiver filled
from outside data, every read of whose element is possible, is #4472's.

**Reason.** V30 §12: "It also holds for a value taken out of a collection with a written type". A removal is a third
way out of a collection beside a selection and a loop, and gives what it removes or stops the script.

**Source.** #4615 (plan rounds 1 and 2; the coordinator's rulings 47098, 47381, 47734 and 48705, and its acceptance of
2026-11-28).

### r4-469

**A closed producer's written type is its fallback's requirement.**

**Changes [r4-106](stops-and-finishing.md#r4-106)** for the requirement of a fallback after a producer whose whole
contract is fixed: it is the written type, compared by type, and not the members' family.

**Rule.** This bounds C10 and the lead's refinement of it (ruling 8168, the bound of
[r4-106](stops-and-finishing.md#r4-106)).
In a program with no condition, switch or short-circuit logical use, and no call of an identity function read as its
argument ([r4-452](#r4-452)), an `otherwise` fallback and a `get` default whose producer fixes its whole
contract are judged against that contract's written type, its top-level `null` removed, compared by type (a fraction
is no `integer`), whatever the left holds now. The landing in a receiving union is unchanged. The producers are:

1. a direct read of a written local of one scalar kind, optionally `?`, that a scalar literal initializes and nothing
   else defines;
2. a `get` directly on a written list or dict of a flat union of scalar kinds that a literal of its kind initializes and
   nothing else defines at its root;
3. a fresh literal-key `load` whose own or key's declared type is one scalar kind, with a literal default or none.

The fallback is a scalar literal, or a host read whose result initializes an inferred local that nothing else defines.
Every other fallback and default keeps the requirement it had before this rule.

**Reason.** V30 §§12, 16 and 18: a value's written type is what a fallback and a default must have. Where a test
narrows a value, its effective contract also needs every way into the read and the type a copy carries from its
capture, which no owner certifies yet (#4646's design round 2).

**Source.** #4646 (rulings 47583, 47688, 47737; the cuts of rulings 48510 and 48542 and the claim of ruling 48602; the
coordinator's acceptance of plan 5, 2026-11-28). A proof-dependent fallback (a proof, a partial proof, an exit, a join,
a type carried from a capture) is #4667's; a test of a receiver's element type below the receiver is #4660's; testless
written copies, deeper declarations and a closed producer beside an unrelated condition stay on #4646.

**Changed by [r4-484](#r4-484)** for an `otherwise`'s left and a list or dict `get`'s receiver element: the written type
decides, whatever their producer and the program around them.

### r4-471

**A dict `remove`'s argument is a key site; a set's `add` takes a list's receiver rule; an add on a value no name holds
is answered by its own compile error.**

**Rule.**

1. A `remove` call's one positional argument is a key site, as a dict literal's key is. The key rule's answer there is
   published: an error, or a warning whose run checks the key, TSR061 for a missing key and TSR062 for a key that is not
   text. A list's or a set's `remove(value)` gets no key answer.
2. The add receiver rule (`receiverOwn`) takes a set that `set[]` starts and that only its own adds change, as it
   takes a list that `[]` starts. A set has no `addAll`.
3. An `add` or `addAll` whose receiver root, through parentheses, element reads and property reads, is a list, set,
   dict, object, text, number or boolean literal or a call's result (`temporaryAdd`) is answered only with its own
   compile error: TSV067 at its receiver, or the method's TSV043 at the call, as a named method's is. Every other such
   add stays refused, an error inside its argument included.

**Reason.**

- V30 §40: a key that is not text is a compile error where the compiler can see it, and TSR062 otherwise. A missing key
  is TSR061.
- V30 §§12 and 16: a set's `add` widens and decides its element type as a list's does, and a set keeps the first of
  equal members.
- V30 §16: a change to a value no name holds is lost with the copy.

A value of a known wrong kind that reaches a key site through a method's result stops when the run reaches that place.
That result's compile error waits under #4615 (#4321 ruling 49609).

**Source.** #4321 and #4142 (the coordinator's rulings 49581 and 49609, and its plan decision 49707 of 2026-11-29). A
set that a non-empty literal starts is #3706's. A receiver of no known kind, and the forms held by other sentences, are
#4142's (its comment 49737).

**Changed by [r4-474](#r4-474)** for rule 3's receiver roots: every root but a name is answered only with its own
compile error, not the literals and calls alone.

**Changed by [r4-493](#r4-493)** for the add gates: their refusal becomes a plan where the add can carry its receiver's
complete element check.

### r4-473

**A `while` whose body's entry narrows a direct name, and which a `break` leaves, closes the name's routes where every
live way out proves it not `null`.**

**Changes [r4-444](#r4-444)** for a `while` that a `break` leaves: it closes a direct name's routes where every live way
out proves the name not `null`.

**Rule.** Beside [r4-444](#r4-444)'s passed `while`, the route rule's test layer for `null` at a direct name considers
each `while` whose body's entry has an indexed narrowing of that name, in a function, file or block where the name has a
live definition (`LoopExits`). It closes the loop's routes when a live `break` leaves it and every live way into its
exit holds the name not `null`: the false edge by the condition's falsity, each `break` by a fitting store or by a test
of the needed form in a pure condition, on its own way. An inner `while` is one step, its effect on each proof bit taken
with its own condition's falsity on its false edge. A jump that leaves (`break`, `continue`, `return`, `exit`, `end`)
keeps the proof; a call and any other statement drop it until a fitting store or such a test, and a store sets it only
where every live strong whole store of the name there fits. A live label's or file's jump whose origin or target is in
the loop's region, and a live way into the exit the walk did not take, reject it. Every unproved form, a loop found
otherwise included, keeps the answer it had (#4236), and every runtime check the plan emits stays. Three closed clauses,
read through parentheses, class the forms the candidate slice admits (a form it refuses never reaches them); every other
form is refused:

- **A literal form** is a number, an exact or calendar duration, an angle or a unit after a number (in parentheses or
  not), with at most one `+` or `-` on the quantity or on its amount; a boolean, a regex, `null`, a text, or a list,
  set, dict or object literal.
- **A fitting store** stores a literal form but `null`.
- **A pure condition** is a boolean literal, `not`, `and` and `or` of pure conditions (both sides read), a null or type
  test of a name or of an inert literal (a literal form that is a number, quantity, boolean, regex, `null`, or a text
  without an interpolation), and `==` or `!=` of two inert literals.

**Reason.** V30 §13: a check holds where every route into the place establishes it, and a store of a value that is not
`null` counts as one. "No route found at a `break`" is no proof: a call closes that corridor without a check (#4236's
design round 1, candidate (a), and #4125's look).

**Source.** #4125 (the coordinator's plan decision 51197 and ruling 51234, 2026-11-29), on #4236's design round 1
(options (c) on domain (d)); the three clauses by #4125's design round 2 (comment 51822, ruling 51828 on #4770). The
other forms stay #4236's.

### r4-474

**An add on a value no name holds is screened at every root but a name and published only with its own compile error,
and a receiver of no known kind loses its change.**

**Changes [r4-471](#r4-471)** for rule 3's receiver roots: every root but a name is answered only with its own compile
error, not the literals and calls alone.

**Rule.**

1. An `add` or `addAll` with one positional argument whose receiver root, through parentheses, element reads and
   property reads, is any expression but a name (`temporaryAdd`, a table over every expression kind) is answered only
   with its own compile error, TSV067 at its receiver or the method's member error at the call, as
   [r4-471](#r4-471) answers the literal roots. A root the screen refuses by its own row stays refused there.
2. The receiver itself takes no change where its kinds hold an unknown, outside data included (`changedCopies`): only
   a list's or a set's contract has an add's method, so TSV067. A link above the receiver keeps the rule that outside
   data or the program's own unknown may take the change.
3. An error inside the argument is the argument's own and is published beside the receiver's.
4. A change of a value that can only be null is answered where the analysis gives a compile error inside the changed
   value or at the method's call; else it stays refused.

**Reason.** V30 §16: a change of a value no variable holds is a compile error. Wherever such an add runs, its
receiver is a list or a set whose change is lost; where it cannot run, the value has no such method. Where today's
checker publishes a plan, an add to a host list or an add to a host set loses its change; a receiver without the
method stops with TSR016.

**Source.** #4142 (the coordinator's task ruling 55589 and plan decision 57549, 2026-12-01). A division of outside data,
nested copies, outside data below outside data, and the forms ruling 55589 left out stay refused under #5048. An
argument's own error that today's checker gives beside TSV067 and the route does not (`[1].addAll(5)`) is a note there
too (#5055 ruling 57715).

**Changed by [r4-492](#r4-492)** for rule 1: a copying method's call is no longer refused at the screen, as a root of an
add or anywhere.

### r4-475

**An `otherwise` whose left is never `null` gives the left alone.**

**Rule.** This narrows F17a for an expression's own value. An `otherwise` joins its fallback's items only where its
left's items hold `null` or an unknown kind; a left whose items hold a kind and neither gives the left's kinds alone,
and a left with no kind gives neither operand (`fallbackSelection`, the proof admission's `chooses` reads). The fallback
consumer's rule, which judges the fallback against the left's type (V30 §18), is unchanged. The key contract's join
(`contractOfOp`) keeps F17a's rule: a function's result still keeps a dead fallback's kinds, the open gap #5095.

**Reason.** V30 §18 and ADR 0021 rule 7.1: the fallback runs only where the left is `null`, so a left that is never
`null` gives the value, and a dead outside arm settles nothing (#3976's form 6, `c otherwise ("a" otherwise hostValue)`,
gets today's `TSV041` at a later store). Joining only on a `null` or unknown item keeps the value monotone in the left's
items: joining also on a left with no kind made a loop that copies the fallback's own result pass the work limit.

**Source.** #3976 mechanism C (page 58648, the look 58707, the coordinator's decision 58723, 2026-12-01).

### r4-479

**A join's elements (a list's `+`, a collection's `union`) are definite where every kind its operands may hold there
is of one family.**

**Rule.** A list's `+` and a collection's `union` merge their contributing operands' items at a path below the join
(`joinedItems`, in `plusElements` and the indexed run of `+`, `indexedPlus`): where every kind those items may hold is
of one family, a whole number and a number one, the definite ones stay definite and a `null` beside them possible, as a
literal's elements merge (`alternatives`), each kind but an unknown keeping an element read's word (`member`), as
before; kinds of two families, definite or possible, are each possible, as before, the mixed operand being
`joinElements`' error. So are they beside an unknown no outside data brings (a cut, a written type's open part no
outside data fills): such an operand leaves the join open there, with no check. A written open part that outside data
fills is left open as well: every join with an operand whose element kinds the join does not know (a written open part,
untyped outside data, an alias of either; argument or receiver; stored or consumed where it stands) leaves those element
paths open, where a result store or a consuming operation, such as interpolation, may still check them when it runs;
#5303 holds that class (the ruling on #5300, comment 66389). So are they below an element's property, as a decision per
property would scan the run's chain once per property: the route refuses a `+` of literal lists of objects (#2924); a
`union` of them plans, a conflict at a property they share still an error and a wrong or absent property failing at the
use that reads it. Counting possible kinds too makes a join of joins answer as one join of all their operands, as the
indexed run does. `union` is such a join (`joinOperands`): its result is a new collection of its receiver's kind, a list
or a set, its elements the receiver's and the argument's, list or set, and its two operands are concatenation carriers,
as `+`'s are.

**Reason.** V30 §§12, 16: a join's element type is its operands' joined type, whole numbers beside fractions numbers
(such an element read where a whole number is owed is checked when it runs, as a literal's is: #1173).
Every kind of a join of two contributing operands was made possible, so a join of decided operands decided nothing, and
`[["x"], [1] + [2]]` and its reads through a variable, a property, an index and a `load`'s default ran a list of two
kinds unchecked (#2266); a `union`'s result was unknown, and gave nothing.

**Source.** #2266's design report (comment 65025) and the coordinator's decision (65031, with 65037), 2026-12-02.

### r4-482

**A `get` whose two arms are settled keeps their certainty.**

**Rule.** This narrows F17b for an expression's own value. Where a `get`'s default is reached and not alone, its
receiver's element and its default each keep their items' certainty when both arms are settled: every item an emptiness
mark, a `null`, or a definite kind of the closed list `SETTLED_KINDS`, the kinds without an identity. `alternatives`
then merges them, so a kind both arms give, or the only one either gives, decides. An arm holding an unknown, a
reference's kind or a merely possible kind leaves both arms possibilities, as before. The key contract's join
(`contractOfOp`) is unchanged.

**Reason.** V30 §§16 and 18; ADR 0021 rule 7.2. Weakening both arms let a literal that mixes a `get`'s result with
another kind pass unchecked (#4306). An unknown or a merely possible arm proves no kind, and a reference's member is the
runtime's.

**Source.** #4306 (page 66732, the look 66743, the coordinator's decision 66753), 2026-12-03.

### r4-483

**A local object literal's own field named like a built-in member is its property.**

**Rule.** This changes F11's dispatch by receiver. A projection whose step the base dispatch takes as a selection
(`first`, `last`), a dict's `values` or `keys`, a declared member or a `length` reads the receiver's own
property of that name where the receiver is an object literal, or a read of an unwritten local `let` whose one whole
store is its initializer and which reaches an object literal through such copies; a list, set or dict literal reached
so keeps the base dispatch. The request's table is certified once, before its first pass. Any other receiver of such a
step (a projection, a call, a load, a join, outside data, a written type, a replaced or cyclic source) leaves the whole
request to the base dispatch (#5346); receivers and uses are those of the analysis's view, where an identity call is
its argument ([r4-452](#r4-452)). So does an owned read's result used other than so: an ordinary property step right
below the owned read, a whole store into a local `let` and that binding's reads, and an operation's operand, each
followed to its result's own uses, which a flow's use (a count, a condition, an index, a key) ends. So does an owned
receiver's object literal that reaches any place but a binding (a property, element or cell of any value, itself
included), an argument, a return or another consumer, followed through its reads, whole stores into bindings and
values built with it as a part, and from each operation it is an operand of to that operation's result, unless the
operation gives only scalars: a type test, logic, an interpolation, a unit, an angle, a range, `say`, an operator,
unary step or comparison whose table rows all give scalars, and the rowless `==`, `!=` and unary `+`. So a scalar of
any other operation (a conversion's text, a method's count) stored at such a place keeps the base dispatch too
(#5346): the guard does not prove where a store lands, so a cyclic source cannot be certified. Each pass confirms each
root binding: admission there
holds, without `null`, one or more kinds, all `object` (#1275's rule for stores); where it does not, the request takes
the base dispatch. An internal step's name (`element`, `entry`, `index`, `iteration`) is a property already
(`propertyStep`). The guard's work is
counted apart, so a request it certifies no table for is the base dispatch's on its allowance; where a pass does not
confirm the table, the base dispatch has its own allowance, the attempt counted apart (`ownershipAttempt`), and a work
refusal under a table refuses the script (#7643). On the
candidate route a request whose table owns a read passes the base dispatch's eligibility screen first, and a refusal
there stands; a request left to the base dispatch keeps it in its regional lift and proofs. With a table or without, no
unit is charged once the route has settled its answer: the answers the compile asks later (each read's admitted kinds)
are stored before, and the ledger is then sealed, so a later charge fails.

**Reason.** The runtime reads an object's own field of any name as its property, so a field named `first` or `year`
owes what one named `p` owes (V30 §§12, 13; ADR 0021 rules 1.3, 1.4, 5.4). F11's opaque selection gave it a member
warning and checks where its value was known, and hid that value's errors. One resolver for every reader keeps them on
one step, where readers that each decided by spelling disagreed. The base screen keeps a refusal that a changed warning
would otherwise remove. The covered receivers keep the table fixed and its cost linear: a receiver reached through a
projection or a copied result needs the contract's paths and copies to carry the resolved operation (#5346).

**Source.** #2009's ruling 8801 (2026-11-10); #3979's design report 65627 and the coordinator's decision 65633,
2026-12-02; design round 2's report 66945 and decision 66961, 2026-12-03; #5340's rulings 67489 and 68020, 2026-12-03.

**Changed by [r4-518](#r4-518)** for a form's answer: an `askForm` whose `fields:` is an object written in place is an
object source, as an object literal is.

**Changed by [r4-488](stops-and-finishing.md#r4-488)** for the completion: none runs, so none loses the roots'
obligations.

**Changed by [r4-581](#r4-581)** as a whole: each read is resolved by its own receiver; no table is certified for a
request, no use of the value read is excluded, and no base dispatch or screen runs beside it.

### r4-484

**A fallback after a value with a written type takes that type, compared by type, whatever the value holds.**

**Changes [r4-469](#r4-469)** for an `otherwise`'s left and a list or dict `get`'s receiver element: the written type
decides, whatever their producer and the program around them.

**Rule.** This replaces C10's family and [r4-469](#r4-469) for an `otherwise`'s left and a list or dict `get`'s
receiver element. Their source is resolved once per operation from the operand's syntax and graph place together
(`fallbackSource`): a binding or parameter, a call's written result, and through parentheses, a projection, a `get`'s
result, a removal and a `load` whose key is a literal with a declaration and whose default is none or a literal: a
scalar one, or a list, set or dict literal whose elements or entry values are such literals at any depth (#5412), in
parentheses too, to a written term; to an inferred value at a `load` with any other default (#5635), at an identity
call (per call, [r4-452](#r4-452)), a call without a written result, an unwritten binding (a copy too,
[r4-472](admission.md#r4-472)) and any other value, an `otherwise` among them. A read whose syntax lacks the form its
graph steps through is refused by name. At each depth of the fallback the written term's part, one element below per
depth, gives its kinds
but `null` compared by type (a whole number fits a number, a fraction no whole number) and, below the top, whether
`null` fits; it holds through a test's narrowing, a read only `null`, an empty collection and a depth with no live
element; an open part takes every value. A written place the value lands in directly whose type holds the source's
non-null kinds adds its kinds and its `null` (ADR 0021 rule 7.3; a written `number` holds an `integer`, as today's
checker takes it), the written source's kinds deciding it, where no guard bears on the left or a `get`'s receiver; an
unrestricted part it lands in (a `list`'s element) is no union and adds nothing, so the written source alone decides
there, in admission and in the check. Where a guard bears (a proof part holds at its read, the proof query stops there,
or its read, or for a `get` its element's read, carries the guard mark; a guard on another fixed entry of the same
collection among them, #4667's sources from #5330), no
proof decides it: a fallback only a receiving union of two kinds or more could admit, at its depth or, for an opaque
value, at any collection level below, is refused by name (#4667), whatever V30 gives (it takes `n is integer` into
`integer | boolean`, and gives TSV041 for `n is not integer`); one the source's kinds take, one that fits neither, and
one into a plain written target (decision 66215) are checked as without the guard. The fallback rule carries this
requirement per depth to plan completion (its `requirement`):
whether `null` fits, the part, the receiving type and whether its exception holds. A collection no literal holds is
checked by walking the part and the receiving type together, one element step a level, each level taking the receiving
kinds and `null` only where they hold the part's, so a literal and an opaque value get one answer; so is a collection
no literal step assembles beside an opaque sibling (a dict literal at a list's element), and a literal level no step
assembles whose elements owe a check below it (a dict beside `null`, its cells read by an `element` step), checked whole
by the written part; where only the receiving union's kinds below such a level could admit the fallback, it is refused
by name (#4667, ruling 68735's fallback); a collection's kind is the written one whatever its first element. An
inferred value keeps C10's family, whole numbers with numbers.

**Reason.** V30 §18 and ADR 0021 rule 7: the fallback has the type of the value it stands in for, which is its written
type where it has one; an unwritten whole number widens where a fraction reaches it (rule 1.2), so its family stands.
Looked up beside the value, the requirement was lost wherever the lookup could not see it: an identity call anywhere in
the program, and a written collection read as only `null` at a nested literal's depths.

**Source.** #3790 (the coordinator's ruling 65206; decision 66172 after the look 66167; design round 1, report 66204;
decision 66215 and its note 66229, 2026-12-03; review rounds 1–7 of #5330 and the rulings 67230, 67540 and 68735,
2026-12-04); a `load`'s collection literal default, #5412 (the coordinator's decision 74037 after the look 74028,
2026-12-05). Also closes the strict nested `null` leaf of #5312 and the empty typed list of #5008. The place an
`otherwise` starts after a left holding only `null` stays #5313's, an `otherwise` read as another's left #5329's, a
proof complete enough to decide a guarded left either way #4667's, a `load`'s default no literal is #5635's, a nested
`null` leaf of a fallback where none fits #5632's, and a written root union's read #3965's screen.

### r4-487

**A read of an unwritten place after a checked store of outside data has the kind that check enforces.**

**Rule.** At a read of an unwritten `let` root with two live stores or more, in a program with a type test, outside
data's unknown takes the `string` or `boolean` kind the root's source-ordered decision gives, with `null` beside it
where admission's null rule admits one (`checkedReadProof`). It does so only where admission's decision takes that scan
(none of `computeDecided`'s settled, plain-scalar or no-kind paths may decide the key), no test's proof decides it, and
each store that may bring outside data to the key is the key's own whole, field or element store, or a whole store above
it whose value is an ingress where the record above has the program's own concrete kind and no copy joins a layer (a
whole store of outside data checks nothing of a field when the record decides nothing); a store of the key's own read
(`p = p`, `p.a = p.a`) brings nothing into it and holds by the others. The key's own stores are checked against that
kind as admission checks them. Each store above the key reserves the check at the key's path against the proof's kind
(one description per key and kind that its stores share, each store with the key's steps below it, never read back from
the check's label): `publish` makes it at the store, where the record's own check may leave the field open (a later copy
of an unrestricted `object`), and a plan whose store does not hold the key's part to that kind is refused
(`runtimeChecks`, a lost check). Each condition above is tested more widely than the decision it stands for, so a read
the rule could take may stay raw, never the reverse. Any other read, an `integer` or `number` one (#4862) and one that
may find no element included, keeps the raw store view with its checks. A concrete kind beside the unknown stays.

**Reason.** V30 §12 and ADR 0021 rules 1.1, 1.2 and 1.7: outside data decides nothing, and its store is checked
against the place's type when the script runs, so a valid run never reads another kind there; the raw view let a test
narrow that unknown to a kind the place cannot hold, a false compile error (#5272).

**Source.** #5272 (decisions 69162 and 69282, design report 69294, rulings 69296, 69689, 71036, 71052 and 72201;
round 2, 71164; round 4, 72193), 2026-12-04.

**Bounded by:** a copy of an optional written result whose own later fraction is refused (#4767) and an unguarded
member read of a maybe-null place that a store of outside data reaches (#5436) stay as at base. The reserved checks
grow with a key's fields times the whole stores above them: each pair costs about 3 work units (2 in the proof, 1 in
`publish`) and is one part check of about 75 bytes in the plan, which has no shared check description. In round 4's
shape (F fields read and decided, S whole stores of one host value, C copies), at 256×128+1,024, 512×256+2,048 and
1,024×512+4,096 base charges 1,857,086, 3,805,322 and 7,793,478 units and plans 1.3, 2.7 and 5.5 MB; this rule
charges 1,892,591, 4,066,532 and 9,089,523 and plans 3.8, 12.5 and 44.7 MB. At 4,608×1,024+128 its analysis passes
the work limit where base uses 0.71 of it (#5559).

### r4-489

**A call on a handle is judged by its kind's methods.**

**Rule.** This bounds F19a (an access through a speaker or a handle is opaque and owes its own member check) for a
method call whose receiver may be a handle (a timer, media, a camera view, a message or a permanent button): a handle
kind takes the call where it has the method and the method takes the call's arguments (none, for every handle method).
One without the method lacks the member, with that kind's own code and sentence; one with it that does not take the
arguments lacks it with TSV020 and the runtime's sentence for the arguments. A call with no argument of a handle
method's name (`remove`, `stop`, `pause`, `resume`) is judged by its arguments on a list, a set or a dict too, so a
list's `remove()` lacks the value it takes. A kind that surely lacks the member is an error, one that may is a warning
with the runtime's check. A handle's properties but those [r4-529](#r4-529) types, and a speaker's members, stay
opaque by F19a.

**Reason.** V30 §22, §27, §28 and §37 give each kind's methods and their arguments, and V30 §27 makes an unknown
member of a handle a compile error; the runtime checks every call by the same tables, `TSR028` for the arguments.
Opaque, each valid call on a handle warned, and a wrong one only warned.

**Source.** #3966 (the page, comment 76035, its look 76078 and the coordinator's decision 76085), after the owner's
order of 2026-12-05 (#1430, comment 75648).

**Changed by [r4-577](#r4-577)** for a property that the one kind of handle does not have, and a store into one that it
only lets a script read, in a script without a type test: it is an error and no longer opaque.

### r4-492

**The syntax screen admits a method's adds and copies; an add the analysis does not answer meets the receiver rule.**

**Changes [r4-474](#r4-474)** for rule 1: a copying method's call is no longer refused at the screen, as a root of an
add or anywhere.

**Rule.**

1. The screen's method row (`sliceMethod`) admits a call of a method name that a contract of text, a list, a set, a
   dict or a date or time value has, with as many positional arguments as one of them takes and no named one, whatever
   change of its receiver the contract names: an order's, a clear's, a removal's or an add's. The analysis checks the
   receiver. A copy of the receiver's elements (`take`, `takeLast`, `toSet`, `toList`) is answered by the copy rule
   (F10).
2. Past the screen an add is one of three, decided in the slice index's call case: a statement's add on a name
   (`addCall`), answered by the add rules; an add on a value no name holds (`temporaryAdd`), answered by [r4-474](#r4-474);
   any other (on an element or a property of a name's value, or used as a value) fails the receiver rule
   (`insertionRefusals`) in source order.

**Reason.** V30's "Valid code": the screen refuses no form the analysis can answer or refuse by its own rule. The add
rules publish an insertion's checks for `addCall`'s adds alone, so each add of `otherAdds` is refused after the screen,
never planned without its checks.

**Source.** #3706 (page 76056, the coordinator's ruling 75985), 2026-12-06.

**Bounded by:** a count known below 0 (`xs.take(0 - 1)`) compiles and stops the run at the call with TSV043 (#2720).

**Changed by [r4-514](#r4-514)** for rule 2's add on an element or a property of a name's value: it passes the receiver
gate where no step of the chain may compute a copy and its destination is written or settled.

**Changed by [r4-517](#r4-517)** for rule 2's add used as a value, on a name or a part of one: it is the add as a
statement, then `null`, where the walk proves its place.

**Changed by [r4-580](#r4-580)** for rule 1's "no named one", at a method that only lists and sets have: a call may give
the options that the method's contract names.

### r4-493

**An add past its gate carries its receiver's complete element check at the call.**

**Changes [r4-471](#r4-471)** for the add gates: their refusal becomes a plan where the add can carry its receiver's
complete element check.

**Rule.**

1. An add the receiver, element, owed-check or fallback gate refuses (`insertionRefusals`) plans past it where its
   receiver is a `let` started by a list or set literal, with or without a written type, whose own adds in its own
   code are its only writers; and where its argument, walked over the operands the screen and the index enumerate
   (`expressionParts`, an ask's by `askOperands`), holds no typed parse and no load at any node and no form whose
   operands that enumeration does not give whole (`argumentWalk`). Its call carries the receiver's complete element
   contract (`runtimeChecks`, as the call plan's `typeCheck`), which the run checks on the value the argument gives
   (TSR058), only where that check is the receiving binding's own written element type with every level written
   (`writtenDomain`, `writtenElement`), or the element type of a list or set in a place with no written type,
   with no list, set or dict at any depth, at an add outside every function body (`collectionFree`). Elsewhere, and
   where the contract is open or lost, the gate's refusal stands at publication.
2. A lifted add gives no warning of its own: where a level of its value holds a value of no known kind, the
   analysis's own warning (TSV041) stands there already.

**Reason.** V30 "Valid code" and §18: what the compiler cannot prove compiles and is checked when the script runs. A
copy takes its source's type only on the runs that make it (V30 §13), and a typed parse or a load picks its default by
the type it reads as, which the receiving element does not give it: a check of one type at the add would stop a valid
run or change the value, so those adds keep their gates. An inferred element type may differ between calls of one
function, and a copy may hold what its source held when it was made, not what later writes decide; the plan's one
check at an add follows neither (design rounds 77535 and 77932). An inferred element with no collection at any depth
holds no such copy, and outside a function body it has one type on every run (#5780).

**Source.** #3706 (page 76905, look 76978, decision 76989; rounds 77379 and 77467, design round 77535, decision
77540; round 77865, design round 77932, decision 77937), on #5691's rule; #5780 (page 78865, look 78966, decision
78977), 2026-12-06.

**Bounded by:** at a lift, an `addAll` of a value that is no list stays refused (#3706); so do an add whose argument
holds a form with no complete operand row (#5771), an add to a receiver written as bare `list`, `set`, `list?` or
`set?` (#5835), and, unless [r4-513](#r4-513) proves the check from every item, an add with an
inferred element type that holds a list, set or dict at any depth (#5822) or that the analysis does not settle over all
calls (#2768).

**Changed by [r4-495](#r4-495)** for the receiver and its inferred element: a `let` that holds only list and set
literals passes, and an add in a function body does too, where the analysis settles the element over all calls.

**Changed by [r4-497](#r4-497)** for an add in another body than its `let`'s: it plans where only literals fill the
receiver.

**Changed by [r4-498](#r4-498)** for an add whose whole argument is one load: it plans.

**Changed by [r4-499](#r4-499)** for a copy: an add to one whose element the analysis settles over all its writes passes
the receiver gate; its check's publication may still refuse.

**Changed by [r4-513](#r4-513)** for an inferred element of different types in different calls, nested collections
included: the add plans where every item fits one check.

**Changed by [r4-516](#r4-516)** for a parameter or another name with a written type: an add to it passes the receiver
gate.

**Changed by [r4-526](#r4-526)** for a host global: an add into it owes no element check, and plans.

**Changed by [r4-553](#r4-553)** for rule 1's "no typed parse and no load at any node": both pass at any place of the
argument, as a fallback does.

### r4-496

**A literal `default: null` beside no known kind is the unknown value's own `null`, never the route rule's.**

**Changes [r4-444](#r4-444)** for the certificate by "any default, lookup, parse": a literal `default: null` beside no
known kind certifies nothing.

**Rule.**

1. The literal `null` (as written, in parentheses or as an identity call's argument, `literalNull`) as the `default:` of
   a `fromJson` or a `load` without an expected type, and as a `get`'s `default:` where the receiver holds no known
   kind (a known list or dict, empty or open, is known), carries the ingress's word (`ingressNull`, `defaultBeside`).
   A default that holds only `null` another way, such as a read of a written `T?`, gives a plain `null`.
2. The route rule's required check (`required`) asks no route of such a `null` where no known kind stands beside it in
   the read's items (`knownBeside`); the use keeps its warning and its null-check.
3. Copies keep the word: an untyped `let`, store, argument, parameter default or result, and a part read from the
   value. It ends (`ordinaryNull`) where a place with a written type takes the value at its path (a `let`, a store, a
   parameter, a result, a written collection's element or entry), where the `null` is the place's own and a copy of it
   keeps the route rule's error; and where a later `get`, `fromJson`, `load` or `otherwise` takes the value as its
   fallback, which grants only its own literal `null` by rule 1: a `get`'s or an `otherwise`'s at the fallback's value
   itself, its parts a copy's, unchanged (`selectedFallback`); a parse's or a load's at each path its default types. A
   join with an ordinary `null` is ordinary.
4. An eligible `null` is the ordinary `null` such a word or another eligible `null` becomes where it
   is passed on as another unknown value's default (ADR 0021 rule 7.4, `eligibleNull`): taken by a `get` whose
   receiver's element, or an `otherwise` whose left side, and the fallback hold no known kind in their items at that
   point nor in their settled types (`carriesUnknownNull`, `undecided`), or by a `fromJson` or a literal key's `load`
   without an expected type where the default's settled type holds none at that path nor, below the root, at its root
   (`passedDefault`: a known list, dict or object keeps its parts' `null`s ordinary); a `fromJson` whose text is not
   outside data, its settled type not `undecided` (`knownText`: a literal, a copy of one, an ask's answer), and a
   written type's reader (a written `object`'s property) take it ordinary (`ineligible`), and a computed key's `load`
   gives outside data (rule 1). Copies, arguments, results, stores and returns keep it; a written place ends it as it
   ends the word
   (rule 3). A join is eligible where one contribution is and each other is a word's or eligible: an ordinary `null`
   beside it, from a reachable arm, keeps it ordinary.
5. The required check proves its route for an eligible `null` as for any ordinary one and records the site; it then
   gives the use its warning and null-check in place of the error (`deferred`) only where the read's items at its own
   node and its settled type (`contractOfValue`: a variable's, a property's at any depth with its own and its holder's
   stores, a call's result; a later store's kind included, ADR 0021 rules 1.1, 1.4) are `undecided`. A known kind there,
   or an unknown that stopped, is opaque, missing or deferred, keeps the error. A store into a sibling property
   settles nothing of the read; one into a copy's source, as any kind that may be another place's, keeps the error.
   The checker does not prove what a text of known type parses to, nor which entry an index reads: those reads keep
   `main`'s answer (#6024, #6039). A literal key's `load` needs no such proof: a stored value is known only when the
   script runs (V30 §13).

**Reason.** V30 §13: a `fromJson` without an expected type and `default: null` gives a value of unknown type, "to be
tested with `is`", whose use without `is` compiles; §12 and §25 give a computed key's load the same. §18 makes a
default's result optional of the default's place: an optional of an unknown value is unknown, but beside a known kind or
in a written `T?` the place is optional (§12: "A known `default: null` also makes a place optional when the value's
other types are unknown"); a later fallback's result is that operation's (§§16, 18; ADR 0021 rule 7), and where
nothing types that result, a default of unknown type leaves it as unknown as the default (§§12, 18; ADR 0021 rule 7.4,
#5929); a later store settles the place's type before it (ADR 0021 rules 1.1, 1.4), which makes that place optional
(§12), so the error stands where the read's settled type holds a known kind.

**Source.** #5910 (page 83429, look 83453, decision 83466, design round 83702), 2026-12-07; #5929 (owner decision
84963; design report 2, 87167; #6001's final reviews 86297 and 88285, rulings 86299, 86835, 87192, 88287, 88294 and
88456), 2026-12-08.

**Changed by [r4-525](admission.md#r4-525)** for the operand such a value stands at directly: it is admitted where a
host value read by name is.

### r4-495

**An add's element check stands on its receiver's own place wherever the analysis settles that element.**

**Changes [r4-493](#r4-493)** for the receiver and its inferred element: a `let` that holds only list and set literals
passes, and an add in a function body does too, where the analysis settles the element over all calls.

**Rule.**

1. Besides [r4-493](#r4-493)'s receivers, an add plans past the receiver gate where its receiver is a `let` whose every
   store, its start and each assignment, stores a list or set literal (`receiverFresh`), whatever else changes it in place
   (an element store, a method that removes, clears or reorders, its adds in another body), at an add in the `let`'s own
   body.
2. An inferred element's check stands at such an add, and at any add r4-493 lifts, in any body, where the analysis
   settles every level of the receiver's element over all calls (`elementSettled`: each level one kind; an item come
   through a call, or one a parameter without a written type gave, counts as the kind it holds) and the check holds no
   list, set or dict and no union at any depth (`collectionFree`, `unionFree`). Elsewhere r4-493 holds.

**Reason.** V30 §12: a place without a written type takes the type of its earliest store, wherever it is, a function body
included; a receiver that only ever holds a literal of its own is that one place on every run, so its settled element is
its check. V30 §§11 and 13: a call types a parameter without a written type from its own argument, and a copy narrows
within a union per call, so the answer over all calls is every call's only where each level holds one kind and the
check no union. The analysis walks a body once: an element the parameter gives a kind of its own (text, a length)
settles, and so does the parameter's own value where the analysis holds a kind for it, as from a single call; else it
is deferred, whatever the calls give (#3706). An add in another body may run before the `let` and find a host global of
its name among the globals ([lookup](../../runtime/VALUES-AND-STORAGE.md#globals-global-functions-and-speakers)), whose
element the `let`'s check does not describe.

**Source.** #3706 (page 83060, look 83075, decision 83077; measurement 83129, decision 83133), #5913 (round 83470),
2026-12-07.

**Bounded by:** a receiver assigned a copy or any value but a list or set literal (#3706), an element whose kinds come
from the calls' own arguments (#2768), one holding a collection (#5822), and a check with a union (#3706) keep r4-493's
gates.

**Changed by [r4-497](#r4-497)** for rule 1's own body: such an add plans in any body, and one that runs before the
`let` stops at its receiver instead of finding a host global.

**Changed by [r4-499](#r4-499)** for a receiver assigned a copy or any value but a literal: it passes where the analysis
settles its element over all its writes.

**Changed by [r4-513](#r4-513)** for an inferred element of different types in different calls, nested collections
included: the add plans where every item fits one check.

**Changed by [r4-547](#r4-547)** for an element whose kinds come from the calls' own arguments: it settles where every
call that may run gives it one known kind.

### r4-497

**An add on a receiver only literals fill plans in any body; a use before its `let` stops when the script runs.**

**Changes [r4-495](#r4-495)** for rule 1's own body: such an add plans in any body, and one that runs before the `let`
stops at its receiver instead of finding a host global.

**Changes [r4-493](#r4-493)** for an add in another body than its `let`'s: it plans where only literals fill the
receiver.

**Rule.** [r4-495](#r4-495)'s rule 1 drops "at an add in the `let`'s own body": the add plans in any body, with the same
element check. The runtime holds V30 §29 at every use of a file's variable: a read, an assignment or a prepared receiver
whose `let` has not run in the activation it uses is `TSR070`, never a global of its name; a restored prepared receiver
whose call carries a check the checker proved for its binding is that binding's attached, zero-step reference, else
`TSK002`. The generated module requires that runtime (`RUNTIME_ABI` 13).

**Reason.** V30 §29: "Reading or assigning a variable of the file whose `let` has not run in this entry into the file,
as in a function called before the `let`, is a runtime error." The runtime's fall-through to a host global of the name
was parity with the earlier engine, no decision (#3706 84455); with §29 held, an add that runs before its `let` stops
at its receiver, so the `let`'s check describes every receiver an add reaches. A proof that a use is certainly early,
V30's compile error, is phase-2 work (#3706 84449).

**Source.** #3706 (page 84417, look 84439, decisions 84449, 84542; design round 84540; runtime 84455, 84561),
2026-12-07.

**Bounded by:** an element whose kinds come from the calls' own arguments (#2768), a receiver assigned a copy or any
value but a list or set literal, one holding a collection (#5822), and a check with a union (#3706) keep r4-493's gates.

**Changed by [r4-499](#r4-499)** for a receiver assigned a copy or any value but a literal: it passes where the analysis
settles its element over all its writes.

**Changed by [r4-547](#r4-547)** for an element whose kinds come from the calls' own arguments: it settles where every
call that may run gives it one known kind.

### r4-498

**An add whose whole argument is one load plans past the reader gate; the add carries its element check at the call.**

**Changes [r4-493](#r4-493)** for an add whose whole argument is one load: it plans.

**Rule.** An add whose argument is one load, parentheses aside, whose key and default hold no typed parse and no load of
their own, passes the argument's reader gate as a fallback reader does. The load keeps its own reader and the check
where it loads (ADR 0021 rules 6.2 and 6.5). At publication the add carries its receiver's element check at the call as
[r4-493](#r4-493) says, or the gate's refusal stands there. Any other argument that holds a typed parse or a load keeps
r4-493's gate.

**Reason.** V30 "Valid code" and §16: such a load picks its default by its own reader, which the add does not change,
so the element's check on the value it gives neither stops a valid run nor changes the value. r4-493's reason holds
for a reader whose result the add's own type would decide.

**Source.** #6048 (page 90235, look 90278, decision 90290), #6095 (final review 90726, ruling 90728), 2026-12-09.

**Bounded by:** a load in a larger argument, or one whose key or default holds a typed parse or a load of its own, keeps
r4-493's gate (ruling 90728 point 3: lifting it is a later cut).

**Changed by [r4-553](#r4-553)** as a whole: a typed parse or a load at any place of the argument passes the reader
gate.

### r4-499

**An add plans past the receiver gate wherever the analysis settles its receiver's element over all its writes.**

**Changes [r4-493](#r4-493)** for a copy: an add to one whose element the analysis settles over all its writes passes
the receiver gate; its check's publication may still refuse.

**Changes [r4-495](#r4-495)** for a receiver assigned a copy or any value but a literal: it passes where the analysis
settles its element over all its writes.

**Changes [r4-497](#r4-497)** for a receiver assigned a copy or any value but a literal: it passes where the analysis
settles its element over all its writes.

**Rule.** An add whose receiver is neither [r4-493](#r4-493)'s own nor [r4-495](#r4-495)'s, as a `let` assigned a
copy, an ask's answer or another value than a list or set literal, goes on to publication where the analysis settles
every level of the receiver's element over all its writes (`elementSettled`, strict, once per binding). There its one
check is proved as any lifted add's is, by r4-493's written element or r4-495's rule 2, or keeps the gate's refusal.

**Reason.** V30 §12: a variable keeps the type its earliest store gives, and a store of another kind is a compile error;
copies are independent (V30 §§12, 16), so an add through one changes only it. Where every write gives the element one
settled type, each add's one check holds on every run, and a value the compiler cannot know is checked when the script
runs (V30 §13).

**Source.** #3706 (page 90844, look 90918, answer 90978, decisions 90984 and 91050); #6120 (ruling 92540),
2026-12-09.

**Bounded by:** a receiver whose element the analysis does not settle over all its writes, as after a conditional copy
or a choice that returns a list (#3706); the forms whose element is per call (#6115); a receiver written as bare
`list`, `set`, `list?` or `set?` (#5835, ADR 0029 decision 1); an inferred element check holding a collection (#5822).

**Changed by [r4-507](admission.md#r4-507)** for a receiver that a removal gives: the analysis gives an added value of
no known kind its warning at the add's own level.

**Changed by [r4-508](#r4-508)** for a receiver stored from a call whose result is written `string[]`: it passes the
receiver gate.

**Changed by [r4-516](#r4-516)** for a name whose element the strict reading does not settle: it passes where its
place's type is written or its element settles over all writes and calls.

### r4-501

**A call's argument read from a collection's element binds its callee's environment by its values.**

**Rule.** Where a call is answered in its callee's environment (#2768 step 3a), an argument whose items carry the mark
of an element read that may find no element binds its other items; with none left, or another item no environment
binds, the call keeps the answer over all calls.

**Reason.** V30 §16: an invalid index raises a runtime error rather than returning `null`, and every read that gives the
mark stops the run when it finds nothing (an index, a dict's entry, a selection; a loop over nothing runs no step), so
no call is made with a missing element.

**Source.** #2768 step 3b (page 93321, look 93351, decision 93354), 2026-12-10.

**Bounded by:** if a runtime ever supplies a replacement for an invalid index or an empty selection (V30 §16, §34), it
is of the element's type, or this rule declines such an argument.

### r4-504

**A return in a function whose parameters all have a written type takes its result's check as a variable's.**

**Rule.** A `return` into a result without a written type, in a function none of whose parameters lacks a written type,
publishes the check a variable holding the result takes (the result's contract, its stores the function's returns),
where no part of the returned value, itself included, answers `unknown` or has no answer, and that check is for a
scalar (V30 §13), `null`, or a union of those. Every other check at such a return keeps its refusal (#2768).

**Reason.** ADR 0021 rule 5: a function's result type comes from its `return` values as a variable's from its stores.
No environment answers a call of such a function apart, so one check serves every call. An `unknown` part may be one
the analysis decides by an `otherwise` fallback alone (#6193), which the check would then stop where V30 admits it; an
element or a property below the root has no node in the return to show it open.

**Source.** #2768 (page 96549, look 96557, decision 96562), 2026-12-11.

**Bounded by:** a returned value with a part that answers `unknown`, #6193's forms among them, or a part with no
answer, and a check that is not for a scalar, `null` or a union of those (a collection, an object, a range, every
check below the root), keep the refusal (#6193, #2768); a function with a parameter without a written type is #2768's
(per call). Such a return check comes with no V30 warning at its line (#6297).

### r4-505

**`askBooleans`' message, texts and cancel, `askForm`'s outro, submit and cancel, and a tag query's `all:`, `none:` and
`any:` are judged by one table at compile time and, but for the message, when the script runs; a form button's label
wherever it is written.**

**Rule.** `askBooleans`' message, texts and cancel, `askForm`'s outro and buttons, and a tag query's `all:`, `none:` and
`any:` take the shared argument-kind table's kinds, of the value, of a list's or set's elements and of a button
object's `text:`; the operand row reads them, and so does the run's check of each but the message. A value each of whose
definite kinds the table refuses is TSV043 at the operand, with the sentence the run's check gives where there is one;
an unsettled one at a lifted position plans with TSV078 and the run's check. A button's label is TSV043 where the
analysis proves at the use that every value is an object whose `text:` holds only kinds other than text, written in
place or not; a label its place's contract proves text plans without a warning; a label the route lifts without that
proof, one only its route proves text included, plans with TSV078 and the form checks it as it opens.

**Reason.** V30 §20 (`message: string`, `texts: string[]`, a button's text, `outro:` text) and §41 (a list or set of
tag names, by the owner's decision on #6307): the form rows took any shown value, wider than V30, and a run-time check
alone would stop scripts the compiler admitted. One table keeps the compile error and the run's fault one predicate and
one sentence; a tag list's own kinds are as before, and its wrong element gets that sentence. A label judged
only where its object is written let the same object through a variable plan and stop when the form opened.

**Source.** #5749 (page 96891, look 96938, decision 96940; #6311's decisions 97199 and 97663), #6307, 2026-12-11.

**Bounded by:** A label only its route proves text keeps TSV078 until phase 2 proves it at the use (#6319). A form's
check stops at the ask, naming the option; a tag list's at its operand.

**Changed by [r4-551](admission.md#r4-551)** for an operand of outside data of a type nothing shows: it plans with the
warning `TSV078`.

**Changed by [r4-582](#r4-582)** for `askBooleans`: it is gone, and with it the one ask whose question took text alone;
`askForm`'s arguments and a tag query's lists keep that entry.

### r4-508

**An add plans past the receiver gate where its receiver is stored from a call whose result is written `string[]`.**

**Changes [r4-499](#r4-499)** for a receiver stored from a call whose result is written `string[]`: it passes the
receiver gate.

**Rule.** A receiver r4-499 refuses passes where each whole store of it, read as its author wrote it, is one of two:
a call of a function whose result is written `string[]`, at least one store; or a value the base proves a list of
text, an empty one included, with no function or method call anywhere in it (its parts as `expressionParts` lists
them). A tag query such as `findImages(...)` is no such call: it is the base's own producer of a text list and passes.
Its only changes are its own `add` and `addAll`, none of its writes stands in a block it registers, and at each add
the analysis settles the receiver's element over all its writes, the call's results included (`elementSettled`). Each
add then publishes its check as any lifted add does, and the written result's returns keep their checks.

**Reason.** ADR 0021 rule 5 and V30 §17: a written result is checked at every `return` before a caller sees the value,
so the call's elements are text on every run; with every other store proved text and every change an add that carries
its own check, the receiver's element is text on every run. A value the compiler cannot know is checked when the script
runs, with V30's warning (V30 §13).

**Source.** #6305 (design report 97881, decision 97886), #6345 (rulings 98587, 98885, 98901), 2026-12-12.

**Bounded by:** a store holding any other function or method call, outside the written call's own arguments: of a
function without a written result, an identity call, a built-in or a method, for now even where the base proves its
list, which under-offers (#6305); a written result that is optional, bare, nested or of another element; a
replacement the base does not prove; an index or compound write or any other change; a write in a block the
receiver's code registers; an element the analysis does not settle over all writes, as an add under a type test. Each
keeps r4-499's refusal. A layout chosen by the call (#2768, #6305's residual) is not this rule.

**Changed by [r4-516](#r4-516)** as a whole: r4-516's gate covers its case.

### r4-513

**An inferred add check may cover different element types in different calls, including nested collections.**

**Changes [r4-493](#r4-493)** for an inferred element of different types in different calls, nested collections
included: the add plans where every item fits one check.

**Changes [r4-495](#r4-495)** for an inferred element of different types in different calls, nested collections
included: the add plans where every item fits one check.

**Rule.** Extend [r4-493](#r4-493) and [r4-495](#r4-495) for an unannotated list or set started by a literal and
changed only by its own adds in the same body. Publish the complete element check where every initial item and
every item of every insert fits it. At each union require a single member across all writers, or a single member
per argument of one unchanged untyped parameter. Prefer the exact kind, then widen an integer to a number.

Follow scalar values of known kind, list, set and object literals, list iteration, properties, copies, assignments,
list concatenation, integer or list `+=` and direct inserts. Require a call, either through all arguments of that
parameter or through a helper returning its non-list argument in a singleton list, optionally returning list
arguments unchanged. Within an argument follow a file variable's function writers too, but no further parameter.

**Reason.** V30 §§11–13 and ADR 0021 rules 1.2, 1.5 and 1.7. A check over all calls alone could let two different
kinds into one call's list. The single-member rule excludes that mixture. Follow writers independently because a
call environment can miss a store to a local copied or computed from a parameter (#6164 comment 93139, #2768
comment 93144).

**Source.** #6475 (page 101979, look 102067, decisions 102081 and 102233), 2026-12-12.

**Bounded by:** a literal batch or concatenation containing one keeps its cell checks and previous decision (#5758), as
does an untraced input, cycle, handler write or other mutation. This rule does not carry an element type through
copies or saves (#5822).

### r4-514

**An add to a part of a name's value plans past the receiver gate where its destination is written or settled.**

**Changes [r4-492](#r4-492)** for rule 2's add on an element or a property of a name's value: it passes the receiver
gate where no step of the chain may compute a copy and its destination is written or settled.

**Rule.** A statement's add whose receiver is element and property reads rooted at a name (`xs[0]`, `o.items`, a
list's `first`) passes the receiver gate where no step of the chain may compute a copy (TSV067's rule,
`mayLoseChange`) and the place the add's definition names has a written term, or the analysis settles the element
there over all writes and calls. Publication proves its check as for a name ([r4-499](#r4-499)) or refuses it. A part
whose value has no add gives the member error. Outside data it brings into a literal `let` without a written type is
a write of that `let` at its path ([r4-509](admission.md#r4-509)).

**Reason.** V30 §§12 and 16: a list's element, a dict's entry, an object's property and a list's `first`, `last` and
`random()` keep a change, and the variable keeps its type. A set's member and a dict's `values` and `keys` are copies,
whose change the analysis would let reach the source's items.

**Source.** #3706 (page 104890, look 104927, decision 104930), 2026-12-13.

**Bounded by:** an add through a dict's list is [r4-522](#r4-522)'s; any other change through a copy keeps the refusal
(#6567), and so does a destination neither written nor settled, such as a part through an untyped parameter whose
calls disagree or through a call's result (#6115).
Publication may still refuse an inferred check that holds a collection or a union (#5822); a written one stands.

### r4-516

**An add to a name plans past the receiver gate where its type is written or its element settles over all calls.**

**Changes [r4-493](#r4-493)** for a parameter or another name with a written type: an add to it passes the receiver
gate.

**Changes [r4-499](#r4-499)** for a name whose element the strict reading does not settle: it passes where its place's
type is written or its element settles over all writes and calls.

**Changes [r4-508](#r4-508)** as a whole: r4-516's gate covers its case.

**Rule.** An add whose receiver is a name neither [r4-493](#r4-493)'s own nor [r4-495](#r4-495)'s, and whose element
r4-499's strict reading does not settle, passes the receiver gate where the name's place has a written type or the
analysis settles its element over all writes and calls. A parameter or a global the name holds where no `let` does
is its declaration. Publication proves the check as for any lifted add or refuses it.

**Reason.** V30 §§11 and 12: a parameter, a global and a call's result keep their declared or inferred type over all
their writes, and a written type is strict; so the check of a written place, or of one whose element is one kind over
all calls, holds on every run.

**Source.** #3706 (page 106443, look 106495, decision 106510), 2026-12-14.

**Bounded by:** an untyped parameter called more than once keeps the refusal (#6115), and one holding outside data
meets the function-place gate (#2768); a parameter without a written type added to in a block its function registers
stays undeclared ([r4-526](#r4-526)); a
second kind over all calls after a copy, and a collection or a union in the check, stay refused at publication (#5822).

**Changed by [r4-526](#r4-526)** for the declaration of an add's root: it can also be a loop variable, a written
parameter of the function that registers the add's block, or a host global.

### r4-517

**An add used as a value is the add as a statement, then `null`, where the walk proves its place.**

**Changes [r4-492](#r4-492)** for rule 2's add used as a value, on a name or a part of one: it is the add as a
statement, then `null`, where the walk proves its place.

**Rule.** An add on a name or a part of one whose value is used (a say's value, an operand, an argument, an index, a
literal's element, a store's value) meets every gate, check and error the same add as a statement meets, and its value
is `null`; a use that takes no `null` gets the error `null` gets there. This holds where the slice's walk proves the
add's place: file scope, a block registered there included, or a function's body or a parameter's default. Each
expression takes the lexical owner of what the walk pushed it from, and each statement its place, so a handler in an
earlier operand changes neither. A value add elsewhere keeps the refusal.

**Reason.** V30 §16: `add` and `addAll` return `null`; §5: operands are read when they are evaluated, so the add runs
once, at its place in the order, before its value is used.

**Source.** #3706 (page 107843, look 107876, check 107981, design rounds 108104 and 108119, decision 108122),
2026-12-14.

**Bounded by:** a value add in a block a function registers, at any depth, keeps the refusal: the check it owes per
call has no place in the plan (#6660); the same add as a statement there, and a host global as the receiver, are
answered as [r4-526](#r4-526) says.

**Changed by [r4-526](#r4-526)** for a statement's add in a block a function registers, and for a host value as the
receiver: both plan.

### r4-511

**A function's end and each bare return are judged separately by the same branch facts as the plan.**

**Rule.** For a written result, report a missing value at the end of the body or at a bare `return` only where that
exit is reachable from the function entry. Follow its own control flow, excluding dead edges and the branches of
`if`, `while` and `switch` ruled out by the published ways. An unmatched guard or branch count excludes nothing.
For every check that uses the published ways, a whole read of a parameter, `let` or `global` with a written type
keeps only that type's kinds.

**Reason.** A successful store, argument or default fits its written type, even if its source could give other kinds.
The branch facts can therefore rule out a way past a returning case that the literal graph alone leaves open.

**Source.** V30 §§11–13, 17 and 32, #6415 (design report 100980, ruling 100986), 2026-12-12.

**Bounded by:** F20 keeps the no-value null in the result answers. Checks on returned expressions stay, even in a
branch that cannot run. The written bound does not apply to paths, host values, loop variables or call results.

### r4-521

**The syntax screen takes a type test whose whole written type only `null` fills.** It narrows #2612's refusal of a
written type with a position only `null` fills, for a type test alone.

**Rule.** A type test (`x is null`, `x is not null`, `case is null`, `case is not null`) passes the screen where its
written type holds only `null` as a whole: `null`, `null?`, or a union of such types. The analysis narrows by it as by
`x == null` and `x != null` (V30 §13, §32). A test's type with such a position below its top (`null[]`,
`integer | null[]`) and every declared place's type with such a position (a `let`'s, a global's, a parameter's, a
result's) stay refused.

**Reason.** V30 §13 tests a value against any type and names `x is not null` beside `x != null`. #2612's reason, that
a value read from such a place is `null` to the checker and unknown where it enters from the host, is about a place a
value is read from, which a test does not declare.

**Source.** V30 §§13 and 32, #6445, 2026-12-15.

**Bounded by:** a test's type with a position only `null` fills below its top stays refused (#3965).
### r4-518

**A form's field named as a selection is its own field where r4-483 covers the receiver; elsewhere the ask stays refused.**

**Changes [r4-483](#r4-483)** for a form's answer: an `askForm` whose `fields:` is an object written in place is an
object source, as an object literal is.

**Rule.** This extends [r4-483](#r4-483). The answer of an `askForm` whose author wrote `fields:` as an object in place
(through parentheses) with a field named `first` or `last` is an object source for r4-483's table, as an
object literal is: its receivers, use guard, kept bindings, frozen table and per-pass confirmation apply unchanged, and
under the table a read of the field is the form's own field, typed by its descriptor (V30 §20). Whether an ask is such
a form is read on the source as its author wrote it, never on the analysis's view, where an identity call around the
fields reads as its argument ([r4-452](#r4-452)): a form so wrapped keeps the base dispatch, table and refusal alike. A
request that holds such a form and is left to the base dispatch (no table, or an unconfirmed one) is refused at the
ask where an ownable read's receiver is not a collection literal; the base dispatch's
eligibility screen asks no such question, so its own refusals still stand.

**Reason.** The syntax screen refused such a form before (#5346). Lifting the screen alone left a read of the field to
the base dispatch, which reads it as an opaque selection: a guarded copy of a text field then took a host number with no
check. The table gives the form's field what a field named `p` owes; the refusal keeps the base's answer for every
receiver the table does not cover, which is #5346's residual.

**Source.** #5346 (page 110501, look 110536, repair 110621, decision 110628), 2026-12-14.

**Changed by [r4-581](#r4-581)** as a whole: a form is an object like any other, and its ask is never refused for the
name of a field.

### r4-519

**A method call whose callee stands in parentheses is read as the direct method call.**

**Changes [r4-452](#r4-452)** for a method call whose callee stands in parentheses: the view reads it as the direct
method call.

**Rule.** Through any number of parentheses around a method selector, the checker reads the call as the direct method
call (V30 §5). It preserves the receiver path, argument order, lazy defaults, source sites and checks. The call stays a
call. Identity substitution retains its place-slot exception. The front end and plan keep the source. The screen, the
call shapes, the analysis's view and the messages read the call through one function (`ungroupedCall`), so one store is
never read two ways. Other callees are unchanged.

**Reason.** V30 §5: parentheses group without making a value; `(x).contains(x.removeFirst())` is `false`, as
`x.contains(x.removeFirst())` is.

**Source.** #3706 (page 110616, look 110649, decision 110663), 2026-12-14.

**Bounded by:** a name alone in parentheses, `(f)(2)`, is no method call and keeps TSV028 (decision 110663 point 7).

### r4-522

**An add through a dict's `values` or `keys` is answered by its TSV067.**

**Rule.** An add whose receiver has TSV067 ([r4-474](#r4-474)) and whose store went into nothing, as one into or below
a dict's `values` or `keys` list does where every owner above that step holds only dicts (`storedIntoNothing`), is answered
by that compile error alone, past [r4-514](#r4-514)'s receiver gate. Any other add keeps the gate's answer.

**Reason.** V30 §16 and §40: a dict's `values` is a new list of copies, so the add is lost with it; with no definition,
its store reaches no item of the dict, and the refusal guarded nothing.

**Source.** #6567 (page 112492, look 112520, decision 112524, final review 113694, ruling 113743), 2026-12-15.

**Bounded by:** a store through a dict's list loses its own error beside TSV067 (#6788); a change through a set's
`first`, `last` or `random()` keeps its target and the refusal (#6567).
### r4-520

**A test of an identity call's result is read from the source: a call, so it narrows, proves and marks nothing.**

**Changes [r4-452](#r4-452)** for a test of an identity call's result: the route takes it, and reads the test from the
source, where a call proves nothing.

**Changes [r4-462](#r4-462)** for a test of an identity call's result: the route no longer declines it.

**Rule.** Changes [r4-452](#r4-452), whose view the analysis still reads for values (each call by its own argument),
and [r4-462](#r4-462)'s refusal, which goes. The tests of an `if`'s or a `while`'s condition and of a `switch`'s
subject, and the operands of every `and` and `or`, are read from the source through the view's map back, where an
identity call is a call: parentheses peel, and a call ends a condition's truth and is never a `null` literal or a path.
A tested operand of the source that holds a call the view reads (the call, or a node around it up to the arguments of a
call left a call or a `load`'s key and default) gives no guard key, no narrowing definition and no path to the route's
tests; its text is the tested operand's source text after peeling parentheses. A logical the walk reaches in a call's
argument is a tree of its own; as before, the narrowing index's walk does not enter a test, and a logical inside a
walked tree's span is not walked again, so one in an ask, a `say` or a button's text there stays unwalked.

**Reason.** V30 §13: a path is a variable followed by properties, fixed indexes or keys, or ones held in plain
variables; a call is none. Read through the view, a test of such a call proved and marked its argument, and the refusal
that stood in for V30's answer refused valid scripts. Leaving the call a call in the view lost each call's own type.

**Source.** #3856 part 1: design round 1 (comment 111309) and the coordinator's rulings 111328 and, on #6758, 111638,
2026-12-15.

**Bounded by:** a guard of an ordered comparison still marks a read of a direct path (#3079); V30 §11's widening of the
parameter by every call is still not modelled (#3856); a null check inside an ask, a `say` or a button's text within an
outer `and`/`or` checks nothing after it (#6762).

### r4-528

**A list joined into a parameter of a function called once uses one whole-list check for its items; its warning names the call.**

**Rule.** `p += [a, …]`, a statement of a function's body into a parameter `p` without a written type, uses the place's
one whole-list check for its items' obligations, and names the call in the store's V30 warning where the analysis
reports one. This holds only where: no parameter
of the function has a default; the source holds one call of it, live, dead or after `exit`, at a file's top level and
outside a default, a loop's head and a block, its arguments by position; its argument for `p` reads a `let` without a
written type whose value is a list literal of one primitive kind (whole number, number, text or boolean), with no other
store into that local and no store taking its value but the call; each item joined is a host value or a literal of that
kind; the join is the only store into `p`; and the place's contract is exactly a list of that kind, named by `p`. The
forms are read as the analysis reads them, a call of an identity function as its argument (#3856).

**Reason.** V30 §11: each call types such a parameter from its argument, checks a value the compiler cannot know where
the store runs, and gives one warning at the body site that lists the call. With one call every execution owes the same
check, so one ordinary check is right for each (fixed checks, F1); the other conditions keep the contract the analysis
gives over all calls equal to that call's.

**Source.** #2768 (design report 115787, "First independent change under F"; decision 115809 point 3), 2026-12-16.

**Bounded by:** two or more calls, a default, a seed or an item of another form, another store into the parameter or the
local, and a store copying the local are not this rule (#2768); a check that differs per call is #6305's; an identity
call's argument widened by its other calls (V30 §11) is #3856's, as everywhere the checker reads such a call.
### r4-526

**An add's root is also a loop variable, a written parameter of the function that registers its block, or a host global,
which owes no element check.**

**Changes [r4-493](#r4-493)** for a host global: an add into it owes no element check, and plans.

**Changes [r4-516](#r4-516)** for the declaration of an add's root: it can also be a loop variable, a written parameter
of the function that registers the add's block, or a host global.

**Changes [r4-517](#r4-517)** for a statement's add in a block a function registers, and for a host value as the
receiver: both plan.

**Rule.** Where no `let`, parameter of the add's own function or global holds the root of an add's receiver, its
declaration is, in this order: the variable of a `for` loop around the add; a parameter with a written type of the
function whose statement registers the block the add stands in; or, where the root is a host global, the host global.
A loop and a function are reached through blocks that statements register. An add into a host global, or into a part
of one, owes no element check: the add plans with the receiver's own member check (V30's warning `TSV043`, checked when
the script runs), as the global's `clear`, `remove` and index store do. A parameter without a written type added to in
a block its function registers stays undeclared.

**Reason.** V30 §14: a block shares the parameters and loop variables of the code that creates it. V30 §12: outside
data decides nothing and is not rejected at compile time; V30 §13: a value of unknown kind is checked when the script
runs.

**Source.** #3706 (page 115814, decision 115840), 2026-12-16.

**Bounded by:** a parameter without a written type in a registered block owes each call's own element (#2768, #6660).
A block an expression registers (`let t = timer(…) { … }`, a button's or a media handler whose value is kept) does not
reach its loop or function: an add there to a loop variable or a parameter stays undeclared, as before (#3706).
### r4-523

**Within the analysis bound, a call drops a narrowing only where it may run a store of the narrowed path.**

**Rule.** A call between a narrowing and a read is an event of the narrowed path where a function or file it may run,
through calls and file transfers outside block code, stores the path, a prefix or a part below it, or an index
variable in it, or holds an invalidation of a collection in it; and, where such a function or file exists, where it
names no callee. Such a store is live, in a callable ordinary code may run, other than the one that declares the
path's variable. Other calls keep the narrowing. Where finding those calls passes a fixed number of steps (the storers,
their callers and the call sites read), every call is an event, as before: V30 §13's analysis limit, a warning and the
check where the use needs one. The exact path's events read the same call sites. A block's
interference stays the handler veto's; the route query and the read signatures still take every call where another
callable stores the path.

**Reason.** V30 §13 keeps a check "while it can prove that the path still selects a value for which the check holds"
and drops it on "code that may run and change the path"; a call that runs no store of the path cannot change it. Every
call counted before, so a function that only says a line made the following `switch` miss a value (#6444).

**Source.** #6444, 2026-12-15.

### r4-533

**A conversion's `default:` written `null` plans: the result is optional, and the plan lets that `null` past the conversion's own check.**

**Rule.** At `toString`, `toNumber`, `toInteger`, `toBoolean`, `toDate`, `toTime`, `toDateTime` and
`toAbsoluteDateTime`, whose run takes only the result as a default, a `default:` that is `null` written in place,
parentheses and calls of an identity function aside ([r4-452](#r4-452)), is admitted. The result is the result type or
`null`, and the plan carries a check of that type at the call, which lets the `null` past the run's own check of the
default. Any other default that may be `null` (a read, a guarded read, a host value) keeps
[section-3-2-guarded](#section-3-2-guarded)'s rule, a selected host `null` its TSR058 stop.

**Reason.** V30 §13: "`default: null` makes the result optional." The run cannot tell a written `null` from a host
one by its value (#4911, comment 55159); a `null` written at the call is always the program's own, so the check at
that call lets no host `null` through (ADR 0021 rule 7.1).

**Source.** #4911; #5740's first reading, section 4 (comment 119738), and decision 119753; the identity call, round 1
on #7004 (comment 119986), 2026-12-16.

**Bounded by:** such a result stored into a written type without `null` warns (TSV041) and is checked at the store,
where V30 §18 gives a compile error, as for a read that may be `null` there (#7003).
### r4-529

**A handle's property of one type that is never `null` gives that type where the receiver holds handles alone.**

**Rule.** This bounds F19a (an access through a speaker or a handle is opaque and owes its own member check) for a
read of a handle's property: where the receiver decision of [r4-44](solver-and-work.md#r4-44), on the receiver's
completed kinds, finds handle kinds and no other kind but `null`, and the property has one type that is never `null`
on each of them by `HANDLE_MEMBERS` (`propertyTypeOn`), the read gives that type and owes no member check; so does the
property of a value a timer, a play or `showCamera` makes (`(timer async hidden 3 s).remaining`). Today these are a
timer's `remaining`, `elapsed`, `display` and `state`, media's `position`, `elapsed`, `volume` and `state`, and a
camera view's `placement`; a parameter's mark of several call sites is no other kind beside the arguments it stands
with. A message's `text` keeps [r4-467](#r4-467)'s rule, which looks only at the reference kinds. A kind without the
property, two types, a type
that may be `null` (a timer's `label` and `repeatDuration`, media's `remaining` and `duration`, #6946), a receiver
that may hold another kind, a store into the property and a speaker's member stay as before: opaque by F19a, with the
runtime's member check.

**Reason.** V30 §22, §27 and §37 give each property's type, and the runtime reads each from the handle's record with
that type (`timerProperty`, `mediaProperty`, `cameraProperty`, `messageProperty`), while the handle runs, after it
settles and after a restore or a fork; a store into one is checked against the table when it runs, so it never makes a
read give another type. Opaque, an add of a timer's `elapsed` was refused wherever it stood, and a timer's `remaining`
at a play's `endAt` or `repeat` too (#6886, #6829).

**Source.** #6886 (the first reading 118058, the coordinator's decision 118064, and 118534 on round 1 of #6956, which
keeps r4-467 for `text`, 2026-12-16), with #6829.

**Changed by [r4-549](admission.md#r4-549)** for stores: one into a property a handle can be assigned is judged by that
property's type and owes no member check.

**Changed by [r4-577](#r4-577)** for a member that the one kind of handle does not have, and a store into a property
that it only lets a script read, in a script without a type test: it is an error and no longer opaque.

### r4-540

**A store `old = fresh` of outside data into a parameter without a written type checks `fresh` against the family `old` holds before the store.**

**Rule.** Where the route's final refusal of one ordinary analysis is the check of such a store at its value, over all
its calls, and every fact below holds on the same answers, the store plans: before
it runs, each family the parameter's calls and default bring is tested on `old`'s value in turn, `fresh` is checked
against the first that holds, and where none holds the run stops there; with one family, `fresh`'s one check. The rest
of the script keeps every check, warning and error the route's other answers get (#7955). A family
is read from the core's answer at each value's occurrence (`valueContract`), one definite scalar family each, and from
the parameter's contract, whose `number` (one that can have decimals) makes each whole number of the parameter one
(V30 §11); the two agree both ways. The facts: one file, at most one identity call read as its argument and no other
identity call; the store the parameter's one, `fresh` a name read, grouped or not, that reaches a host value through
parameters without a written type alone, none tested, or a read of such a parameter that one store of such a name
alone reaches, with no test after that store proving the read (a test the store ends); the outside value in the
parameter's contract brought by the store or by those host reads alone; every call's argument and the default matched
both ways with the analysis's definitions (a call that never runs keeps the refusal where this walk meets it; a value
from a store in the function meets no such walk, and its script plans as any script with such a call does, without
the widening that call owes, #7492); each value a
literal of one scalar type, grouped, negated or joined by `+ - * / % < <= > >=` or interpolated, of reads of a `let`
of a written scalar type or of whole stores of such values alone, or of a written scalar global, each read untested
where nothing tests its variable or proved by its own test of one integer, text or boolean type with no store after
it; or a parameter without a written type of another function, untested and never stored, that passes its own values
on; the parameter read elsewhere only as a shown value or one last plain `return` of it, whose calls drop or show
their result. Anything else keeps the refusal.

**Reason.** V30 §11: each call types such a parameter from its argument and the value the compiler cannot know is
checked where the store runs, with one warning at the body site that lists the calls. Text, a boolean and a number are
told apart by the value itself; a whole number cannot tell `integer` from `number`, which the widening across calls
settles before the run. So the old value chooses the check and nothing is kept with the call: no frame, save or plan
format moves, and a value of no listed family stops before the store rather than reaching it unchecked.

**Source.** #2768: the design report (comment 124958), decision 124969 (one write form first), 2026-12-18; #7245's
first rows (decision 128515, ruling 129738): the test a later store ends and the default; the call that never runs
keeps the refusal where a supplier walk meets it (#7492, review 129959 on #7400), and a value from a store in the
function plans without its widening (ruling 131283 on #7400).

**Bounded by:** a copy of the parameter, a list of it and `fresh`, an add to such a list, a store in a block the
function registers, the edited parameter passed back to its own function, a load as a value, a cycle among the deciding
sources of untyped lets, and every value, test or use outside the list keep the refusal (#2768); an identity call
widened by its other calls is #3856's.

### r4-546

**A selected fallback's check takes each level's collections from the kinds that reach it.**

**Rule.** This completes [r4-484](#r4-484) for a value without a written type: at each level above a part that owes a
check, the check takes the collections the fallback rule requires there, or, where it requires none, those the
fallback's own values have there: a list, a set or a dict. Where neither names one, a list and a set are both taken, so a
deeper check is never dropped. A collection no deeper step assembles is checked whole. How the fallback is written, its
first cell or an index into its literal decides nothing.

**Reason.** Read from the literal's first cell, the check of `[h, [1]]` took a set where that of `[[1], h]` did not, so a
set was kept in a list's place, and the check of a list of dicts refused every dict.

**Source.** #7438, 2026-12-22.

### r4-548

**An operation whose kinds the runtime takes, but whose values it checks, owes no warning.**

**Rule.** This bounds `F16` (arithmetic and comparison obligations follow the runtime operator table) for the rows that
decide by value, those of a calendar duration: `*`, `/`, an ordering, and a date or a local date and time moved by one.
Where every pair of kinds the operands may hold has a row, by value or not, the operation owes no warning; the
runtime's own check of the value stays. Missing rows, possible nulls and unknown kinds keep their existing diagnostics.
A known value the row refuses stays a compile error: a fraction of a month, an ordering of months beside days, a date
moved by a nonzero exact offset. The result keeps its certainty: such a row still does not prove a parameter's use for
all its calls.

**Reason.** V30 §13: "A check of a value rather than a type … runs when the script runs; the compiler warns there only
where the maker can write something that lets it check now". A maker can write nothing for a calendar step, so its
warning stood on every correct one and could not be answered.

**Source.** #7833 (entry 8 of the reading, comment 145196, and the coordinator's decision 145257), with #3750 and
#6425, 2026-12-22.

### r4-559

**An add checked against its list's earlier items warns only where one of them may be of another kind at a path both
hold.** The check stays at every such add.

**Rule.** Where a list's items settle its element type when the script runs (#3706), an add gives `TSV078` only if
another live add of the list, itself in a later round, or its own `addAll` batch may put an item before its own whose
value at some path differs in kind from its own there. Kinds are read over all calls; an integer and a number are one
kind, `null` settles nothing, and a property one of the two never has is no such path. An add comes before another where
a live way from the list's `let` passes it. An add in another function or block than the `let`'s counts as before every
other, and every other as before it. The warning of the fixed check it replaces goes too, unless the add still owes a
check of its own type.

**Reason.** V30 §13: a warning says that the code may go wrong. The rule reads what the add's value and the earlier
items may hold, not how many adds the script writes or where. When another function's or a block's code runs is not
known, so it is taken as run.

**Source.** #6090, the exceptions list's row A07 (#7819, decision 144839), 2026-12-22.

**Bounded by:** a warning that stays need not mean a possible conflict. An outside value, a tested one included, and an
object that comes through a call count as of any kind; a batch's item counts as before itself, a one-item batch's too;
and kinds that differ between calls but agree in each call still warn (#6490, #2768).

### r4-560

**An added value lands in the written element type of its list or set, in whatever form it is written.**

**Rule.** The value of an `add` lands in the written element type of its receiver, and the list of an `addAll` in the
receiver's own written type, where that element type is written. A fallback, a `default:`, a parse and the cells of a
nested literal in the value read that type as they do in a whole store of the same value, and a cell of which no known
kind fits is the error's place, also in the literal of a fallback or a `default:`, in an add and a whole store alike.

**Reason.** V30 §18 and ADR 0021 rule 7.3 name a built-in's argument, "`xs.add(v)` takes the list's written element
type", among the places a value lands in directly. Until now only a list literal written straight into `addAll` was read
so (#6413).

**Source.** #6471, the exceptions list's row A14 (#7819, decision 144839), 2026-12-22.

**Bounded by:** a `+` whose operands mix kinds that the written type does not hold errs at the `+`, as in a whole store.
After a guarded left, a fallback or `default:` in an add keeps the requirement of the value it stands in for (r4-484),
narrower than the list's written union, until a proof under a guard decides it (#7438).

### r4-553

**A typed parse or a load at any place of an add's argument plans past the reader gate; the add carries its element
check at the call.**

**Changes [r4-498](#r4-498)** as a whole: a typed parse or a load at any place of the argument passes the reader gate.

**Changes [r4-493](#r4-493)** for rule 1's "no typed parse and no load at any node": both pass at any place of the
argument, as a fallback does.

**Rule.** A typed parse or a load in an add's argument passes the reader gate as a fallback does. A parse reads by the
written type it lands in directly, the receiver's written element included ([r4-560](#r4-560)), else by its default's.
A load of a literal key reads by the type its key declares, else by its default's: no list declares a key (ADR 0021
rule 6.2); one of a computed key gives an unknown value. At publication the add carries its receiver's element check at
the call as r4-493 says (a host global owes none, [r4-526](#r4-526)), or the gate's refusal stands there.

**Reason.** r4-493 kept these adds because a parse picks its default by a type the receiving element did not give it.
Now it does, so the check at the add neither stops a valid run nor changes the value.

**Source.** #5771, the exceptions list's row A08 (#7819, decision 144839), 2026-12-22.

**Bounded by:** an argument that holds a form with no complete operand row keeps its refusal (#5771).
### r4-556

**Returns that disagree are an error where no argument's type can choose between them.**

**Rule.** In a function without a written result type, a `return` whose known kinds do not fit the type another
`return` decided is V30 §17's compile error, which names the other's line, where the function is on this closed list:
each parameter is written `boolean`, `integer` or `string`; or each branch and loop chooses by plain tests: a name, a
boolean or a number literal, an ordering of two of these, or `and`, `or` and `not` of them, where each name is a
parameter of the function that only its calls fill and whose default, if it has one, is a boolean, number or string
literal.
A returned variable without a written type gives the type it was decided by, also where outside data was stored into it
(V30 §12: that store is checked), where a store of a value whose every kind is known, into it or into a variable copied
into it, proves that type. Every other function, a variable without such a store, a kind only a call's argument
brings or a test proves of outside data, and a function whose result may rest on code that cannot run (ADR 0021 rule
1.11), through copies and calls too and whatever else is stored there, keep the answer they had.

Apart from that rule, parentheses around a returned value, and an identity call, which is read as them (r4-452), no
longer give a type-selected `return` a false error (#8218). An equality may now get the same refusal as the plain
return when the offending return is grouped or is an identity call (#2768).

**Reason.** The result over all returns does not tell which returns one call's argument types reach (#2512), so a list of
what may choose would let each unnamed form (a type test in a called function, an equality, a test held in a variable)
give a valid script an error. On this list no argument's type chooses the `return`, read as rule 1.11 reads code: a call
counts as one that returns, so a helper that ends the script for one type is not seen.

**Source.** #8137: the first reading (comment 157546) and decision 157604, 2026-12-22.

**Bounded by:** two returned variables that both took outside data, a type test that has nothing to do with the returns,
a returned parameter and a function outside the list are #2768's (per call); an element stored and read back is #8217's.

### r4-562

**The type checker holds no objects query; a fold through a non-own read asks the place's own record.**

**Changes [r4-386](#r4-386)** for the objects query: it is gone, and the fold needs none of its own.

**Rule.** This changes [r4-386](#r4-386): the query for the objects a member's completed read holds is deleted. When the
fold of #1747 is built, it asks the place #7927 makes, not a second query beside it.

**Reason.** Only the query's own tests asked it, and an expected later use does not justify code nobody runs.

**Source.** Ruling 155117 on #8064, 2026-12-22; #8091, step 9.
### r4-558

**An operand the run checks itself, kept out by a possible `null` alone, gets the use's required check.**

**Changes [r4-444](#r4-444)** for an operand at a position the route plans past with `TSV078`: it gets the same decision
where a possible `null` alone keeps it out.

**Rule.** This extends [r4-444](#r4-444)'s decision, with all that bounds it, to an operand at a position the route
plans past with TSV078. Where every other kind the operand may hold fits the position and its row does not admit it, the
decision gives the compile error where a route brings the `null` without a check, and otherwise the warning that the
value may be `null`, with a plan and the run's own check. The refusal goes only where that error, or an error the
analysis has at the operand already, stands, or where the operand is planned past; a script stopped by a proved operator
error shows that error alone, as at every use. An operand the rows admit already, or one the route already plans past,
keeps its answer.

Where the answer is the warning and the operand may also hold outside data of a type nothing shows, that data's one
warning ([r4-551](admission.md#r4-551) rule 1) stands alone: the type test it asks for keeps the `null` out too. The
error stays the `null`'s, as V30 §13 excepts a value of unknown type only where its own `default: null`, or an unknown
value passed on as its default, brings the `null`.

The answer is the warning also where the value that brings the `null` is one of a closed list, read there or past a
copy, a property or a copied object: a selection or an element of a collection, an author function's result, an
`otherwise`, what a collection's `get` or `remove…` gave, or a choice's value. The items of these no longer tell a
`null` that a check or a store had already kept out, so the error would be wrong for a right script. A property of a
copied object warns too where the same read of its source, at the copy, has no proved `null`: the copy is answered as
its source. So a declared `T?` from outside that a branch or a loop stores into the source warns past the copy, where
V30 §13 asks the error; that error returns with the walk (#7927). The list goes when #5041 and #6833 are repaired
(#8356).

**Reason.** V30 §13 gives one answer for a `null` at a use, and the run checks these operands as it checks a `repeat`'s
count, so a script that replaces the `null` and then waits plays. Tied to the error that was made, no operand loses its
refusal in silence: a selection has a note of its own at its place that nobody sees.

**Source.** #8081 (the prototype review 159219, decision 159240, ruling 157978 on the block, the flag and the helper)
and #8294 (rulings 161895, 161971 and 162811 on the closed list, 165545 on outside data), 2026-12-23.

**Bounded by:** a conversion's value, a list operand, an operand that holds only `null` and one with another kind that
does not fit keep their own rules or the refusal. The decision has the limits it has at every use: a list's element
(#3269), a loop's variable and a use after an unrelated branch (#3855), and a call's argument whose `null` a loop or a
label brings back, as [r4-451](#r4-451) counts the call itself (#3854), warn where V30 asks the error; a use after a
store that replaces the `null` warns where V30 proves it (#6833).
### r4-561

**An empty part of a typed load's or parse's default takes any value where the place's own type there is one kind's.**

**Rule.** Where the default of a `load` or `fromJson` gives no value at a part, as at an element of `[]`, `set[]` or
`dict{}`, and the place the call lands in types that part, the call reads any value there and the store into the place
checks it. This holds only where the place's type at that part, and at each level below it that it types, is written, or
is of one kind (whole numbers and numbers are one, `null` aside) and carries no transfer mark ([r4-458](#r4-458)). Any
other keeps the refusal, and so does a part the default gives as `null` or as a value of unknown type.

**Reason.** V30 §13: `default: []` gives a list whose element type is not settled yet; §12: a value the compiler cannot
know is checked where a place of known type takes it. So `let xs = load("k", default: [])` and then `xs.add(1)` plays,
and a stored text stops at the `let`. A type joined from several stores or from all calls is wider than V30 §11 and §12
give one store or call: a helper that loads a list, joins its parameter to it and saves it kept `[1, "a"]` without a
word. A `decider` does not tell the two apart, since a joined place has one as well.

**Source.** #6048: page 161141, prototype review 162538, decision 162558; #8384: review 163337, ruling 163425; 2026-12-23.

**Bounded by.** Where the call is part of a list or set literal beside a part that types it, the check stands without its
warning (#7852). The refused helper, and two functions or branches that bring different kinds, are #2768's; lists that
functions join to `[]`, with no load, are #8276's.

### r4-565

**A field that some objects of a default give as `null` and others leave out is not known yet.**

**Rule.**

1. Such a field of a `load` or `fromJson` (`nullOrAbsent`) is an unknown value beside the default's own `null` (V30 §13
   and §15). The load keeps whatever is stored there; each use is checked, and a place that types the field takes the
   `null`.
2. Where the route refuses a program that has such a field at a construct it does not cover, its answer is the one with
   the field typed `null`, from a further analysis with an allowance of its own, the work before it recorded apart as
   #6463's (`routeOutcome`); an analysis that runs out of work refuses the program (`TSC012`), as the answer with the
   `null` would write it over a stored value (#7643). A stored value is then still
   read as `null` there, and a `save` or a second `load` of the key is checked against that type, so a compile error
   comes or goes with a line that may concern another key (#8488). A line that refuses a value not known yet causes it,
   such as a sum, or a parameter or a result without a written type. #2768 ends it, and nothing else may use the
   further analysis.
3. A `load` or `fromJson` of unknown result type whose default's value comes from such a field is such a line, unless
   it goes into a variable that takes any value: it would stop the script at a stored value of another type.
4. A `fromJson`'s field below an element of a written collection is never typed `null` so: the program stays refused,
   and no value the text holds is read as `null`. From a collection that may be empty, such as a dict filled key by
   key, point 2 holds.

**Reason.** Typed `null`, the field gave a stored score as `null`, and the next `save` wrote that over it. Whether a line
refuses the open field is known only when the analysis ends, and no kind already carried on can be taken back.

**Source.** #8305, decisions 164356 and 164521, rulings 166375 (the allowance) and 167230 (points 2 to 4) on #8434,
2026-12-23; decision 169472 on #7643 (work that runs out), 2026-12-24.

### r4-547

**An add's element settles over several calls where every call that may run gives it one known kind.**

**Changes [r4-495](#r4-495)** for an element whose kinds come from the calls' own arguments: it settles where every call
that may run gives it one known kind.

**Changes [r4-497](#r4-497)** for an element whose kinds come from the calls' own arguments: it settles where every call
that may run gives it one known kind.

**Rule.** In [r4-495](#r4-495)'s reading over all calls, the mark a parameter without a written type carries where more
than one live call runs its function (`singleSite`) counts as no kind: a level settles by the other items beside it, one
kind, integers beside numbers a number. Beside outside data the mark keeps the level unsettled. A call that never runs
brings no item. Publication is unchanged: no union, no collection.

**Reason.** V30 §11: "Each call types such a parameter from its argument". Where every call gives one kind, each call's
own type is that kind, so the one check is every call's and no call's check is to be chosen. Outside data decides
nothing (V30 §12), so the call that brings it may take another kind, which a check of the other calls' kind would stop.
An empty list brings no item to the loop that reads it. A later add that gives its call's result a second known kind
keeps the refusal. Another use of that result can still inherit the other call's kind: outside data stored whole in the
variable that holds it is checked against that kind, with or without this entry (#2768).

**Source.** #3706 (reading 143114, decision 143145, play 144377), 2026-12-22.

**Bounded by:** calls that give several kinds, `null` beside a kind included, and outside data beside the mark (#2768).

### r4-541

**A store into a shared place whose value a parameter without a written type brings is checked at the store where a call brings outside data.**

**Rule.** A store `place = p` in a function's own code, not a block's, whose place is a global or a seeded `let` (whole,
a part, or one cell `[p]`) and whose value `p` is a parameter without a written type, read whole or through `let`s
stored into nowhere else, is judged on the rows of every writer of its place and path. Each call of `p`'s function is a
row: parked where its entry may not run (ADR 0021 rule 1.11), a value's fact (outside
data alone or with `null`, `null` alone, or one definite family, a whole number a number where its contract holds one
and otherwise a fact only of a whole-number literal the source writes, signed or not)
or an unchanged copy of its caller's own such parameter, either from a call outside every function or from a whole call
with a path proof, or a gap; a call anywhere else (a block's handler), a call the program does
not name, or a read it cannot reconcile, is a gap too. A writer is parked, such a store with a path proof
and no gap in its parameter's rows, or an `=` store of a value with one fact; any other writer is a gap at
each path it may write at, above or below, two paths told apart by a property's name alone (#7978), and so is a
parameter whose copies come back to it or whose default is no known family or `null`.
A gap leaves the decision the base's answer. Otherwise the earliest store in source order that a known road or value
reaches decides the family, by its earliest known call (a seed with one family decides first). Only a decision made by a
call and not inherited from a written type, with each conflicting family first supplied by a call and no existing error
at the receiving stores, gives the call that disagrees with that earliest store an error (`TSV041`), once per call and
destination, naming the store its road reaches; where the function may be left before a store or before a call on a road,
or no chain of calls proved to run enters the function a road starts in, the store gets the check and the warning below
instead of that error (rulings 155604, 157912 and 159390 on #8042). The path
proof answers that a statement runs whenever its function is entered, or unless the function is left before it: by the
default of an argument a call leaves out (it calls, asks or is of a form the proof does not know), or, in a program that
holds a timer, media or button block in any of its files, at a statement the
script can wait at (a `wait`, a `say` that is not `instant`) or that may make a block due (a store into a part named
as a timer's `remaining` is), by the compiled plan's own answers, where a due block may end the session or
jump away (V30 §27). Any other conflict,
a seed's among them, stays the base's; and each store a road of
outside data reaches gets a check, before it runs, and one warning there listing its own outside calls, and in such an
unproved conflict the calls that disagree: against that family, a number where a road brings one or a parameter's
default is a fraction, admitting `null` where the place starts with it or a road or store brings it. A call's argument
gate into a parameter drops its `TSV078` where every running use of that parameter is such a checked store's value, an
argument that fills a parameter whose uses all are, or the start of an unchanged `let` copy whose uses all are. The
route chooses between its attempts on the base's answers; the decision then runs once, on the chosen answer, and a work
limit it meets refuses the script ([r4-459](stops-and-finishing.md#r4-459), #7643).

**Reason.** ADR 0021 rule 1.5: for a parameter without an annotation the check is at the store that requires the value,
only when it runs, with one warning there that lists the calls; rule 1.1 and r4-466: of two known calls of different
families the one that disagrees with the earliest store is the error (V30 §12). Completeness follows from the rows:
every writer, call and use has positive evidence, an exclusion from the one may-run answer (rule 1.11), or a gap, so a
family no row shows cannot reach the store; where
the decision reads a fact, a row or a region, it names the kinds it admits and gives anything else, a missing one
included, the gap, which leaves the base's answer.

**Source.** #7509: decision 135874, ruling 136062 after the owner's decision on #7542 (only calls, stores and returns
that may run decide running types, widening, optionality and checks), round 1 on #7598 (138120), the design round
(138171 on #7509), ruling 138187 (construction B, the base's answer first) and rulings 138429, 138796, 139122 and
139234 (the route's order, the take-outs, and the gap by default); which calls may run is ADR 0021 rule 1.11 (owner
decision 140125 on #7663, ruling 142402).

**Bounded by:** a value that is an expression of `p`, a compound store or a mutation, a capture in a block, a store or
relay under control the path proof does not admit (#7414's joint tests), an unseeded local (#6305), `otherwise` (#2768),
recursion, a seed whose existing check masks a known conflict, and every other form keep the base's answer.
### r4-554

**A read of a speaker's built-in field gives the field's type where the analysis names every speaker the receiver may be.**

**Rule.** This bounds F19a (an access through a speaker or a handle is opaque and owes its own member check) for a read
of a built-in field through a speaker's name, `speaker` in a message, or a value whose completed kinds are named
speakers and nothing else but `null` (`receiverOf`). The read gives the join of what the
field holds for each of those speakers, and owes no member check. V30 §37 names these types:

- a term and a name list: "A term holds text and a name list is a `string[]`, also before a copy of the player profile
  gives them";
- `gender`: "`gender` holds text in the same way, since every value it gives a meaning to is text";
- `alias`: "It is always text: a speaker without one reads `""`";
- `displayName` where the speaker has none of its own: "the engine joins the non-empty `title`, `firstName`, and
  `lastName` fields in that order".

V30 names no type for `title`, `shortTitle`, `firstName`, `lastName`, a `displayName` of the speaker's own, `color`,
`font`, `avatar`, `presentation`, `bubble`, `prose` and `defaultSaySkippable`. A read of one has what its stores leave:
`title` and `shortTitle` with each other's, as V30 has each return the other. Where a store took outside data, the
field's setter has checked it (`SPEAKER_FIELD_TAKES`): where that setter takes one type, as of every field with a type
above, the read has that type, and where it takes listed kinds, as of `font`, the read has those. A name, a title and a
colour have the outside data, and the read the check of its type; but `${...}` of a name or title owes none, since its
setter takes only what `${...}` shows (V30 §16). The setter of `bubble` and `prose` does not check what is in the
object: where a store of one took outside data in any part, every read of that field in the script stays opaque by
F19a.

Whether the field is there is the answer of the flow check of speaker properties, by V30 §37: the compile error where no
way to the read gives it, nothing where every way does, and the warning with the runtime's check (TSR017) where some way
may not. The same check warns where some way reaches a message that reads `speaker` with no default speaker set (TSR071).
Some forms warn although the field is there. A store through a value that may be one of several speakers is certain for
none of them, also for a read through the same value. A gender that supplies no default can leave a warning after a
later gender supplies one; setting the term itself on every way settles it. A warning can also stay where different ways
supply the same field through different sources, such as a term and its gender's default (#8376).

Opaque by F19a stay a receiver with a speaker the analysis does not name; a field of several kinds or with parts that a
store through such a receiver may write; a read through a value inside a speaker's block; and a read of several fields
that a test names, since narrowing follows one place. A term or `alias` that is text only by its default gets the error
in a variable declared with another type, but only the warning as an operand, a repeat count or a condition.

**Reason.** Opaque, each such read warned twice, of its type and of the field, also straight after `firstName: "Vera"`
in the speaker's own block, and a read whose operand needs a known type refused the script. V30 §13 has a warning
disappear where the code is certainly fine.

**Source.** #6576 with #6611's places: the prototype review (comment 149723) and decision 149739, 2026-12-22.

### r4-577

**A member that a handle never has is a compile error where the receiver holds handles alone.**

**Changes [r4-549](admission.md#r4-549)** for stores in a script without a type test: where the expression of a receiver
that no variable holds gives one kind of handle and nothing else but `null`, it gives the receiver's kinds; nonempty
literal text added to a timer's `display` is an error, and a warning where the code cannot run; and a store into a
property that the one kind of handle does not have, or only lets a script read, is an error, where it kept the member's
warning.

**Changes [r4-529](#r4-529)** for a member that the one kind of handle does not have, and a store into a property that it
only lets a script read, in a script without a type test: it is an error and no longer opaque.

**Changes [r4-489](#r4-489)** for a property that the one kind of handle does not have, and a store into one that it only
lets a script read, in a script without a type test: it is an error and no longer opaque.

**Changes [r4-467](#r4-467)** for an access through a receiver that holds handles alone, in a script without a type test:
a member that its one kind of handle does not have, a store into a property that kind only lets a script read, and an
index are errors and no longer opaque.

**Changes [r4-463](#r4-463)** for an access through a receiver that holds handles alone, in a script without a type test:
a member that its one kind of handle does not have, a store into a property that kind only lets a script read, and an
index are errors and no longer opaque.

**Rule.** This bounds F19a (an access through a speaker or a handle is opaque and owes its own member check) for a read
or a store whose receiver's kinds are handles and nothing else but `null`; a parameter's mark of several call sites is
no kind, as [r4-529](#r4-529) has it.

- **A property.** Where they are one kind of handle, a read of a property `HANDLE_MEMBERS` does not give that kind, and
  a store into one it does not let a script assign, is an error at the whole access, with the kind's code and the
  sentence the run gives.
- **An index.** No handle has elements, so an index is an error whatever kinds of handle they are.
- **The kinds.** A store's are asked where its path is resolved and again after its right side has run (V30 §5). A
  variable's key tells no call's result, no value written in place and no play's own handle in its blocks (V30 §22);
  where the expression gives one kind of handle and nothing else but `null`, it tells the kinds, and the store's property
  and value are judged as through a variable, also by [r4-549](admission.md#r4-549). A named shared place also has a check
  of its calls (#7509), which such a store has not: where one call of a function brings a number as `level` and a later
  one a text, `sound.volume = level` in it is an error at the later call, and `music().volume = level` a warning at the
  store, where the run stops.
- **A value that may be `null`.** So such a store in a block errs where its value may be `null` and no check stands
  inside that block, as `at 1 s { if loud { m.volume = level } }` with a `level` that one call passes as `null`: a
  block does not inherit the checks around it (V30 §13). Behind some tests before the block it only warns, as a store
  through a variable does (#8890).
- **The way out.** Where the receiver is a stable path from a parameter without a written type, the sentence names the
  type test around the use, as in `if x is messageHandle { … }`, for each kind of handle that has the property and a
  type name. A path that ends in a selection (`x.first`) is kept in a new variable first, and the test is of that
  variable: a test of the selection leaves a second read refused. A test counts only at the places V30 §13 lists, so
  one kept in a variable does not.
- **A type test in the script.** A script that holds a type test, `is T` in an expression or after `case`, wherever it
  stands and whatever it reads, keeps the answer it had before this rule: no error for a missing member, an index or text
  added to a timer's `display`, nothing judged at a store whose receiver no variable holds but a message's `text`
  ([r4-524](admission.md#r4-524)), and a refusal over all calls stays one. Which reads and stores a test covers is not
  answered here (#4479).
- **A possible `null`.** Where an expression tells a store's receiver, that it may also be `null` gets no message, as
  before: a null test narrows as a type test does (V30 §13), and which stores it covers is not answered here either
  (#4479).
- **In a function.** Such an error, and an object's, a text's or a list's missing member, is not refused as one over all
  calls: every receiver lacks the member, and each call's receivers are among them. One on a `null` receiver is still
  refused, since another call may bring a value.

What keeps its warning and the runtime's check: a receiver that may hold another kind, several kinds of handle at a
property (#2768), and a property V30 gives the kind that is not built (a permanent button's `disabled`, #1111). Without
any diagnostic, as before: a store through a call's result that may hold several kinds, since its call may bring the
right one (#2768), and a store through a member or an element of a literal written in place
(`[a, b].random().text = "A"`) or of a dict's `values` (`d.values[0].text = "A"`, #6816).

**Reason.** V30 §27: "Unknown handle members are compile errors when the handle's variable is initialized from `timer
async`, also through a copy of the handle"; §15 makes a read or store an error "when every receiver it can reach lacks
the property"; and ADR 0021 rule 1.11 checks code behind a parameter "that every call passes as `false`" as code that
runs. Opaque, the script only warned, or, where no variable holds the receiver, said nothing, and stopped at the line.

**Source.** #6536 with #6655 and #7871: the page (comment 165387), ruling 166102, the prototype review 177040,
decision 177067 and, for a type test in the script and a possible `null`, the design report 181422 and decision 181425
on #8804, 2026-12-25.

### r4-567

**A possible `null` at a range's end or as a load's key warns, and is no error yet.**

**Rule.** The run needs a number at each end of a range as it makes the range (V30 §6), and text as a load's key (V30
§25). Where the value there may be `null` by what the compiler knows, it warns, with `TSV010` at a range's end, as at a
`for`'s, and `TSV043` at a key; the script plans, and the run checks the value as it did. A range written in a `for` or a
`randomInteger` keeps its own rule. V30 §13 asks a compile error where no check stands on some route, but a warning for
an unknown value that may be `null` only by its own `default: null`: that error comes with the walk (#7927), and this
entry then ends.

The warning says what may be `null`, what the place needs, and that the Tease stops if it uses a `null` there. Unlike
other warnings ([Messages](../../DIAGNOSTICS.md#messages)) it does not say how to fix it, as each edit tried could break a
script that works: a test around the statement skips it, a copy before it moves the read, and a fallback of 2.5 for a
whole number is an error (V30 §18). It names no moment, as an end of a range may be read and the range never made
(`lim..upper()`, where `upper` ends the script), no line, as the run reports the first of two `null` ends, and no cause,
as nothing proves one.

**Reason.** Such a script compiled without a word and stopped for each player with nothing stored. The rule that gives
the error at other uses also refuses right scripts here, as it does not know which value reaches the place; a warning
refuses none.

**Source.** #8302 (decision 167232, the prototype 167980, its review 168217, decision 168226) and #8533 (the rulings
171184, 173032 and 173383 on the message), 2026-12-24.

**Bounded by:** at a range's end, a value of a kind nobody knows stays without a word, as `1..hostValue` or a property of
a loaded object (#6774), and so does a copy of such a value. A type test ends the stop but not the warning in a block,
and around a load inside its `default:`. A needless warning stands where a store or a check settled the value and
its read still holds a `null` (#6833), where a block or a function reads it, and for a load into a place that may be
`null` whose default is not (#8509); and, as the type of the place holds the `null`, at a fixed element beside one
(`[null, 8][1]`: a list or dict has one element type, ADR 0021 rule 1.3) and at a call of a function whose written result
type has a `?`, though its body returns `x otherwise 7` (V30 §17). When an edit is safe to name is #8615. When #6774
judges the ends of every range, it takes over that half of this rule.

### r4-575

**A start the analysis knows is `null` is an error where the input opens empty; one that may be `null` has no message.**

**Rule.** At a `prefill:` whose ask or `importText` opens empty on `null`, and at the `value:` of a typed field of an
`askForm` whose descriptor is written in place with its `type:`, a value that may be `null` is taken as one of the
position's own kind is. It is V30 §20's compile error where the read gives no kind but `null` and no call brings it,
where each live way to it stores a literal `null`, or where a type test leaves only the `null` of its written type. A
literal `null` or blank text there is V30 §20's warning instead. In a form with `onTimeout: "submit"` a field's start
that may be `null` warns, as the form then stops the script.

**Reason.** The run opens the input empty for each such value, so a refusal or a warning would name a fault no run has.
The error asks whether any other kind can arrive, not whether one store certainly wrote the `null`: two branches that
both store `null` leave no value to start with either.

**Source.** #6581, from the owner's decision on #4794 (2026-11-29; comment 140734), 2026-12-24.

**Bounded by:** a toggle's or a cycle's start, which may not be `null`; a blank text known only through a variable,
which opens the field empty with no error (#7439); a `null` given through a call that returns its argument
(`pass(null)`), which opens the field or prefill empty with no message; a descriptor in a dict or a variable, which the
form checks as it opens.

### r4-576

**Loads of a key without a declared type agree where one is proved to accept every value of the other; any other pair is an error, and a declared key's loads are not compared.**

**Rule.** A load accepts a stored value that it returns without a repair (V30 §25). So a property that every object of its
default has must be in the value, whatever its type, a host value's included. A property that only some of those objects
have, or that stands under a dict, may be missing: where its type is open, it takes every value and does not keep two
loads apart. By that reading each pair of loads is decided: one accepts every value of the other, or neither does and the
later load is ADR 0021 rule 6.3's error (`TSV041`). The error names both loads and the first property that keeps each
from accepting the other. Loads of a key that one load declares read the declared type, each with its own default's
properties below a written `object`, and those may differ; an undeclared load beside a declared collection of objects
does not yet repair each of them (#8239).

**Reason.** The comparison of a declared key's loads could only refuse the script, and "not proved" was refused where V30
gives an error. Reading "accepts" as a type check does, which passes an object without a listed property, would let
`{ points: hostValue }` agree with `{ name: "x" }`, though each load repairs what the other saved.

**Source.** #7861 and the box on two loads of #7996 (comment 151782), with the family and its runs in comment 181386,
2026-12-25.

**Bounded by:** two loads that a proof already ordered keep their agreement where one has a property that only some of
its default's objects have: `[{ a: 1, b: 1 }, { b: 2 }]` agrees with `[{ a: 1 }]`, though the first load takes a value
without `a` that the second repairs. Beside such a pair a further load that agrees with one of the two may go
uncompared with the other.

### r4-580

**A call of a method that only lists and sets have is read by that method's contract alone, which names the options it takes.**

**Changes [r4-492](#r4-492)** for rule 1's "no named one", at a method that only lists and sets have: a call may give the
options that the method's contract names.

**Rule.** The syntax screen judges such a call whatever its receiver, and gives the first of these errors that holds: a
named argument that the method does not take (`TSV022`), a number of positional arguments that it does not take
(`TSV020`), and an option that takes a property's name (`by:`) whose name is not written in the call as text (`TSV043`).
The analysis then checks the receiver, and what the options' values and the named property hold.

**Reason.** The method's name alone says which contract holds, so the creator is told what the method takes instead of
that the call is not supported. A property's name in a variable could not be told as misspelled (V30 §16).

**Source.** #9458 (the coordinator's answers, comment 197908) and #9470, 2026-12-30.

### r4-581

**A read of a field named like a built-in member is the object's own unless its receiver may be a value that has that
member.**

**Changes [r4-483](#r4-483)** as a whole: each read is resolved by its own receiver; no table is certified for a
request, no use of the value read is excluded, and no base dispatch or screen runs beside it.

**Changes [r4-518](#r4-518)** as a whole: a form is an object like any other, and its ask is never refused for the
name of a field.

**Rule.** Before a pass walks the program it asks, for each read whose step the name alone takes as a selection, a
dict's `values` or `keys`, a declared member or a `length`, what the receiver holds. Where none of its kinds but an
object has the member, the read is the object's own property; elsewhere the name's step stays. A place whose stores are
checked holds what admission admits there, so also where outside data is stored in it; any receiver has the kinds its
value may have anywhere. Where neither makes the read the object's, the value that arrives at the read decides, so a
test of it counts; a kind that is not known keeps the name's step. A receiver seen through a read not yet resolved
counts as an object once, where some read finds an object, and the next analysis confirms or drops it. A pass whose
receivers own other reads than it was made with ends there, and an analysis with those starts, on an allowance of its
own; the question itself is counted apart, up to an allowance of its own. A read enters at most twice, so the analyses
end, and one dropped after that keeps the name's step. A store below such a field goes where the read of that field
reads; no other question decides its place.

The tests, reads and stores of a `first` or `last` of one place and path have one answer, also where scripts write that
path in two ways, as `xs[0].first` and `xs.first.first`: it is the object's own only where every one of them sees an
object there. A test around one of them refines the value read there and never decides which field a store reaches. The
receiver of an add has an answer of its own, as the add is held to its list's element type where it stands. So has a
store below such a name of a parameter without a written type: the parameter's admitted type alone gives it, so what
the store owes never depends on what reads the field, and it counts for the reads' shared answer. Every other such name
has the same key either way, and an answer for each read.

A read that keeps the name's step of a selection may give an element or, where its receiver may be an object, that
object's own field, which stays unknown. A test of the read is a test of both: what it leaves of an element's kinds it
leaves of the field's, and a store to either, by a statement, a call or a block, ends it. A store below such a read
stands at the element, and may instead have changed the object's field: a read or a copy of that field, where its own
receiver is an object, takes the part the store names as unknown too.

**Reason.** The runtime reads an object's own field of any name as its property (V30 §§12, 13, 15; ADR 0021 rules 1.3,
1.4, 5.4). A table for the whole request gave one read that it could not place, or one use that it did not list, a say
over every other: right scripts got false warnings, lost errors or did not compile. #3979's design chose it for its
cost on long chains; taking an unresolved receiver as an object first makes the number of analyses independent of the
length of a chain of such fields, but not of how often lists and objects take turns in it. The property a store changes
is the one its path names (V30 §15), whatever a test before it proved: with an answer for each read, a store and a read
of one field could take two keys, and neither saw the other.

**Source.** #9605 and #5346 (the coordinator's rulings 203314 and 203571 on the builder's plan 203560; what a test holds
of, #9632's review 204291 and ruling 204297; one answer for a field, #9659's design report 205120 and ruling 205125; a
store into a parameter without a written type, #9659's review 206412 and ruling 206419), 2027-01-01.

**Bounded by:** a script with such a field has its field's types to check, so its analysis can be larger than one that
read the field as a list's, and a script just within the work limit can pass it. A `first` or `last` of a place that may
also hold a list keeps the name's step under a test that proves an object, where another read or a store of it stands
outside such a test. A read that keeps the step of a `length`, a dict's `values` or `keys` or a declared member takes no
test of its own path (#9652). A variable that takes such an unknown value without a written type has no type of its own,
so a later store into it is not checked (#9695).

### r4-582

**`askChoices` takes the rows of `askChoice` for its buttons; its answer is a list of what they return, and its `prefill:`
is a list, or `null`, of any values.**

**Changes [r4-505](contract.md#r4-505)** for `askBooleans`: it is gone, and with it the one ask whose question took text
alone; `askForm`'s arguments and a tag query's lists keep that entry.

**Rule.** A button's text, value and background, and the option that stands alone, are judged at `askChoices` as at
`askChoice`. The answer is a list whose element joins what the buttons return. Buttons that return values of more than
one type are taken where `askChoice` takes them (the closed list of places with a written type, here a list's), and
refused elsewhere. `prefill:` takes a list or `null`, judged by the shared argument-kind table; an element may be of any
kind, as one that no button has checks none and is no fault of the run.

**Reason.** V30 §20: the same option forms, and the list of checked values. One set of rows keeps the two asks' buttons
from drifting apart (the owner's wish, 30 December 2026).

**Source.** #1111 (the coordinator's answer 207682 on the builder's report), 2027-01-01.

**Bounded by:** a loop straight over such an ask, or an object that holds it, keeps its refusal where its buttons return
values of more than one type; a list of more than one type written in place as `prefill:` is refused as any list of more
than one type without a written one.

### r4-584

**A dict's button answers a choice with text: surely where the dict is written in the ask with entries, not where the
dict is surely empty, and else as a possible answer that the store checks.**

**Rule.** The key is text, whatever the entry holds. Beside buttons of another type, a dict written in the ask with
entries gives V30's error for two types. A dict whose number of keys is at most 0 where it is read gives no answer. Any
other dict gives a possible one: the store that takes the answer warns once and checks it, and a place without a written
type keeps the other buttons' type. The bound starts at the entries a literal writes and follows the stores that reach
the read, copies, arguments and results: one more for a store under a key, one less for a removal, 0 after a `clear`,
the largest where ways meet, and none where a loop adds or an effect is not followed.

**Reason.** The items of a value do not say that a dict is empty, as a removal leaves each entry possible. Read from
them, an emptied dict gave the error, and a key reached a whole number's place without a check.

**Source.** #1111 (the design report 208350 on #9793 and the coordinator's ruling 208374), 2027-01-01.

**Bounded by:** a filled dict that the ask does not hold in place gives the warning where V30 has the error (#9796).
