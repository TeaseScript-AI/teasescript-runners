# The type inference's accepted record

The accepted implementation rules of the V2 type inference (`src/type-inference/core`) that a builder must follow and
no user-facing document states. Each entry states the rule, why it was chosen over the alternative a reader would
expect, where it was decided, and what later changed it. A comment that needs a rule's reason links the entry by its
page and anchor; a comment that only restates a rule cites nothing.

- **Anchors:** each entry's heading is its anchor, `r4-N` for a revision (the number it had in the accepted record it
  came from) and `section-…` for a rule of the design's tables or of the port's designs. A heading never changes and a
  number is never reused. A code comment cites an entry as `r4-N`: the comment lint lets a file's count of `r4.N` in
  comments only fall. `r4.N` in other text outside these pages names the entry `r4-N`; the citation lint refuses one
  that names no entry, and a number that heads two entries, and proves that the entry exists, not that it carries the
  sentence's claim.
- **Authority:** an entry is canonical for its rule, overridden only within the exact scope of a later accepted ADR,
  V30 (`accepted-syntaxes-v30.md`), or a later entry here that names it.
- **Names:** an entry says what the checker does, not which class member or source file does it. A test refuses, in
  these pages, a class member written in code marks as class, dot and member, and a path ending in `.ts`, unless this
  list holds it and it resolves in the repository. Resolved names:
  `tests/type-core/candidate/type-core-accepted-record-names.test.ts`.
- **Adding an entry:** the pull request that relies on a new rule takes the number
  `node tools/accepted-record/entry-numbers.mjs` prints (above every entry on `main` and on the open pull requests),
  appends the entry, a title in bold and the same four parts, to its topic's page, and runs
  `node tools/accepted-record/pointers.mjs --write`, which writes its row in the index below from its title. Git joins two
  pull requests' appended entries (`merge=union` in `.gitattributes`), so pages and index stand in landing order;
  it also keeps both sides of two edits of one line, so a change to this page's prose or labels is read again after it
  merges. After bringing `main` in, the builder reads the entries its change adds: two versions of one entry join into
  one without a conflict, and lines that the change takes out can stay or, in a rebase commit by commit, come back.
  `check-changed --quick` refuses a part that stands twice; `pull-request.mjs push --force-with-lease` names such
  lines, and a landing's `check` refuses them. A stacked branch is rebased with `--onto`.
- **Changing an entry:** a changed rule is a new entry; what an older entry decided is not rewritten. For each older entry
  whose rule it changes, bounds, extends or replaces, the new one holds a paragraph of its own under its title:
  `**Changes [r4-N](page.md#r4-N)** for WHAT: what holds instead.` `pointers.mjs --write` writes the same words under the
  older entry as `**Changed by [r4-M](page.md#r4-M)** …`, which nobody edits by hand; the citation lint refuses a pointer
  or a row of the index that is missing or differs. Where the new entry only builds on the older rule, it holds no such
  paragraph; nor does an entry from before this rule (up to r4-572) that the older one names in its own text. A sentence
  of the older entry that no longer holds is taken out by hand, and one that was simply wrong is corrected in place; the
  pull request names either.

Each entry gives the rule; the reason; the source (the review round or ruling, the issue or pull request, the date);
and, where it applies, what superseded or bounded it.

## Pages

- [Admission](admission.md): how a place's type is decided from its stores: admission's tests, the decider,
  rejections, and ingress and boundary checks at stores.
- [Contract](contract.md): what a key's contract holds and how a read answers: value kinds, operations, projections,
  presence of properties, narrowing and guards.
- [Stops and finishing](stops-and-finishing.md): a limit's refusal ([r4-459](stops-and-finishing.md#r4-459)), and the
  superseded rules of budget stops, what a stop forgot or kept, settled and unsettled stops, the finishing read, marks
  after a stop and lost checks.
- [Sharing](sharing.md): work shared between copies and sources: alias classes, copies, joins and discovery keys.
- [Solver and work](solver-and-work.md): the solver's mechanics and charged work: demand, allowances, work units,
  growth products, indexes, determinism and order.
- [Oracles](oracles.md): the test oracles and evidence about the core: the stop oracle, the member-answer oracle and
  what a difference may be.

## Labels

The type core's comments carry labels from the port plan and the research design that preceded the core: a plan step
(`S9b`), a design document (`S6-CARRIERS`), or an id of the research table's rules, cells and work families (`C9`,
`F19a`, `W34`). Each label carried in a comment under `src/type-inference/core/` has one row here, and the citation
lint refuses a label without a row. An id after a review round, a pull request or a
reviewer ("Codex r2's B1", "#1422 B1", "the owner's reviewer's F1") is a review reference, not a label. A section number (`§3.2`,
`S3 §5`) is no label either; the bare `§N` row says what it points at.

