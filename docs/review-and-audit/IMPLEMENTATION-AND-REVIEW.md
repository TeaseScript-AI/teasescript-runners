# Implementation and review guidance

This guide covers how every production change on the TeaseScript platform is built and reviewed. Its goal is a codebase
that stays maintainable in the long run, with fewer blockers introduced during implementation and fewer missed in
review. Builders and reviewers follow the same document so builders know what review will check and reviewers know what
builders were expected to do. Its review rules are written for production code; development tooling (tools, checks,
shared test helpers) in a pull request of its own follows only the tooling route in
[Choosing the route](../DEVELOPMENT-WORKFLOW.md#choosing-the-route), never the rest of this document. A test helper
changed within a production pull request follows that pull request's route, as
[Proportional repair and owner escalation](#proportional-repair-and-owner-escalation) says (owner, 2026-11-24,
2026-11-30).

## Prepare and implement

A research prototype handed to a change from outside it, such as an experiment's commits or a researcher's patch, shows
what is feasible under the conditions it was tested in; it is not by itself the design to adopt. Take its findings,
counterexamples and measurements as leads, choose the production design against the accepted requirements and the
current architecture, and verify the result through the normal workflow, with the change's evidence run on its own
head. It may serve as the plan's prototype where the page says so and the prototype review reads it; it replaces
neither the page nor the prototype review. Whether its commits apply cleanly measures only the cost of reusing them,
and a design that differs from it owes no justification, unless the change's accepted plan adopted its construction
(owner, 2026-12-12).

A test or a comparison used as evidence states beforehand what each case must give; it never decides from the answers
it checks whether a case may differ (owner, 2026-11-22 and 2026-11-23).

In code, documentation, plans, reports and messages, use precise validation terms such as `invalid`, `malformed`,
`external`, or `negative`, and plain cost terms such as "uses too much memory" or "grows too fast". Avoid attack
terminology (attack, exploit, bypass, tamper, malicious, hostile, injection, "exhaust the heap"): OpenAI's
`cyber_policy` filter stops Codex sessions that read it (owner, 2026-11-23).

Treat code, tests, relevant documentation and examples, configuration, workflows, generated results, and affected
integrations or boundaries as one result, incomplete while any relevant part remains false, stale, weak, ambiguous, or
needlessly costly.

### Input-driven scaling and native JavaScript resilience

Treat valid `.tease` input scale as an implementation dimension when CPU work, allocation or memory, serialized
representation size, or native JavaScript stack/API use can grow with source width or depth or with derived AST, plan,
snapshot, checkpoint, or runtime data. Identify the material growth dimension when it is non-trivial; ordinary changes
need no formal complexity proof or benchmark worksheet.

Inspect proportionately for:

- input-sized scans, copies, searches, filters, or slices nested inside other input-sized work, including
  whole-region work repeated per expression, instruction, call, event, or boundary;
- repeated whole-structure capture, copy, validation, or traversal without a semantic, ownership, or
  isolation need;
- source-to-plan/state amplification, unnecessary temporary/frame growth, and large throwaway
  collections, strings, or copies created only to count, inspect, or immediately discard them;
- setup or invariant work repeated at a lifecycle frequency when once per enclosing operation would
  preserve the same behavior;
- long-lived callbacks, subscriptions, or objects that retain large data beyond its needed lifetime
  (check captured references and release paths);
- caller-specific expensive work in shared helpers that sibling callers do not need; keep it on the requiring
  ownership/lifecycle path; and
- input-controlled recursion, dynamic argument spreading, large materialization/stringification,
  indexing/allocation domains, or other native-JavaScript behavior that can fail otherwise valid content
  before an accepted product or resource boundary requires rejection.

Where a local, proportionate structural repair exists, the implementation repairs a known material accidental
amplification or avoidable native failure on the changed scalable path, new or retained. Reuse, caching, indexing or
micro-allocation changes whose benefit is not evident stay profiling-driven. In narrowing modules and the per-call
region's modules on the charging lint's list, every function body charges on entry, which the lint checks, except an
inline callback handed to the charging iterator.

Superlinear algorithms, recursion, copying and other deliberate trade-offs are no finding by themselves: judge
realistic workloads, normal-path cost, complexity and alternatives. A material limitation whose proportionate repair
needs broad redesign or a material recurring cost is classified by the normal finding rules and recorded in the active
issue (controlling input shape, consequence, likely or measured benefit, repair scope, reason for deferral); if still
open when that work closes, it moves to a new or updated concrete follow-up first. Never ignore it silently, nor make an
incidental JavaScript/V8 failure TeaseScript product policy.

### One home for each language rule

Each TeaseScript rule (evaluation order, which code runs, protected names, keyword and unit lists,
built-in signatures and value domains, what counts as a known value, type rules, diagnostic texts and
codes, the editor's syntax facts) is defined in one place that every component uses, so the parser, type
checker, lowering, plan, runtime and editor cannot drift apart.

- Before encoding a language rule, find where it is already defined and use that definition. If a second
  component needs it, move it to a shared module instead of copying it. A copy is acceptable only where a
  trust boundary must validate independently (checkpoint and host data); then a test compares the copy
  with the original.
- An analysis that predicts runtime behavior (a warning, a compile check, a flow fact) takes the order
  and the reachable code from the compiled plan or the shared helpers, not from its own model of the
  runtime. Reuse the plan's control flow (`src/plan/control-flow.ts`) and the forward and backward dataflow
  solvers (`src/plan/dataflow.ts`) where they fit; `src/speaker-flow.ts` shows a client.
- Such an analysis is tested against the runtime: for representative variants of every construct it
  covers (branches, loops, short-circuit operators, defaults supplied and left out, the parts of an ask,
  gotos, calls), a reported error must occur when the script runs, and a script accepted without a warning must
  not fail that way.
- Check each rule in one compiler pass: names, scopes, and placement in the name pass, values and types
  in the type checker. One problem gets one code, whichever pass, path, or form of the source finds it.
- A compile-time value check uses the shared known-value fold, so a constant expression counts like the
  literal it equals. The compile-time and runtime checks of one domain use one predicate and one message.
- Type discovery may follow the source order of ADR 0021 §1.6, but a fact that depends on what has run
  before (narrowing, what a call or ask may change, definite assignment) follows evaluation order through
  the shared order helpers (`src/expression-children.ts`).
- Where the lowering has a lazy path and an instruction path for one construct, both use one
  implementation and one message for each runtime rule.
- Every editor completion of implemented syntax compiles where it is offered, and the editor's syntax help
  is built from the parser's tables. Accepted syntax may be offered before it is implemented
  ([completion policy](../CODE-EDITOR.md#accepted-first-standard-library-poc-tooling)).
- When a second fix for the same kind of case is needed in one area, look for the shared cause before
  patching again (see [Review convergence](#review-convergence)).
- When a new kind of something (a statement form or a part of one, a timer variant, a check kind) has to be handled in
  several places, those places read it from one list, and the code is built so that a place that forgets the new kind
  fails the TypeScript type check, as the merge safeguard in `src/type-inference/core/check-result/invocation-checks.ts`
  does. A builder who adds a kind then hears from the compiler where it is still missing, before a review has to find it
  (owner, 2026-12-19).

### Rules over an open set

Which forms a rule must support is decided by the repository's documents (the language reference, the accepted record, a
tool's contract page), not by which forms a builder has seen reached: a form they name is supported. A narrower claim
takes one of three shapes: a declared bounded difference with its measured term and bound; a record held under a named
issue; a refusal by name of forms outside the documents. A form silently handled for fewer cases is not a narrower
claim, and a claim that would drop a documented form is not the builder's to make ([Who decides what](../../AGENTS.md)).
A charging-lint claim names its checked and unseen execution forms and trusted caller/property boundaries; expanding it
into a TypeScript effect checker remains an owner decision.
For the forms that stay supported, a rule that ranges over an open set, such as every option, every caller, every code
form or every value that reaches a boundary, is built so that its completeness follows from the construction, before the
first review:

- One function in one place decides the rule, and every caller uses it.
- Anything that function has not proved gets a conservative default: for a rule that lets something through, an
  unknown kind fails or is treated as unsafe. It is never silently skipped or passed. The default under-offers and
  never over-offers: it may refuse what the rule could admit until a row admits it, and it never admits what the
  function has not proved. For a type rule, refusing means keeping the run-time check with V30's warning, never
  refusing the script ([two phases](TYPE-CHECKER.md#two-phases)).
- Such a rule is written as the closed set of forms it admits, never as a list of forms it rejects: a reject-list fails
  open on every form it did not name, and each unnamed form becomes a sibling. A member is a form, never a property
  that unlisted forms can also have, such as "any value from outside data" (owner, 2026-11-23). For ordinary edits of
  the objects-query
  module, the charging lint uses closed enumerations for whole-type mutually assignable widening (with reviewed trivial
  exceptions), sorted candidates and uses, local callable export declarations, mixed-element checks on every walked or
  written collection, and value-position `any`/`unknown` checks. Runtime provenance through carriers remains a reviewed
  residual, which the lint does not prove; support the charging invariant with mutants, the family growth bar and area
  comparisons including work.
- Which side the closed set names follows from what the rule does. A rule that lets something through (a check at a
  boundary, a type rule, a reader of saved or host data) names what it admits and refuses the rest, as above; a check
  that guards a boundary is of this kind whatever passed before it existed. A rule that takes something away from
  behaviour that works today (it stops, withdraws or refuses the work of an owner that has ended, or reports an error or
  a warning for code that compiled) names what it takes away, each member proved to be such a case, and leaves
  everything else exactly as it was. What it should also have taken away and does not name is its residual, recorded
  under an issue. The test for either kind: a case the list missed is not newly broken and not newly let through
  (owner, 2026-11-27).
- A generated test family covers the rule's axes (for example sites × forms × kinds, in both orders), with a check
  that every combination is covered.

This holds for every claim over an open set, not only for the forms a rule admits: also, for example, the faults a
check must catch and the files a removal touches. The page names the command that lists the members beforehand
([The plan](../DEVELOPMENT-WORKFLOW.md#the-plan)), read from what decides them (the code, or a type check of the
projected change over the whole repository), never from a search or from examples; a fault found outside a check's
list goes to an issue, not to a review round (owner, 2026-11-24).

A sibling a reviewer finds later is then a missing row in that family, or a case the default already refuses, not a
new mechanism. Before each new review round, rerun the earlier rounds' reproductions and generators on the new head,
and say so in the round's request.

### Code that does not mislead

Names, types, comments and documentation tell the truth about the code. A large share of builders' and reviewers'
wrong turns came from the code itself:

- a helper whose name or type promised handling it did not do, so its callers stopped doing it;
- a check that covered less than its name said, such as a guard that checked only on entry, a wait that covered one of
  two queues, or a fake that counted one of three write methods;
- documentation that still described an earlier design, architecture or language version;
- a tool flag or default that silently overrides what the caller set.

Default to no comment. Write one only for what the code cannot show: a constraint (the reason behind a choice, or the
language rule, ADR or issue it implements, cited), an external quirk (a browser, library or source format the code
depends on, with how it was verified), or an invariant (what a declaration guarantees or deliberately does not check; a
unit or range the type cannot express). One line where you can, four at most; knowledge about one piece of code that
cannot be cut to four may stay with a `long-comment -- <reason>` marker, which its builder asks the coordinator to
permit in READY and its reviewer challenges; knowledge bigger than one place goes to the area's design or topic
document, which the comment points to (the coordinator decides what goes where, and alone creates a new design
document). Don't restate names or signatures, narrate steps, describe what other code does, record history, forecast
later work ("until #N", TODO), or explain the fix you just made; the pull request carries that. If code needs a
comment to say what it does, rename or restructure it instead. A comment is true of the code now, and a citation names
a record in this repository.

A builder leaves the comments in the code it changes clean, in proportion: it applies this rule to the comments in
and above the smallest function, method, type member, table entry or test that holds a line it changes (a move, a
rename or the formatter changes none), and corrects comments the change makes false as described below. It deletes
what the rule forbids and rewrites within four lines what holds a constraint, an external quirk or an invariant; a
longer one keeps a `long-comment` marker naming which of the three it is, and where it cannot tell, or the knowledge
is bigger than its place, it keeps the comment. READY names each comment kept that way and each marker, one already
there included, for the coordinator to permit, refuse or give a document. A reviewer raises a removed or shortened
comment only where one of the three was lost, and a forbidden comment left in place only on the correction list;
neither starts a review round (owner, 2026-11-29).

Outside this rule: comments a tool reads (a lint disable with its reason, `@ts-expect-error`, type annotations in doc
comments, build directives), a form another repository document requires, and generated files. The lint rule
`check-comment-limits` enforces the four-line cap and the mechanical cases on new and changed comments and on those of
the units a change touches, which `tools/review-list.mjs` lists apart.

When something misleads you, or would mislead the next builder:

- Fix it at its source: rename it, make the misuse a type or runtime error, correct the comment or document, or fold
  the two mechanisms into one. Fixing only your own call site is not enough.
- Fix it in the current pull request when it is small and in code the change touches. Otherwise file an issue that
  names the misleading thing, what it suggests, what it does, and where it led someone wrong. When the fix crosses
  files another open pull request changes, file the issue and say so in READY rather than widening this one.
- Report it as [friction](#report-what-cost-a-wrong-turn), class `misleading code`.

Durable text (code, comments, tests, issues, documents) describes a case by its observable behavior and by issue or
pull-request numbers, never by a lane's temporary batch, finding or row labels.

### Code structure

The code's architecture is right by construction, not repaired after someone notices. It covers:

- **Ownership:** each piece of state or behavior has one owning module, and a module's folder names its owner.
- **Direction:** dependencies run one way, without cycles. `pnpm run check:imports` checks the declared import
  boundaries and the cycles in dependency-cruiser's graph; its header defines the scope and the exceptions.
- **Granularity:** one job per file. A file that gains a second job is split at that seam.
- **Folders:** grouped by feature or owner, typically 5 to 20 files, never a folder per file. A new file never lands at
  the top level of a component that already has a folder for its concern; creating a missing folder is part of the
  change.
- **Surfaces:** what a module exports is a deliberate, small interface.
- **Names:** a file or folder name says what it owns, and no two names differ by a letter.

A change that brings a new responsibility gets its own module, or folder, from the start.

The goal is local reasoning: keep how much of the rest of the codebase a builder must know to change one piece safely
without surprising side effects as small as possible. Weigh that heavily in design choices: a simpler, self-contained
design beats a slightly faster or cleverer one that couples state across layers. The rules above hold for a file of any
size. Split only where
the split makes the architecture easier to follow, judged with common sense: a file's size is never a reason to split
it, nor a reason to leave a second job in it (owner, 2026-11-24). After a landing that adds lines to a file over 2,000
lines or brings a file over it, the coordinator asks of that file whether it holds a second job, one that reads on its
own and meets the rest through a small interface, and keeps the answer as one line in its overview; otherwise nothing
changes and no reason is owed.

Moving, renaming or splitting files is its own pull request on the light route. It changes no behavior, and its build
output is byte-identical where the build allows it. `node tools/moves/pure-move-check.mjs <base>` checks that every
line it adds or removes is moved, one of the forms that file names, or declared with a reason;
`node tools/moves/move-sweep.mjs <base>` finds the lines that still name a moved file by its old path. It gets no plan
and no review round, the light route's own included: these two checks, CI and the builder's self-review are its
review, and the coordinator's comment naming the head after reading them is its approval. Declared lines that do more
than rewire a name or an import get one round, scoped to those lines (owner, 2026-11-24).
The other tools in `tools/moves/` write those declarations, compare two built trees, check a split's whole-line reconstruction, write a test file's split the builder has decided from an assignment file kept with the move's evidence, and compare the moved test files' tests; each header states its use and limits. The coordinator schedules it between
packages, so that no open pull request's hunks collide. A feature pull request never moves files another open pull
request changes.

Before it writes production code, a builder that finds its change meeting bad coupling on `main`, or that will put
a rule in another place than the prototype did, asks its coordinator first, with its proposal ([Builder messages
and READY](../DEVELOPMENT-WORKFLOW.md#builder-messages-and-ready)) (owner, 2026-12-16).

Report a structure concern as [friction](#report-what-cost-a-wrong-turn), class `structure`. Each pull request can be
reasonable while the whole drifts, so the coordinator also checks the whole
([`ORCHESTRATION.md`](../ORCHESTRATION.md#structure-and-friction)).

### Report what cost a wrong turn

Some problems have no owner until they cost someone a wrong turn: misleading code, a tool whose default overrides its
caller, a run that could not change the result, a status nobody sourced. Everyone who works on the repository reports
them: builders, reviewers, researchers and coordinators.

- **What:** anything that cost you a wrong turn, a wasted run or a question nobody owned, or would cost the next agent
  one. That includes a tax that never felt like a wrong turn: anything you worked around, did by hand because a tool
  did not, or repeated in more than one change.
- **How:** one line in your next regular message (the page, READY, a question, a review round or a report): its class
  from [`FRICTION.md`](../FRICTION.md), what happened, and what you did: fixed here, the issue you filed, or the rule
  you propose. A line that fits no class is tagged `other` with a proposed class name. READY and every review report
  carry the line "Worked around or repeated by hand:", with "none" when there was nothing.
- **At once** instead, in its own message, for a line that blocks you or keeps wasting compute.
- **Before working around a missing tool or resource,** check the environment's documentation for it. If it is still
  missing, report it at once instead of building the workaround silently.

Fix what you can at its source, and report it even when fixed: the counts show where the next fix pays.

A step you repeat by hand becomes a script, shared with everyone who would repeat it.

- **A repository tool:** in `tools/`, with a header that states its contract; a new repository tool comes with tests. A
  script becomes one from the moment a rule or a READY requirement names its output. It is promoted before that rule
  takes effect, so no rule depends on an unowned helper.
- **Until then, a shared helper** in the coordinators' repository. It carries a one-line header (purpose, side, date,
  inputs), so that a friction line can name it. Its friction is fixed only when fixing costs less than the friction. A
  brief that relies on a helper names its path. A blind brief gets a copy outside the coordinators' repository.
- **Tools of the agent environment** belong to that environment's documentation.

## Self-review and assigned review

An assigned review is read-only by default: its only write is the one comment [Review rounds](#review-rounds) names. Do not push fixes, resolve another reviewer's thread, change pull-request state, merge, or modify the implementation branch unless a separate repair assignment is accepted and the handoff is visible. Examine the complete current diff and enough surrounding code, tests, documentation, and behavior to find every material consequence. For removed or replaced behavior, identify the obligation it served and where the new result preserves it, or why the change is authorized. Apply test admission to every test the change adds, grows or removes: the prototype review's scripts, probes, mutants and a crossed family or table, one a ruling orders included, are evidence, their output in the evidence folder and their script where [The plan](../DEVELOPMENT-WORKFLOW.md#the-plan) puts a generator, and only a case that guards a failure mode no other case guards becomes a maintained test; the case a clause's mutant dies on is such a case (owner, 2026-12-09). Changed-file lists, green CI, author claims, and earlier approval are evidence, not proof.

Review is proportional and change-scoped: every material part deep enough for the landing decision, with no audit-only
ceremony or unrelated cleanup. Apply the relevant lenses below; preference alone is not a blocker. Apply the
input-driven scaling and native-JavaScript lens independently on changed scalable paths (small fixtures and green CI do
not show it), and the one-home lens to a change that encodes a language rule or predicts runtime behavior. To
everything the change adds or touches apply the [clarity lens](#code-that-does-not-mislead): a name, type, comment or
document that promises a guarantee the code does not give, or hides one it needs, is a finding even when today's
callers are correct, decided by [Realism and outcome](#realism-and-outcome), and with no harm today "Ordinary use, no
listed harm" (owner, 2026-12-09). Apply the [structure lens](#code-structure) the same way: new code in the module and
folder its owner names, and a new responsibility in its own module or folder. Escalate uncertainty that cannot be
bounded through a separately assigned [`AUDIT.md`](AUDIT.md).

- **Requirements and paths:** accepted behavior, correctness, scope and its expansion, failures and their handling,
  indirect effects, and real supported or trusted paths.
- **Design and maintenance:** whether a reasonable future maintainer could understand and safely change the result:
  ownership, architecture and dependency direction, coherent boundaries, ordering, state, determinism, serialization,
  persistence, compatibility, readability, debuggability, KISS, YAGNI, useful DRY, fragmentation, and dependency cost.
  A rule that a reader cannot see in the code gets a mechanical guard or is not relied on (owner, 2026-12-15).
  Where a change adds or reshapes how something works, the reviewer of its plan, of its first code round and of the
  round after a design round thinks of a likely next change that the author did not name, and lists the files somebody
  would have to know and touch for it. More than it needs is a finding on the complexity that is there; it never asks
  for code for that next change (owner, 2026-12-28).
- **Tests and evidence:** suitable layers, assertions, independently derived or explicitly scoped regression oracles,
  diagnostics, reproducibility, negative paths, whether each new or materially changed test protects a real obligation
  rather than temporary implementation state, whether a cheaper form would prove the same, proof of the claim rather
  than a green total, and convergence or remaining uncertainty.
- **Documentation and context:** correctness, current-status impact, canonical-source placement, lifecycle, routing,
  executable details, stale or competing text, consolidation, and safe, token-efficient compactness without
  over-compression.
- **Boundaries and cost:** reachable trust boundaries, realistic workloads, input-driven scaling,
  native-JavaScript failure modes, unbounded work, hot paths, where the time goes in a change built from
  a design, by a profile beside its base (owner, 2026-12-28), and proportionate security, performance, and resource
  scrutiny without speculative hardening or premature micro-optimization.
- **Diff hygiene:** accidental scope and collateral changes across the complete diff, generated residue, debug
  artifacts, secrets, stale text, and undocumented public or compatibility commitments.
- **UI work:** nothing that shows a screen reaches the owner or `main` without a UI design review, from a prototype's or
  a design's first picture on and not only once built (owner decision, 2026-11-18, 2026-12-16): a reviewer other than
  its maker judges the screens in their real flow, from pictures of the real page or, before the build, of the prototype
  or the design, against the approved screens and the [UI design and engineering guide](../ui/DESIGN-AND-REVIEW-UI.md);
  the review names each perspective it used, with a score and one sentence on why (owner, 2026-12-04). To carry it out
  before the build as well, a page, a prototype review or a design report that holds a picture of a screen says in its
  second line which review covers it or that none has run, the coordinator starts that review before anything of it goes
  to the owner, and the note that brings it to him names the review. A prototype he takes into a session of his own is
  his to see when he chooses (owner, 2026-12-19).

Run the applicable [verification](../DEVELOPMENT-WORKFLOW.md#verification). Before the first review round, the builder
breaks the change on purpose once for each claim its tests make and sees a test fail; a test that stays green is
repaired before review (owner, 2026-11-21). Probe only in disposable local or isolated test state. Never commit or push
probes or expose them to operational state; a probe's patch may be kept in the route's evidence directory
([Evidence](../DEVELOPMENT-WORKFLOW.md#evidence)). Restore every temporary change and rerun affected clean checks.

Where a change leaves out part of a comparison suite that would normally apply, READY names the part left out and the
evidence that the change cannot affect it. A report that says no test covers a behavior names its search command and
scope.

### Review rounds

The builder starts the first code review round as a new reviewer session on the whole production diff, with the test review ([Review rounds you start](../agents/BUILDER.md#review-rounds-you-start)) and, for UI work, the UI design review beside it (owner, 2026-12-15). Every later round goes to a new reviewer session, with the diff since the last round, the earlier rounds' findings and the answers to them, and is scoped to the open findings and what the repairs touched, under the bar the first round set (owner, 2026-11-24). It reads more only after a design round (the whole change, [Design rounds](../DEVELOPMENT-WORKFLOW.md#design-rounds)), for a repair that adds or widens a rule over an open set (that rule's whole supported domain), and where no final review follows (the complete diff, [Merge](../DEVELOPMENT-WORKFLOW.md#merge)). A reviewer leaves the checkout it starts in untouched and reads the head in a detached worktree of its own.
The final review stays whole, in a fresh session that reviewed none of the rounds (owner, 2026-11-20,
2026-11-28). The reviewer's only write is one comment on the pull request, with the content in
[Findings and outcome](#findings-and-outcome); where evidence contradicts what the brief assumes, it says so first. A
reviewer that cannot post the comment writes it to a literal path, which whoever started the round posts, whole and
unchanged; never both. The cases a finding cites and their outputs go in the round's evidence folder, and the comment
cites them there, so the finding stays checkable after a temporary folder is cleaned; the evidence folder is not the
change, and writing there is wanted, not a second write.
Findings follow [Review convergence](#review-convergence).
Every review reports every finding within its scope, ranked, with a coverage statement of what it read in full, in
part, or skipped.

- **Full:** rounds until the reviewer states that every finding from every round is closed, then the final review
  where [The final review](#the-final-review) makes one due.
- **Light:** one or two rounds, then the final review where [The final review](#the-final-review) makes one due.
- **Minimal:** no rounds; one review of the diff gives the approval ([Merge](../DEVELOPMENT-WORKFLOW.md#merge)).

If a reviewer is unavailable or stalls, wait, or cancel the round and start it again with the same brief; the pull
request holds. Never move a review to another role's model, except under a fallback the role-to-model table names:
the fallback reviewer's approval then lets the change land, the regular reviewer reviews the landed change on `main`
in full once it is available again, and a finding gets a targeted repair pull request. Builder work waits and never
moves to a reviewer's model (owner, 2026-12-15).

### The final review

A final review is a fresh, whole look at a change whose rounds showed it wrong, so a change gets none when no round
found a blocker in what it ships and no stored format or contract moves (owner, 2026-11-28); otherwise one follows
READY. A blocker repaired without changing a production line, or one that the repository's own checks find and confirm
gone and whose repair changes nothing a creator, player or host can meet, such as a stale row in a check or an unused
export, is closed by the round that reads its repair and starts none. A large change that alters what the compiler
decides is always read whole a second time, by a fresh reviewer, also when the first found nothing (owner, 2026-12-25):
a final review is that second reading, and where none is due the coordinator starts one after READY, whole and not as a
scoped round. This adds no reader for a small change or a text. The coordinator posts the final review's numbered items
on the pull request and starts the final reviewer, whose brief carries that comment's address
([Briefs](../DEVELOPMENT-WORKFLOW.md#briefs)).
Each item gives the claim and the cases to construct beyond the pull request's own tests: it points the reviewer to
where to look. What blocks stays the owner's one bar ([Realism and outcome](#realism-and-outcome)), which an item never
widens, since a reviewer reads a bar an item words as the bar; an item that names a harm therefore says who meets it and
by which action. The builder's weakest claim comes first, preceded after a design round by READY's list of where the
build departed from the design report (owner, 2026-12-15), and where the coordinator doubts a claim the item asks the
reviewer to break it.
The items may point to READY's "what the final review should cover" and add the coordinator's doubts. Beside the items,
the final reviewer checks, and reports as [Findings and outcome](#findings-and-outcome) says:

- clarity and structure: does anything the change adds or touches mislead, or sit outside the module and folder its
  owner names, as in [Code that does not mislead](#code-that-does-not-mislead) and [Code structure](#code-structure);
- the delta item: from the diff against the base, confirm that the change is exactly the planned one and nothing else,
  naming collateral or generated files, debug code, secrets, unrelated changes, and stale documentation.

The builder's own summary is never the reviewer's only input.

The builder repairs each blocker and reruns the evidence the repair can invalidate
([Verification](../DEVELOPMENT-WORKFLOW.md#verification)).
The round reviewer checks the repair in one round scoped to those findings, which also repeats the delta item at the
new head. A narrow check is for narrow repairs, not for newly added behaviour (owner, 2026-12-15). Before that round
the coordinator states its bar, and it is the last: what it still finds above the bar comes to the coordinator before
any repair, who cuts it out of the change, the form keeping the base's behaviour under an issue, or holds the change; no further repair round follows (owner, 2026-12-08). After that check no design
round starts by itself: a sibling found there comes to the coordinator, who cuts it to an issue or holds the landing.
A head changed by such a cut is read by one check of that cut alone, which is no repair round, and its approval names
that head. A second final review happens only when the repair changed the construction.

A repair that only deletes or corrects comments, or only corrects a document's wording without changing a rule, a
decision, a figure a claim rests on or an example's result, needs no review round; the coordinator reads its changed lines before the landing order, and a repair of test or type lines is not declined but gets a scoped round (owner, 2026-12-09).

## Findings and outcome

Use the existing finding classes and blocking-evidence rules. Each finding gives the governing
requirement, supported path, real boundary, or class-appropriate rationale; evidence where
applicable; practical impact; and the complete repair that leaves the simplest code, or the follow-up. A fact is worked out
and kept in one place, as [Code structure](#code-structure) gives each piece of state or behavior
one owning module, so that the next builder does not have two to maintain: for reuse or
simplification, check nearby and shared code, then name the existing helper or simpler equivalent
and the concrete cost removed; and where the change works out a fact another part already owns,
gives a rule a second place or builds a parallel path, the review names apart, whether or not
anything is wrong with the result, the second computation, its existing owner and what could be
retired, for the coordinator, who judges whether it is cut as ballast before landing or kept for now
under an issue (owner, 2026-12-18). One that leaves the code harder to change than it needs to be blocks, as point 2 of
[Realism and outcome](#realism-and-outcome) says (owner, 2026-12-28).
A reviewer who finds one instance of a kind of defect checks the whole change for that kind and lists every instance in
the same round; the builder repairs that kind across the change, not only the lines named.

The four rules below hold for the code review; the test review, the UI design review and an audit keep their own forms
(owner decision, 2026-11-18).

- **Single case or family.** For each finding, the reviewer names its cause in one clause and states which it is: a
  single case, with what was checked to rule out other forms of that cause, or a family, with every member it found and
  where it searched. A member in code the change does not touch is listed apart, as an existing defect for an issue, not
  a finding against this change. Purpose: a family is repaired as a class in one round, where reviews had found one
  sibling per round.
- **Coverage.** A review examines every changed file against the change's claims and the review lenses: it checks that
  the code does what it claims and looks for ways it can fail with cases of its own, which the report lists; it does not
  only read. A blocker does not end the review. The report ends with a coverage list: each changed file with the claim
  or lens checked there and how (a case run, a trace, a count), or "read; no claim touches it", or the other review of
  this change that covers it; files a script defines as one group may share one entry. Its last line is "Complete: N of
  N files reviewed, none skipped.": in the first round, and in a round that reads the
  whole change, N is the change's file count; in a scoped round, the repair's files and the files of every family named
  earlier. A review that cannot state this is not finished: it
  reports what it covered, and the coordinator gives the rest to another reviewer. The claims and lenses bound the
  review. For a large change the reviewer keeps notes of what it has reviewed in its brief's evidence folder, so that a
  compaction does not lose track. Purpose: reviewers stopped at their first findings and no report said what had been
  read, so a reviewed file could not be told from a skipped one.
- **Listed kinds.** For a kind a script can list (changed comments, changed tests, new exports), the reviewer gets the
  command and its complete list in its brief's evidence folder (`review-list.txt`), and the report answers every item,
  or states "N items: these k fail, the rest pass". Purpose: for such a kind, complete is a count anyone can check,
  where reviews without a list found another instance each round.
- **Score.** Each review round gives the reviewer's own score of the change from 1 to 10, for information and without a
  fixed rubric. The pull request body holds a "Review scores" section: a "Rounds: N" line and a table with one row per
  review model and one column per round (such as "| Astra | 6/10 | 8/10 |"); a round without a score says "no score",
  never an invented one. The `Rounds:` line also counts the prototype review, and names apart the closing rounds, those whose
  outcome is `closed`, as in `Rounds: 4 (plan: 1, closing: 1)`, where `plan:` counts the prototype review; `closing:` is written only above 0 (owner, 2026-11-22,
  2026-11-28). A test review is not a review round: it has no score column and no place in the `Rounds: N` line.
  Purpose: the owner sees how a change's scores develop per round and how the models differ, each judging as it does; a
  score decides nothing. The worker monitor's Counters tab reads the body's last `Rounds: N` line (`Rounds: 0` for a
  change merged without review), and the landing refuses a listed change without one, as CI does a ready pull request
  into `main`. A pull request whose title begins `WIP:` carries its rounds' comments without a CI run (CI fails it at
  once) and lands as it is.

**The pull request body.** A review judges the code; of the body it checks only what it says about the code. A finding
about the body alone (a sentence, a figure's form or citation, a ledger that belongs in an evidence file) the builder
repairs in the body, and a later round does not review the body again. This
never softens a finding that code, a test, a code comment or a result the change relies on is wrong. Purpose: nobody
reads a body after the merge, and four rounds once ran on one unchanged head about a table in a body (owner,
2026-11-21).

**Answering findings.** The builder owns every finding it adopts. It checks each finding and its severity itself: its outcome is as [Realism and outcome](#realism-and-outcome) says. It agrees with the fix that leaves the simplest code (where a finding shows the change's claim wider than its code and an existing guard already answers, a correction of the claim's text, not the code; owner, 2026-12-09), disagrees with evidence (file and line, a test, an output), or declines a nit or an out-of-scope finding in one line; it never agrees only to end the review. A finding still disputed after two replies goes to the coordinator, both sides in two or three lines each. Builder and reviewer may agree how they work together, such as a report's form or length, when the work calls for it; the reviewer keeps its role and its judgement.

**Out-of-scope findings and issues.** A reviewer reports a real defect outside the change under "Out-of-scope
notes", one or two lines each with its ordinary-use sentence, after searching the open issues; it opens no issue. The
builder checks each note, and each finding it declines, against [Realism and outcome](#realism-and-outcome) and the
open issues, and drops what fails the bar in one line. An issue that a coordinator's ruling orders, or that a held
test or the pull request's Scope must name, is filed at once. The other candidates go into READY, one or two lines
each; the coordinator answers yes, no or bundle in its first message after READY, and until then the READY comment is
their record. The builder opens the approved ones; where it has ended, the landing builder does, and after a final
review with no builder the coordinator files or drops them itself.

**When a round is owed.** A further code review round exists to check that a wrong behaviour on a supported path, or
needless complexity that blocks, is gone: it is owed while such a finding is open or its repair needs its check, and for nothing else. A
wording, a comment, the pull-request body or a code change no such finding asks for is fixed alongside or declined in
one line; nobody reads a pull request's text after it merges. The coordinator applies this and [Review
convergence](#review-convergence) itself and does not ask the owner (owner, 2026-11-21).

The review comment records the exact head SHA, comparison base, scope, blockers and non-blocking
findings, from the second round on whether each earlier finding is closed, checks and outcomes,
including failures, warnings, skips, unavailable checks, remaining uncertainty, and whether the
change can land. Landing requires no blocker and sufficient evidence for the complete result.
Its first line is `Review round <n> (<reviewer>, <head>): <outcome>`, so rounds can be counted per pull request:
`<n>` counts this pull request's review rounds from 1, scoped and final checks included; `<reviewer>` names the model
or role, with `final` for a final review (`Astra final`); `<head>` is the short SHA it judged; and `<outcome>` is
`approve`, `request changes`, `cannot land`, or `closed` for a check bounded to earlier findings that finds them all
closed. A coordinator's own check and a builder's repair note are not rounds and do not use this line.

Where a blocker against this change is a member of a cause that the prototype review or an earlier round found, no design report's construction already covers it, and fewer than two design rounds ran on it, the report's second line is `Due: design round (<family>)`, and the family goes as [Review convergence](#review-convergence) says. A finding that [Issue sizing](../DEVELOPMENT-WORKFLOW.md#issue-sizing) makes `spare capacity` is no blocker and no sibling: it goes as [Realism and outcome](#realism-and-outcome) says (owner, 2026-11-24).

### Review finding classes

[Realism and outcome](#realism-and-outcome) alone defines a blocker and decides a finding's outcome, and a label such as `bug`, `contract violation`, `security issue`, or `missing edge case` establishes no severity without the concrete reason. One class stands beside it: a **test-harness issue rather than product issue**, a defect in fixtures, generators, replay metadata, or test-only helpers that does not demonstrate a product/runtime failure (owner, 2026-12-09).

Fix in the reviewed pull request, before merge, what [Realism and outcome](#realism-and-outcome) makes a blocker or
repairs alongside; the rest, post-merge findings included, goes as that section says.

### Blocking evidence

A blocking correctness finding should normally include a reproducible case; who meets it and by which action, as [Realism and outcome](#realism-and-outcome) point 1 asks; expected and actual behavior; its consequence, a harm of point 2; and a focused failing test, or a clear reason why one cannot yet be supplied.

### Realism and outcome

One bar decides whether a finding blocks, becomes an issue, or is dropped (owner, 2026-12-08). It passes when all
three hold:

1. **Ordinary use.** Somebody writes or does it with a purpose, also where no Tease uses the form yet: one plain
   sentence says what a creator, player or host wanted there, naming no internal state of the compiler or the runtime.
   A mistake a creator makes counts too, and so does what happens around a story, such as saving, clearing and updating.
   It is artificial by its size, above what [`RESOURCE-LIMITS.md`](../RESOURCE-LIMITS.md) admits, or where that
   sentence only repeats the syntax itself. The examples below show what the owner finds important; they are examples,
   not rules, so use common sense (owner, 2026-12-24).
2. **Harm.** A crash, or a compile or run that ends without a diagnostic, at a size `RESOURCE-LIMITS.md` admits; lost
   or corrupted saved data or a checkpoint; a wrong result; a value that reaches a use with no check; a compile error
   on code V30 does not call wrong, or a missing one that V30 asks for in code a run can reach; a dead end that nothing but a
   reload ends; a control or text a player cannot reach, read or use at a supported screen size; a wait that a player or creator notices, where half a second can already be much (owner, 2026-12-24); a crossed trust
   boundary; a confusing message or a repeated warning in ordinary use; and, whoever meets it and point 1 aside, an unmet acceptance criterion the owner approved, a change that breaks building, checking or testing the repository (owner, 2026-12-09), or code that the change leaves harder to change than it needs to be: a special case where one rule would cover it, a fact worked out in a second place, or a next change of the same kind that needs knowledge of more files; the reviewer names the simpler construction and what it takes away, and without them it is a preference, which does not block (owner, 2026-12-28). A UI design review's finding is judged by
   [the UI guide](../ui/DESIGN-AND-REVIEW-UI.md).
3. **Real timing and size.** A window is real when one operation that is slow on a supported device opens it, with its measured or documented duration there named, and one ordinary action of a player or creator uses it; holding that operation is then only how it is reproduced. A finding that needs two or more independently timed events in one order (a held reply, another tab's press and a timeout) is artificial, and so is a reply that never comes, unless its cause on a supported device or host is named (owner, 2026-12-09). Where the real duration is not known, the reviewer writes "not measured", and the coordinator may order that measurement instead of a repair. A refusal or stop that the head gives and the base does not is judged at the size it was found: the head's own limit does not put an input outside what `RESOURCE-LIMITS.md` admits. The base is the change's base, never an earlier head of its pull request, and a stop or cost at a script the base refuses is no finding (owner, 2026-12-09). A finding about how work, memory or size grows with input is judged by the growth bar ([Evidence](../DEVELOPMENT-WORKFLOW.md#evidence)) at its measured sizes when the input that grows repeats or enlarges a form that passes the ordinary-use sentence the way scripts grow: more entries, lines, questions or longer lists, not nesting far deeper than a creator writes. A form that does not pass it is artificial at any size (owner, 2026-12-09).

The outcome, where "in scope" means within the plan's claim:

- **Blocker:** it passes the bar, is in scope, and deferring it risks one of the harms above.
- **Repaired alongside:** it passes the bar and is in scope, its harm is limited, and its repair is a few lines; it is
  repaired with the next repair and starts no round of its own.
- **Follow-up issue:** it passes the bar, and it is out of scope, or its harm is limited with safe recovery (nothing
  lost, a clear refusal, one action) and repairing it now would widen the change.
- **Ordinary use, no listed harm:** it is not artificial. It is repaired alongside where that is a few lines, and
  otherwise not filed (owner, 2026-12-09).
- **Artificial:** it fails the ordinary-use sentence or the test of timing and size, or only a planted change against a fact the page and the check do not state, or an input that no supported path produces and no real boundary admits, shows it; a file a player or host hands in is admitted (owner, 2026-11-24), an exported file a player edited by hand only for what the import boundary must hold (no crash, no damage to other saved data, no crossed trust boundary), which refusing it safely always meets; anything else it alone shows is artificial (owner, 2026-12-09). It is no blocker, no issue and
  no sibling ([Review
  convergence](#review-convergence)). The reviewer lists it under "Artificial setup", one line each: the delay or size
  at which it occurs, what a player or creator would meet, how they get on (nothing, one key, a reload, not at all),
  and the change's stated guarantee it contradicts, where there is one. The builder repairs none of that list; only
  the coordinator makes one a blocker or an issue.

Rarity in real use still counts; an artificial setup does not. Examples:

- **Counts:** a player presses Escape while a real Import of several photos commits on a slow phone, so the dialog
  closes while the import still commits behind the old session.
- **Counts:** a creator forgets a bracket, and the message does not help them find it.
- **Counts:** the clock of a timer of five hours is cut off at the side of the screen.
- **Counts:** the Playroom lags: a press is answered half a second later.
- **Artificial:** it goes wrong only when two presses happen to fall within the same fraction of a second.
- **Artificial:** a difference of a single pixel, such as a conversation scrolled back by one.
- **Artificial:** several rare things have to happen at once, such as a probe that pauses the completion callback of a
  committed IndexedDB transaction, starts another tab's action during the drain, and waits out a timeout.
- **Artificial:** code without a purpose, written only to break something.
- **Artificial:** a size no script comes near, such as a literal list above the registry's collection limit. The limit
  is written down in `RESOURCE-LIMITS.md`, above it only the refusal is tested, and it is raised when real scripts come
  near (owner, 2026-12-24). A crash below that limit is judged by the harm line above.

### Review convergence

A review is not converging when successive substantive findings come from the same invariant or problem family and each
repair addresses only one newly found sibling without reducing uncertainty about the remaining supported behavior space;
repeated one-off patches do not prove convergence, and no fixed review count applies. Both the implementer and the
reviewer are responsible for recognizing and reporting the pattern without waiting to be asked: every review report
states, for each substantive finding, whether it is a single case or one member of a family ([Findings and
outcome](#findings-and-outcome)); from the second round on, every review report and every repair report also states, for
each finding, whether it is a member of a family an earlier round found, and if so why that round's list missed it (its
search was too narrow, or the repair made it); the report then says whether the review is converging and why, and names
the common invariant or coverage gap when it is not. The builder keeps one line per family found in the prototype review
and the pull request's rounds, with the repair chosen for it, in `families.md`, which it puts in each round's folder, and the reviewer
states for each finding whether it belongs to a listed family, which makes it that family's next sibling (owner,
2026-11-22). At a family's second member the builder stops repairing members one by one and reports the family to the
coordinator, which starts the design round ([Design rounds](../DEVELOPMENT-WORKFLOW.md#design-rounds)) or takes the
whole family out of the change to an issue, so that the change neither repairs nor relies on any of it. A family is
what shares one cause, read where that cause is decided, not what looks alike (owner, 2026-11-25, 2026-11-28). The reason a round missed a member shows whether the search or the repair has to change. Whoever
coordinates the work compares those answers across rounds and decides how a non-converging review continues, choosing
from the design report the cheapest candidate that makes the claim true: a narrower claim (one of the three shapes in
[Rules over an open set](#rules-over-an-open-set), with the fact that supports it shown in the pull request: the forms
actually used, a log, a count), one systematic structure, an invariant; a scope cut to an issue is possible at any
candidate. A later candidate is owed only when the earlier one leaves a sibling live. When the family's mechanism is
another tool's or the runtime's semantics (a linter's configuration, a renderer, runtime provenance read by a static
check are illustrations, not the list), the narrower claim names what the repository owns and the residual, and makes
the other tool's own run, or the runtime evidence, the oracle for it; that run is then part of the change's required
evidence, not an option. A narrowed claim that gains a sibling of its own takes the next candidate. A rule over an open
set is built as in [Rules over an open set](#rules-over-an-open-set) from the start. The structure and the invariant are
bounded models, not a generalized framework, which still needs an owner decision ([Proportional
repair](#proportional-repair-and-owner-escalation)). The owner decides only when the outcome changes product behavior or
product scope, including an owner-approved acceptance criterion. Without a separate coordinator, the implementer brings
the pattern to the owner with a proposal.

Isolated findings, unrelated defects, and a known finite repair list whose remaining coverage is understood may continue
through ordinary repair and review.

When the revised approach is a redesign or an issue split, or materially changes scope or execution strategy, present
the pattern, options, recommendation, cost, and exclusions to whoever decides under the first paragraph of this section
before proceeding.

### Proportional repair and owner escalation

Propose the repair that restores accepted behavior or the real boundary and leaves the simplest code; that is not always the smallest diff (owner, 2026-12-28). Do not expand a local defect into a
generalized framework, new permanent compatibility layer, public contract, schema, or unrelated hardening campaign
without a separate owner decision.

Record a technical limit in `docs/RESOURCE-LIMITS.md` per ADR 0019 and continue only with evidence that no reasonable
fix exists: a fix is impossible, or costs far more than it gains (such as a depth no real script reaches). Growth or
memory use that a reasonable fix removes is a bug to fix, not a limit. ADR 0019's owner decisions still apply.

When owner approval is required, explain in ordinary language what product behavior, data risk, security boundary, or maintenance problem the stronger contract protects, what happens without it, and what complexity it adds; for a proof or a lift the count credits with few or no converted sites, that is the production and test lines it keeps and what the smaller alternative costs (owner, 2026-12-09). For a durable or ADR-level choice, also present viable alternatives, project-wide consequences, recurring maintenance cost, difficult-to-reverse effects, and the simplest credible option. The technical agent should make and justify a recommendation instead of delegating arbitrary implementation details or numeric guesses to the owner. Ask the owner to decide the product, policy, compatibility, cost, or difficult-to-reverse trade-off that actually requires owner authority, not to approve an unexplained technical abstraction.

A change under which every script still runs the same, and which changes only a warning, or the wording of a message or
a reported type, in an edge case, is the coordinator's to decide; the coordinator reports it to the owner afterwards
(owner, 2026-11-09). "Runs the same" must be established, not expected: apart from that warning or wording, the same
output, and the same success or failure at the same place, for every script and every input to it, shown by a derivation
or by a measurement over a stated complete domain. The report says in plain words what a maker could notice and in which
case.

These rules prevent accidental scope escalation. They do not permit reviewers to dismiss a reproducible defect that
passes the bar of [Realism and outcome](#realism-and-outcome).

A small product defect found while building may be fixed in the same pull request only when fixing it costs less than
filing an issue, the fix stays within the files and behavior the pull request already changes, and it does not change
architecture, language behavior, security boundaries, or a public contract. The pull request's Change names it, never
silently, and it is proportionately checked. A larger defect, or one whose fix would widen the review, is filed as an
issue with its witness.

A test helper (code only tests or a change's evidence use; one a repository tool or a landing verdict reads is part
of that tool) exists so that the tests catch a wrong change. That is the one thing a reviewer checks of it, breaking
the product change where needed, and a defect that would let a wrong change pass is fixed before anything that relies
on it merges. It is not a product of its own: it gets no review rounds, planted faults or new tests of its own, and a
finding against it is repaired in place, or in its own pull request when it is outside scope, and counts toward no
family (owner, 2026-11-24, 2026-11-26).

### The type checker

A change to the type checker is also built and reviewed by [`TYPE-CHECKER.md`](TYPE-CHECKER.md): its
twelve maxims, the owner's vision for it, its two phases and what blocks such a change.
