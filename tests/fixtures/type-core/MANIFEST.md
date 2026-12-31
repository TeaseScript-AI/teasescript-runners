# The core's compact fixture (M4 steps S0, S6, S6b and S8)

Opus, 2026-10-24, builder for M4 step S0 (lead Fable): the
port plan's S0 (a) and (b) (`../checkpoint-9/port-plan/PLAN.md` revision 4, its S0 row and "Host globals"). S4
commits the fixture with its test as `tests/fixtures/type-core/cells.jsonl`; nothing here is in the repository.

## The code after a `while` that no `break` leaves (#3978)

The #3978 builder (Opus) edited 2 records of `cells.jsonl` by script to the core's record, alike in four modes, by
V30 §13 ("After a `while` that no `break` leaves, the compiler knows the opposite of its condition"):
`cp9-cells/3b/review-early/n9-while-false-exit`, a count after `while n == null { n = 1 }`, now expects `valid`, its
warning and null check gone; `cp9-cells/3b/forms/while-false-exit`, a count after `while n != null { n = null }`,
keeps its compile error without the `requiredCheck`, as `n` is proved `null` there. Today's checker refuses both
earlier, at the store of `null` into `n` (TSV041). Only `outcome`, `diagnostics` and `checks` changed.

## An object's own field named like a member (#3979, #2009)

The #3979 builder (Opus) edited 4 records of `cells.jsonl` by script to the core's record, alike in four modes, by
F11's amendment (#2009's ruling 8801, r4-483): a local object literal's own field named like a built-in member is
read as its property. `cp9-cells/F11/named-length` and
`cp9-cells/r44/own-selector/{own-first-display,own-last-count,own-random-typed-copy}` now answer as their siblings
with a field of another name (`ordinary-*`): `valid`, or the compile error at the count or the written store, in place
of the member-read warning and its checks. Only `outcome`, `diagnostics` and `checks` changed.

## A fallback after a left that is never null (#3976)

The #3976 builder (Opus) edited 7 records of `cells.jsonl` by script, each edit stated by V30 §18 (the fallback runs
only where the left is `null`, so a left that is never `null` gives the value alone; TSV062 is a `static` warning):
`cp9-cells/3b/review-late/fallback/{literal-nonnull,nested-dead,nested-unsupported,non-null-first-fallback}` and
`cp9-cells/3b/r431/indirect-preserving/otherwise-null` lose the null check and its warning at the `repeat` count, gain
TSV062 at each `otherwise` whose left is never `null`, and become `warning`; `cp9-cells/r46/m3/astra-m3/fallback/nonunion-context`
loses the runtime-checked store of `1` into `integer`; `cp9-cells/s4/followup/temporal/year-string-fallback` gives the
store of a year into `string` its compile error (rule 1.1) in place of a check. Today's checker gives TSV062 at each of
these sites, and also at `otherwise 2` and `otherwise 4`, whose left can be `null`; it plans `literal-nonnull` and
`nested-dead` with no check. Only `outcome`, `diagnostics` and `checks` changed.

## A known calendar amount that would not stay whole (#4914)

The #4914 builder (Opus) edited 3 records of `cells.jsonl` by script to the core's record, alike in four modes:
`cp9-cells/r4/calendar-invalid`, `cp9-cells/F16/matrix-calendarDuration-divide-number` and
`cp9-cells/r46/m3/astra-m3/operator/scale/calendar` scale or divide a known calendar duration by a known number to a
non-whole amount, and now expect `compile-error`, the static TSV043 at the operation in place of its warning and check
(V30 §35: "`1 calendar month * 1.5` [is an error], at compile time when the values are known"). Today's checker gives
TSV043 at the same site with the same sentence in all 3. Only `outcome`, `diagnostics` and `checks` changed.

## A copy's type without its strictness (#4262)

