# The accepted record: oracles

Part of [the type inference's accepted record](README.md): the test oracles and evidence about the core: the stop
oracle, the member-answer oracle and what a difference may be.

## Rules of the port's designs

### section-obligation-discharge

**Every obligation has an executable discharge.**

**Rule.** An obligation's discharge is selected from its producer, kind and source role, never from the plan being
verified. Receiving stores, arguments and returns use the destination's `TypeCheckPlan`; an insertion uses its call's
or store's check; a save uses the key's schema. C9 against a receiving contract uses the receiving or load check, and a
boundary against `unknown` the runtime's validation of representable data. The ordinary null, member, integer, operand
and empty checks use their runtime operation.

Further plan content carries other obligations, among them: `requireExisting` for a store into a property
that may be absent, `indexCheck` for a list `get`'s index kind, `fallbackCheck` for a selected default or `otherwise`
value, `expected` for typed parsing on each lowered route, and the repair content of an object default's repair. The
checks run at their evaluation boundary, before the store, mutation or later effect. Several obligations one store
discharges keep their own comparison records and multiplicity. An unknown obligation or producer has no silent default
discharge.

**Reason.** An obligation record without carried content or an existing runtime check could warn while the invalid
value ran. Reading the expected check back from the produced plan would certify the same omission twice.

**Source.** The port's S3 design, §4, and step S7 as built; the backend's `CoreRuntimeChecks`, the runtime plan's
lowering, and the discharge completeness and runtime suites. Part checks (`partChecks`) are the later repair of #1224
and have their own entries.

**Bounded by:** V30 and ADR 0021 define the accepted values and defaults. The later part-check, lost-check,
qualified-capture and finishing entries keep their exact scope; this entry adds no runtime field and no candidate form.

### section-independent-carrier-oracles

**Carrier evidence is derived independently from the source and the obligations.**

**Rule.** Carrier enforcement compares the complete required C1, C9 and C10 record multiset: target, required type,
boundary flag, file-qualified start and end, and multiplicity; member obligations keep their own comparison. The role
matrix covers every role at each meaningful placement, or records why that placement cannot occur. An independent
carrier floor keeps placement and endpoint shapes that are not generated from the role table, so a missing table row
cannot remove both the behaviour and its only witness.

For a reached fixture source, the expected discharges, checked store locations and types, and fitting and violating
runs are derived from the source and the recorded obligations, not from the emitted plan, and compared, with the exact
record and the carried plan content, through the real candidate route. A construct without a derivation is refused
explicitly. A rule-function class keeps a literal independent witness; the committed comparison controls detect a
replaced second boundary and a changed site end.

**Reason.** A role table and an oracle generated only from that table could omit the same carrier. A comparison that
only finds one surviving check misses a lost second ingress or a changed multiplicity.

**Source.** The port's S6 carrier design, §§5–6, with the lead's answer 3, 2026-10-26; the committed carrier floor, role
matrix and reached-fixture derivation. The original round-4 matrix reports were not recovered; the committed floor
stands for itself.

**Bounded by:** this records how the evidence is built, not a fixed case count or a demand for duplicate tests.
Consolidation follows `docs/TESTING.md`, and only admitted candidate forms claim source-to-runtime coverage. A held
record keeps its stated reason; absence is no accepted behaviour.

### section-member-and-chain-equivalence

**Class reuse keeps member answers and whole published chain results.**

**Rule.** At each demanded path, a proven alias class's representative answer agrees with each member's own answer
after that member's guard, under the oracle's explicit item projection. The complete relevant item data is compared, not
only kind tags. Event-separated and guarded aliases, the independent conditional-store witnesses and written-domain
distinctions are exercised in both analysis orders. Where that projection sets aside the copy chain's writer
attribution, a separate comparison with chains on and off keeps the whole published record, its diagnostics and its F28
writers.

**Reason.** A fast representative answer can hide a bad equivalence class when only the representative is tested.
Projecting the writers out of a member comparison does not prove that chain publication keeps them.

**Source.** The port's S6 carrier design, §4.7 condition (a), §5 and its chain amendment, 2026-10-26; the member-answer
and `withoutChains` oracles and their generated families.

**Bounded by:** the existing narrow equality projections and the ring-cut exception [r4.185](#r4-185) keep their exact
scope; none allows a general difference of diagnostics, checks or deciders. [r4.322](#r4-322) and [r4.363](#r4-363)
concern only their own proven wording exceptions.

## Revisions

### r4-165

**The question-source guard checks named syntax, with review beyond it.**

**Rule.** `check-question-sources` is syntactic and scoped within the core:

- every identifier reference to `finishedItems` or `#lazilyDecided`, including property accesses, aliases and
  destructurings by name, lies inside the answers' one item endpoint;
- every named reference to the consumers' finishing read lies inside `finishedItems` or a reader listed with its reason
  in `FINISHING_READERS`: the constructor's admission host read, `#valueItems`, its own recursion, or `#typedRead`.

A listed reader is trusted by its reason. Other named references fail the check. References the syntax does not name,
such as inherited members through inferred wrappers, generic receivers or computed names, are outside the guard and
reviewed against the S8 part-2 ruling after Astra r7 on PR #1063 (2026-10-28): one ordered-source endpoint answers every
direct or composed question. The guard states that scope. The question oracle and composed-shape matrix verify the
product rule.

**Reason.** Three review rounds found further ways to evade a type-aware guard through members, value flow, wrappers and
generic calls. A named syntactic boundary is checkable; extending a partial type or flow model did not close the family.

**Source.** S8 part 2, the question-source scope ruling after Codex r26–r28 on PR #1063, 2026-10-28, following the same
day's S8 ruling that listed host reads are trusted by their stated reasons.

**Changed by [r4-459](stops-and-finishing.md#r4-459)** as a whole: a stop publishes nothing, so the finishing read is
removed, and `check-question-sources` with it (#2801).

### r4-182

**The obligation guard accepts listed forms and reports every other named reference.**

**Rule.** `check-obligation-inventory` is syntactic and name-scoped throughout the core. Its closed list recognises:

- direct `this.<member>(…)`, `this.readChecks.push(…)`, `boundaryCheck(…)` and an `error` parameter's call inside a
  listed derivation;
- a dot read of a listed read;
- a derivation moved to a function identified by its declaration, not its name.

Every other identifier reference by name to `readChecks`, `boundaryCheck`, an `error` parameter, `diagnostics` or any
`Admission` member is reported as unproved, including aliases and destructurings, wherever it stands and whatever flows
from it. There is no binding resolver, propagation graph or flow model. References the syntax does not name, including
inherited or generic access, computed names and values carried through aggregates or copies, are outside scope and a
review matter; the guard states that boundary.

The evidence covers the recognised forms passing and the reviewers' 24 forms and r1–r5 escapes being reported in both
layouts. New named forms are reported by construction; unnamed forms do not start further guard rounds. The product
evidence remains `OBLIGATION_SITES` and S8's stop evidence.

**Reason.** Five rounds found another TypeScript escape each time the guard tried to infer derivations across file
splits. A closed syntax list avoids turning the inventory check into an incomplete flow analyser.

**Source.** The obligation-inventory scope ruling after Codex r1–r5 on PRs #1360 and #1369, 2026-10-29, following the S8
ruling that listed host reads are trusted by their stated reasons (PR #1063, 2026-10-28) and [r4.165](#r4-165).

### r4-185

**Only the ring cut's case 5 admits an order-only difference.**

**Rule.** The whole-copy ring cut finds each cycle once per pass over the copies the prefix walk follows, recording its
ports and stops. A member with one live store at its root is a link; every other member is a stop. Each member's list is
equal to the baseline entry by entry in every order of asking, with one scoped exception: case 5, where a stop's entries
merge into one, from two copies reaching one stop or a copy of a place with no store.

For case 5 only, the equality projection admits a difference in item order or kind order in a decided type, taking the
baseline's open-stop choice. Diagnostics, checks, records, plans and deciders remain equal, and the comparison fails on
any other difference. Canonical publication order is a separate sharing-neutrality question.

**Reason.** The finite cut removes quadratic prefix entries. The baseline's case-5 choice depended on which place
entered the cycle first; reproducing it would retain entry dependence and require a second memo without changing the
checked meaning.

**Source.** G5 commit 5a, the lead's ruling on Codex r1's order criterion for PR #1394, 2026-10-29.

### r4-299

**The combined-stop oracle proves open reads coarsely per unit and key.**

**Rule.** The combined-stop oracle uses coarse reading (a): per unit and by key, every open read of the reference run's
unit is answered by the combined run or quiet-skipped. It does not use dynamic per-invocation occurrence ids. The
written-set positive, Codex r4's B2 witness and the six `writtenObjectBelow` stops form one counted class, `coarse (a)
rejection`, with a named reason per member and no per-member exception. The ev9 mutant evidence reruns over every
family; a surviving mutant is a finding. A production hook for the oracle remains an owner decision, not an authorised
repair.

**Reason.** ESM consumers are called through local bindings, with no entry to wrap beyond the prototype and per-walk
fields, and V8's strict-mode call sites expose no call identity. Repeated calls at one loop position collide. An
inspector harness or rewritten module copy would be excluded test infrastructure, so the earlier ruling's named coarse
fallback is the available proof.

**Source.** The lead's rulings on Codex r4 B2 for PR #1597, replacing the finer reading in the 12:05 ruling, and on
Sol's reconciliation sweep at `366a42d42`, 2026-11-02.

**Changed by [r4-459](stops-and-finishing.md#r4-459)** for a stopped analysis: it publishes nothing, so no combined stop
is left to compare.

### r4-322

**A combined stop may label a key step more precisely than the demand-only reference (the owner's decision).**

**Rule.** At demands 1 to 3, the demand-only reference spells a dictionary value's or derived list's key step `element`,
because its own contract read ran out of demand. The combined stop's finishing read spells it `entry`. That finishing
read takes `keyDomain`, the settled contract, then the written type, then the retained type at a settled stop.

The stop oracle is not relaxed in general. This one difference is allowed only where all three hold:
1. the more precise label demonstrably follows from a proven type (the settled contract or the written type);
2. the actual check, its location and the expected types are identical;
3. no other diagnostic difference is ignored.

**Reason.** The owner chose option A: forbidding the better sentence because an analysis with less information produces
a vaguer one is illogical. The third condition keeps a real compiler defect from hiding behind a better sentence.

**Source.** The owner's decision on #1595 (construction A), 2026-11-03.

**Bounded by:** the ruling's condition that demand-only runs show 0 differences stands, so the fallback is not added to
demand-only runs.

**Changed by [r4-363](#r4-363)** for the 17 rule variants whose sentence parts read a type: the exception holds for
these parts too, under three conditions of the same kind.

**Changed by [r4-459](stops-and-finishing.md#r4-459)** for a stopped analysis: it publishes nothing, so no difference
after a stop is left to allow.

### r4-363

**After a stop, a diagnostic's type-reading sentence parts may follow a proven type (the owner's decision).**

**Changes [r4-322](#r4-322)** for the 17 rule variants whose sentence parts read a type: the exception holds for these
parts too, under three conditions of the same kind.

**Rule.** After a stop, a diagnostic's sentence parts that read a type (receiver, operands, arguments, elements,
stores, fallbacks, choices) may differ from the demand-only reference only where all three hold:
1. the differing part rests on independently proven type information: the declaration followed to the leaf through the
   recorded place or path, or a settled proof of that same read, never an inference from names or nearby sites;
2. the actual check, its location and the expected types are exactly equal;
3. no other difference hides under the exception.

This extends [r4.322](#r4-322) from the key step to the 17 rule variants whose sentence parts read a type. Where a stop
changes a check itself, as an operand's `against` or a fallback's expected domain, the difference stays refused.

**Reason.** The owner chose option A′ of Sol's design round on #1708, in [r4.322](#r4-322)'s family. The owner's
reservation is recorded: the more precise sentence is not always the clearer one (`has .clear()` tells a beginner less
than `is a list, a set, or a dict with .clear()`). That concerns the existing known-kind wording in both runs, not A′,
and is filed as its own wording issue.

**Source.** The owner's decision on #1708, 2026-11-05.

**Bounded by:** no compiler change; the stop oracle applies the exception.

**Changed by [r4-459](stops-and-finishing.md#r4-459)** for a stopped analysis: it publishes nothing, so no difference
after a stop is left to allow.