| label | meaning |
| --- | --- |
| `PLAN` | the port plan that preceded the type core, historical: the rules of it the core keeps are its category extensibility ([section-category-extensibility](solver-and-work.md#section-category-extensibility)) and W34's two work products ([r4-45](solver-and-work.md#r4-45), [r4-83](solver-and-work.md#r4-83)) |
| `G1` | production graph rules govern returnability, reachable registrations, and file-transfer targets ([r4-26](solver-and-work.md#r4-26)) |
| `G2` | preserve assignment targets in suggested fixes; never replace a store destination with a temporary value |
| `S2` | the port’s item and result shapes, including shared ingress cells in solver components |
| `G3` | admission’s shared-query work family for cursors, carrier transfers, and positioned proof frontiers ([r4-164](sharing.md#r4-164)) |
| `S3` | the port plan's answer and consumer design, historical: the rules of it the core keeps are the shared answers and the consumer's one source walk ([section-answers-and-consumers](solver-and-work.md#section-answers-and-consumers)), the diagnostic sites ([section-diagnostic-sites](contract.md#section-diagnostic-sites)) and each obligation's discharge ([section-obligation-discharge](oracles.md#section-obligation-discharge)); a stop's fallback is the [stops and finishing](stops-and-finishing.md) page's |
| `G5` | cut whole-copy cycles finitely with distinct member ports; separately, retain a written spelling covering every concrete kind ([r4-181](admission.md#r4-181)) |
| `S5` | historical port step introducing the candidate backend and its first integrated language slice |
| `S6` | the admission and boundary carrier design for shared transfers, landings, and source identities |
| `S6-CARRIERS` | the port plan's carrier design for step S6, historical: the rules of it the core keeps are the operand roles and ingress landings ([section-carriers-and-ingress](admission.md#section-carriers-and-ingress)), copy classes ([section-copy-classes](sharing.md#section-copy-classes)), the two unmerged copy costs ([section-unmerged-copy-costs](solver-and-work.md#section-unmerged-copy-costs)), and the independent carrier oracles and member and chain equivalence ([section-independent-carrier-oracles](oracles.md#section-independent-carrier-oracles), [section-member-and-chain-equivalence](oracles.md#section-member-and-chain-equivalence)), each bounded by the later entries it names |
| `S6c` | the shared-source value work family using one sound class key across discovery paths ([r4-85](sharing.md#r4-85)) |
| `S7` | historical port step adding runtime support for the discharge map’s new checks |
| `S8` | historical: the work family of messages and of the fallback past a budget ([r4-226](stops-and-finishing.md#r4-226)); a limit refuses the script instead ([r4-459](stops-and-finishing.md#r4-459)) |
| `S9b` | historical port step: the consumer's completion (surviving checks, signatures, storage, side outputs); the label grants no capability: the candidate route's backend and syntax gate state what it takes, and V30 and the ADRs what it means |
| `S10` | the port work family implementing narrowing, preserving loops, and required-check route errors |
| `A1` | a written type decides the place’s domain and checks every store |
| `A2` | the earliest eligible contribution decides an unwritten place; conflicting whole copies are checked where they meet ([section-5-a2](admission.md#section-5-a2)) |
| `A3` | a settled single-family contract needs no admission scan |
| `A4` | a copy inherits its source’s written domain rather than its current value ([r4-375](admission.md#r4-375)) |
| `A5` | only stores whose source can offend the decided family become conflict candidates |
| `A6` | reject incompatible definite stores and repeat fresh admission passes until rejections stabilize ([r4-49](admission.md#r4-49)) |
| `A7` | possible conflicts warn; earlier copies use `later`; whole external-store boundaries cover descendants; unknown receivers owe member checks |
| `A8` | collection elements and dictionary values follow admission, retaining admitted nullability |
| `A9` | arguments, parameter-body stores, and returns must fit their written parameter or result type |
| `C1` | a store or copy must fit its destination’s written or decided type |
| `C2` | counts, range bounds, list positions, and taking limits require whole numbers |
| `C3` | conditions and logical operands require booleans |
| `C4` | arithmetic and ordering operands must match a supported runtime operator row |
| `C5` | member access checks receiver non-nullness, member suitability, and property presence |
| `C5a` | a member, index, or method receiver must not be null |
| `C5c` | a property read or store requires a property present on its receiver |
| `C6` | element selections require proven non-emptiness or an empty-collection runtime check |
| `C7` | arguments and returned values must fit written parameter and result types |
| `C9` | validate external data at its ingress store against the admitted type, or at its own read when no store brings it |
| `C10` | A fallback may be null; otherwise check the direct family (after a value with a written type, that type: [r4-484](contract.md#r4-484)), typed ingress’s expected type, or a directly receiving union |
| `C11` | interpolation requires showable values and showable list elements; [ADR 0011](../../decisions/0011-say-string-literals.md#say-x-and-x-show-the-same) replaces this when #9308 builds it |
| `C12` | dictionary keys must be strings |
| `C13` | built-in signatures check receiver, argument, iterable, and content suitability with certainty |
| `F1` | declaration initializers contribute facts; inherited-field admission tracks named contents and finite copy-cycle landings; as "the owner's F1", the owner's review finding that a boundary check is owed where external data lands in an admitted place, read or not |
| `F1a` | a global default creates distinct startup and executable definitions |
| `F2` | written declarations fix contracts; admission indexes values’ and source keys’ own fields, elements, depths, and shared source identities |
| `F3` | as "the owner's F3", the owner's review finding that a fallback's default fits the expected type at every depth (ADR 0021 rules 1.2 and 7) |
| `F5a` | a guaranteed loop ending in an unconditional add proves the collection non-empty afterward |
| `F6` | clear opens emptiness and removes exact elements while preserving the collection kind |
| `F7` | removals preserve possible element kinds, open emptiness, and return their operation-specific result |
| `F9` | a copy takes the source snapshot while retaining any inherited written domain |
| `F10` | collection conversions and concatenation transfer element kinds and their specified emptiness |
| `F11` | combine stored and copied property facts with missing evidence; dispatch built-in names by receiver: a field of such a name is an object's own unless the receiver may be a value that has that member ([r4-581](contract.md#r4-581)), and a selection of a receiver that may be an object or a list is opaque |
| `F12` | element projections follow literal structure; copied descendants take the contract answer ([section-2-f12](contract.md#section-2-f12)) |
| `F14` | built-in length reads produce integers on supported text and collection receivers |
| `F16` | arithmetic and comparison results and obligations follow the runtime operator table |
| `F17a` | otherwise removes the left operand’s null and joins fallback kinds, retaining them even when the graph never evaluates the fallback; in an expression's own value only where the left may be null or unknown ([r4-475](contract.md#r4-475)) |
| `F17b` | get returns possible elements unchanged, including null, alongside its default; definite where both arms are settled ([r4-482](contract.md#r4-482)) |
| `F18` | typed loads and parses validate against the receiving type or their typed default |
| `F19` | untyped external inputs produce external unknowns, retaining null when their default is null |
| `F19a` | access through speakers or handles is opaque and owes its own member check |
| `F20` | function results use the joined return contract, including null from value-less exits |
| `F21` | unwritten parameters use captured single-call arguments or conservative multi-call contracts |
| `F22` | written parameter types constrain every argument while preserving its evaluation snapshot |
| `F24` | stores reachable from callbacks count as handler stores |
| `F25` | built-in results follow declared kinds, with choice results derived from option values |
| `F27` | loop variables receive iterable snapshots: elements, dictionary keys and values, or range integers |
| `F28` | explanations retain the earliest admitted writer per offending kind without discarding obligations |
| `X1` | the read and its reaching definition must both be live |
| `X2` | choose the nearest dominating definition over the key and its prefixes |
| `X3` | the nearest definition must be exact; never skip a weak definition for an earlier one |
| `X4` | definition and read must share their nearest dominating callable or entered-label boundary |
| `X5` | every loop enclosing the read must also enclose its definition |
| `X6` | no relevant own store or conservative call event may intervene after the definition |
| `X7` | exact reads require freedom from block execution and previously registered handler interference |
| `N1` | stable-path tests create narrowing definitions that filter kinds without proving collection non-emptiness |
| `N2` | the nearest valid dominating narrowing answers a read until relevant events invalidate it ([r4-403](contract.md#r4-403)) |
| `N3` | a route proof promotes an unchecked nullable or written-union use to an error ([r4-444](contract.md#r4-444)), also through an entry ([r4-451](contract.md#r4-451)) |
| `N5` | loop narrowings survive jointly preserving stores solved as one greatest fixpoint ([r4-129](contract.md#r4-129)) |
| `N9` | unsupported narrowing forms retain guarded warnings rather than inventing stronger proofs |
| `N10` | required-check errors identify the producer and missing test; failed narrowings name their invalidating event |
| `U4a` | stored selections take their element narrowing while emptiness remains a separate proof |
| `H6` | registrations reached through file transfers propagate possible handler interference |
| `L10` | a call whose target cannot return leaves its continuation unreachable |
| `L11` | computed transfers target every candidate file; glob targets use the name pass’s picks |
| `P7` | literal graph facts prove branch feasibility, loop entry, and selected literal elements |
| `W5` | the work family for one text-valued preset over k numeric fields |
| `W19` | the work family for k guarded copies of one record inside a literal |
| `W24` | the work family for one identity function, in which a guard scope is no identity |
| `W29` | the work family for N5's preserving stores to k locations in one loop, each evaluated once |
| `W32` | the work family for N3's k whole stores of a record with null fields under k branches, read at k fields |
| `W34` | the whole-copy chain and fan work family sharing source marks across demanded fields ([r4-38](sharing.md#r4-38)) |
| `W44` | the work family for the width of one root's keys under projected copies, whose stores are found below each copy's path alone |
| `W45` | the work family for a joined copy's sources, referenced once per destination and never flattened into it |
| `B1` | historical: a demand over its own allowance gave the reason `budget` ([r4-23](sharing.md#r4-23)); reads and admission decisions now share the analysis's work limit, and passing it refuses the script ([r4-459](stops-and-finishing.md#r4-459)) |
| `B2` | rejected copies contribute no contents in the next pass, but retain their landings |
| `D1` | diagnostic sentences name the consumer, its context, the problem, and the fix; also, in the receiving checks, that a receiving check validates the full destination contract and only ancestor shapes (a review finding's id) |
| `D2` | diagnostic sites and names use the relevant expression’s source text |
| `D3` | each diagnostic rule keeps one code across error and warning severities |
| `D4` | the answer of a stopped analysis, `unknown` for `budget`; none is published, since a limit refuses the script ([r4-459](stops-and-finishing.md#r4-459)) |
| `R2` | each open landing record retains one earlier event per path text |
| `R3` | a covered listing is skipped at its taker’s order and invalidates older open records |
| `AD-1` | a proved unchecked nullable or written-union route makes the use a compile error ([r4-444](contract.md#r4-444)) |
| `AD-3` | intrinsic known-type errors remain errors in the analysis of unreachable code, with flow facts conservatively dropped; ADR 0021 rule 1.11 publishes them as warnings |
| `§N` | a section number names its document right before it (`V30 §13`, `ADR 0021 §6`); a comment that cited a section of the research design or the port plan states the fact or links its entry here instead |

## Index

| entry | page | rule |
| --- | --- | --- |
| [section-2-f12](contract.md#section-2-f12) | contract | A read below an element step follows the literal's own structure only. |
| [section-3-2-guarded](contract.md#section-3-2-guarded) | contract | A guarded read's items are marked, so no consumer errs on them. |
| [section-5-a2](admission.md#section-5-a2) | admission | A field that exists only through whole copies. |
| [section-answers-and-consumers](solver-and-work.md#section-answers-and-consumers) | solver-and-work | Consumers share the core's answers and one source index. |
| [section-carriers-and-ingress](admission.md#section-carriers-and-ingress) | admission | One operand-role table drives the carrier walks and keeps each ingress occurrence. |
| [section-category-extensibility](solver-and-work.md#section-category-extensibility) | solver-and-work | Existing semantic mechanisms are extended through category tables. |
| [section-copy-classes](sharing.md#section-copy-classes) | sharing | Copy classes need a shared source and matching snapshot evidence. |
| [section-diagnostic-sites](contract.md#section-diagnostic-sites) | contract | A diagnostic names the source expression that owes the check. |
| [section-independent-carrier-oracles](oracles.md#section-independent-carrier-oracles) | oracles | Carrier evidence is derived independently from the source and the obligations. |
| [section-member-and-chain-equivalence](oracles.md#section-member-and-chain-equivalence) | oracles | Class reuse keeps member answers and whole published chain results. |
| [section-obligation-discharge](oracles.md#section-obligation-discharge) | oracles | Every obligation has an executable discharge. |
| [section-unmerged-copy-costs](solver-and-work.md#section-unmerged-copy-costs) | solver-and-work | Two copy shapes with distinct snapshots keep measured regression gates. |
| [r4-8](sharing.md#r4-8) | sharing | A guarded copy keeps its source identity and carries its mark on the alias entry. |
| [r4-15](sharing.md#r4-15) | sharing | One identity function for every entry path into the contract index. |
| [r4-17](sharing.md#r4-17) | sharing | Marks never change a literal's structural identity. |
| [r4-18](sharing.md#r4-18) | sharing | A shared entry has one tested-path mark index, shared by reference. |
| [r4-20](sharing.md#r4-20) | sharing | Fill a mark index once per entry and contribution; memoise file returnability. |
| [r4-23](sharing.md#r4-23) | sharing | One mark holder per source and projection; the demand as the budget's unit. |
| [r4-26](solver-and-work.md#r4-26) | solver-and-work | Registration reachability and returnability share one least fixpoint. |
| [r4-38](sharing.md#r4-38) | sharing | Whole-copy mark realisation covers fan-out and interleaved stores. |
| [r4-44](solver-and-work.md#r4-44) | solver-and-work | A decision inside a component is made once, on its completed solve. |
| [r4-45](solver-and-work.md#r4-45) | solver-and-work | The two known products of W34's realization stay gated known limits (the owner's decision). |
| [r4-49](admission.md#r4-49) | admission | `A6-chain`, admission's passes × stores, stays a gated known limit (the owner's decision). |
| [r4-72](sharing.md#r4-72) | sharing | A copied binding's written domain is part of its value class. |
| [r4-83](solver-and-work.md#r4-83) | solver-and-work | Known cost limits need evidence; sharing defects still need repair. |
| [r4-85](sharing.md#r4-85) | sharing | Every value-side discovery uses one class key. |
| [r4-86](solver-and-work.md#r4-86) | solver-and-work | Diagnostics and owed checks are published in source order of their sites. |
| [r4-87](sharing.md#r4-87) | sharing | Every operation family the value side composes has a class rule. |
| [r4-106](stops-and-finishing.md#r4-106) | stops-and-finishing | A finished contract is a domain, not the read's own kinds. |
| [r4-113](stops-and-finishing.md#r4-113) | stops-and-finishing | A host read keeps its structural ingress even when the script writes into that global. |
| [r4-117](stops-and-finishing.md#r4-117) | stops-and-finishing | Rollback drops ingress memo; NarrowingIndex is lazy. |
| [r4-125](stops-and-finishing.md#r4-125) | stops-and-finishing | The fresh pass checks written stores through admission's own C1. |
| [r4-126](stops-and-finishing.md#r4-126) | stops-and-finishing | A boundary's expected domain uses the ordered finishing read. |
| [r4-129](contract.md#r4-129) | contract | A stored stable-path read takes its narrowing where it holds. |
| [r4-135](stops-and-finishing.md#r4-135) | stops-and-finishing | No syntax decision at a stop before admission settled. |
| [r4-152](stops-and-finishing.md#r4-152) | stops-and-finishing | One ordered source endpoint answers every direct or composed question. |
| [r4-154](admission.md#r4-154) | admission | Rule A2 checks where a whole copy meets the place. |
| [r4-162](contract.md#r4-162) | contract | A site fact not proved gives words, never a code form. |
| [r4-163](sharing.md#r4-163) | sharing | Choice cells share a class only through what they store. |
| [r4-164](sharing.md#r4-164) | sharing | Shared admission summaries wait for their query bound and their lifecycle contract. |
| [r4-165](oracles.md#r4-165) | oracles | The question-source guard checks named syntax, with review beyond it. |
| [r4-171](contract.md#r4-171) | contract | A type suggestion is a type at the type position. |
| [r4-176](sharing.md#r4-176) | sharing | Dormant meetings are owed only where a containing node differs. |
| [r4-177](admission.md#r4-177) | admission | Admission reuses proven conflict classes, written-type cursors and indexed paths. |
| [r4-178](admission.md#r4-178) | admission | Positioned-prefix proofs use the solver lifecycle and preserve the sharing seam. |
| [r4-180](stops-and-finishing.md#r4-180) | stops-and-finishing | A newly stopped decision restarts the pass. |
| [r4-181](admission.md#r4-181) | admission | A whole-copy ring uses one finite cut with distinct member ports. |
| [r4-182](oracles.md#r4-182) | oracles | The obligation guard accepts listed forms and reports every other named reference. |
| [r4-183](stops-and-finishing.md#r4-183) | stops-and-finishing | At most one restart per pass; a stopped key narrows under a type test. |
| [r4-185](oracles.md#r4-185) | oracles | Only the ring cut's case 5 admits an order-only difference. |
| [r4-187](solver-and-work.md#r4-187) | solver-and-work | Proof payloads follow the solver lifecycle beside their items. |
| [r4-190](sharing.md#r4-190) | sharing | Role summaries need a state bound, exact transfers and solver-owned invalidation. |
| [r4-191](solver-and-work.md#r4-191) | solver-and-work | A short semantic answer does not bound its internal support construction. |
| [r4-196](solver-and-work.md#r4-196) | solver-and-work | A key family's lane is chosen once, from a frozen wrapper shape. |
| [r4-197](admission.md#r4-197) | admission | Stored-value readers use ordered transfers from one recipe per task. |
| [r4-201](solver-and-work.md#r4-201) | solver-and-work | A literal contract at a path is one demand per literal and path. |
| [r4-202](admission.md#r4-202) | admission | A decider region holds paths as parent-linked step nodes. |
| [r4-204](solver-and-work.md#r4-204) | solver-and-work | Pass-local key cursors cross one charged conversion boundary. |
| [r4-208](stops-and-finishing.md#r4-208) | stops-and-finishing | The finishing read's host frontier is bounded by construction. |
| [r4-213](stops-and-finishing.md#r4-213) | stops-and-finishing | A finishing domain owns its boundary requests through its deferred warning. |
| [r4-215](contract.md#r4-215) | contract | An unrestricted written domain's `unknown` carries the opaque reason. |
| [r4-218](solver-and-work.md#r4-218) | solver-and-work | Cursor paths carry one canonical representation and one charged fact record. |
| [r4-219](solver-and-work.md#r4-219) | solver-and-work | Property-name traversal detects path-pumping feedback independently of key answers. |
| [r4-220](solver-and-work.md#r4-220) | solver-and-work | Admission growth repairs separate structure, support, deciders and sparse properties. |
| [r4-221](solver-and-work.md#r4-221) | solver-and-work | Operation/path proofs belong to the solver, with replayable pass-local descriptors. |
| [r4-226](stops-and-finishing.md#r4-226) | stops-and-finishing | An owned finishing-domain boundary is omitted with its warning. |
| [r4-227](solver-and-work.md#r4-227) | solver-and-work | A layer demand has a replayable logical name. |
| [r4-234](admission.md#r4-234) | admission | A preparation generator owns its dependency frame while it advances. |
| [r4-238](solver-and-work.md#r4-238) | solver-and-work | Preparation values are invalidated with the proofs of their inputs. |
| [r4-240](solver-and-work.md#r4-240) | solver-and-work | Preparation recipes live for a pass; derived values live only in solver proofs. |
| [r4-241](solver-and-work.md#r4-241) | solver-and-work | Retained inherited folds require completed current dependency certificates. |
| [r4-245](solver-and-work.md#r4-245) | solver-and-work | An output-bound family may pay an attributed constant per real pair. |
| [r4-249](contract.md#r4-249) | contract | A filtered property fold stays outside the ordinary complete memo. |
| [r4-251](sharing.md#r4-251) | sharing | A deep read forwards through a singleton layer. |
| [r4-257](solver-and-work.md#r4-257) | solver-and-work | An object `+` run builds its property index lazily on the third distinct name. |
| [r4-262](solver-and-work.md#r4-262) | solver-and-work | A forwarded read makes a path id only when a summary needs it. |
| [r4-271](stops-and-finishing.md#r4-271) | stops-and-finishing | A value with no holding place has one memoised node in the finishing walk. |
| [r4-277](contract.md#r4-277) | contract | A value's kinds keep their written spelling where one spelling covers them. |
| [r4-278](stops-and-finishing.md#r4-278) | stops-and-finishing | One immutable contract proof serves each canonical key and admission epoch. |
| [r4-283](solver-and-work.md#r4-283) | solver-and-work | Inline work uses its frame's explicit stack without creating a demand. |
| [r4-288](solver-and-work.md#r4-288) | solver-and-work | Question memory releases node-keyed memos while retaining whole-program memos. |
| [r4-298](solver-and-work.md#r4-298) | solver-and-work | Long-key reuse shares an immutable spine with separately owned facts. |
| [r4-299](oracles.md#r4-299) | oracles | The combined-stop oracle proves open reads coarsely per unit and key. |
| [r4-300](contract.md#r4-300) | contract | Canonical kind order exempts null, unknown and empty from spelling coverage. |
| [r4-303](stops-and-finishing.md#r4-303) | stops-and-finishing | Forget records live only while admission can still stop their owner. |
| [r4-312](stops-and-finishing.md#r4-312) | stops-and-finishing | Completion has one fresh admission pass over settled inputs, charged to the total. |
| [r4-316](sharing.md#r4-316) | sharing | A listing schedules only its effective sources in property search. |
| [r4-317](sharing.md#r4-317) | sharing | Share leaf walks and ordered unions while replaying each demand's debit. |
| [r4-322](oracles.md#r4-322) | oracles | A combined stop may label a key step more precisely than the demand-only reference (the owner's decision). |
| [r4-332](stops-and-finishing.md#r4-332) | stops-and-finishing | Combined stops retain demand-only obligations with identical domains. |
| [r4-336](admission.md#r4-336) | admission | Summarise written deciders only outside decisions, with forget epochs. |
| [r4-339](stops-and-finishing.md#r4-339) | stops-and-finishing | Completion publishes the natural C1 obligations only as store-part checks. |
| [r4-349](solver-and-work.md#r4-349) | solver-and-work | A structure built for every later reader is charged as shared work; no demand runs inside it. |
| [r4-358](solver-and-work.md#r4-358) | solver-and-work | Contribution provenance is opt-in and filtered by the consumers' own predicates. |
| [r4-360](admission.md#r4-360) | admission | An admitted-structure certificate waits for its depth and noninterference proofs. |
| [r4-363](oracles.md#r4-363) | oracles | After a stop, a diagnostic's type-reading sentence parts may follow a proven type (the owner's decision). |
| [r4-370](solver-and-work.md#r4-370) | solver-and-work | Published records serialize only on a complete site-and-rule sort tie. |
| [r4-371](sharing.md#r4-371) | sharing | A group's fold is declined through a member's non-own read. |
| [r4-375](admission.md#r4-375) | admission | One solver-facing A4 service, shared by the solver and admission. |
| [r4-377](admission.md#r4-377) | admission | Copy deciders use a grounded carried-domain proof on the shared selection service. |
| [r4-385](sharing.md#r4-385) | sharing | Projection cycles close through producer equations, never through equal answers. |
| [r4-386](contract.md#r4-386) | contract | Non-own object reads need a solver-managed objects query before fold integration. |
| [r4-387](stops-and-finishing.md#r4-387) | stops-and-finishing | Stop-loss repairs share one per-pass obligation registry on solver provenance. |
| [r4-389](stops-and-finishing.md#r4-389) | stops-and-finishing | Publication consumes qualified captures; marks invalidate only dependent proofs. |
| [r4-396](contract.md#r4-396) | contract | A pushed projection read solves a finite producer graph from empty sets. |
| [r4-403](contract.md#r4-403) | contract | Read the nearest narrowing at the read node and retain ingress provenance. |
| [r4-432](sharing.md#r4-432) | sharing | A pushed read carries compiled mark states rather than mark histories. |
| [r4-444](contract.md#r4-444) | contract | Route certificates prove producers conservatively and refuse unavailable arm evidence. |
| [r4-450](contract.md#r4-450) | contract | Read closed-object property descendants from holders and pay for indexing by saved folds. |
| [r4-451](contract.md#r4-451) | contract | A `null` that reaches a use through an entry is the use's required check. |
| [r4-452](contract.md#r4-452) | contract | Read a call of an identity function as its argument in parentheses. |
| [r4-455](contract.md#r4-455) | contract | Cut a cycle that nests a list, set or dict deeper on each turn one level below what enters it. |
| [r4-456](solver-and-work.md#r4-456) | solver-and-work | Cursors order only through their demands' logical names. |
| [r4-457](contract.md#r4-457) | contract | An item's word that its reasons can give is its reasons' word, on every kind. |
| [r4-458](contract.md#r4-458) | contract | Read a written parameter in its body by its written type, as far as it spells. |
| [r4-459](stops-and-finishing.md#r4-459) | stops-and-finishing | A limit refuses the analysis; nothing of it is published. |
| [r4-460](contract.md#r4-460) | contract | A written type that holds `null` certifies its `null` at an external store and at a parameter's entry. |
| [r4-461](contract.md#r4-461) | contract | In code no run reaches, a variable's own store of `null` before its use routes that `null`. |
| [r4-462](contract.md#r4-462) | contract | A stored value can contribute the kind a test establishes of the value at its evaluation site. |
| [r4-463](contract.md#r4-463) | contract | A call of a method whose result is fixed gives one value of its kind, whatever its receiver, a reference included. |
| [r4-465](solver-and-work.md#r4-465) | solver-and-work | A written place's guard from a proved store is a decision. |
| [r4-466](contract.md#r4-466) | contract | Judge a use of a parameter without a written type, directly or through calls, against each call's own argument. |
| [r4-467](contract.md#r4-467) | contract | A message's `text`, read off a receiver whose decided kinds hold a message handle, is text. |
| [r4-468](contract.md#r4-468) | contract | A removal's holder takes its receiver's written element type. |
| [r4-469](contract.md#r4-469) | contract | A closed producer's written type is its fallback's requirement. |
| [r4-470](admission.md#r4-470) | admission | A holder decides by a built-in's declared element type read through the contract, where every whole list agrees. |
| [r4-471](contract.md#r4-471) | contract | A dict `remove`'s argument is a key site; a set's `add` takes a list's receiver rule; an add on a value no name holds is answered by its own compile error. |
| [r4-472](admission.md#r4-472) | admission | A copy inherits its source's kinds, not its strictness, and narrows within a union. |
| [r4-473](contract.md#r4-473) | contract | A `while` whose body's entry narrows a direct name, and which a `break` leaves, closes the name's routes where every live way out proves it not `null`. |
| [r4-474](contract.md#r4-474) | contract | An add on a value no name holds is screened at every root but a name and published only with its own compile error, and a receiver of no known kind loses its change. |
| [r4-475](contract.md#r4-475) | contract | An `otherwise` whose left is never `null` gives the left alone. |
| [r4-476](admission.md#r4-476) | admission | An `otherwise` whose left has a written type open where it is read gives the place no type from its fallback. |
| [r4-477](admission.md#r4-477) | admission | A text's or a collection's `length` in a stored value contributes a whole number, not what its owner's stores hold at `length`. |
| [r4-478](admission.md#r4-478) | admission | A stepped copy's check leaves out a path only its cycle brings another kind to and nothing reads. |
| [r4-479](contract.md#r4-479) | contract | A join's elements (a list's `+`, a collection's `union`) are definite where every kind its operands may hold there is of one family. |
| [r4-480](admission.md#r4-480) | admission | An open element does not decide a literal's cell before a known one. |
| [r4-481](admission.md#r4-481) | admission | A join's (a list's `+`, a collection's `union`) right operand fits the element type its earlier operands decide, inline as in a variable. |
| [r4-482](contract.md#r4-482) | contract | A `get` whose two arms are settled keeps their certainty. |
| [r4-483](contract.md#r4-483) | contract | A local object literal's own field named like a built-in member is its property. |
| [r4-485](admission.md#r4-485) | admission | A literal element whose items hold no definite kind counts by its read's evidence: its own items, then its checked place. |
| [r4-486](admission.md#r4-486) | admission | A written read that holds only `null` at its own level decides nothing in a literal's cell. |
| [r4-484](contract.md#r4-484) | contract | A fallback after a value with a written type takes that type, compared by type, whatever the value holds. |
| [r4-488](stops-and-finishing.md#r4-488) | stops-and-finishing | No receiving completion runs. |
| [r4-489](contract.md#r4-489) | contract | A call on a handle is judged by its kind's methods. |
| [r4-492](contract.md#r4-492) | contract | The syntax screen admits a method's adds and copies; an add the analysis does not answer meets the receiver rule. |
| [r4-493](contract.md#r4-493) | contract | An add past its gate carries its receiver's complete element check at the call. |
| [r4-496](contract.md#r4-496) | contract | A literal `default: null` beside no known kind is the unknown value's own `null`, never the route rule's. |
| [r4-495](contract.md#r4-495) | contract | An add's element check stands on its receiver's own place wherever the analysis settles that element. |
| [r4-497](contract.md#r4-497) | contract | An add on a receiver only literals fill plans in any body; a use before its `let` stops when the script runs. |
| [r4-498](contract.md#r4-498) | contract | An add whose whole argument is one load plans past the reader gate; the add carries its element check at the call. |
| [r4-499](contract.md#r4-499) | contract | An add plans past the receiver gate wherever the analysis settles its receiver's element over all its writes. |
| [r4-500](admission.md#r4-500) | admission | A whole variable's union read as a literal key's load default is judged at the load's own consumer. |
| [r4-502](admission.md#r4-502) | admission | A `let`'s own `number \| string` is read at a text's `${…}` alone. |
| [r4-501](contract.md#r4-501) | contract | A call's argument read from a collection's element binds its callee's environment by its values. |
| [r4-504](contract.md#r4-504) | contract | A return in a function whose parameters all have a written type takes its result's check as a variable's. |
| [r4-509](admission.md#r4-509) | admission | A literal's cell is checked where it is built only where its receiving type is established at the cell's whole path. |
| [r4-505](contract.md#r4-505) | contract | `askBooleans`' message, texts and cancel, `askForm`'s outro, submit and cancel, and a tag query's `all:`, `none:` and `any:` are judged by one table at compile time and, but for the message, when the script runs; a form button's label wherever it is written. |
| [r4-506](admission.md#r4-506) | admission | A place that only a governed `otherwise` right types beside a written container's open part is open, as beside outside data. |
| [r4-508](contract.md#r4-508) | contract | An add plans past the receiver gate where its receiver is stored from a call whose result is written `string[]`. |
| [r4-512](admission.md#r4-512) | admission | A positional argument may carry a written union through a parameter whose uses only observe it. |
| [r4-511](contract.md#r4-511) | contract | A function's end and each bare return are judged separately by the same branch facts as the plan. |
| [r4-507](admission.md#r4-507) | admission | An add's own outside data at its own level, into a place no contribution decides, gets its check's warning. |
| [r4-513](contract.md#r4-513) | contract | An inferred add check may cover different element types in different calls, including nested collections. |
| [r4-515](admission.md#r4-515) | admission | A read of a written union is used up as the value a `say` shows. |
| [r4-514](contract.md#r4-514) | contract | An add to a part of a name's value plans past the receiver gate where its destination is written or settled. |
| [r4-516](contract.md#r4-516) | contract | An add to a name plans past the receiver gate where its type is written or its element settles over all calls. |
| [r4-517](contract.md#r4-517) | contract | An add used as a value is the add as a statement, then `null`, where the walk proves its place. |
| [r4-521](contract.md#r4-521) | contract | The syntax screen takes a type test whose whole written type only `null` fills. |
| [r4-518](contract.md#r4-518) | contract | A form's field named as a selection is its own field where r4-483 covers the receiver; elsewhere the ask stays refused. |
| [r4-519](contract.md#r4-519) | contract | A method call whose callee stands in parentheses is read as the direct method call. |
| [r4-522](contract.md#r4-522) | contract | An add through a dict's `values` or `keys` is answered by its TSV067. |
| [r4-520](contract.md#r4-520) | contract | A test of an identity call's result is read from the source: a call, so it narrows, proves and marks nothing. |
| [r4-526](contract.md#r4-526) | contract | An add's root is also a loop variable, a written parameter of the function that registers its block, or a host global, which owes no element check. |
| [r4-525](admission.md#r4-525) | admission | A read of outside data itself, standing directly as an operand, is admitted where a host value read by name is. |
| [r4-528](contract.md#r4-528) | contract | A list joined into a parameter of a function called once uses one whole-list check for its items; its warning names the call. |
| [r4-523](contract.md#r4-523) | contract | Within the analysis bound, a call drops a narrowing only where it may run a store of the narrowed path. |
| [r4-529](contract.md#r4-529) | contract | A handle's property of one type that is never `null` gives that type where the receiver holds handles alone. |
| [r4-524](admission.md#r4-524) | admission | A store into a message's `text` of a value not shown to be text is a store into a written `string` place. |
| [r4-531](admission.md#r4-531) | admission | A value made at an instruction's operand, with no place of its own, is admitted where a host value read by name is. |
| [r4-533](contract.md#r4-533) | contract | A conversion's `default:` written `null` plans: the result is optional, and the plan lets that `null` past the conversion's own check. |
| [r4-534](admission.md#r4-534) | admission | A store into a message's `text` of a value a type test proved text owes its outside data's check against `string`. |
| [r4-537](admission.md#r4-537) | admission | A `let`'s own `number` beside one other family is read where a use finishes it. |
| [r4-540](contract.md#r4-540) | contract | A store `old = fresh` of outside data into a parameter without a written type checks `fresh` against the family `old` holds before the store. |
| [r4-539](admission.md#r4-539) | admission | A literal key loaded twice holds a `let`'s own `number` beside one other family only where one of its loads has no written receiver. |
| [r4-542](admission.md#r4-542) | admission | An outside value guard P reserves in a literal of written numbers is checked there as its peers' kind, and reads as a written whole number wherever the literal is taken. |
| [r4-543](admission.md#r4-543) | admission | A function's result of `number` beside other families is read where a use finishes it; a call statement drops a read. |
| [r4-544](admission.md#r4-544) | admission | A `number` beside other families is read at an ordering where it is narrowed to one kind, and stored whole into an equal or wider such union. |
| [r4-546](contract.md#r4-546) | contract | A selected fallback's check takes each level's collections from the kinds that reach it. |
| [r4-548](contract.md#r4-548) | contract | An operation whose kinds the runtime takes, but whose values it checks, owes no warning. |
| [r4-549](admission.md#r4-549) | admission | A store into a property a handle can be assigned is a store into a place written with that property's type. |
| [r4-550](admission.md#r4-550) | admission | A person field of the player profile is text, or for a name list a list of texts that holds at least one. |
| [r4-551](admission.md#r4-551) | admission | An operand that may hold outside data of a type nothing shows is admitted as before, with V30 §13's warning at it. |
| [r4-552](admission.md#r4-552) | admission | An operand of outside data with no place of its own is admitted whatever form it has, as a host value read by name is. |
| [r4-559](contract.md#r4-559) | contract | An add checked against its list's earlier items warns only where one of them may be of another kind at a path both hold. |
| [r4-560](contract.md#r4-560) | contract | An added value lands in the written element type of its list or set, in whatever form it is written. |
| [r4-553](contract.md#r4-553) | contract | A typed parse or a load at any place of an add's argument plans past the reader gate; the add carries its element check at the call. |
| [r4-556](contract.md#r4-556) | contract | Returns that disagree are an error where no argument's type can choose between them. |
| [r4-562](contract.md#r4-562) | contract | The type checker holds no objects query; a fold through a non-own read asks the place's own record. |
| [r4-563](admission.md#r4-563) | admission | A cell a `load` gives is checked as any other cell of a literal. |
| [r4-564](admission.md#r4-564) | admission | A cell of the literal that starts a speaker's custom property is checked where the literal alone shows the property's type. |
| [r4-558](contract.md#r4-558) | contract | An operand the run checks itself, kept out by a possible `null` alone, gets the use's required check. |
| [r4-561](contract.md#r4-561) | contract | An empty part of a typed load's or parse's default takes any value where the place's own type there is one kind's. |
| [r4-565](contract.md#r4-565) | contract | A field that some objects of a default give as `null` and others leave out is not known yet. |
| [r4-547](contract.md#r4-547) | contract | An add's element settles over several calls where every call that may run gives it one known kind. |
| [r4-541](contract.md#r4-541) | contract | A store into a shared place whose value a parameter without a written type brings is checked at the store where a call brings outside data. |
| [r4-554](contract.md#r4-554) | contract | A read of a speaker's built-in field gives the field's type where the analysis names every speaker the receiver may be. |
| [r4-577](contract.md#r4-577) | contract | A member that a handle never has is a compile error where the receiver holds handles alone. |
| [r4-567](contract.md#r4-567) | contract | A possible `null` at a range's end or as a load's key warns, and is no error yet. |
| [r4-570](admission.md#r4-570) | admission | A whole store's own outside data at its own level, into a place no contribution decides, gets its check's warning. |
| [r4-569](admission.md#r4-569) | admission | An operand of outside data in a part that its place's written type leaves open is admitted, with the warning unless a test of it still holds. |
| [r4-572](admission.md#r4-572) | admission | A storage key, and a message's `position`, `align` or `font`, has a row in the operand table: a kind it does not take is an error, a kind it may have is a warning. |
| [r4-487](contract.md#r4-487) | contract | A read of an unwritten place after a checked store of outside data has the kind that check enforces. |
| [r4-575](contract.md#r4-575) | contract | A start the analysis knows is `null` is an error where the input opens empty; one that may be `null` has no message. |
| [r4-576](contract.md#r4-576) | contract | Loads of a key without a declared type agree where one is proved to accept every value of the other; any other pair is an error, and a declared key's loads are not compared. |
| [r4-578](admission.md#r4-578) | admission | The start value of a speaker's custom property owes no check for outside data that a written type has checked. |
| [r4-579](admission.md#r4-579) | admission | A conversion of a value that may not convert plans with V30 §13's warning, which suggests a `default:`; beside a `default:` a value that may be `null` plans too. |
| [r4-580](contract.md#r4-580) | contract | A call of a method that only lists and sets have is read by that method's contract alone, which names the options it takes. |
| [r4-581](contract.md#r4-581) | contract | A read of a field named like a built-in member is the object's own unless its receiver may be a value that has that member. |
| [r4-582](contract.md#r4-582) | contract | `askChoices` takes the rows of `askChoice` for its buttons; its answer is a list of what they return, and its `prefill:` is a list, or `null`, of any values. |
| [r4-584](contract.md#r4-584) | contract | A dict's button answers a choice with text: surely where the dict is written in the ask with entries, not where the dict is surely empty, and else as a possible answer that the store checks. |