The #4262 builder (Opus) edited 13 records of `cells.jsonl` by script to the core's record, alike in four modes, by
V30 §12 (owner decision of 2026-11-28): a copy takes its source's type but not its strictness, and narrows within a
union. Five store a fraction into a copy of a written `integer` or `integer[]`, which widens the copy: each now expects
`valid`, its written-target error gone. Six store text into a copy of a written `integer | string` that holds an
integer: each now expects `compile-error`, the written-target error at the store. Two store an integer into a copy of
a union whose member the compiler cannot see (a store in a called function, a function's result chosen in a branch):
each now expects `warning-runtime-check`, the written-target warning and its `copy-type` check at the copy. Today's
checker gives the same answers, except no diagnostic for those two. Only `outcome`, `diagnostics` and `checks`
changed. The records: `cp9-cells/A4/written-copy`; `cp9-cells/A7/written-source-retained`;
`cp9-cells/guard/copy-written-source`; `cp9-cells/r42/early-copy-some-fit`;
`cp9-cells/r46/m3/{written-union-copy-direct,written-union-copy-field}`;
`cp9-cells/r46/m3/{written-integer-copy-direct,written-integer-copy-property-store,written-integer-copy-literal-field}`;
`cp9-cells/r46/m3/nested-list-type-written`; `cp9-cells/r46/m3/verify/A4/integer/literal`;
`cp9-cells/r46/m3/verify/A4/integer | string/{direct,literal}`. It removed `cp9-cells/r46/m3/verify/A4/integer/direct`,
whose source, cells and answer `cp9-cells/r46/m3/written-integer-copy-direct` repeats (the test review of #4722).

## A dict's keys as text (#4502)

The #4502 builder (Opus) edited 1 record of `cells.jsonl` by script to the core's record, alike in four modes:
`cp9-cells/s4/followup/emptiness/keys-first`, `repeat d.values.first.keys.first {}`, now expects `compile-error`, the
integer-use error in place of its warning and check: a key read through `keys` is text, as certain as its dict
(V30 §40), and a repeat count of text is V30 §12's compile error, which today's checker gives (TSV011) at the same site.
Only `outcome`, the integer-use diagnostic's class and `checks` changed.

## A read of a known empty list (#3748)

The #3748 builder (Opus) edited 7 records of `cells.jsonl` by script to the core's record, alike in four modes: each
reads `.first`, `.last` or `.random` of a binding whose kept initializer is an empty list literal, and now expects
`compile-error`, the static TSV043 at the read beside its member-read warning, in place of `warning-runtime-check`
(V30 §16: a compile error where the compiler can prove the list empty). Today's checker gives TSV043 at the same site
with the same sentence in all 7. Only `outcome` and `diagnostics` changed. The records: `cp9-cells/C6/{last,random}`;
`cp9-cells/guard/open`; `cp9-cells/r46/guard/selection-empty-check-preserved/{guarded,counterpart}`;
`cp9-cells/3b/collection/empty`; `cp9-cells/3b/review-early/n1-empty-collection`.

## A message's `text` (#3104)

The #3104 builder (Opus) edited 1 record of `cells.jsonl` by script to the core's record:
`cp9-cells/review/message-property`, `let observed: string = handle.text` of a say value's handle, now expects `valid`,
with no diagnostic and no check, in place of F19a's member warning, its written-target warning and their checks. A
message's `text` is text ([r4-467](../../../docs/specifications/type-inference-accepted-record/contract.md#r4-467);
V30 §37: its one property, `text`, reads the message's current text). Today's checker gives no diagnostic there. No
other record changed.

## What a `switch` case knows (#2674)

The #2674 builder (Opus) edited 10 records of `cells.jsonl` by script to the core's record, alike in four modes.
V30 §32: "the block of `case is T` knows the type `T`, the block of `case is not T` what remains without `T`, and a `case
null` block knows `null`"; a value case's literal gives no fact of its own. Eight read the switched variable in a value case's block, which
the records had narrowed to the value's kind: each now expects the read's own error, as the same read gives outside the
`switch` and under an `if` of the same equality (no test that guards it: ADR 0021 rule 1.10 speaks of "a type test"). Two read it in a
type case's block, which the records had not narrowed: each now expects `valid`. Only `outcome`, `diagnostics` and
`checks` changed. No other record changed. The records: `cp9-cells/3b/switch/{whole-2,whole-2.0}`;
`cp9-cells/3b/review-early/{astra-r3-fence-2,a4-number-case-3,a4-number-case-3dot0,a4-number-case-3e0}`;
`cp9-cells/3b/review-early/{a4-number-case-plus3,a4-text-case,n9-switch-type,n9-switch-negative-type}`.

## The all-path product's held rows (#4440)

`all-path-product-held.json` holds, per name of a source of `tests/helpers/type-core/all-path-product.ts`, the rows
the candidate route does not answer as V30 says: each with its issue or ruling, and the route's answer in `judge`'s
words. #4440's builder made it by judging the helper's whole product at `main` `4a5538a328` and at the change (its
narrow form, ruling 45188), and judged it again on the change's merge base `fee3a7d24c`: 1,292 #4108, 90 #4251, 86 #4545 (a copy or a store of the proved
value), 18 #2983, 18 #4236, 6 #4482 and 6 by ruling 43773. A held row a later change makes answer as V30 says leaves the
file: #4545's change made 68 of its 86 answer so (48 copies and 20 literal stores); #4251's made its 90 and the 2 element
rows of a fixed sibling store in a loop (one #4482, one ruling 43773), leaving 1,356 rows; #5318 (#3978) made 8 #4108
rows answer so, the binding's and the property's join E number then a loop exit E number (#5517), leaving 1,348.

## A loop's store whose way never reaches the read (#4251)

The #4251 builder (Opus) edited 1 record of `cells.jsonl` by script: `cp9-cells/3b/review-early/loop-breaking-break` no
longer expects the integer-use warning and null check at `repeat n`. Its store `n = null` is followed by `break`, so no
way from it reaches the read (V30 §13, ADR 0021 rule 5.5) and the entry proof holds there. Its sibling records
`…/loop-breaking-before`, `…/loop-breaking-after`, `…/loop-breaking-continue` and `…/loop-breaking-nested` are unchanged.

## A store that reaches a read alone (#4545)

The #4545 builder (Opus) edited 1 record of `cells.jsonl` by script, as the plan's acceptance ruled:
`cp9-cells/3b/review-early/a4-two-sibling-element-events` no longer expects the integer-use warning and null check at
`repeat xs[i1]`. `xs` holds `[1, 1, null]`, no `number` place, and the store `xs[i1] = 1` is the only one that
reaches that read (V30 §13). `repeat xs[i0]` keeps its warning and check.

## A whole-number use before the store that makes its place a number (#2884)

The #2884 builder (Opus) edited 43 records of `cells.jsonl` by script (O4 lead 2's ruling): each reads an unwritten
variable, a property of one, or a loop variable over a list, at a whole-number use before a store that can make it a
non-whole number. Each now expects the compile error at that use, in place of `valid` (`F17a/lazy`: of its warning). ADR 0021 rule 1.2, the owner's decisions of 2026-10-27:
"A read of a `number` place is a `number`, wherever the non-whole value comes from and also before the store that
brings it", and "a `number` there is a compile error". The records come from #1023 (2026-10-24) and encode the earlier
reading, a read before the store keeping `integer`. Today's checker gives the same code at the same site in all 43.
Only `outcome`, `diagnostics` and `checks` changed. No other record changed. The records:
`cp9-cells/F1a/startup`; `cp9-cells/F17a/lazy`; `cp9-cells/F27a/snapshot`; `cp9-cells/L1/no-label`; `cp9-cells/L2/label-before-D`; `cp9-cells/L5/fallthrough-only`;
`cp9-cells/L6/{forward-from-block,forward-from-function}`; `cp9-cells/O4/representative`; `cp9-cells/O6/call-after`;
`cp9-cells/O12/captured-local-reset`; `cp9-cells/O14/representative`; `cp9-cells/P7/{literal-condition,repeat-zero}`;
`cp9-cells/S3/integer-snapshot`; `cp9-cells/W11/many-owners-before-calls`; `cp9-cells/W16/prefix-lists`;
`cp9-cells/X1/live`; `cp9-cells/X4/fallthrough`; `cp9-cells/X5/body-definition`; `cp9-cells/X6/no-event`;
`cp9-cells/guard/{declaring-owner-only,other-owner}`; `cp9-cells/r42/block/{helper-ordinary,plain-control}`;
`cp9-cells/r42/dead-owner-control`; `cp9-cells/r422/{for-empty/held,for-nonempty/held,returnability/base}`;
`cp9-cells/r422/{speaker-start/called,switch-text/distinct,transfer/computed}`;
`cp9-cells/r46/m3/astra-m3/{boundary/none,boundary/plain-label,global-default/startup,handler/False}`;
`cp9-cells/r46/m3/astra-m3/{iteration-snapshot-control,ownership/False,transfer/registration/True}`;
`cp9-cells/r46/m3/{callee-boundary,strong-reset}`; `cp9-cells/review/{get-default-skipped,prefix-order-integer}`.

## A written type's null at an unchecked use (#2888)

The #2888 builder (Opus) edited 2 records of `cells.jsonl` by hand to the route rule's compile error TSV011 at the
repeat count, its check replaced by the error (ADR 0021 rule 1.9; accepted record r4-460):
`cp9-cells/r7-bugs/m2/host-local`, `let amount: integer? = hostValue`, whose store of host data lets the written type's
`null` in, and
`cp9-cells/r7-bugs/m2/host-parameter`, whose parameter written `integer?` its body reads by that type (the writer the
parameter's declaration). Today's checker gives TSV011 at both, that `amount` must be checked for null. No other record
changed.

## A written parameter's read in its body (#2806)

The #2806 builder (Opus) edited 1 record of `cells.jsonl` by hand (O4 lead 2's round 10 ruling: inside a function's
body, a read of a parameter is answered by its written type as far as that type spells, never by the function's calls
or default). `cp9-cells/r7-bugs/m2/host-parameter`, `function task(amount: integer? = hostValue) { repeat amount {} }`,
now reads `amount` as its written `integer?`, not as the default's unknown value: the repeat count's warning keeps its
place and class with the `member` context, and its check is a `null-check` against `integer` in place of an
`integer-check`. Today's checker gives TSV011 there, that `amount` must be checked for null. No other record changed.

## A function's written result travels to its copies (#2378)

The #2378 builder (Opus) edited 2 records of `cells.jsonl` by hand: `cp9-cells/r42/early-copy-some-fit` and
`cp9-cells/r47/A7/whole-stored-later-field` expect `valid`, with no diagnostic and no check, in place of a `later`
warning and a check against `integer`. In both, `copy` (or `copy.n`) is a copy of `chooseValue()`, whose result is
written `string | integer`, so the copy holds that type (the owner's decision of 2026-11-12, V30 §12) and the store of
`2` fits it. No other record changed.

## A guarded argument through an identity function (#2493)

The #2493 builder (Opus) edited 11 records of `cells.jsonl` by hand (the lead's R34): each passes a value narrowed by a
type test through a function that returns its parameter, and now expects the analysis's record, `valid` with no
diagnostic and no check, in place of a run-time-check warning and its check. The analysis reads such a call as its
argument in parentheses (accepted record r4.452), so the guarded mark travels as through parentheses
([section-3-2-guarded](../../../docs/specifications/type-inference-accepted-record/contract.md#section-3-2-guarded)).
V30 §17: "A returned value that depends on a parameter without a type follows each call". Each new record equals, in
four modes, the record of the same source with the helper's calls written as text parentheses, which the set expects
for a direct guarded read (`cp9-cells/r46/guard/branch-is/guarded`). The records:
`cp9-cells/r46/guard/{result-identity,continuation-composed-transfers}/guarded`;
`cp9-cells/r46/m3/astra-m3/{guard-result,guard-call/identity,guard-root-copy}`; `cp9-cells/r46/m3/guard-root-copy`;
`cp9-cells/r46/m3/sol-m3/{guard-call-24,guard-runtime}`; and
`cp9-cells/r46/m3/sol-m3b/{guard-return-12,guard-return-13,guard-result-member}`. No other record changed.

## A loop's write that a break follows (#2025)

The S10 builder (Opus) corrected one record of `cells.jsonl` by hand: `cp9-cells/3b/loop/break/changed` expects
`valid`, with no diagnostic and no check, in place of a `loop` warning and its null-check. Its loop writes `n = null` and
then leaves by an unconditional `break`, so no round starts with that value, and the use reads only the tested `n`.
V30 §13: a loop's start accounts for the values an earlier round left, and a write drops a check only when the written value
can make the check false. `cp9-cells/3b/loop/break/changed`'s two controls, without the `break` and with it under a
condition, are rows of the cells test. They pinned the warning as the sign that a later round starts with the `null`;
since #2497 they are the loop entry's compile error, which the text asks (V30 §13: no check in the round before the
use). Today's checker refuses all three sources at their `null` stores, since it infers `n` as an integer (TSV041).

## A `null` that reaches a use through a loop or a block body (#2497)

The #2497 builder (Opus) edited 7 records of `cells.jsonl` by hand to the text's compile error TSV041 (V30 §13, the
accepted record's r4-451), each with no check left: `cp9-cells/3b/loop/after/changed`,
`cp9-cells/review-early/loop-breaking-after` and `…/loop-breaking-nested` (an earlier round's `null` reaches the use,
the writer that store); `cp9-cells/3b/bodies/timer`, `…/button` and `…/media`, and
`cp9-cells/review-early/n7-handler-no-inherit` (a block body's start carries a `null` item: no writer, the block the
statement registering it). The current checker errs on each. No other record changed.
`cp9-cells/3b/review-late/copies/back-edge` and `…/copies/entered-label` keep the text's error as their record and are
held: a copy's certificate asks only the forward route, so its source's `null` through an entry leaves the check (the
accepted give-up in r4-451).
`cp9-cells/3b/review-early/a3-kinds-only-box` is no longer held under the corridor reason; its record is unchanged. Its
program holds the route rule's default, and R2.2 takes its loop's entry there (r4-451): the loop is reached, and the
round's store and the use stand at it.

## F18's call-site snapshot (#1072)

No record changed. `heldBack` releases 11 of the 32 `cp9-cells/s9b/f18-held/…` records: `named/*` (10) and
`computed-key/integer-default-control`. It still holds:
- `copy/*` (18): a copy of a written type as the receiving context (PR #1051), awaiting the A4 receiving design;
- `copy/scalar-json-host-value/*` (2): `files: true` is outside the slice, and their text operand's warning is C13's;
- `computed-key/null-default`: N3's required check (S10).

## A fallback that is never used (#1072)

The #1072 builder (Opus) edited 20 records of `cells.jsonl` by hand: each gains the warning TSV062 (V30 §18) as a
`static` warning at the current checker's site, from the operator of the first `otherwise` whose left side is never
`null` to the chain's end, and a `valid` record's outcome becomes `warning`. The records: `cp9-cells/F17a/otherwise`
and `…/lazy`; `cp9-cells/C10/otherwise`, `…/union` and `…/null-fallback`; `cp9-cells/r4/null-otherwise`;
`cp9-cells/guard/{fallback-compatible,fallback-incompatible,direct-written-union,no-written-union,null-fallback,string-fallback,non-null-direct-family}`;
`cp9-cells/r46/m3/astra-m3/fallback/{null,1,"word",union-context,nonunion-context}`; and
`cp9-cells/s4/followup/temporal/{year-string-fallback,year-fallback-written-union}`. Each warning's site is the
current checker's (compared record for record); no other record changed.

## One member warning per access (#1469)

The #1469 builder (Opus) edited one record of `cells.jsonl` by hand: `cp9-cells/r42/store-mixed-unknown-property`, a
store into an object or host data, loses its second member-read warning at `target.other` (context `unknown`) and that
warning's null-check, since one access owes one warning and check for its unknown kind. No other record changed.

## Rule A2 where the copy meets the place (#1249)

The #1249 builder (Opus) edited 10 records of `cells.jsonl` by hand, with no set revision yet: a property only copies
of whole objects bring errs at the copy or store that brings the other type, read or not, without a `related` site.
The four `cp9-cells/s4/s6/owner/bound/record-kind{,-read}/{literal,insert}` records and the six
`cp9-cells/r42/copy/{unread-field,first-read-after-conflict,first-store-after-conflict,access-before-later-copy,store-control,literal-control}`
records now hold one compile error at `b` in `[a, b]`, `xs.add(b)` or `c = b`. No other record changed; no record
has `related` any more. The set's next revision carries the same.

## A call on a handle judged by its kind's methods (#3966)

The #3966 builder (Opus) edited 2 records of `cells.jsonl` by script to the core's record, alike in four modes, by
r4-489 (the coordinator's ruling 76463 on #3966). `cp9-cells/r46/m3/astra-m3/get-extra/timer`, `x.get(0, default: 0)`
on a timer, now expects a compile error at the call (TSV034), as V30 §27 gives a member a handle lacks.
`cp9-cells/review/timer-method`, `let observed: integer = handle.stop()`, loses the member-read warning and the
handle's null check: `handle` is a `timer async` value, which is never `null`, and nothing else is stored into it, so
the receiver is surely a timer, which has `stop()`; its written-target warning and copy check stay. A receiver that
can be `null` keeps its own diagnostic there: `h.stop()` after `let h = null` and an arm storing a timer, and on a
`timer?` parameter, each give ADR 0021 rule 1.5's null error (`type-core-candidate-handle-values.test.ts`). Only
`outcome`, `diagnostics` and `checks` changed; the script is in #3966's evidence (`build/records/`).

## End offsets (M4 step S6, `S6-CARRIERS.md` revision 5, its step 0)

Opus, 2026-10-26, builder for M4 step S6 (lead Fable; the lead's answer 4, option B). Both files are regenerated from
the same pinned set revision `1de3570831c7bc4b…` (deferred `79a837a06da38169…`) with Sol's extended tooling, so every
compact site now carries its exclusive `end`. The tooling is `convert.py` `ba04601abfc9e012…` and `verify.py`
`9a5b8e73c7bd46f9…`, and the method and command are in the research `MANIFEST.md` (`4991fb45a36d40ef…`, "To
regenerate S6's committed fixture").
- `verify.py --preservation` passes for both files, against the set's own records: every diagnostic, check and N10
  writer span, starts and ends.
- Removing only the new `end` of each diagnostic and check site gives back the previous bytes, record for record:
  1,913 of 1,913 gate records (`b9ddd0fd…`) and 9 of 9 deferred records (`f6db26a8…`). The N10 writer spans carried
  their ends before.
- The converter rewrote the same 197 gate records (193 prefixed files and the four collection records) and the same 2
  deferred records.

## Refresh to the set's revision r481 `8992e5c3…` (M4 step S8)

Builder for M4 step S8 (lead Fable). `cells.jsonl` is regenerated from the set's revision r481
`8992e5c3e81dd74b…` (2,013 gate records; the notes `revision-r481-changes.md`) by the commands of the S6b refresh below,
with the set's tooling as r481 published it: `convert.py` `25a3b7152cd55fe8…`, `verify.py` `3ff9a41683540cc2…`,
`collection-rewrites.json` `981e40ee…`. `cells-deferred.jsonl` is unchanged (`77b11b86eae67cf7…`, 9 records).
- `verify.py --preservation`: 2,013 of 2,013 gate records the same, every diagnostic, expression, obligation, check
  and N10 writer span.
- Against `81b3a0c4…`: 32 records added, 5 changed, none removed. Changed: the copied-field error of
  `cp9-cells/s4/s6/owner/bound/record-kind-read/literal` and `…/insert` and of `cp9-cells/r42/copy/first-read-after-conflict`,
  `…/first-store-after-conflict` and `…/access-before-later-copy` moves to the first direct read or store, with the
  copy as the diagnostic's optional `related` site (PR #1049). Added: the 32 `cp9-cells/s9b/f18-held/…`
  records of S9b's F18 shapes (PR #1051), held by that prefix until S9b.
- A diagnostic may carry `related: {file, offset, end}`, the whole copy that brought the rejected kind; the reader keeps
  it and the comparison compares it with the diagnostic (`tests/helpers/type-core-records.ts`). No other record has it.
- Held at this revision (`heldBack`, `tests/helpers/type-core/type-core-fixture.ts`; their counts pinned in the cells test): the
  adapters' 9, stage 3b's 653, S9b's F18 shapes 32, and `cp9-cells/F16/invalid-datetime-difference`, whose operator
  site the design's site rule puts at its right operand; 1,318 records compare whole.

## Refresh to the set's revision `81b3a0c4…` (M4 step S6b)

Opus, builder for M4 step S6b (lead Fable). Both files are regenerated from the set's revision
`81b3a0c419ed542b…` (1,981 gate records) and its deferred records `77b11b86eae67cf7…` (9) with the tooling unchanged:
`convert.py` `ba04601abfc9e012…`, `verify.py` `9a5b8e73c7bd46f9…`, `collection-rewrites.json` `981e40ee…`.

```sh
: "${F:?set F to the fixture folder of the 2026-10-17 research report}"
S=$F/../expected-cp9-cells
work=$(mktemp -d)
mkdir "$work/set" "$work/out"
cp "$S/cases.jsonl" "$S/cases-deferred.jsonl" "$work/set/"
python3 -I "$F/convert.py" --set "$work/set" --out "$work/out"
python3 -I "$F/verify.py" --preservation "$work/set/cases.jsonl" "$work/out/cells.jsonl"
python3 -I "$F/verify.py" --preservation "$work/set/cases-deferred.jsonl" "$work/out/cells-deferred.jsonl"
cp "$work/out/cells.jsonl" "$work/out/cells-deferred.jsonl" tests/fixtures/type-core/
```

- `verify.py --preservation`: 1,981 of 1,981 gate records and 9 of 9 deferred records the same, every diagnostic,
  expression, obligation, check and N10 writer span. The converter rewrote 199 gate records (195 prefixed files and the
  four collection records) and the same 2 deferred records.
- Against `1de35708…`, 68 records are added, 114 changed and none removed. Added: the 40 presence records
  `cp9-cells/s4/presence/…`; the ten rule-function records `cp9-cells/s6/rule-function/…`, the same bytes as S6's
  separate `cells-rule-function.jsonl` (`987bc86d…`), which this refresh removes; and the 18 of the owner's
  authority-deviation decisions (2026-10-25): AD-3's six `cp9-cells/s4/s6b/dead-code/…`, AD-2's five
  `cp9-cells/s4/s7/load-field-repair/…` and AD-1's seven.
  Changed: AD-1's 92 re-derived expectations, the 21 re-sited member-read and operator ends, and the corrected
  `cp9-cells/r8/get-dispatch/unknown`. AD-1's 55 metadata re-derivations leave their compact records as they were. In
  the deferred file AD-1 re-derives `cp9-cells/3b/review-late/json/constant`.
- Every AD-1 record cites a cell of stage 3b (N1–N10), so that class holds it until S10; the tests name the held
  classes and their counts (`heldBack`, `tests/helpers/type-core/type-core-fixture.ts`).

## Refresh (M4 step S6)

Opus, 2026-10-25, builder for M4 step S6 (lead Fable). `cells.jsonl` is regenerated from the expectation set at
`1de3570831c7bc4b…` (1,913 gate records, 9 deferred; PR #1029) by the same tooling, unchanged: `convert.py`
(`eef78c11…`) with `collection-rewrites.json` (`981e40ee…`), the host rewrite and the four collection rewrites below.
197 records are rewritten (193 prefixed files and the four collection records); `cells-deferred.jsonl` is unchanged.
Against the set's previous revision `60751a0f17a0f8cf…` (1,888 records) it adds the 25 records
`cp9-cells/s4/s6/owner/…` (`ingress/`, `bound/` and `default/`: the owner's review of 2026-10-25); the other 1,888
compact records are byte-identical. The 25 were compared with the core in both orders before the refresh: 25 of 25 the
same. The set's revision `6f102107b71f3dde…` before it differs only in the 25 records' reason citations and pins (the
owner's three readings in their review of PR #1029); both convert to the same bytes.

`60751a0f…` against its previous revision `01eccb2f1a7da537…` (1,874 records; `716ac7091de2b95e…` before it differs in
five reason texts only) added the 14 records `cp9-cells/s4/s6/returns/…` and `cp9-cells/s4/s6/defaults/…`. The exit
condition, rerun for it on the laptop worker with the reference model round 19d (`points14.mjs` `2edb329e…`) on a
compiler build of `main` `6187eb145`, in both demand orders:
- zero skipped records;
- preservation equality (`verify.py`'s invariance check, every record's model output moved through the remapping
  against its output on the rewritten record): 1,888 of 1,888;
- the fixture against the model's compacted records on the rewritten set: 1,850 the same, the 9 adapter records apart,
  and 29 different, records round 19d predates: the 23 `cp9-cells/s4/followup/…` records of #1026's follow-up (PRs
  #1027, #1028) and 6 of the 14 `cp9-cells/s4/s6/…` records of S6's returns and defaults as stores (the research folder's later model, `d0d44513…`,
  differs in those 6 only);
- boundary checks and ingress stores one to one in 1,874 records, 4 more consumed in place, 3 more with a store owing
  none, and 7 different, follow-up records (clock reads, #1026's follow-up).

The sections below are S0's record of the method; the file table names the refreshed fixture.

## S0

**Status: complete.** (a) and (b) are done:
- 193 gate records and 2 deferred records read `hostFlag` or `hostText`, and are rewritten;
- the four collection records are rewritten as Sol confirmed (relayed by the lead, 2026-10-24).

`cells.jsonl` is the candidate verified before the confirmation, byte for byte (`cea67bb6…`). The exit condition was
rerun on it: zero skips and zero differences in both orders.

## Files

| file | SHA-256 | content |
|---|---|---|
| `cells.jsonl` | `157de4ba7df82208bce73d13eaab0566588203f705a307c3eb8be5ae1eace5ff` | the 1,981 gate records with site ends, 1,075,165 bytes (S6's `d8cf041a…`, 1,913 records; S0's snapshot `cea67bb6…`, 1,782 records) |
| `cells-deferred.jsonl` | `ec01c689673fd084dab9bd1d0182dda838804880adf0b35e473d030ba86245a8` | the 9 deferred-syntax records with site ends, never in the gate (S6's `c4836620…`) |
| `convert.py` | `ba04601abfc9e012cc466bc084d92bf3f7289ae4731428d95a32e2e8046c7464` | the converter: deterministic, one record per line, fixed key order, full compact spans (earlier S6 refresh: `eef78c11…`) |
| `collection-rewrites.json` | `981e40ee4a1490609eb4e78f9a3095d514edc256acfe580dc77e628ab03970c2` | the four collection rewrites, all `confirmed: true` |
| `verify.py` | `9a5b8e73c7bd46f9f647f33e597829b503b1634df0d40d4055a95a3e0fd5eeb5` | the exit condition's own checks, beside the lead's comparator, and span preservation (`--preservation`) (earlier: `8062a453…`) |
| `check/results.txt` | | every run's counts, the negative controls, the reader check |
| `check/run-batch.sh`, `check/read-check.mjs` | | the laptop batch (shards through `sx-queue`) and the reader check |

`convert.py --full <path>` writes the rewritten gate records in the set's own shape, for the model and the
comparator: `2c805c153aabf89a3c73bba3e59253cd4ebe10e559d2b0e1894de6ca751358f7`. It is not stored, since it can be
regenerated.

Inputs, all pinned by SHA-256:
- the set `../expected-cp9-cells/cases.jsonl` `9f3d41dc383e35d4…` (1,782 gate records) and `cases-deferred.jsonl`
  `79a837a06da38169…` (9);
- the model `../checkpoint-9/spike14/points14.mjs` round 16b `93103f36a47d2f88…`;
- the comparator `spike14/tools/compare-r410.py` `0a4bfb6a114fd3a9…`;
- a compiler `dist` built from `main` `9a73a1a2d` on the laptop (`npm ci`, `npm run build:typescript`, Node 24.18.0);
- the record shape `tests/helpers/type-core-records.ts` on `main` `9a73a1a2d`.

## Record shape

One JSON object per line, keys in this order:

```
{"name", "cells", "owner", "files": [{"path", "source"}], "outcome",
 "diagnostics": [{"kind", "class", "site": {"file", "offset", "end"}, "context", "requiredCheck"}],
 "checks": [{"kind", "target", "against", "boundary", "site": {"file", "offset", "end"}}]}
```

- Every site is the half-open span `[offset, end)` in its rewritten file (S6's end offsets, above).
- `outcome`, the diagnostics' `kind`, `class`, `site` and `context`, and the checks' fields are exactly
  `CompactRecord` (`readCompactRecord` accepts every line of both files: `check/read-check.mjs`).
- `class` is the set's `status`. In every record, `status` equals `class` and `at` equals `site`.
- `context` is the set's word, or `null` where the set leaves it unasserted (`contextUnspecified`). Every word in
  the set is in `CONTEXT_WORDS`.
- `boundary` is `true` only where the set says so.
- `owner` is `"adapter"` for the 9 adapter records (S9b) and `null` otherwise.
- `files` is always a list. A single-source record has one `main.tease`.
- `requiredCheck` is `null`, or the N10 payload: `{"rule", "writer": {"file", "offset", "end"}, "missingTests"}`
  (153 payloads in 139 records). The writer keeps its `end` because the lead's comparator compares the writer span.

## The host rewrite

Rules, per file of a record (`convert.py`):

1. Rename `hostFlag` to `flagHost` and `hostText` to `textHost`. The names have the same length, so in-line offsets
   hold. Every occurrence is an identifier: none is inside a string or a comment (checked).
2. Start the file with one line per renamed name it reads, flag first: `let flagHost = askBoolean "flag"` and
   `let textHost = askText "text"`. Every site of that file moves by the prefix's length: 33, 30, or 63 for both. This
   covers the expectation's sites, the N10 writer sites, `writerSites` keys and `provenance.writers` entries. Only the
   file that reads the name gets the line: in `r422/transfer/entered-label` that is `worker.tease`.
3. `hostValue` stays a declared global, as production has it (`FreshRuntimeOptions.globals`). 104 gate records read
   it. The model declares its globals for every record, so S4 declares `hostValue` for every record too.
4. Collection records: the confirmed rewrite replaces the host read in place (next section). Sites at or before its
   start stay. A span ending at its end ends at the replacement's end. Later sites move by the length difference.
5. Targets, `against`, `missingTests`, rules and `on` texts carry no offset and no host name (checked), so they stay
   as derived. No expectation is regenerated from model output.

`convert.py` checks on every run, and stops at the first failure:
- each set site's text, line and column agree with its source;
- after the rewrite, every site's text is its original text under the rewrite;
- no `hostFlag` or `hostText` remains;
- no other string in a rewritten expectation carries a `file:offset`.

Counts (gate set):
- `hostFlag` in 183 records and `hostText` in 11 (one record reads both): 193 records, 193 prefixed files;
- 3 of them multi-file (`r422/block-end/nonreturning-worker-control`, `…-registered-end`,
  `r422/transfer/entered-label`);
- 3 read `hostFlag` inside a function body. V30 §14 and §29: a function sees its file's top-level variables;
- 5 register a handler after the leading line (`3b/bodies/timer`, `/button`, `/media`,
  `3b/deferred/no-interrupts/plain`, `r422/block-end/nonreturning-worker-registered-end`).

Deferred set: 2 records read `hostFlag`, and one of them registers a timer. They are rewritten the same way. No front
end runs them, so they are unverified by construction.

## The four collection records (confirmed by Sol)

These are `cases.jsonl` lines 578, 579, 722 and 1137. Each rewrite replaces the host read in place with a `load` that
has a typed collection default. Under F18, a load with a typed default has the default's kind, definite, and
"a loaded … collection's M is `open`": the runtime checks the shape, not emptiness. Its contents are external data,
and the `load` call is a C9 ingress expression (reason `external-data`), so the boundary stays at the same start
offset with the same target and `against`. V30 uses the same form (`load("pushups", default: [])`).

| record | before | after | sites after the read |
|---|---|---|---|
| `r42/host-list-elements` | `let xs = hostList` | `let xs = load("list", default: [])` | +17 |
| `r42/host-dict-values` | `let entries = hostDict` | `let entries = load("dict", default: dict{})` | +21 |
| `r46/ingress/addAll/external` | `numbers.addAll(hostList)` | `numbers.addAll(load("list", default: []))` | +17 |
| `r46/m3/sol-m3d/addAll-external` | `xs.addAll(hostList)` | `xs.addAll(load("list", default: []))` | +17 |

What each rewrite keeps:
- **External provenance:** the boundary check stays, with reason `external-data`.
- **Element and value kinds:** `unknown`:`external`. `xs.first` and `entries.get(…)` still owe the integer
  destination's copy-type and its warning, and `xs.last` its integer-check.
- **Emptiness:** the list stays open and may be empty, so `xs.first` still owes its empty-check.
- **Ingress sites:** the model's ingress store stays at offset 9, 14, 33 or 23, with the same target and `against`.
  Its consumers move by the delta.

The model on the rewritten records gives exactly the remapped expectations, in both orders, and with only `hostValue`
declared as well. Rejected alternatives:
- `let xs: list = hostValue`: the written type adds a written-target warning;
- `[hostValue]`: non-empty, and the ingress moves into the literal;
- a prefixed `let listHost = load(…)`: the boundary target and site move to the prefix line.

**Sol's confirmation** (relayed by the lead, 2026-10-24): all four confirmed, per record.
- `r42/host-list-elements`: the boundary stays at 9 (`xs [list]`); the empty-check and the integer copy-check move to
  56.
- `r42/host-dict-values`: the boundary stays at 14 (`entries [dict]`); the integer copy-check moves to 65.
- `r46/ingress/addAll/external`: both checks stay at 33 (`numbers.element [integer]`).
- `r46/m3/sol-m3d/addAll-external`: the insertion checks stay at 23 (`xs.element [integer]`); the integer-check moves
  to 57; `xs` stays held, with no empty-check added.

All four keep `external-data` provenance and unknown external contents, and the +17/+21 remapping is right.

## The exit condition

The final runs on the laptop, after Sol's confirmation, in both demand orders (forward and `--reverse`). Each run
used 4 shards through `sx-queue`, each shard in a named 3 GB no-swap scope; all 24 jobs ran 07:05–07:06 UTC. Every
run had **zero skipped records**. The runs:
- `forig`: the set;
- `ffinal`: the rewritten set;
- `ffinalhv`: `ffinal` under a copy of the model whose `GLOBALS` is `["hostValue"]`, the production declaration.

All counts are in `check/results.txt`. The same counts held before the confirmation for the candidate and for the
unconfirmed state.

- **The lead's comparator** (`compare-r410.py`, check sites and `requiredCheck` included), each run's expectations
  against the model's records: **1,773 same, 9 adapter, 0 outcome, 0 diagnostics, 0 context, 0 checks, 0 check-site,
  0 required-check, 0 missing**, in all 3 runs × 2 orders.
- **`verify.py`**, identical in both rewritten runs × 2 orders:
  - fixture against the model's compacted records (the semantics of `recordDifferences`, plus N10 multisets): 1,773
    of 1,773 gate records the same. The 7 adapter differences are the comparator's adapter records;
  - invariance: each original record's model output, moved through the remapping, equals the rewritten record's in
    all 1,782 records. This covers outcome, every diagnostic, obligation and N10 payload, every check with its
    reason and span, the ingress stores, the ingress map, and writer provenance;
  - one-to-one ingress correspondence: 1,775 records with boundary checks and ingress stores one to one. 4 more have
    a boundary on an ingress consumed in place, where no store exists (`repeat load(…) {}` and
    `repeat fromJson(…) {}`: targets `load.result`, `fromJson.result`). 3 more have a store that owes
    no boundary in the expectation and in the model alike (a destination against `[unknown]`, a result never used).
    No record differs. Multiplicity is part of every comparison.
- **Negative controls**, built from the final fixture (`check/results.txt`), each caught:
  - a check site off by one: 1 record differs;
  - the second boundary check replaced by a copy of the first (review B5's control): 1 record differs, in the
    fixture check and the ingress check;
  - every rewrite's shift left out: 155 records differ. The other 42 rewritten records carry no site that moves,
    such as `addAll/external`, whose sites all stand at 33;
  - the unshifted model records taken as the rewritten run: 156 invariance differences (spans included);
  - the comparator, original expectations against the rewritten run: 148 diagnostics and 7 check-site differences.
- **The repository reader:** `readCompactRecord` (`main` `9a73a1a2d`) reads every line of both files.

## What the compact shape does not carry

- **N10 payloads.** `CompactDiagnostic` has no field for them. See "For S4's test" below. Not carried: the
  writer's kind (`declaration` 65, `assignment` 58, `source-definition` 30), the payload's `reason`
  (`unchecked-null-route` 113, `unchecked-written-union-route` 40), its `target` and `against`, and one
  `missingTestExplanation`. The lead's comparator compares none of these.
- **Diagnostic details.** The link from a diagnostic to its obligation (909 diagnostics): the shape compares checks
  as a separate multiset, so it never asserts which check a warning owes. Also `offendingKind` (216 diagnostics, 148
  checks), `resultStatus` and `operationStatus` (179 each), a check's `reason` (`external-data` on all 197 boundary
  checks: implied by `boundary`) and the `on` texts.
- **Spans.** S0's sites were start offsets only; S6's regeneration added each site's exclusive `end` (above). The
  separate `expression` span is dropped, as the port plan's host rewrite intends.
- **Writer evidence.** `expect.writerSites` (32 records), `provenance.writers` (27 diagnostics), and the record-level
  `writerAssertions` (23), `requiredCheckMetadata` (20), `writerCandidates` (4), `ingressIdentities`,
  `rejectedStores`, `unserializedWriterEvidence` (1 each) and `consumerSite` (2). The lead's comparator does not
  compare these either.
- **The host declaration.** Not per record: the rule is `hostValue` declared for every record (rule 3).
- **Classes held back.** The adapter class is `owner`. The set has no per-record field for S0(c)'s class. The fixture
  carries `cells`, from which a cell-based positive list (S4) or hold-back (S6) can be computed.

## For S4's test

The N10 payload travels as the extra per-diagnostic field `requiredCheck`, which the current reader ignores
(`tests/helpers/type-core-records.ts` on `main` `9a73a1a2d`: `readCompactRecord` and `recordDifferences` read only
kind, class, site and context). Without a change, S4's test would pass a record whose N10 payload is wrong. So S4
either adds the field to the compact record (`CompactDiagnostic.requiredCheck`, `null` or
`{rule, writer: {file, offset, end}, missingTests}`), or adds a second comparison of the payloads as multisets of
(kind, site, rule, writer span, missing tests), as `compare-r410.py` and `verify.py` compare them. The writer carries
its `end` because the lead's comparator compares the writer span.

Also for S4:
- declare `hostValue` as a global for every record (rule 3);
- hold back the 9 records whose `owner` is `"adapter"`.

## Where the plan's text is out of date (for the lead)

- **Counts.** The port plan's host rewrite counts 105 `hostFlag` records and 1 `hostText`. This set has 183 and 11 (193 records), and 104
  `hostValue` records.
- **Scope of the equality.** The port plan's host rewrite says every `hostFlag`/`hostText` record is single-file and none has a
  registration. This set has 3 multi-file records, 5 with a registration and 3 with the read inside a function. The
  model run covers them all: their verdicts are invariant.
- **Fixture size.** The S0 row estimates about 490 KB. The fixture is 961 KB, of which 348 KB is source text.
- **`r42/typed-host-globals`** asserts F19's typed host globals (`hostFlag` boolean, `hostText` string). After the
  rewrite it asserts the same outcome through `askBoolean`'s and `askText`'s results (F25). F19's typed host globals
  have no production counterpart, so this record no longer tests them.

## Reproduce

```sh
F=…/evidence/3a-newcore/fixture
python3 -I $F/convert.py                                   # cells.jsonl, cells-deferred.jsonl
python3 -I $F/convert.py --out <dir> --full <dir>/cases-rewritten.jsonl
node points14.mjs <dist> <dir>/cases-rewritten.jsonl [--reverse] --json <rw.jsonl>   # also on cases.jsonl: <orig.jsonl>
python3 -I compare-r410.py <dir>/cases-rewritten.jsonl <rw.jsonl>
python3 -I $F/verify.py ../expected-cp9-cells/cases.jsonl <orig.jsonl> <dir>/cells.jsonl <rw.jsonl>
```

## The look's and the design round's sources for #5272 (`checked-outside-read-rows.json`)

The #5272 builder (Opus) wrote `checked-outside-read-rows.json` by script (`family/make-rows.py` in #5272's evidence
folder) from the look's and design round 1's case files (#5272 comments 69280 and 69294), each row's compile answer
and each input's end the prediction its author wrote before any run; an input whose prediction leaves its end open is
left out, and a source whose prediction leaves its answer open is listed under `apart` with its reason.

## Records that V30 §30 refuses by their control flow (#5714)

The #5714 builder (Opus) edited 6 records of `cells.jsonl` by script (`edit-cells.py` in #5714's evidence folder,
ruling 76803 on #5714), which the route reaches once it takes labels, gotos, ends and file calls. Each of the first five
jumped back without a way out, so no `exit` was reachable, a compile error then (TSV053, V30 §30); its last
unconditional `goto` now stands in an `if` on an `askBoolean`, after every expected site, whose offsets and expected
answers are unchanged:

- `cp9-cells/X4/entered-label`: `if askBoolean "Again?" { … }`.
- `cp9-cells/L3/entered-label`: `if askBoolean "Again?" { … }`.
- `cp9-cells/L4/consecutive`: `if askBoolean "Again?" { … }`.
- `cp9-cells/W7/backedges`: `if askBoolean("More?") { … }`.
- `cp9-cells/r46/m3/astra-m3/boundary/entered-label`: `if askBoolean "Again?" { … }`.
- `cp9-cells/L12/no-pending-call` (`end` before any file is called): now expects `compile-error`, V30 §30's error for an
  `end` that runs with no `call` to return to (TSV070); its diagnostics and checks stay empty, as that error is the plan
  reachability's.

`cp9-cells/3b/review-late/copies/entered-label` is not edited: it keeps its expected compile error, which V30 §13 allows
since the Yes answer's path brings `null` through a copy to `repeat saved`. The route warns (TSV011) and checks it, which
fails with TSR043 on Yes: a proof the route does not make yet, held under #2497 and #5757.

The #3966 builder (Opus) edited 3 records of `cells.jsonl` by script (`edit-h6.py` in #3966's evidence folder), which
the route reaches once it takes a permanent button: `cp9-cells/H6/registration-file-goto`,
`cp9-cells/review/file-goto-before-registration` and `cp9-cells/review/file-goto-after-registration`. Each one's
`read.tease`, reached by a `goto`, ended with an `end` that has no `call` to return to, V30 §30's compile error
(TSV070); it now ends with `exit`, after every expected site, whose offsets and expected answers are unchanged.

## A call that runs no store of the counted variable (#6444)

The #6444 builder (Opus) edited 2 records of `cells.jsonl` by script (`edit-cells.py` in #6444's evidence folder) to
the core's record, alike in four modes, by r4-523: a call is an event only where it may run a store of the path.
`cp9-cells/r42/live-owner-call` (`narrate()`, which stores nothing, before `repeat n`) and
`cp9-cells/r422/block-end/nonreturning-worker-registered-end` (`call "worker.tease"`, before `repeat n`) now expect
`compile-error`, the integer-use error at the count in place of its warning and check, by V30's whole-number rule ("a
`number` there is a compile error, also one that holds a whole number when the script runs"), as a later store of
`1.5` makes `n` a `number`. Only `outcome`, `diagnostics` and `checks` changed.

## A handle's property of one type that is never `null` (#6886)

The #6886 builder (Opus) edited 3 records of `cells.jsonl` by script to the core's record, alike in four modes, by
r4-529: a read of a handle's property of one type that is never `null`, off a receiver that holds handles alone, gives
that type and owes no member check. `cp9-cells/F19a/timer` (`say handle.remaining`),
`cp9-cells/review/timer-property` (`handle.remaining` into a written `duration`) and `cp9-cells/review/media-property`
(`handle.volume` into a written `number`) now expect `valid`, as `cp9-cells/review/message-property` already did, in
place of the member-read warning, the written-target warning and the receiver's null check. Only `outcome`,
`diagnostics` and `checks` changed.

## A member a handle never has (#6536)

The #6536 builder (Opus) edited 1 record of `cells.jsonl` by script to the core's record by r4-577 and V30 §27:
`cp9-cells/r46/m3/ledger/reference65`, `clock.custom = 1` on a timer, now expects a compile error at the store in place
of the member-read warning and the receiver's null check. Only `outcome`, `diagnostics` and `checks` changed.

## A calendar operation whose kinds fit (#3750, #6425)

The #7833 builder (Opus) edited 20 records of `cells.jsonl` by script to the core's record by r4-548: an operation whose
kinds the runtime takes, but whose values it checks, owes no warning (V30 §13). 19 now expect `valid` in place of the
operator's warning and check: `cp9-cells/F16/` `calendar-scale`, `scale-calendar`, `calendar-divide`, `calendar-ratio`,
`date-add`, `date-sub-calendar`, `datetime-add`, `datetime-sub`, the four `order-calendarDuration-*` and the five
`matrix-*` of a calendar duration with an integer or a number, `cp9-cells/r4/calendar-valid` and
`cp9-cells/guard/value-dependent-row`. `cp9-cells/review/calendar-ratio-possible-number` keeps its `repeat` count's
warning and check alone. Only `outcome`, `diagnostics` and `checks` changed.

## A check that takes the `null` its place may hold (#8245)

The #8245 builder (Opus) edited 9 records of `cells.jsonl` by script to the core's record, alike in four modes, by
V30 §12 ("storing `null` later makes a variable optional too") and `A8`: at a store of outside data into a place that
may hold `null`, the store's own check now takes `null`, as the boundary beside it and the warning's sentence already
did.
They are `cp9-cells/F19/computed-key`, `cp9-cells/C9/external-ingress`, `cp9-cells/S6/representative`,
`cp9-cells/provenance/external-opaque-merge` (three stores) and
`cp9-cells/r7-bugs/numeric/{scalar-inferred,field-integer-first,field-number-first,list-integer-first,list-number-first}`.
Only the `against` of these checks changed.

## A speaker's own field, declared in its block only (#6611)

The #6611 builder (Opus) edited 3 records of `cells.jsonl` by script (`edit-cells.mjs` in #6611's evidence folder) to
the core's record, alike in four modes, by V30 §37: only a speaker's block declares its own fields, and an access
through a variable reaches them. `cp9-cells/r46/m3/own/ledger/reference-store` (stores into a declared field, by name
and through a copy) now expects `valid`. `cp9-cells/r46/m3/ledger/reference73` (a store into a field the block lacks)
and `cp9-cells/r46/m3/sol-m3d/opaque-before` (a read of one, through a variable that may be `null`) expect the compile
error of the missing field, the second in place of the null error. Only `outcome`, `diagnostics` and `checks` changed.

## A built-in field of a speaker, whose type is known (#6576)

The #6576 builder (Opus) edited 1 record of `cells.jsonl` by script (`edit-cells.mjs` in #6576's evidence folder):
`cp9-cells/provenance/external-opaque-merge` takes its opaque source from `player.firstRank`, a custom property of the
player, in place of `player.firstName`, a built-in field whose read r4-554 types. The two texts are equally long, so its
offsets and its expected answer are unchanged.

## A draw, written `random()` (#9486)

The #9486 builder (Opus) edited 13 records of `cells.jsonl` by script (`second-build/edit-cells.py` in #9486's evidence
folder), by V30 §16: each writes its draw from a list or a set as `random()`, and its sites after a draw moved on by the
two parentheses. Their answers did not change. `cp9-cells/r44/own-selector/own-random-typed-copy` reads an object's own
field named `random` and stays.

## An object's own field named `first`, read by its receiver (#9605)

The #9605 builder (Opus) edited 1 record of `cells.jsonl` by script (`edit-cells.py` in #9605's evidence folder), by
V30 §12: `cp9-cells/r46/m3/astra-m3/ingress/record-return-two` reads the field `first` of an object a function returns,
and now expects what its field `second` gives: no warning that the member may be missing and no `null` check, and the
count's warning and check at `x.first`.
