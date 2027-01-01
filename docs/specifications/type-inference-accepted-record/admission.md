# The accepted record: admission

Part of [the type inference's accepted record](README.md): how a place's type is decided from its stores: admission's
tests, the decider, rejections, and ingress and boundary checks at stores.

## Rules of the design's tables

### section-5-a2

**A field that exists only through whole copies.**

**Rule.** As first accepted, a field that exists only through whole copies of its record (`let c = a; c = b`, with
`c.n` never read or stored directly and no literal source of `c`) was admitted at its first direct read or store, not
at the copy. The error came at that first read or store and named the copy that brought the other kind.

**Reason.** Admitting every copied record's every field is a copies × fields product, and a field nobody reads cannot
fail when the script runs.

**Source.** Checkpoint 9's design, §5's admission table (A2), with ADR 0021 §1.1 as synchronized by #1031.

**Changed by the owner** (2026-10-28) and built as [r4.154](#r4-154) and r4.167: a field that exists only through whole
copies is checked where the copy meets the place. TSV044 comes at a list, set or dict literal of copies whose property
types conflict, and the error at the store that brings the other kind into a place receiving whole copies. An acyclic
projection (`x.inner`) counts as a whole copy held by reference; only a conflict reached through a step-adding cycle
(`a.inner = a`, `a = a.inner`) keeps the first-read answer.

## Rules of the port's designs

### section-carriers-and-ingress

**One operand-role table drives the carrier walks and keeps each ingress occurrence.**

**Rule.** Each carrier operand row states its semantic role, evaluation position, relative path, own-read status and
any kind-dependent selection. The rows of one operand share its position; the walks use these rows rather than reading
operand order from the traversal. A literal gives its own structure, while arguments, returns and defaults can land
through definitions. The role inventory is `CARRIER_ROLES`, beside `operandsOf`.

An external ingress keeps its own occurrence and source span through projections, computed carriers and literal
structure. Sharing a contract contribution never merges distinct ingress occurrences out of the obligation set.
Freshness spreads through the computed and literal identities that hold the occurrence, but is no permanent flag on the
canonical identity of a named read.

The landing walk tells a store-brought ingress, an operation's own read, and an ingress no store reaches apart. A
store's C9 boundary is grouped at the record-level boundary path and sited at the first evaluated ingress that is not
the operation's own; it uses the receiving admitted contract with its nullability, an argument's own kinds beside an
unannotated parameter's default, or `unknown` where nothing is admitted. Its contribution path decides whether a
boundary is owed: a descendant nothing selects or reads gains none because another descendant is checked. An own-read
operand keeps the validation its operation requires. An ingress no store reaches is validated as representable data
where a consumer meets its items, at that consumer's site; the consumer's required type is not pushed back into the
ingress. Typed parsing and loading keep their own runtime validation also where no store brings the result.

**Reason.** Traversal order chose the wrong first fault, and sharing by structural identity alone dropped independent
host reads and their boundaries. Mixing a record's boundary path with the contribution path either lost a check or
invented one for a value no consumer reached.

**Source.** The port's S6 carrier design, revision 5, §§1–3 and §5.1, 2026-10-26, with the as-built choice fold of
its revision 7 (#1106) and the projected-host provenance repair #1210.

**Bounded by:** V30 and ADR 0021 keep their type and default semantics. The guarded-read marks
([section-3-2-guarded](contract.md#section-3-2-guarded)) and the later qualified-capture, stop-loss and publication
entries bound the implementation; this entry reopens no solving after a stop and widens no candidate syntax. A copy's
inherited written domain follows [r4.375](#r4-375) and [r4.377](#r4-377).

## Revisions

### r4-49

**`A6-chain`, admission's passes × stores, stays a gated known limit (the owner's decision).**

**Rule.** The product "admission's passes × stores (A6), charged" stays a gated known limit. Its shape is a chain of k
places, each copied from the previous one after that one received a wrong-kind store, then given such a store itself,
and ending in a written integer. Every link is a compile error, A6 decides in passes until stable, and the chain falls
one link per pass, so the cost is passes × program.

The gate is a regression check on the 64 → 128 growth step only, 3.92, not a bound at larger sizes. The allowance is
reached at k = 514, where the script gets one `budget-error` instead of its k errors. A change to admission's passes
re-measures and proposes the gate with its counts, and never retunes.
- **Trigger to reconsider:** a realistic script reaches the allowance through cascading rejections.

**Reason.** The owner chose option A. Option B is a worklist in rounds that re-examines only the stores whose evaluation
read a store whose rejection flipped, reproducing the passes' exact sequence of rejected sets. It is 800 to 1,500 lines
across eight core files, with a high risk of a stale answer, and needs a differential against the pass-based version.
The reference model has the same product (k + 3 passes). Of W8's 1,888 records, all but one take at most two passes.

**Source.** The owner's decision on `A6-chain`, through the orchestrator, after the S6 builder's section and the model
builder's probe, 2026-10-25.

**Bounded by:** option B is deferred to a separate PR.

### r4-154

**Rule A2 checks where a whole copy meets the place.**

**Rule.** Rule A2 is checked where a copy meets the place, through whole copies in live groups:
- a literal of whole copies with conflicting property types is TSV044 at that literal;
- a place receiving whole copies errs at the store.

A conflict reached only through a projection or a stepped copy keeps the listed answer and is reported where the value
is read, never silently lost.

**Reason.** A general design over held nodes made every witness answer as required, but its bound was not proved: its
alignment needed closure rounds that grew with the program, a new superlinear term. The owner's conditional yes was
measured on whole copies, so A2 is built there.

**Source.** The lead's ruling on Sol's design round 8 for #1188, 2026-10-28.

**Superseded in part by r4.167** (PR #1293, 2026-10-28): an acyclic projection such as `x.inner` counts as a whole copy
held by reference, so `let ys = [x.inner, y.inner]` is TSV044 at `y.inner`. Only the cycles that add steps
(`a.inner = a`, `a = a.inner`) keep the read-site answer.

### r4-177

**Admission reuses proven conflict classes, written-type cursors and indexed paths.**

**Rule.** A8 conflict discovery asks one representative per proven kind class through the contract's class lookup,
`#conflictClass` and `#conflictGroups`. The groups union identity and class edges that preserve kinds at every path, use
their least tag as name and keep class, identity and F18 namespaces separate; finishing named literals bypass grouping
after a stop. `levelsOf` caches a written type's element-depth walk by `TypeTerm` identity and advances one element at a
time. The contract's index of relevant subpaths holds full paths, so a preset read does not visit unrelated siblings.

**Reason.** These mechanisms remove repeated conflict-class discovery, repeated written-type walks and nonrecursive
preset sibling scans without claiming the remaining per-copy and per-path costs are solved.

**Source.** Merged PR #1319 for the bounded #1078 shapes and repeated written-type walks in #1194, 2026-10-28.

### r4-178

**Positioned-prefix proofs use the solver lifecycle and preserve the sharing seam.**

**Rule.** A positioned-prefix entry's proof payload is demand-owned, with semantic payload change detection; an ordinary
pass-local cache is insufficient. If the payload needs a second lifecycle rather than being a solver-owned result,
return that API seam to design. Both modes reuse the same original occurrence's prefix and compose original syntax-child
transfers; `withoutSharing` disables equivalent-value, alias-chain, level, stop and class answer reuse, and all four
modes remain equal in answers. Claim closure only for proved families; report a nonseparable contextual-frontier residue
with its state count and cause, without relabelling it as a technical limit, and keep allowances unchanged.

**Reason.** Solver ownership avoids a second proof lifecycle, and sharing-off retains only the original-occurrence and
original-child reuse that the ruling permits.

**Source.** The lead's G3 build rulings after Sol round 2 and Astra design review round 2, 2026-10-29.

### r4-181

**A whole-copy ring uses one finite cut with distinct member ports.**

**Rule.** Represent each whole-copy ring once as a component with distinct member ports and one closed prefix result,
using a finite simultaneous cut. Use one shared inherited contract and decision recipe with sparse member-local ordered
overlays; each member keeps its own decision, type and site. Position each contribution's flow on G3 continuations and
solver-owned payloads, with one contribution comparison and a sparse obligation frontier. The bound is O(N + E + Q + F +
U + J + P), strictly linear for the proved transparent sparse ring families and output-sensitive for the conflicting
four-axis case, with contextual F/U growth exposed. Sharing-off reuses the original ring equation and original child
proof once while keeping each member and copy occurrence distinct and every disabled equivalent-answer reuse disabled.
Keep the solver's single lifecycle and existing allowances; return a failed cut-equivalence, sharing-seam or
named-family bound to design before dependent work.

**Reason.** The finite simultaneous cut replaces entry-dependent discovery while retaining each member's own answer and
site.

**Source.** The lead's four rulings on Sol's G5 design and Astra's design review, 2026-10-29.

**Bounded by:** Merged PR #1394 (2026-10-29) applies the finite cut with entry-by-entry equality in every query order,
subject only to [r4.185](oracles.md#r4-185)'s case-5 order exception.

### r4-197

**Stored-value readers use ordered transfers from one recipe per task.**

**Rule.** Admission's walk keeps one `expand` recipe per task, memoised per pass, and `stopsOf` uses the same DFS over
those recipes. `heldMeetings` reads A2's `heldInput` view per task and lane, with owing unchanged. `transferredDecider`
supplies `earliestDecider`'s value phase from decider groups: merge choice rows in key order, test eligibility per entry
before choosing the earliest, and do not read below an operation at the path's end. With sharing, read once per class
and path and keep answers per group, rest of path and mask; a written copy on the path asking a type falls back to the
stop scan in its own order. `valueStructure` and `collect` keep structure per value and strip, holding parts by
reference.

**Reason.** Reading carrier transfers replaces the per-element `ownOf` to `stopsOf` walk and removes the
nested-selection and nested-choice decision products.

**Source.** Merged PR #1423, G3 part 2, 2026-10-29.

**Changed by [r4-336](#r4-336)** for the written-copy fallback outside decisions: group summaries answer there, and
decision scans stay as they were.

### r4-202

**A decider region holds paths as parent-linked step nodes.**

**Rule.** A `regionOf` path of a decider region is a `RegionPath` node one step below its parent, never an array or
text. `forEachPath` follows the decided path's rest node by node, each node remembers its path's distinct values, and
`holdsWritten` reads the two facts recorded when the region is made. Path equality remains exactly the former text
equality, because a step contains no dot; preserve the former region's charges to the unit.

**Reason.** Text-keyed regions duplicated every level's arrays and text inside the decision demand, turning a deep
literal's linear decision quadratic and exhausting its allowance. A changed per-path charge moved decisions across fixed
allowances, so it was restored.

**Source.** Merged PR #1441 for #1438, 2026-10-29.

### r4-234

**A preparation generator owns its dependency frame while it advances.**

**Rule.** In a written-decider proof bridge, each preparation generator owns an explicit frame active only while it
advances, with suspension, resumption and abandonment on a cycle restart. Attribute reads to the active frame and cached
link answers to the frame that first produced them or reread them; retain the stack-mismatch assertion as an invariant
that never fires. For typed parameter defaults mixing host, null and literal elements, with loop items copied to typed
bindings, retain the reference scan's decider and inherited provenance.

**Reason.** The waiting driver can suspend or abandon a preparation generator out of stack order when a cycle grows, so
an admission-wide lifetime stack attributes dependencies to the wrong owner. An unchanged admitted type alone is
insufficient: the typed-set case kept its kinds but changed its decider and inherited flag.

**Source.** The lead's decision after Sol prototype round 6 for #1444(b,c), directing round 7, 2026-10-31.

**Bounded by:** The lead held #1444(b,c)'s proof bridge for its cost (2026-10-31). The decider and inherited-provenance
requirement remains.

**Changed by [r4-336](#r4-336)** for the frame machinery: a decomposition that needs no proof bridge replaces it.

### r4-336

**Summarise written deciders only outside decisions, with forget epochs.**

**Changes [r4-197](#r4-197)** for the written-copy fallback outside decisions: group summaries answer there, and
decision scans stay as they were.

**Changes [r4-234](#r4-234)** for the frame machinery: a decomposition that needs no proof bridge replaces it.

**Rule.** Answer `earliestDecider` questions outside decisions from a rank-ordered fold of group regions, one summary
per group, rest and masks, using written-copy representatives and a lazy first value. An open list join takes its
operand first; otherwise take the earlier of the earliest written copy and earliest deciding value. This replaces
[r4.197](#r4-197)'s written-copy fallback outside decisions and [r4.234](#r4-234)'s proof bridge. Keep a decision's own
scan unchanged, so its debits remain identical by construction and no proof bridge is needed. Use the solver's count of
forgets as the summary epoch, replace summary maps whole when it changes and never write the ordinary caches after a
forget. A routed question reaches no decision: `into === null`, with a depth flag enforcing that boundary.

**Reason.** The quadratic cost was entirely in questions outside decisions; leaving decision scans intact removes the
need to bridge summary proofs into their debit lifecycle.

**Source.** Merged PR #1685 for #1444(b,c), 2026-11-04.

### r4-360

**An admitted-structure certificate waits for its depth and noninterference proofs.**

**Rule.** Do not construct the admitted-structure certificate while its soundness argument is incomplete; resume only
after closing the check-depth bound and C5, the decider-site noninterference proof for callers continuing after
`SliceDepth`. Narrowing it to a direct-spine shadow-only construction with the oracle as its only test requires a
separate owner-visible decision.

**Reason.** Equal `LevelProof`s at several depths did not prevent a later finite check, and recording shared work moved
a stop at the total allowance. The direct-spine recurrence left the general depth bound, local-flow case, passivity and
C5 unresolved.

**Source.** The lead's ruling (comment 8614) after Astra's two design reviews and Sol's revised proposal review,
2026-11-05.

### r4-375

**One solver-facing A4 service, shared by the solver and admission.**

**Rule.** The inherited written domain (A4) is one solver-facing service, read by the solver and by admission alike. It
exposes its reads to the solver's existing proof, component and held-choice lifecycle: no recursive admission run, no
private fixpoint, no new global restart. Admission reads the same completed proof. A completed A4 level never turns a
lost external-store descriptor into a complete proof. The call-site snapshot's scope stays F18's typed calls; other lazy
defaults keep their contract read.

**Reason.** The solver and admission disagreed on nine written-number copy records: the typed call answered `integer`
from its default, while admission decided the destination `number`. Reading admission's inherited marking from the
solver cannot work, because the inherited scan reads the solver's value items, so the typed call's answer would ask
itself. Two copies of A4, or an assertion in place of a construction, were rejected, as was a single restart, which has
no stability argument for general receiving dependencies.

**Source.** Sol's design round on F18 (comment 8155), and the lead's rulings (comment 8156), 2026-11-05.

**Changed by [r4-377](#r4-377)** for what the service answers: it also proves the domain a copy carries, for admission,
transfers, literal checks and numeric obligations.

**Changed by [r4-472](#r4-472)** for the type a copy keeps: it takes its source's kinds, widens by its own later stores,
and narrows within a union to the member its value has.

### r4-377

**Copy deciders use a grounded carried-domain proof on the shared selection service.**

**Changes [r4-375](#r4-375)** for what the service answers: it also proves the domain a copy carries, for admission,
transfers, literal checks and numeric obligations.

**Rule.** Extend [r4.375](#r4-375)'s solver-facing selection service with a grounded carried-domain proof consumed by
admission, transfers, literal checking and numeric obligations. A copy retains its attached type rather than deciding
from current items; rejected or external values decide nothing. Keep the written-receiver projection separate: an
inferred number is not F18's written context, and current-value certainty, guards, presence and ingress provenance
remain separate facts. Distinguish independently modified copies sharing one origin, and schedule a constrained
descendant of an open incoming object as a copy-boundary decision discharged by the ordinary receiving route.

**Reason.** The copy-decider family needs to distinguish carried domains from current values, independently modified
copies from a common origin, and constrained descendants of open incoming objects.

**Source.** The lead's rulings on Sol's copy-decider family design (comment 8681, which names its five issues),
2026-11-05.

**Changed by [r4-472](#r4-472)** for the type a copy keeps: it takes its source's kinds, widens by its own later stores,
and narrows within a union to the member its value has.

### r4-470

**A holder decides by a built-in's declared element type read through the contract, where every whole list agrees.**

**Rule.** A built-in whose table declares its result's element type (`declaredElement`) marks its whole list with that
kind (`declaredList`) and, on the contract side, the list's possible emptiness as declared. A contract read
(`contractRead`) of a root list's one `element` step, whose one kind fails definiteness only there beside declared marks
alone, and whose key's whole contract holds only lists marked with that kind, carries the kind as the holder's element
domain (`domainOnly`). Admission's read of a stored value alone takes such a kind as definite, at a one-step `element`
demand, where every `empty` mark beside it is declared, the kind is unguarded, and every whole-list alternative of the
stored expression carries the same kind. Marks merge only where both items hold the same one; list `+` keeps the kind
where every operand carries it or is a written `[]` (V30 §16). A selection, an operand and a loop read presence as
before (C6).

**Reason.** V30 §12: "A method's result whose table gives its element type has that type also when it holds no
element". A function's result, a read across a loop, a call boundary or a handler take the contract, where a possibly
empty list's kind was possible and so decided nothing, and a later store of another kind ran unchecked. A contract
cannot name the store that reaches a read, so the proof needs every value the contract can hold to agree: a `null`, a
plain `[]` or another kind anywhere in it, or a choice that may give one, decides nothing, as before (ADR 0021 rule
1.3; V30 §§12, 16, 18). V30 §13's `hasKey` copy stays a warning.

**Source.** #4652 (the pre-research's candidate B, ruling 48797; the cut after the look, ruling 48848; design round 1's
candidate 1, #4687 comments 49033 and 49039). Bounded by #4691 (a deeper projection, a contract shared with another
value), #4681 (a mixed emptiness), #4683 (two declared routes joined), #4309 (set operations).

### r4-472

**A copy inherits its source's kinds, not its strictness, and narrows within a union.**

**Changes [r4-375](#r4-375)** for the type a copy keeps: it takes its source's kinds, widens by its own later stores,
and narrows within a union to the member its value has.

**Changes [r4-377](#r4-377)** for the type a copy keeps: it takes its source's kinds, widens by its own later stores,
and narrows within a union to the member its value has.

**Rule.** A copy's decision holds three facts apart: its source's domain at the projected source, the members its value
has at this occurrence, and the check data reaching the copy owes. The copy takes the domain's kinds and then widens by
its own later stores, to `number` and to optional, while a store of another kind is an error; of a union or an optional
it takes the member its value has at the copy. Where one kind and `null` can both reach the copy, that kind decides it,
optional; where more than one member beside `null` can, the first later store that settles a kind decides it, with a
warning and a check at the copy; a store of a kind no member of the copied union takes is an error there. A removal's
holder follows its selection twin ([r4-468](contract.md#r4-468)). Data from outside that reaches the copy is checked by
the copy's decided type after its proved stores; a copy that decides no kind keeps the check its source's type gives. A
default or a fallback over a copy is judged as over the same value written without a type. This changes
[r4-375](#r4-375)'s and [r4-377](#r4-377)'s retained type, in part.

**Reason.** The owner's copy rule (V30 §12, ADR 0021 rule 1.3); the first design round showed that one fact for the
strictness and the checks lost checks.

**Source.** #4262's design rounds (comments 49170 and 49226) and the coordinator's rulings 49231, 49267, 49410, 50259,
50297, 50575 and 50642, 2026-11-29; that one kind beside `null` decides the copy is the compiler coordinator's reading
of V30 §12, no owner decision (#7013, comment 151007, 2026-12-22).

**Bounded by.** Carriers that supply the projected domain and the members at the copy. Kept as before: the refusals of
a value passed through a parameter without a type (`untypedFunctionPlace`, `transferDerived`) and of an unsupported
receiving place; the screen of a written root union's read (#3965); a nested open path that reaches a closed store
(#4568); an unsettled union copy in any literal, a list or dict literal element whose complete written type holds two
kinds or more besides `null`, and an unsettled copy no later store settles (#4700); a list `+` of a copy and numbers,
or of an operand whose written type leaves the path open (#4701); an open part holding a list, dict or object
(#4704); a copied `null` part below the copy's own level (#5381); an open part of a copy in a literal (#4711); the
`null` a copy of an optional type takes from outside data, and a copy that narrowed that `null` away where a later
store of its own brings outside data (#4712); a copy of a written `null` before a copy of another type (#5381); the
warning at a variable's outside store where it trades copies with an unsettled copy (#5381). A selected `default:` that
lands in a receiving store keeps `main`'s check, and a copy whose deciding store also brings a kind its copied type does
not take keeps its strictness.

**Changed by [r4-578](#r4-578)** for the start value of a speaker's custom property: outside data that a written type
has checked is not checked again there, where the kinds that type allows all fit the property.

### r4-476

**An `otherwise` whose left has a written type open where it is read gives the place no type from its fallback.**

**Rule.** Where no contribution decides a place and the key contract's kinds beside external data would publish it
(`computeDecided`), the place is left open instead when its stores are governed there (`governedAt`): a concrete
contribution of one comes through the right of an `otherwise` whose left supplies a written type open at that path, and
none comes from another source, and no value that may be selected there is unproved: only a proved absence is neutral.
Each store's value is answered at the path once per value, node and path,
by an explicit stack (`resultOf`), each operation by what supplies its result there: a written place by its type; a
literal's cells, only the one a fixed selector reads (`[a, b][0]`, `get(0)`, a dict's literal key); an `otherwise`'s
left where that is open, all its right brings there then governed, else each arm it may give, the kinds
of an arm it never gives still counted; a `get`'s entry and its reached default; a `load`'s or `fromJson`'s expectation
as its reader takes it (`readerDefault`: the default's where the reader takes the path from it, the stored value's where
the default proves none there, a literal without the field among them), or a default read of a written name that types
it, a computed default with no written reader expectation unproved, its own result counted apart; a list `+`'s, a
projection's, an iteration's, a
copy's or a removal's operands, each that may
supply the path. A copy (a named read, a call's result) counts its own concrete kinds: the
stores its read takes are not followed, nor the type an unwritten place inherits taken; a written place open at the path
counts none of its own, which that type governs (rules 1.1, 7.1). Only `null` brings no type, and a
literal or `null` with no value at the path nothing. Anything else (a host value, a definite kind outside a governed
right, a reader's result with no written expectation, a cycle, any other operation) is unproved, and a store whose
answer is unproved keeps the fallback's type and its check. The scan, F17a's joined
kinds in the value and the key contract,
and how a decided place's type is decided do not change; only the publication of an undecided one does.

**Reason.** V30 §18 and ADR 0021 rule 7.1: the result has the left's type; V30 §13: an open part of a written type holds
every kind, so by rule 1.1 it settles nothing where it is read; rule 1.6: an independent store keeps its effect. A left
of no written type is held to the fallback's type (#4217's reading).

**Source.** #5075's page (comment 60874), its note (61051), the look (61074), rounds 1 to 5 and the final review on
#5130 (61217, 61431, 61996, 62620, 63080, 63417) and the design reports (61286, 61542); the coordinator's decisions
60882, 61096, 61118, 61290 and 61566, 2026-12-01, and rulings 62009, 62797, 63247, 63260, 63428 and 63474, 2026-12-02.

**Bounded by.** An unwritten function result that returns a written open place keeps the fallback's check (#5109), and
so do a host left beside a written right, as `((hostOther otherwise written) otherwise [9])[0]` (#4217), and a named
read through a store: a join read through a stored place, as `let a = w otherwise {v: 2}` then `a.v`, and a read at
the type an unwritten place inherits, as `let box = [w]`, `box = [[hostOther]]` then `box[0]` (#5170, cut by ruling 62009
point 5 and ruling 62797 point 5), and a list `+` of a written open list and an ungoverned one, as
`([w] + [[hostOther]])[hostIndex]`, read by its operands and not by the joined domain (#5170, rulings 63247 and 63260).
So does a reader's result typed by a default that is an expression, as
`load("missing", default: load("k", default: hidden))` (#5170, ruling 63474).

**Changed by [r4-506](#r4-506)** for an open part of a written container: beside one, as beside outside data, a place
that only a governed fallback types is open.

### r4-477

**A text's or a collection's `length` in a stored value contributes a whole number, not what its owner's stores hold at
`length`.**

**Rule.** A `length` read whose owner's contract, after removing the emptiness marker and `null`, holds one or more
kinds, all text, list, set or dict, is no copy of a key in admission's walk (`sourceOf`): where it stands in a stored
value it contributes its own kinds, a whole number, and a whole copy that brings it is checked where it meets a place.
Other owners use the usual source-key lookup; for one that may be an object, `length` may be its own property.

**Reason.** Read as a key below its owner, the length took what the owner's stores hold at `length`, which is nothing,
so the copy met no place and a whole number reached a part a text decided unchecked (V30 §12). An owner that is `null`
gives no length: the read errs, or the run stops there.

**Source.** #4593's plan (comment 63930), its look (comment 63950) and the coordinator's decision (comment 63955),
2026-12-02.

**Bounded by.** An element of a written collection in such a value (#4472), an outside value in it (#5215), and an
optional owner from outside data tested not `null`, which gets a run's check at the copy (#5221).

### r4-478

**A stepped copy's check leaves out a path only its cycle brings another kind to and nothing reads.**

**Rule.** Where an inferred `let` object's only writes are its object-literal initializer and one whole copy, on a loop,
of a named property `s` of its own value (`a = a.inner`), admitted and reached by the flow (a copy in `repeat 0` or
`while false` keeps its check), a store warning at that copy for a path `q` of property names off `s` (a property named
like an internal step or a list property included) is waived when, at each level of the initializer's literal along `s`,
`q`'s value is a scalar literal that no operation makes (no interpolated string, no computed value; read in the identity
view, so an identity call of such a literal is one, [r4-452](contract.md#r4-452)) or absent, and every value above it on
`q` is an object literal; the initializer's own value is present and fits the decided type, a value one level down fits
it where present (a `null` as the decision admits it), and every offending kind is a literal's two or more levels down;
no kind meets `q` at the copy itself (any `atCopy` entry vetoes by itself); and no read of the binding selects a path
above, at or below `q` (a whole use, a call, a save, a result or a copy of the binding keeps it). The warnings that
store made at `q`, their part checks and `q`'s property in the copy's check go together, all the store's waived paths in
one walk of the check; a property's object stays checked with its other properties. No pass with a stopped decision, a
stop, a receiving completion or written-only stores waives, and another store diagnostic at the copy whose destination
path lies at or below a waived path keeps the whole check (a diagnostic of another rule carries no such path and is
published as it is). This keeps [r4-154](#r4-154)'s read-site answer for these paths, where the candidate route checked
at the copy until now.

**Reason.** V30 §12 and ADR 0021 rule 1.1 check such a kind at its first direct read or store; where the path has
none, the copy's stop halts a run the language lets finish. Moving the check to the read needs a check of a plain
store's selected slot that the plan does not have, so this cut needs only local evidence at the copy.

**Source.** #4024's design round 1 (comment 64463) and the coordinator's decision 64466, 2026-12-02.

**Bounded by.** A read or store of the path, a read before the loop, a whole use of the binding, two connected
bindings, another writer, an indexed or collection path, a value at the path that is no such literal, a kind the copy
meets on the first lap, and a copy step `first`, `last` or `random()` (whose warning stands at the root) keep the
copy's stop (#4024's residual).

### r4-480

**An open element does not decide a literal's cell before a known one.**

**Rule.** The cell rule (`fitOf`) tries the kinds of elements that do not admit every kind before those of an open one
(a written `list`'s part, every kind fitting it), so a known peer decides the cell whichever stands first, and the
open element's value is checked against it where it meets the cell, as it already was where the known peer came first.
An open element's kinds are tried where no known element stands or the known ones fit one of them: known peers no
known kinds fit are the cell's conflict, whatever an open element beside them holds.

**Reason.** V30 §12 and ruling 63965 on #4217: a known type decides and what the compiler cannot know is checked when
the script runs; the first-found candidate made `[openJoin, ["cedar"]]` open, and ran a whole number beside text
unchecked, where `[["cedar"], openJoin]` stopped it (#2266); and an open element beside two known ones that conflict,
`[[1] + [2], ["elm"], open]`, hid their conflict (#5300, comment 66354).

**Source.** #2266's design report (comment 65025, clause 4) and the coordinator's decision (65031, point 3), 2026-12-02.

### r4-481

**A join's (a list's `+`, a collection's `union`) right operand fits the element type its earlier operands decide,
inline as in a variable.**

**Rule.** A list's `+` (and `+=`) and a collection's `union` (r4-479) hold both operands' elements, so a join's right
operand must fit the element type its left operand holds, as a store into a variable holding the left one must
(`joinElements`); a `+`'s operands are lists, a `union`'s lists or sets (V30 §16). Each value's element type at a path
is the one a variable holding it is decided by (`scanAt`), so a join answers the same inline as kept in a variable: an
operand's own (`decidedAt`: a written copy by its type, a read or a call by its place's decision, else its elements'
kinds as a literal's earliest element decides them, `earliestDecider`); a join's from its operands' in evaluation order,
the earliest deciding there deciding, a written type by itself, else with the kinds of every operand the join holds;
each operand's domain by `joinedDomain` (an open one leaves the join open, one holding only `null` decides nothing but
at a strict written destination). A right operand whose elements there are of one other family, none of whose kinds
fits, is an error at its join, unless the written type the tree lands in directly holds both, and is rejected from that
join. Where one side's exact written whole-number type meets numbers and no written destination of the result accepts
both, the route refuses the join by name (#4574: its result would keep the written type where V30 §16 joins them into
numbers), a `union` with a set operand too; a direct `+=` follows its target's rules. A right operand is compared at the
paths of its own structure, a join's at its collection levels as a variable holding it is (`pathsBelow`); a join's paths
are its operands', the smaller one's added to the larger one's, so a chain of k joins, on either side, costs its
operands' structures once. Each error is reported with the join, the path, the decided kinds there and the operand's,
the tree's value, whose declaration a fix may give the type (#1268), and the type it writes: what the tree's elements
hold at each collection level down to the path, its `null`s and numbers kept. Before admission settles, a join an
operand of which is read through a decision is undecided; after, a join an operand of which a stop left undecided
(#2289: a literal's element) is not compared.

**Reason.** ADR 0021 rule 1.3, V30 §§4, 16: a join's elements are one collection's, so a mixed join is the mixed
literal's error (#1272), and a value answers alike wherever it stands.

**Source.** #1272 (the join check), moved from `joinElements`' comment by the coordinator's ruling on #2266 (comment
65495, point 3), 2026-12-02.

### r4-485

**A literal element whose items hold no definite kind counts by its read's evidence: its own items, then its checked place.**

**Rule.** Where a literal's cell at a path holds an element of no definite kind, whether its other elements fit or
already conflict, its verdict there after admission settles is the same cell asked again in an evidence evaluation (its
indexed elements, its copies left out, a nested literal's own cell), each such element completed by `decidedKinds`: one
walk along the remaining path through any alternation of literals and reached arms. An `otherwise` reaches its left
where the left's whole value may hold one, and its right where that may be null (a checked read of outside data by its
place's decision), each `otherwise`'s reached arms and operand wholes read once an evaluation between the solver's
forgets and before a stop, whatever the path; a literal with one store at the next step (a property, a singleton's
element) is read on below it, one with more by its own cell there in the same evaluation; any other arm (a variable's
read too, whose literal's stores are not its own) by its own items at the path (a definite kind decides; `null` or
emptiness alone decides nothing), then, where they hold outside data's unknown and the arm reads a variable, by the
variable's decision there, which every store into it is checked against. An arm open there (an unknown no decision
names, a place every kind fits) leaves the element deciding nothing. `fitOf` gives that answer's fit, earliest kind,
conflict and misfits; each misfit is the literal's error, reported and rejected once: where the gated answer's conflict
came from the evidence, at the first expression in it the walk finds supplying a misfitting kind, else at the innermost
expression whose own items misfit (#5410). A comparison of a literal with a named element and the check builder read
this one gated answer; a comparison of a literal with no named element takes the evidence's kinds alone (#5410). The
evidence stays out of the solver's runs and admission's decisions.

**Reason.** V30 §12 and ruling 63965 on #4217: the compiler types what it can know. A host value stored into a decided
variable is checked there, so its later read holds the decided type; a variable's other stores alone prove nothing of
a read whose own items say null or empty (#2266's design report, clause 3).

**Source.** #2266's design report (comment 65025, clause 3) and the coordinator's decision (65031, the second pull
request), 2026-12-03; #5358's final design report (68171) and decisions (68175, 68652).

**Bounded by.** The literal's own element level, at the paths its cell's index lists. Below the element, two elements
each read through a reached checked arm, whose shared path no contributor lists, are not compared there (#5408).
Its cost is linear in each dimension, never their product: about 8 units for each evidenced path and 11 for each step
of a reached `otherwise` chain, read once. So a row the base plans within that margin of the work limit stops: 1,156
chained fallbacks by 1,120 fields plans at 29,979,838 units on the base and stops with TSC012 at 30,000,023 here
(ruling 68774).

### r4-486

**A written read that holds only `null` at its own level decides nothing in a literal's cell.**

**Rule.** A read of a written type that holds nothing but `null` at its own level decides nothing in a literal's cell
whose query has no pseudo-step below the element, as a `null` literal does, where that read is the cell's element or
reaches it by object property steps (`describe`). Its level is the deciding read's, where that read is one direct read
(a single stop, not deep, through no operation) whose written type, its own or one it copies, decides, reached from the
element by object property steps of any name, and else the element's own. Only a nonempty answer of `null` items proves
it; an empty, mixed, unknown or stopped read proves nothing. The queried path's own items still give the element's
`null`. Where that level may hold a value, every level below keeps the written type, an empty collection's included.

**Reason.** ADR 0021 rules 5.1 and 5.2 narrow the read to `null`, which settles nothing (rule 1.1) and makes the element
optional (rule 1.3). Below the read's own level the cell's items cannot tell a real empty collection of a written type
from a projection's empty marker, so a deeper `null` proves nothing there.

**Source.** #5260's design round 1 (comment 67924), the coordinator's decision 67928 and ruling 67959, 2026-12-03;
#5405's ruling 68622 (the pseudo-step cell and the copied object), 2026-12-04.

**Bounded by.** A collection that reaches the cell and holds only `null` farther down, and a read behind an element step
of an inner literal (`[[a], [8]]`) or inside a copied inferred object (`let item = {b: a}`, then `[item, {b: 9}]`), keep
their written type (#5386); a store into the literal's place decided by the scan's copy of the written type (#5381);
reads whose narrowing to `null` the flow does not join or keep (#5383).

### r4-500

**A whole variable's union read as a literal key's load default is judged at the load's own consumer.**

**Rule.** A read of a written union that is a whole variable and stands as the `default:` of a load under a literal
key, bare, in parentheses, or as the one argument of a function that only returns its parameter, is judged as the load
at the load's own consumer, by the variable's written kinds before any narrowing at that line. It passes where that
consumer uses the value up or a written place takes it whole, and keeps "this read of a written union" elsewhere, a
consumer whose check warns and a literal's cell included. Every other read through an identity call keeps its hold.

**Reason.** ADR 0021 rule 6.2: "A default that is a variable with a written type, written bare, in parentheses, or as
the one argument of a function that only returns its parameter, gives that written type, whatever value the variable
holds at that line." The load's value holds the key's type, which that written type gives or a declaration elsewhere
checks (rules 6.4 and 7.3), so the union loses nothing at the default; the written kinds keep the answer independent
of what the variable holds at that line.

**Source.** #3965's page (comment 92336), the look 92437 and the coordinator's rulings 92346, 92481 and 92850 (the
owner's clause for rule 6.2); #6154, 2026-12-10.

**Bounded by.** A union holding a `number` keeps the base's refusal but at r4-502's one form and use (#6140). A read
that is no whole variable (an element, a property), a computed key, and an identity call's argument anywhere else keep
the hold (#3965).

**Changed by [r4-512](#r4-512)** for an argument at a parameter without a written type: a union of scalars but `number`,
with `null` or without, or of lists of these, passes where every use of the parameter only observes it.

### r4-502

**A `let`'s own `number | string` is read at a text's `${…}` alone.**

**Rule.** A `let`'s own type written `number | string`, in either order, passes the syntax screen; a grouped spelling,
`(number | string)` or `(number) | string`, is the same written type. A read of that variable passes where it is a
text's `${…}` operand, through source parentheses but no identity call, and keeps "this read of a written union"
everywhere else. Every other written type keeps the answer it had before.

**Reason.** V30 §13: "A number becomes text through interpolation, as in `"${count}"`." That use needs no whole
number, and the read gate keeps every place V30 §12 requires one. Four rounds of #6129 found a whole-number place for each wider lift (ruling
92040 point 7); this form and use free a converted script, which the count shows (93304).

**Source.** #6140's page (93304), the look 93405 and the coordinator's decision 93409; #6140, 2026-12-10.

**Bounded by.** A parameter's and a global's `number | string`, any `integer | number` and every nested form keep the
answer they had before (#6140).

**Changed by [r4-537](#r4-537)** for the forms and their uses: `number` beside one of `string`, `boolean` and `list`,
with `null` or without, passes the screen, and is read wherever a use finishes it.

### r4-509

**A literal's cell is checked where it is built only where its receiving type is established at the cell's whole path.**

**Rule.** The cell rule admits a literal that is no literal's member, its cells and those of the literals inside it,
in three closed forms: a literal stored whole into a place with a written type, which gives the type along the cell's
whole path, every union arm that holds the step, and none where an arm leaves the step open; the start value of a
`let` that name checking proves no code assigns, stores into, or changes or reorders in place; and a literal no place
keeps, whose only use is a `say`'s or a `save`'s value or an expression statement, an index read of it, a property read
of it but a dict's `values`, a call of a method that only reads it and gives a truth value, a whole number, text or
one element, an `==` or `!=` operand, a type test or a text's `${…}`. In the last two the type is the literal's own
decision, where a copy of a written union that may hold more than one of its members beside `null` decides nothing, a
whole number widening to a number where such a copy may hold one; a path nothing else decides is open; and a literal
holding a value the analysis gives no type but outside data and an untyped parameter's value (`remove`'s documented
`null`, a written open collection's element, a value deferred to its call sites or past the analysis's budget, through
any copy, selection or call) keeps the base's answer. A literal below a list's, set's or dict's element whose path is
open keeps the base's answer; below records' fields alone
it takes its own decision. A cell whose value, type tests applied, is not of that type at every level gets the check
and a `TSV041`, none where a `TSV041` stands inside it, a `TSV041` or an error at an expression holding it, an error
inside its literal, or, for a whole read of a variable or host name, a store's `TSV041` at a whole read of it anywhere
against the same kinds or this rule's at an earlier one against the same type.
Outside data's `null` in a cell whose type no `null` element made optional is such a misfit: it stops at the cell even
where a later `otherwise` would replace it. A literal none of whose cells, each read at its own level only, holds
outside data, an untyped parameter's value or kinds of more than one family is not walked: a part deeper in a cell that
is no literal keeps the base's answer, so that a literal of k copies of a k-field record costs no cells × fields
(#4636). Every other literal keeps the base's answer, but for the checks below: its decision, errors, refusals and checks
never change.

A `let` without a written type that starts as a list, set, dict or record literal and that other code writes (#6363) may
get a check at an occurrence of outside data its writes bring, where the script has host names. Its writes are its start
value and each `assign` or `mutate` the collector records for its binding: a whole, member or index `=`, an `add`, or an
`addAll` of a list literal, each landing in this place; a removal, a clear and a reorder bring none. Their values hold
only list, set, dict and record literals, number, plain text, truth value and `null` literals, written numbers, outside
data and record copies. A written number is one the source alone gives through signs, parentheses and arithmetic over
number literals, as `-7`, `-(3 + 4)` and `7 * 2`. It counts only where none of the place's values and copied records has
an identity call in it, as `id(3)` beside `-7`, whose kind another call may widen (#3856); otherwise the whole place
keeps the base's answer. Outside data is a host name no code writes, or a fixed key of a `let` that no code writes,
starting as such a name, whose written dict type holds more than one of number, text and truth value and nothing else
but `null`; each is read nowhere but in these writes, as often as they read it (a test is a read). Each open read must
still hold only outside data, possibly empty, at that occurrence; otherwise the whole place keeps the base's answer. A
record copy is the only read of a `let` that no code writes, without a written type, starting as a record literal of
such scalar literals, written numbers and outside data. The literals' and written numbers' kinds alone decide each
path's type, read by no flow: a whole number widens to a number, `null` makes a path optional, outside data decides
nothing. Only an occurrence whose path is decided and scalar gets that type as its check, a record copy that of its
decided fields holding outside data, each with a `TSV041` under the warning rules above, all of the place's or none: one
that a check at the value proves no weaker, or the store's check at the value's own place in the literal, is
left to the base; a weaker check at the value, or a value that can carry none, leaves the whole place to the base. Any
other write or value (a compound store, another call, a read of another place, any other operation, a selection, a
duration or other literal, two kinds at one path, records with other fields) keeps the base's answer for the whole
place.

**Reason.** V30 §12 checks a copy that decides nothing against the kind another element decides, at the copy. A place
another write can reach may widen that kind later (rule 1.2), wherever that write stands, so such a place is admitted
only where the collector's write constraints account every write and no contributor's kind depends on flow: a literal's
or a written number's own, or outside data read nowhere else, which decides nothing. The published decision stays the
base's, so a cell the rule does not admit keeps the base's answer and nothing later relies on a narrower type.

**Source.** #5758's page 98663, the look 98684, design rounds 1 (98733) and 2 (98830), and the coordinator's
decisions 98741 and 98844, and on #6392 99735, 99778 and 99800, 2026-12-11 and 2026-12-12; #6363's page 102148, its
design round 102466 and the coordinator's decisions 102187 and, on #6492, 102472, 2026-12-12.

**Bounded by.** A cell of an inferred place another write can reach outside the written `let`'s closed set (a `global`,
a place that starts as no literal, #5505; a contributor the set leaves to the base, #6363), a literal whose type is
inferred and that holds a value the analysis gives no type (#6406: such a value's domain is not known, so a check
against its peers could stop a valid value), a carrier (`+`, `otherwise`, `union`, `take`, `toSet`, a dict's `values`, a
default), a `for … in` collection, a transfer into an untyped parameter, an addition into an inferred list outside a
written `let`, a cell whose kind only a storage key decides, or a later store outside a written `let` (#5945), and a
cell whose warning the route refuses, its answer taken from a function's transfers, keep the base's answer; the
published decision stays the base's (phase 2).

**Changed by [r4-542](#r4-542)** for an outside value beside written numbers in a list or dict literal that is only read
by element: where guard P reserves it, it is checked there as its peers' kind.

**Changed by [r4-563](#r4-563)** for a cell a `load` gives: it no longer keeps the base's answer.

**Changed by [r4-564](#r4-564)** for the start value of a speaker's custom property: it no longer keeps the base's
answer.

### r4-506

**A place that only a governed `otherwise` right types beside a written container's open part is open, as beside
outside data.**

**Changes [r4-476](#r4-476)** for an open part of a written container: beside one, as beside outside data, a place that
only a governed fallback types is open.

**Rule.** This widens [r4-476](#r4-476) past external data. Where no contribution decides a place and its key
contract holds a concrete kind beside an `unknown` that is a written container's open part (`openPart`), the place is
open when its stores are governed there (`governedAt`, unchanged). Before, only an `unknown` of outside data led to
that test; an open written part, such as the element of a call's written `list` result or of a global's written
`list` read inside a function, answers `opaque` without that reason. The undecided place then took the contract's
concrete kinds, the fallback's, and a store bringing outside data owed a check against them. Every other place keeps
its answer.

**Reason.** V30 §13 and §18, ADR 0021 rule 7.1, as for r4-476: the left's written type is open there and settles
nothing, so the fallback gives the place no type. `let v = choices()[0] otherwise fromJson(hostValue, default: 0)`,
with `choices` of written result type `list`, stopped on `"Ada"` with `TSR058`. The test is asked only beside such an
open part, the form this entry admits: asked beside any `unknown`, it walked a list join of 1,100 records once per
field and multiplied its work twentyfold (#1572's join).

**Source.** #6193's page (97133), the look 97152 and the coordinator's decisions 97143 and 97168, 2026-12-11.

**Bounded by.** A left of no written type and no type the compiler can know (a host value, an untyped parse, stored
data, an unwritten call's result) is held to the fallback's type and checked when the script runs (ruling 63965 on
#4217). A bare list's element typed from its function's returns, with V30 §12's compile error for a literal fallback of
another type and a `string` check on a parsed fallback, stays the base's answer under #5835. An `otherwise` on a loop
variable over a written list keeps the fallback's check: the binder has no written type of its own (V30 §23) and r4-476
follows no named read through its stores.

**Changed by [r4-570](#r4-570)** for a left of no written type, checked when the script runs: the stored value has the
warning now.

### r4-512

**A positional argument may carry a written union through a parameter whose uses only observe it.**

**Changes [r4-500](#r4-500)** for an argument at a parameter without a written type: a union of scalars but `number`,
with `null` or without, or of lists of these, passes where every use of the parameter only observes it.

**Rule.** This narrows [r4-500](#r4-500)'s hold on arguments to parameters without a written type. The read may
carry scalars or null, or lists of those at a fixed depth. Follow every read of the unmodified parameter. A scalar
or null may be interpolated, a list may give its length or be indexed, and either may be compared with `==` or
passed on as a positional argument to another such parameter. Follow an indexed value one level down. For an
unwritten result, follow every call if every return gives the same parameter at the same index depth and no path
falls through.

**Reason.** V30 §§11–13 and ADR 0021 rules 1.3, 1.5 and 3.5 give each call its argument's value. None of these
uses needs a common scalar kind across calls. An index still checks bounds where the script selects the element.

**Source.** #2768's page (101184), look (101295) and decision (101305), 2026-12-12.

**Bounded by.** [r4-502](#r4-502) stands for unions containing `number`. An identity call's argument keeps
[r4-500](#r4-500)'s hold. This rule leaves copies (#3965), writes, cycles, captured reads, named arguments and every
other use outside this proof (#6102).

### r4-515

**A read of a written union is used up as the value a `say` shows.**

**Rule.** A read of a written union that is a `say`'s shown value, in a statement or an expression, through source
parentheses but no identity call, passes the read gate, also where the gate judges every read of its declaration (a
parameter's, an element's, `object | string`'s). The say's pacing stays held. Other uses keep their previous decisions.

**Reason.** V30 §16: a say shows every value, and it passes none on; a say expression's value is its message handle
(§37). The say's own rule judges each kind the read may be, as it does for the root unions the base reads unjudged,
so the read owes no check there.

**Source.** #3965's page (comment 105829), the look 105866 and the coordinator's decision 105878, 2026-12-13.

**Bounded by.** [r4-502](#r4-502) stands for unions containing `number`, and an identity call's argument keeps
[r4-500](#r4-500)'s hold. The literal-key load default follows r4-500, including through an identity call. The other
cases held on page 105829 stay held.

### r4-507

**An add's own outside data at its own level, into a place no contribution decides, gets its check's warning.**

**Changes [r4-499](contract.md#r4-499)** for a receiver that a removal gives: the analysis gives an added value of no
known kind its warning at the add's own level.

**Rule.** Where no contribution decides a place and the key contract's kinds beside outside data publish it, as at a
removal's holder without a written type, whose element stays possible ([r4-468](contract.md#r4-468)), and no named
outside data stands at the path, a value of no known kind that an `add` brings itself as its value, or an `addAll` as
its list at the element, gets the store warning, as an add at a decided place does, unless the proof query proves it
fits. The warning this rule adds stands at that value's read (an `otherwise` arm's, a list literal's element's); a left
arm that is literally `null` keeps the base's warning on the whole fallback. Nothing below that level warns. Its check,
the plan and every run stay as they were.

**Reason.** V30 §13: where a check moves to the runtime, "the code compiles, the value is checked there when the script
runs, and the compiler gives a warning that names the place and says how to let the compiler check it now". The
publication of [r4-499](contract.md#r4-499) gave such an add its check without that warning. A warning per level or
beside named data repeated one input's warning, and a lookup per level stopped a large compile (#6343 rounds 1 and 2;
the coordinator's ruling 98301).

**Source.** #6130 (#6120's ruling 92540 and rounds 1 and 6); #6343 (ruling 98301), 2026-12-11.

**Bounded by.** Each keeps its check without the warning: outside data in a record literal's field, a batch beside
named outside data, a batch's second inline value, and an outside field inside a fallback record (#6130). When both
operands of an `otherwise` are outside reads, either arm can reach the same check without a warning (#6130).

**Changed by [r4-570](#r4-570)** for a whole store's own outside data, into an element of such a place too: it gets the
warning.

### r4-525

**A read of outside data itself, standing directly as an operand, is admitted where a host value read by name is.**

**Changes [r4-496](contract.md#r4-496)** for the operand such a value stands at directly: it is admitted where a host
value read by name is.

**Rule.**

1. The reads are closed: `fromJson` beside a `default:` written `null` ([r4-496](contract.md#r4-496) rule 1's literal);
   a `load` beside one. Any other value is none.
2. At an instruction's operand where the route refuses it, such a read is admitted where the operand's own rule admits
   a host value read by name, and the run checks it as it checks that value. A position that plans the read past its
   gate with its own warning keeps that answer.
3. As an operand of an operation stored into a place its stores decide, a parse or a load counts as a host value read
   by name: the store is checked, and the place keeps its decided kind. A store over a parse or a load beside another
   default keeps the route's answer.

**Reason.** The route treats these direct reads like host reads at its last test of an external unknown (V30 §§13, 25
and 37; ADR 0021 rule 7.4). A declared key can still give a type. V30 calls for a warning and a check where the kind
is unknown (#5754, #1111).

**Source.** #6710 (page 112582, look 112607, decision 112616), 2026-12-15.

**Bounded by:** a form's answer over outside data at an operand, and a store over a `let`'s copy of outside data, keep
the route's existing answer (#6791, #6790).

**Changed by [r4-531](#r4-531)** for an `otherwise`, a `get` beside a `default:`, a call, and a property or element of a
value with no place: at an instruction's operand they are admitted too.

**Changed by [r4-550](#r4-550)** for a person field of the player profile: its read gives text, or a list of texts, and
is no outside data of an unknown type.

**Changed by [r4-551](#r4-551)** for an operand of outside data of a type nothing shows: it plans with the warning
`TSV078`.

**Changed by [r4-552](#r4-552)** for the closed list of forms at an operand (rules 1 and 2): every value whose unknown
has outside data for its only reason is admitted, whatever its form.

### r4-524

**A store into a message's `text` of a value not shown to be text is a store into a written `string` place.**

**Changes [r4-467](contract.md#r4-467)** for stores: a value not shown to be text is judged as a store into a written
`string` place.

**Rule.** This bounds [r4-467](contract.md#r4-467) for stores. A `=` or `+=` store into a message's `text` that is its
statement's own store, whose receiver's kinds there are message handles and nothing else but `null` (a guard's
narrowing counts), and whose value's kinds there are not all text, is judged as a store into a place declared
`string`: each store by itself, not nullable, decided by no store. Its errors, warnings and checks are those of the same
value stored into `let s: string`; its check's type is `string`, never the receiver place's contract, which another
call of a parameter widens; the function places' gates read it as a written place. Its sentences name the receiver as
written and word a value of another type as the message's own check does. A store whose value is shown to be text keeps
the message's own check when the script runs and no check at the store. A store into a dict's `values` or a literal's
cell, which has no store of its own, keeps only that check.

**Reason.** V30 §37: "`text` takes only text: write `"Strokes: ${count}"` for a number." Before this rule such a store
was refused. Judging a store the analysis shows to be text as well changed the run failure of stores that planned
before, a message passed with an object through a function, from the message's TSV041 to TSR058 (#6668 round 3,
ruling 109468 point 5).

**Source.** #6684 (the page 113893, the look 113928, the coordinator's decision 113934), 2026-12-15; #6815 (the page
119242, the coordinator's decision 119250), 2026-12-16: a receiver no declaration holds.

**Bounded by.** Refused: a receiver another kind may be, unguarded (#2768). Without the warning and the compile error V30
asks, checked by the message alone: a store with no store of its own (#6816). A value a type test proved text:
[r4-534](#r4-534).

**Changed by [r4-534](#r4-534)** for a value a type test proved text: its store owes its outside data's check against
`string`.

**Changed by [r4-549](#r4-549)** for the other properties of a handle that a script may assign: a store into one is
judged as one into a message's `text`.

### r4-531

**A value made at an instruction's operand, with no place of its own, is admitted where a host value read by name is.**

**Changes [r4-525](#r4-525)** for an `otherwise`, a `get` beside a `default:`, a call, and a property or element of a
value with no place: at an instruction's operand they are admitted too.

**Rule.**

1. The forms are closed: an `otherwise`; a `get` beside a `default:`; a call of a function the script declares; a
   call of a function the host declares; a property or element read of a value with no place. Any other value is
   none.
2. At an instruction's operand where the route refuses it, such a value is admitted where the operand's own rule
   admits a host value read by name, decided by its own items alone: an unknown whose only reason is outside data, a
   known kind the operand takes. The run checks it as it checks that value; a position that plans it past its gate
   with its own warning keeps that answer.

**Reason.** An instruction's operand is no place a decision reads, and the instruction applies the same checks as for a
host value read by name, so what the operand's items show decides it, not what its parts were made from (the
first reading's play: no value of another kind passed an instruction, no plan of `main` changed). V30 plans such a
value with a warning and a check when the script runs (§18; ADR 0021 rule 7.4). The forms stay named because an
operation the analysis does not model also marks its result as outside data (#2935).

**Source.** #6791 (first reading 116897, ruling 116771, decision 116991), 2026-12-16.

**Bounded by:** a known kind beside outside data that the operand does not take keeps its refusal, directly and
through a `let` (#6928); a store keeps [r4-525](#r4-525)'s answers (#6790, #6900); `askForm`'s answer over outside data stays
behind the form's own refusal of such a start.

**Changed by [r4-551](#r4-551)** for an operand of outside data of a type nothing shows: it plans with the warning
`TSV078`.

**Changed by [r4-552](#r4-552)** for the closed list of forms (rule 1): every value whose unknown has outside data for
its only reason is admitted, whatever its form.

### r4-534

**A store into a message's `text` of a value a type test proved text owes its outside data's check against `string`.**

**Changes [r4-524](#r4-524)** for a value a type test proved text: its store owes its outside data's check against
`string`.

**Rule.** A `=` or `+=` store into a message's `text` that is its statement's own store, whose receiver's kinds there are
message handles and nothing else but `null`, and whose value's kinds there are all text, each one a type test proved
where the value was read, is read by the checks as a store into a place declared `string`: a check it owes, such as the
boundary of outside data that a test proves the kind of but not the ingress, is against `string`, at the receiver as
written, also where a declaration holds the receiver, and a parameter without a written type as its receiver does not
refuse it. It is no written place otherwise: a check the test already makes is not kept for it. Admission does not
judge it ([r4-524](#r4-524) keeps such a store out of its decisions).

**Reason.** V30 §13, §37: the test makes the value text, and the store plans. Before this rule the boundary went to the
receiver's declaration: through a variable it planned with the declaration's check; through a receiver no declaration
holds, or a parameter without a written type, the store was refused. A value text without a test, as one returned by a
call, is not taken: judging it would move [r4-524](#r4-524)'s own case from the message's TSV041 to TSR058.

**Source.** #6984 (the page 120431, the coordinator's decisions 120444 and 120503), 2026-12-17.

**Bounded by.** Refused: a receiver another kind may be (#2768); without a guard narrowing the receiver to a message
handle, a parameter without a written type whose function another call gives another kind or a second message (#7033).

### r4-537

**A `let`'s own `number` beside one other family is read where a use finishes it.**

**Changes [r4-502](#r4-502)** for the forms and their uses: `number` beside one of `string`, `boolean` and `list`, with
`null` or without, passes the screen, and is read wherever a use finishes it.

**Rule.** This changes [r4-502](#r4-502). A `let`'s own type written `number` beside exactly one of `string`, `boolean`
and `list`, with `null` or without, as bare names in any order, passes the syntax screen. A whole read of that
variable passes the read gate, through source parentheses but no identity call, where it is a `say`'s shown value (a
statement's or an expression's), a text's `${…}` but where the union holds `list`, an operand of `==` or `!=`, the
value of a type test, a `switch`'s subject, or the first positional argument of `toInteger` with a `default:` the
known-value fold gives as a whole number. Every other read keeps "this read of a written union". Where a key written
as one string literal is loaded at more than one site and one of its loads has a union receiver, anywhere in the
program, each such `let` keeps "this written type", but `number | string`, whose reads keep r4-502's answer.

**Reason.** V30 §§12–13: each of these uses shows, compares or tests the value, or makes an integer of it, and passes
no `number` on, so no whole-number place meets the union's `number` unchecked; the conversion's own rule judges its
default's type. ADR 0021 rule 6.2: another load of the key reads the declared union without reading the variable, so
the gate could not judge its reads; the hold keeps the base's answer wherever that can happen.

**Source.** #6140's prototype (123013), its review (123174) and the coordinator's decision 123190, 2026-12-17.

**Bounded by.** The hold over the union's own keys alone (#7118); a second load of a `number | string` key, whose reads
no gate judges on `main` (#7119); a `default:` that reads a variable written `number` whose initializer the fold gives
whole plans, as the base's `integer | string` does, where V30 §13 judges the default's static type (#5124); a
`global`'s, a parameter's and every nested such union, and every other use, keep the base's answer (#6140).

**Changed by [r4-539](#r4-539)** for the hold on a key loaded twice: it stands only where one of the key's loads has no
written receiver.

**Changed by [r4-543](#r4-543)** for the forms: `number` beside more than one of `string`, `boolean` and `list` passes
too, and so does a function's written result of such a form.

**Changed by [r4-544](#r4-544)** for the uses: an ordering where the read is narrowed to one kind, and a whole store
into an equal or wider such union, pass too.

### r4-539

**A literal key loaded twice holds a `let`'s own `number` beside one other family only where one of its loads has no
written receiver.**

**Changes [r4-537](#r4-537)** for the hold on a key loaded twice: it stands only where one of the key's loads has no
written receiver.

**Rule.** This changes [r4-537](#r4-537). A `let`'s own `number` beside one other family keeps "this written type"
where one key written as one string literal has, anywhere in the program, both a load whose receiver is a written
union and a load without a written receiver; a key whose every load starts or is assigned to a variable with a written
type holds nothing. `number | string` keeps r4-502's answer.

**Reason.** ADR 0021 rule 6.2: a load with a written receiver reads the stored value as that variable's type, whose
reads the read gate judges, and two loads that declare different types are an error; only a load without one reads the
key's declared union where no gate judges it. The analysis reads the program's view, in which an identity call's load
has a receiver too ([r4-452](contract.md#r4-452)); such a store keeps "this written type" where the screen admits its
declaration by #3965's names alone (design report 90610 clause 5). The view also reads an identity call in a key as
that literal key, which V30 §25 counts as computed: there a key's spelling in the source is not its spelling in the view
(#6103).

**Source.** #7118's prototype (124738), its review (124997) and the coordinator's decision 125008, 2026-12-18.

**Bounded by.** A key with a union receiver and a load without a written receiver keeps the hold, an unrelated
`integer | string` key read twice, once into an untyped `let`, among them (#7118, waiting on #7119).

**Changed by [r4-543](#r4-543)** for a function's result: where the hold keeps such a `let`, it keeps such a call's read
too, but a `number | string` one at a text's `${…}`.

### r4-542

**An outside value guard P reserves in a literal of written numbers is checked there as its peers' kind, and reads as a
written whole number wherever the literal is taken.**

**Changes [r4-509](#r4-509)** for an outside value beside written numbers in a list or dict literal that is only read by
element: where guard P reserves it, it is checked there as its peers' kind.

**Rule.** This changes [r4-509](#r4-509) for such a cell. Before any pass the analysis may reserve a cell of a list or
dict literal whose value goes only to an element read: an index read of the literal itself (parentheses aside), or an
untyped `let` that no code writes, starts with the literal and is read by index. Its cells lie along one path, fit one
kind of number, and each cell is an outside value or a written number, not all written numbers. A literal with any
other cell keeps the base's answer (#4551), a cell an identity call fills among them (#3856), and so does one whose
value a loop goes over or that sits nested beside another cell (#4551). A reserved outside value is checked as the
literal is built, as an `integer` beside whole numbers or a `number` beside a fraction, with its own `TSV041`, which a
holder's `TSV041` no longer silences (a holder's error still does). Wherever the literal is taken, the cell reads as a
whole number written there reads at the base: `integer`, or `integer` or `number` beside a fraction. So a store,
count, fallback or default beside it gives that written twin's checks, warnings and errors, and a check goes where the
twin has none. Beside a store in code that never runs, a live cell's `TSV041` stands, the cell reserved or not
(ADR 0021 rule 1.11, ruling 142146). Guard P: a script pays for reserving only if it holds one of two witnesses: a
never-written host binding's read stored once into a cell or property, or an initializer naming a host global whose one
read is so stored.

**Reason.** V30 §12 types a literal by its cells, whole numbers widening wherever the store stands, and §13 publishes a
check with its warning: an outside value checked where its literal is built is the one check the form owes (#4551).
The written twin's reading, and not a second reading of a numeric literal's element, keeps one rule for both
forms, so that one repair gives the written and the host form V30's error together (#4583). A witness that yields no
reservation still costs work, accepted under a host's own work limit (#7600). A literal beside any other peer is not
reserved: where a selection of it goes next, into another collection, an argument or past a wait, is no question a
reservation can answer before a pass, and reserved it lost compile errors V30 gives (ruling 140490).

**Source.** #4551, the coordinator's decision 135802; design report 137938 and rulings 137901, 137942; PR #7566's
rulings 138457, 138540, 138648, 138655 and 139290; design report 140005 and rulings 140018 and 140490, the last of
which narrows the claim to written numbers; 2026-12-20 and 2026-12-21.

**Bounded by.** An `add` whose argument selects such a cell at a literal index or a literal key keeps its own element
check beside the cell's (#7622); a written `[2, 2.5][0]` and its host form warn where V30 gives an error (#4583); a
literal beside a computed peer keeps the base's answer, the forms of #4551 and the bare-copy peers of #6406 among them.
### r4-543

**A function's result of `number` beside other families is read where a use finishes it; a call statement drops a read.**

**Changes [r4-537](#r4-537)** for the forms: `number` beside more than one of `string`, `boolean` and `list` passes too,
and so does a function's written result of such a form.

**Changes [r4-539](#r4-539)** for a function's result: where the hold keeps such a `let`, it keeps such a call's read
too, but a `number | string` one at a text's `${…}`.

**Rule.** This changes [r4-537](#r4-537) and [r4-539](#r4-539). The forms r4-537 takes are `number` beside one or more
of `string`, `boolean` and `list`, each once, with `null` or without, as bare names in any order, and a function's
written result of such a form passes the syntax screen too. A whole call of such a function passes the read gate where
r4-537's whole read of the `let` does; where r4-539's hold holds such a `let`, such a call's read stays held but a
`number | string` one at a text's `${…}`. A call statement passes the read gate whatever union its result holds.

**Reason.** V30 §13 lets a union stand at a result. A call selects anew, so it is no path the narrowing keeps: its read
is the `let`'s whole read with nothing narrowed, and the returned value is checked against the written result as any
store into it is. A call statement drops the value, which no use then meets. No witness stood behind "exactly one"
family, and the cross of each pair in both orders at each finishing use found none that takes one member and not the
other.

**Source.** #6140's reading (142551) and the coordinator's decision 142584, 2026-12-21.

**Bounded by.** A call's read stored whole into a written place, a selection of its result, a parameter's and a
`global`'s such union, and every nested one keep the base's answer (#6140).

**Changed by [r4-544](#r4-544)** for the uses of a call's read: an ordering gets the operator's compile error, and a
whole store into an equal or wider such union passes.

### r4-544

**A `number` beside other families is read at an ordering where it is narrowed to one kind, and stored whole into an equal or wider such union.**

**Changes [r4-537](#r4-537)** for the uses: an ordering where the read is narrowed to one kind, and a whole store into
an equal or wider such union, pass too.

**Changes [r4-543](#r4-543)** for the uses of a call's read: an ordering gets the operator's compile error, and a whole
store into an equal or wider such union passes.

**Rule.** This changes [r4-537](#r4-537) and [r4-543](#r4-543). Where r4-539's hold is off, a whole read of a `let`, or
a whole call of a function, of r4-537's forms also passes the read gate as an operand of `<`, `<=`, `>` or `>=` where it
is narrowed to one kind that is no collection or the operator's compile error names it, as #7730 takes a `+`; and as the
whole value a `let`, a `return` or an `=` stores into a `let`'s own type or a function's written result of r4-537's
forms that holds each kind the read holds. Every other ordering and store keeps "this read of a written union".

**Reason.** V30 §13: an operation on a union is allowed when every member supports it, otherwise the error names the
test; "storing into an equal or wider union always work". An ordering gives a `boolean` and passes no `number` on, and
such a place's own reads are judged in turn. A place the gate does not judge, as `number` or `number?`, would hand the
`number` to the plain-number deciders and their open faults (#4397, #3719, #6008, #6181, #6774).

**Source.** #6140's reading (142551, groups C and D) and the coordinator's decision 142584 point 7, 2026-12-21.

**Bounded by.** An ordering stays held where the read is not narrowed to one such kind and no compile error of the
operator names it, wherever its value comes from. A test of a call narrows no later call, and a narrowing to `integer`
or by a store of a whole number is to no kind the union writes. A store into a union without one of the read's kinds
keeps the base's answer, as does one outside those destination forms (a parameter, a `global`, an untyped place), even
where the narrowed value fits, as a tested `number` in a `number` place, which V30 takes (#6140).

### r4-549

**A store into a property a handle can be assigned is a store into a place written with that property's type.**

**Changes [r4-529](contract.md#r4-529)** for stores: one into a property a handle can be assigned is judged by that
property's type and owes no member check.

**Changes [r4-524](#r4-524)** for the other properties of a handle that a script may assign: a store into one is judged
as one into a message's `text`.

**Rule.** This bounds `F19a` (an access through a speaker or a handle is opaque and owes its own member check) and
[r4-529](contract.md#r4-529) for stores, and extends [r4-524](#r4-524) from a message's `text` to every property
`HANDLE_MEMBERS` lets a script assign: a timer's `remaining`, `display` and `repeatDuration`, media's `position`,
`remaining` and `volume`, and a camera view's `placement`. Where the receiver's kinds are handles that can all be
assigned the property and nothing else but `null`, the store owes no member check. They are the kinds the path leads to
as it is resolved and after its right side has run (V30 §5), and one answer decides the member check, the value's type
and its domain. A type test before the store proves the path only where it stands, so it does not narrow them, as at any
other store through a member. A parameter's mark of several call sites is no kind, as r4-529 has it.

A value whose kinds are not all of the property's type is judged as a store into a place declared with that type: each
store by itself, not nullable, decided by no store, its sentences those of the handle's own check. As r4-524 has it,
that is the statement's own store alone, so one through a temporary list, object or dict is not judged. With `+=` and
`-=` a kind of the value is wrong where the operation gives another type; one the operator does not take is the
operator's error, but judged here where the property's read has no type (it may be `null`); a `null` and an unknown value
are the operator's.

A known value the property cannot hold is an error with the handle's code, and a warning where the code cannot run (ADR
0021 rule 1.11): literal text or a known number outside the domain, nonempty literal text added to a placement, and with
`=` a known round length V30 §35 refuses. The runtime's check of every such store stays, and the plan holds no check
beside it; a message's store keeps r4-524's. A receiver that may hold another kind keeps the member's warning.

**Reason.** V30 §22 and §27 name these properties as assignable, so a right store owes no warning (§13), and values of
the wrong type are rejected. The warning was also the only sign of a wrong value, so the value is judged in its place.
A value of the right type outside the domain that the compiler does not know is a check of a value, which V30 §13 makes
when the script runs, without a warning.

**Source.** #7833 (entry 6 of the reading, comment 145196, and the coordinator's decision 145257), with #6466 and
#6536, 2026-12-22.

**Changed by [r4-577](contract.md#r4-577)** for stores in a script without a type test: where the expression of a
receiver that no variable holds gives one kind of handle and nothing else but `null`, it gives the receiver's kinds;
nonempty literal text added to a timer's `display` is an error, and a warning where the code cannot run; and a store
into a property that the one kind of handle does not have, or only lets a script read, is an error, where it kept the
member's warning.

### r4-550

**A person field of the player profile is text, or for a name list a list of texts that holds at least one.**

**Changes [r4-525](#r4-525)** for a person field of the player profile: its read gives text, or a list of texts, and is
no outside data of an unknown type.

**Rule.** This changes [r4-525](#r4-525), which took such a read for outside data of an unknown type: rule 1's list
loses it, and rule 3's sentence on it falls away. A read of a person field gives its kind wherever it stands, below a
name list its elements' text, with no empty possibility. A name that is no person field stays refused.

**Reason.** V30 §37 calls the profile's fields "schema-defined, typed", and a session does not start on a profile whose
field has another type or whose name list holds no text. So the read itself adds no warning and no check for an unknown
type, and its uses follow the ordinary rules for text or a list of texts. Where the profile gives a field no value and
the field has no default, the read stops the run; a missing `alias` reads as empty text.

**Source.** #6640 part 3 (comment 144525) and the coordinator's decision 149501 on #5754, 2026-12-22.

### r4-551

**An operand that may hold outside data of a type nothing shows is admitted as before, with V30 §13's warning at it.**

**Changes [r4-505](contract.md#r4-505)** for an operand of outside data of a type nothing shows: it plans with the
warning `TSV078`.

**Changes [r4-525](#r4-525)** for an operand of outside data of a type nothing shows: it plans with the warning
`TSV078`.

**Changes [r4-531](#r4-531)** for an operand of outside data of a type nothing shows: it plans with the warning
`TSV078`.

**Rule.**

1. At every position of the operand table, whichever rule admits the operand, an unknown whose reasons name outside
   data gets one warning, `TSV078`, at the operand, and the run's check stays. A list written in place, and a list
   whose row names its elements' kinds, get it for an element too. No admission changes: a script that planned plans.
2. No warning where the type is shown or no value can stop the run: a place whose written type or decided kinds the
   position takes, as its store was checked; a type test of the variable, for a list also the test of its elements'
   type; code that cannot run; and a value beside a `default:` that the call gives for each value it cannot convert,
   the text of `fromJson`, `fileFromBase64` and `toRegex` among them. A test that the proof query loses though it may
   still hold leaves the operand as it was: one that only a timer, button or media block may undo (#2506), one of an
   element of a list, a set or an object, and a proof joined from several tests (#7993).
3. The sentence says what to do: "Check its type first", in a new variable where the operand is not one. It names no
   type, as another argument or a test around it may rule that type out (#7983). A conversion without a `default:` keeps
   the sentence that suggests one, and an operand that warned before keeps its sentence.
4. A list operand's element test (`v is string[]`) admits the operand, as the test of a whole value does.

This changes [r4-505](contract.md#r4-505), [r4-525](#r4-525) and [r4-531](#r4-531), whose reads planned without a word.

**Reason.** V30 §13: the compiler accepts without a warning only what it can prove; "Everywhere else it gives the
warning, and the value is checked when the script runs"; beside a `default:` "such an input needs no warning". A row
that refused the value first and lifted it with a warning would refuse the 70 positions no lift names, so the warning
lies over the admission.

**Source.** #5754 (the prototype review, comment 149479, and the coordinator's decision 149501), 2026-12-22.

**Bounded by:** a built-in's list argument (#6431); a parameter in a function that never returns (#7907).

**Changed by [r4-570](#r4-570)** for a variable whose fallback decides its type (`let v = hostValue otherwise "a"`): it
warns where the variable is given the value.

**Changed by [r4-569](#r4-569)** for a part that a written type leaves open: a lost test takes no warning away there.

**Changed by [r4-579](#r4-579)** for rule 2 at a conversion: a place whose type is text shows nothing there, as text may
not convert.

### r4-552

**An operand of outside data with no place of its own is admitted whatever form it has, as a host value read by name
is.**

**Changes [r4-525](#r4-525)** for the closed list of forms at an operand (rules 1 and 2): every value whose unknown has
outside data for its only reason is admitted, whatever its form.

**Changes [r4-531](#r4-531)** for the closed list of forms (rule 1): every value whose unknown has outside data for its
only reason is admitted, whatever its form.

**Rule.** This replaces the closed lists of forms in [r4-525](#r4-525) rules 1 and 2 and [r4-531](#r4-531) rule 1 at an
operand: every value there whose unknown has outside data for its only reason is admitted as those lists' members were,
a conversion or a `load` beside any `default:`, a method's result and a built-in's among them. Its warning is
[r4-551](#r4-551)'s, also where such a form warned before as one the compiler could not check yet. A position whose row
asks more than a kind (a list's elements, a form button, a prefill that is a whole number) keeps its own answer. A kind
the position does not take still refuses it. [r4-525](#r4-525) rule 3, on stores, keeps its list.

**Reason.** The lists kept a form out until its silence was played. With [r4-551](#r4-551) such an operand no longer
plans in silence, and the instruction checks the value whatever made it (form texts still show any value that text can
show), so a form that is not named has nothing left to hide, and a script such as
`exportText(load("page${n}", default: "none"))` plans as V30 §13 asks.

**Source.** #5754 (the prototype review's trial `t5`, comment 149479, and the coordinator's decision 149501, point 3),
2026-12-22.

**Changed by [r4-569](#r4-569)** for a value that a place holds: it is admitted too, where the place's written type
leaves it open.

### r4-563

**A cell a `load` gives is checked as any other cell of a literal.**

**Changes [r4-509](#r4-509)** for a cell a `load` gives: it no longer keeps the base's answer.

**Rule.** This changes [r4-509](#r4-509), which left such a cell as the base has it. A `load` with a `default:` whose
value is not proved of the type its cell receives gets that rule's check and warning at the load, unless its default
types it as a list, set, dict or record. A load under a computed key has no type (V30 §25), so it is checked whatever
its default. The check runs once the load has its value, the stored one or the default's; where the default emits
instructions, such as a question or a call to a script function, it runs when the literal is built, after the later
parts that emit them. A `load` without a `default:` is an error already and gets neither.

**Reason.** V30 §12 checks a value of unknown type, "such as untyped storage or host data", where a place of known type
takes it. A `save` has no store check behind its literal, so `save [1, load("k", default: hostValue)] as "z"` stored a
text beside a number with no warning. The exception stood only because plan validation refused a cell's check on a
load's plan.

**Source.** #8056's first reading (156085) and the coordinator's decision 156094, 2026-12-22.

**Bounded by.** A load in a place r4-509 leaves to the base, such as a carrier or a list a parameter's value types, and
one in a form #5195 refuses, keeps the base's answer. So does a load whose key or default comes from a parameter
without a type: r4-509 drops its check with the warning the route refuses, and the load loses its own check (#8269).
So does a load whose default types it as a collection or record, such as `[[2], load("k", default: [null])]`: the
literal's type counts each cell's own kind and not what a load's default holds, so its check could stop that default.
Where a literal decides its own type, a known collection or record in it that is not proved of the type its place
gets, such as that load, also read through a variable, may hold a part that type misses. So a load at its place,
inside it or around it keeps the base's answer too; one in another field is checked (#8334).
The check that comes after the later parts is late by V30 §5, as at a call or a `get` with such a default (#8091).

### r4-564

**A cell of the literal that starts a speaker's custom property is checked where the literal alone shows the property's type.**

**Changes [r4-509](#r4-509)** for the start value of a speaker's custom property: it no longer keeps the base's answer.

**Rule.** This changes [r4-509](#r4-509), whose rule admits one more literal: the start value of a speaker's custom
property, whose type is then the literal's own decision, with the checks, warnings and limits of r4-509 and
[r4-563](#r4-563). The property keeps the base's answer where a later line may give it another type:

- a store writes, or an add adds to, a property of its name, or a part below one, of a value that may be a speaker;
- one of its cells copies a global whose other stores give that global a number or a `null` the literal does not take.

A built-in field is not admitted: its setter checks its value.

**Reason.** V30 §12 checks outside data that a place of known type takes, for a global when the session starts, and a
speaker is set up with the globals (§37). A property behaves like a variable (§15): after `a.p[0] = 1.5` its whole
numbers are numbers, so a check against the start value alone would stop a fraction V30 lets play. The analysis has no
place for such a property, so the store is found by the property's name.

**Source.** #4557, its first reading (166092) and the coordinator's decision 166187; review round 1 of #8470 (167063),
2026-12-23.

**Bounded by.** The value itself, as in `n: hostValue otherwise 3`, and a property the two limits leave out keep the
base's answer until the property has a place (#4557, after #7933).

### r4-570

**A whole store's own outside data at its own level, into a place no contribution decides, gets its check's warning.**

**Changes [r4-506](#r4-506)** for a left of no written type, checked when the script runs: the stored value has the
warning now.

**Changes [r4-507](#r4-507)** for a whole store's own outside data, into an element of such a place too: it gets the
warning.

**Changes [r4-551](#r4-551)** for a variable whose fallback decides its type (`let v = hostValue otherwise "a"`): it
warns where the variable is given the value.

**Rule.** This extends [r4-507](#r4-507) from an add to what a `let`, a `global` or an assignment keeps, an assignment to
an element or a field included. Where no contribution decides the place and no named outside data stands at the path,
the store's own value of no known kind gets the store warning, unless the proof query proves it fits. It stands at that
value's read, in `let c = hostValue otherwise "C"` at `hostValue`; in a function nothing calls or a file nothing starts,
where no read is selected, at the stored value whole. Nothing below the store's level warns. The check, the plan and
every run stay as they were.

**Reason.** V30 §13: where a check moves to the runtime, "the code compiles, the value is checked there when the script
runs, and the compiler gives a warning that names the place and says how to let the compiler check it now". A written
type, or a type another store decides, already gave this warning at the same value; where the fallback alone gave the
type, the Tease stopped without it.

**Source.** #8583 (the prototype's page 171808 and the coordinator's decision 172067), 2026-12-24.

**Bounded by.** Each keeps the base's answer, without this warning:

- two outside values in one chain (`other otherwise hostValue otherwise "C"`) and a part of a literal
  (`{c: hostValue otherwise "C"}`), #6130 and #8075;
- a returned value, an argument, a parameter's default and a loop's variable, #8075;
- a list, dict or object whose test names no part: after `if hostValue is list?`, `let xs = hostValue otherwise ["a"]`
  still stops on `[5]` without a word, since the wrong value stands below the store's level, and so does `xs += more`
  after `if more is list`, where the one warning is about `xs` (#6130);
- a `save`, with a fallback or without (`save hostValue otherwise "C" as "name"`), #8089.
### r4-569

**An operand of outside data in a part that its place's written type leaves open is admitted, with the warning unless a
test of it still holds.**

**Changes [r4-551](#r4-551)** for a part that a written type leaves open: a lost test takes no warning away there.

**Changes [r4-552](#r4-552)** for a value that a place holds: it is admitted too, where the place's written type leaves
it open.

**Rule.** This extends [r4-552](#r4-552) from a value with no place of its own to a part whose type `object`, a bare
`list` or `dict`, or a list or dict of one of them leaves open: a field of an `object[]`'s element, an element of a
`list`, and the same part of a copy or a loop variable, which has the type it was copied with (V30 §12). Such a type
says nothing of the part, so it does not refuse the operand. The value is still admitted only where its unknown has
outside data for its only reason, with [r4-551](#r4-551)'s warning or the one that stands there. A type test takes that
warning away only where it still holds: one that a timer, button or media block, or a store at another index, may have
undone does not, unlike r4-551's rule 2, since no row that refused the operand first warns of it any more. A part of a
written kind that the position does not take, and a part the script itself fills with such a kind, still refuse it. A
prefill and a form field's start keep their own rule for the place read.

**Reason.** V30 §12 has a value whose type the compiler cannot know "not rejected at compile time", and a written
`object` tells no more of a field than no type does: `for entry in rows { say escapeMarkup(entry.name) }` planned after
`let rows = load("s", default: [])` and was refused after `let rows: object[] = load("s", default: [])`.

**Source.** #5691 (the first reading, comment 168642, section 2, and the coordinator's decision 168664), 2026-12-23; the
lost test, the coordinator's ruling 172328 on #8572, 2026-12-24.

### r4-572

**A storage key, and a message's `position`, `align` or `font`, has a row in the operand table: a kind it does not take is an error, a kind it may have is a warning.**

**Rule.**

1. The key of `save`, `delete` and `load`, and the options `position`, `align` and `font` written in the mode of a
   `say`, a `say` value and every ask, are operands of the table. Where every value the operand can have is of a kind the
   place does not take, it is a compile error in the place's own sentence: `TSV038` at a key, `TSC008` at an option. A
   `null` option keeps its default (V30 §37).
2. A written type alone shows the kind, whatever a call brings: the type of the place the operand reads, one copied from
   a written place, and the written result type of the function it calls.
3. Any other operand the compiler cannot prove right plans with one warning, `TSV078`, and the run checks it, also where
   it may be of a kind the place does not take. A possible `null` at a load's key keeps
   [r4-567](contract.md#r4-567)'s warning; where the key may also hold outside data, [r4-551](#r4-551)'s stands alone.
4. In a global's start value, such an error takes precedence over the refusal of a part check for that same global. A
   warning under ADR 0021 rule 1.11 leaves the refusal in place.

**Reason.** V30 §13 asks a word for each check the maker can prevent; these compiled without one and stopped the run
with `TSR054` or `TSR050`. The run refuses every other kind at each of these places, so nothing need be refused where
only some values fail.

**Source.** #7908 and #7851 (the prototype review 176538, decision 176551), 2026-12-24.

**Bounded by:** a key behind a sign (#6847); a key or option that a call brings through a parameter without a written
type, which warns (#2768); a read of a written union the route refuses (#3965); an option of a speaker's `bubble` or
`prose`, and a colour (#4559); a speaker's own `font` or `presentation` (#4353). A text that is no side, such as
`"middle"`, is a value and not a kind: the compiler reports the one it knows, and the run checks the rest.

### r4-578

**The start value of a speaker's custom property owes no check for outside data that a written type has checked.**

**Changes [r4-472](#r4-472)** for the start value of a speaker's custom property: outside data that a written type has
checked is not checked again there, where the kinds that type allows all fit the property.

**Rule.** This changes [r4-472](#r4-472) for the value that a speaker's block gives a custom property, at each part of
it: where the kinds that the written types on the value's way allow there all fit the property, the property owes that
part no check and no warning. After `global prices: number[] = [1, hostValue]`, `speaker shop { prices: prices }` plays
with the one warning at `hostValue`. Outside data that no written type has checked leaves the property without a type of
its own, as before, except in a literal that [r4-564](#r4-564) admits, and a store into the property later in the story
keeps its check.

**Reason.** V30 §12 checks outside data against a global's type when the session starts, and a speaker is set up with the
globals, in their order (§37), so nothing changes the global between its check and the copy. The plan has no place for a
check of a copied value at a speaker's property (a literal's own cell has one, r4-564), so a second check there refused
the script.

**Source.** #8867, 2026-12-25.

**Bounded by.** A copy into another variable, such as `global copy = prices`, keeps the check and the warning of
[r4-472](#r4-472).

### r4-579

**A conversion of a value that may not convert plans with V30 §13's warning, which suggests a `default:`; beside a `default:` a value that may be `null` plans too.**

**Changes [section-3-2-guarded](contract.md#section-3-2-guarded)** for "any other value" of its last case: one that may
be text plans with a warning, without a `default:`.

**Changes [r4-551](#r4-551)** for rule 2 at a conversion: a place whose type is text shows nothing there, as text may
not convert.

**Rule.**

1. At the value of all eight conversions of a value (`toString`, `toNumber`, `toInteger`, `toBoolean`, `toDate`,
   `toTime`, `toDateTime`, `toAbsoluteDateTime`) the run's check stands in for what the compiler cannot prove. This
   replaces the list of three at which an unknown value could plan past the gate.
2. Without a `default:`, a value that may be text gets one warning, `TSV078`, at the operand, whatever its other kinds
   are and whether its kinds are closed or open: asked text, text a test let in, text through a parameter without a
   type. So does one that may be of a kind the conversion does not take, beside one it takes. A place whose type is text
   proves nothing here, as its store checked the type and not the content.
3. No warning where every kind converts, for text the compiler knows and that converts, in code that cannot run (ADR
   0021 rule 1.11), at `toString`, whose text always converts, and beside a `default:`.
4. The known text is the fold the length checks use, not the one that gives the error for text that fails, which is not
   there yet when the operands are judged. Past its work limit a known text warns.
5. Beside a `default:` proved of its row's kinds, or a `null` written in place, a value that may be `null`, or is
   `null`, plans without a word: it gives the default.
6. Where the value ends in a question that no parentheses close and that would take a `default:` after it for its own,
   in a `load`'s default too, the warning says how to close it.

This changes [section-3-2-guarded](contract.md#section-3-2-guarded)'s last case ("any other value") where that value may
be text, and [r4-551](#r4-551) rule 2 at a conversion.

**Reason.** V30 §13: "Without a `default:`, an input that may not convert, such as text from `askText` or an input whose
type may be one the conversion cannot take, gets a warning that suggests a `default:`", and "A failed conversion gives
its `default:` when one is supplied". Such a script compiled without a word, and one wrong answer ended the Tease.

**Source.** #4938 (the prototype review, comment 182391, and the coordinator's decision 182401) and #7849, 2026-12-25.

**Bounded by:** a value that may be `null` without a `default:` keeps its silence (question 145128); a read of a written
union that holds a `number` (#6140); a default that is not proved (#5124, #3791). A function called only with text that
converts warns as well (#2768), and so does a value whose written union (`string | date`) holds text, for a known text
that converts and in code that cannot run too (#8904).

### r4-583

**The options of a form's field written in place may be of different types; the field's answer is their union.**

**Rule.** A list or set written as the `options:` of an `askForm` field, or a list written as the field, in a `fields:`
object or dict written in place, is not compared as a collection is (`isFormOptions`): none of its elements is an error
or rejected for its type, nor is a property of its objects. Options in a variable are that variable's collection and
keep its rule. The field answers with every kind its options return (`cycleAnswer`), `null` among them; one whose start
is surely `true` or `false` is a toggle and answers a Boolean. Options that are surely a dict, also where a variable
holds them or the field, are an error, which the field's own decision gives whatever its `type:` holds. In a dict of
fields that is still as written (`survivingFields`), each entry that the form is sure to get has its own, and gives the
answer nothing.

A button returns what its object was written with. Where a store may have changed the menu (`optionEdits`), the answer
also has every other kind its buttons' `value` may hold, but `null` only where a written one surely stays.

**Reason.** V30 §20 (owner decision 85, 200620 on #1111): a field's options may give values of different types, and
`null` where the creator put it in an option. No place keeps the collection, so nothing can declare its union.

**Source.** #1111 (the coordinator's line 208216 on the builder's report), 2027-01-01; the stores into held menus: the
ruling 208427 on #9794, 2027-01-01.

**Bounded by:** a menu that a store may have changed, if only a label, and that still has an option with `null`: the form
stops as it opens where that `null` is not proved to stay, without a warning, also where the answer takes `null`
(#9797); a read of a written union among the options is refused as in any literal that lands in no written place
(#5756); fields that differ in type in a dict of fields written in place are refused as any dict's values (#9789).
