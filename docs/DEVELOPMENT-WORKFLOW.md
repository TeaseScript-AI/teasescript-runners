# Development workflow

This workflow applies to all work on the TeaseScript platform: the language, compiler, runtime, Playroom, Writer's Den,
website and services, tooling, and whatever else is built beside them. It gives every agent one consistent path from
issue to merged change, with clear rules on who decides what.

## Guiding principle

Keep unfinished work in open issues and update them at each handoff and merge. Split or combine issues, agents and
pull requests as the work needs; keep each pull request one coherent change and make handoffs explicit.

## Issue sizing

An issue describes one coherent outcome: a bug, task, change or decision; bundle small related items with a checklist.
Record unfinished work in an issue promptly (recording does not schedule it; an accepted known limit or a decided option
with no planned work is documented where it applies instead, and gets an issue only when something reaches it), using
the relevant headings of the [issue forms](../.github/ISSUE_TEMPLATE/) and omitting empty ones. Write for a reader
without the project's working notes: plain words and a small example first (a TeaseScript example must compile, unless
it shows the error in question), internal references (TABLE, PLAN, notes) only as supporting links, and only durable
links (no `/tmp` paths). An incomplete report is welcome. End it with a line `Filed by:` naming who wrote it, for
example `orchestrator 2 (platform)`. An issue about something on a screen carries a picture that shows the problem
(owner, 2026-12-21). Search open and closed issues first, with
`node tools/issues/read-issue.mjs --search WORDS --state all`, and add evidence to the one tracking the same problem,
reopening it if work remains. Ground a diagnosis in reproduction, source or logs, and mark hypotheses as such.

Labels, with their descriptions in [`.github/labels.json`](../.github/labels.json), which a workflow keeps the forge's
labels equal to:

- one area label for the issue's main subject: `area:playroom`, `area:runtime`, `area:compiler`, `area:language`,
  `area:editor`, `area:website` or `area:tooling`; another area it touches goes in its scope;
- one kind label, `bug`, `feature`, `task` or `decision`, which the issue's form sets;
- while a question the owner has not yet decided is open: `owner: blocking` (work waits) or `owner: input` (nothing
  waits), plus `owner: parked` when the owner has said not now. An issue without one can be finished without asking
  the owner; a task that only waits on a decision issue says "Depends on #N" instead;
- `in progress` while an agent works on it;
- `spare capacity` for work that must be done some day but can wait, because nobody notices it missing: no player
  or creator meets it with the product as it is, and doing it later costs hardly more, such as a broken test. It is
  taken up only when nothing useful is left, so that the week's usage goes to what matters first. What a player or
  creator can meet, however rarely, is never spare capacity, nor is an accepted language feature, nor an optimisation
  that takes little effort and really speeds up the compiler or the tests: that is friction. One that reaches deep into
  the architecture is planned for its own moment (owner, 2026-12-18). Tool work that builders need is done next; the
  rest is closed, as is a problem only an artificial setup shows. A small fix gets no label and is done directly. The
  converted Teases do not show what a creator can meet. The coordinator sets the label with its reason (owner,
  2026-11-22, 2026-11-24, 2026-11-27, 2026-12-08, 2026-12-09);
- `needs triage`, set by a workflow only on a new issue without an `area:` label, until the tooling orchestrator
  triages it (owner, 2026-11-17): it sets the area label, names the coordinator of that area in a comment on the issue,
  and removes `needs triage`. An issue its writer opens with an area label is triaged and gets none.

A title has no prefix and states the problem or the goal in plain words, as a reader meets it: "`load` with an object
default drops stored extra fields and fails on a missing one", not "Today's type checker plans `load` with an object
default so that stored extra properties fail and a missing field is not repaired". Create an issue with
`node tools/issues/create-issue.mjs` (`--help`): it refuses a title with a prefix or an issue without an area label
or `--met-by` (who can meet the problem), writes the chosen form's headings, and can put the issue on a milestone.
Comment on, replace the body or a comment of, put on a milestone, close or reopen an issue or pull request, or retitle
an issue, with `node tools/issues/write-issue.mjs` (`--help`). The forge shows a single newline in issue and
pull-request text as a line break, so write each paragraph on one line. Change labels only when the state changes.

Before implementation, the issue states the problem or goal, evidence, scope and exclusions, and acceptance criteria,
which state the outcome the change is for as whoever relies on it meets it, such as a player, a creator, the next
builder of that code or a service that calls it; a figure stands beside that as its measure, never in its place (owner,
2026-12-18). Future-facing infrastructure also needs a concrete scheduled consumer, an accepted boundary that must be
correct when first introduced, or a difficult-to-reverse boundary problem.

Prefer separate issues when each can be implemented, tested, reviewed, and merged safely on its own. A proposed
implementation phase must also be dependency-closed for the behavior it introduces: a required transition, state,
serialization rule, or validation path that ordinary successful execution immediately reaches belongs in the same
landable phase, unless the earlier work remains behavior-neutral. Do not invent temporary semantics merely to preserve
an artificial milestone boundary.

## Requirement authority and review proportionality

Implementation authority and review severity are separate from how detailed or
confidently written an artifact is. Use the authority hierarchy in
`README-FIRST.md` before treating a statement as a permanent contract, then
classify it as one of:

| Decision type | Governance effect |
| --- | --- |
| Owner-approved product behavior | Required within the recorded scope. |
| Accepted architecture, persistence, determinism, security, or trust boundary | Required within the accepted decision or current canonical boundary for a supported path. |
| Current implementation choice | Describes how the current code works; it is not automatically a permanent compatibility promise. |
| Temporary POC choice | May be replaced without preserving it when accepted behavior and real boundaries remain intact. |
| Optional defensive hardening | May be proposed, but does not block unrelated work without a concrete current need. |
| Unresolved proposal | Requires the normal owner/ADR decision route before implementation treats it as accepted. |

An issue, test, claim, draft (such as an ADR or specification draft), pull-request description, or review comment is
evidence and context, not authority by itself; a previous comment does not become authoritative merely because another
agent accepted or implemented it. A specification or ADR becomes authoritative only once accepted through the repository
authority process, and only within its recorded scope. Existing behavior may still require preservation when part of a
supported path, an accepted contract, or an explicit owner-approved acceptance criterion; tests may prove such
behavior, but their private fixture structure, helper identity, or exact harness design creates no product contract by
itself.

Use words such as `must`, `exact`, `versioned`, `authoritative`, and `compatibility` only when the text identifies the
accepted behavior, real boundary, or owner decision that requires that strength; that a stricter implementation is
technically possible is not enough.

A rule states the owner's intent and its reason. The steps that carry it out are the means, written down so that agents
need not invent them again each time: the coordinators change those steps and their wording without asking him while
they serve the intent as well or better, and only a change of the intent goes to him (owner, 2026-12-18), but for the
steps of [Build, ask, build again](#build-ask-build-again). Where a rule's wording falls short of its evident intent,
the intent is followed and the wording corrected, with the case that showed it (owner, 2026-11-10). An ADR or a rule
works from the start for everything it is already known to touch, so that it need not be changed again afterwards: ADR
0028 first left out the statement positions the Debug room needs, although its author knew that room existed (owner,
2026-11-24, #4082). A rule or intent of the owner is written into its document by the agent he discussed it with, from
his own words and with its reason. Before it lands, an independent agent checks that what is written matches the intent
he had with those words, sentence by sentence, for anything lost, narrowed, inverted or added; a point another agent
adds is marked as theirs (owner, 2027-01-02, #9844).

When verifying a capability as `AGENTS.md` asks, do not generalize one API action, connector method, helper, or environment limitation to the complete supported workflow.

TeaseScript has no users yet, so that nobody uses or asks for something today proves nothing, and it is no reason to
leave out or put off a wish of the owner's (owner, 2026-12-24). It is no reason to build more either: what counts is
what a creator realistically runs into (owner, 2026-12-24). Judge as if there were users; what would not be needed even
then is rightly left out (owner, 2026-12-25, in the words of the owner's assistant), but for [what the owner agreed
to](#what-the-owner-agreed-to).

When the spelling of a language form changes, the change that brings the new spelling also takes the old one out: the
two never stand side by side, and nothing waits for the importer. That the converted Teases stop compiling for some
hours is no reason to build a transition, which would be the same work done twice (owner, 2026-12-30, comment
200167 on #9486).

A language or semantics proposal reaches the owner, where it can, as one overarching rule from which the cases follow,
not as a rule or a question for each case: "a dict key is anything a set may hold" settled a whole category at once
(owner, 2026-11-28). It is always made in the context of the complete language: it is held against V30, the ADRs and the
earlier owner decisions, and names each one it conflicts with (owner, 2026-12-28). It comes with every case its
principle covers played on each engine through the public path: each construct it applies to (such as assignment,
compound assignment, method call, argument) and each case where a later part of the statement replaces, shifts or
removes what an earlier part selected. It shows today's result against each option and names the rows that change; a
case not yet played is named as open, not left out (owner, 2026-11-20). It also compares the options with a language
that has the feature and one that lacks it, by what the people who program in them really experience and which choice
draws the most criticism: TeaseScript has no users yet to ask (owner, 2026-11-28).

Finding classes, review lenses, blocking evidence, convergence and proportional repair are in [Implementation and
review guidance](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#findings-and-outcome).

### KISS, pragmatic YAGNI, and DRY

Once the current requirement and its authority are established, choose the simplest complete approach that safely
satisfies that requirement and its real boundaries, assessing simplicity across design, implementation, evidence,
workflow, and maintenance cost. The smallest individual patch is not automatically the simplest overall solution.
Simplicity is judged on the code a reader meets afterwards, not on the size of the diff: putting new code in the module
and folder its owner names is part of the simplest complete solution, and a folder or module for a new concern is not
the speculative abstraction YAGNI forbids.

Pragmatic YAGNI applies this rule to future-facing complexity: implement only the complexity needed for the current
requirement and its real boundaries, and write no code that nothing uses yet without a concrete reason as below. Do
shape the code you write so that the next change is easy: one rule instead of several special cases, one place for each
fact, and no assumption that a known direction of the language or the product would break. “A general solution is
cleaner” is a good reason when it replaces special cases, not when it adds options or layers that nothing needs (owner,
2026-12-28).

KISS and pragmatic YAGNI do not compete: apparent conflict normally means simplicity is assessed too locally or
hypothetical future value is treated as a current requirement.

A statement such as “we may need this later,” an unscheduled backlog entry, a
historical implementation, or an earlier test or review comment does not by
itself justify present infrastructure.

Future-facing complexity needs a concrete reason, such as:

- an owner- or coordinator-scheduled consumer that will use it;
- an accepted boundary that must be correct when first introduced;
- a demonstrated data, security, persistence, or public-compatibility problem
  that would be materially harder to repair later.

Use the smallest seam that addresses that concrete reason: a narrow interface for an already scheduled next consumer
may be proportionate; implementing the complete generalized future subsystem is not.

When no present implementation is justified, propose or route the idea through the owner-governed wish, planning,
backlog, or open-decision process. Recording a proposal preserves it without accepting, scheduling, or authorizing
implementation, and without making it production maintenance surface.

DRY is subordinate to KISS and pragmatic YAGNI. Use:

- one canonical implementation, rule, or explanation plus references when that
  is clearer and simpler across the complete maintenance lifecycle, in
  particular when every change to one copy would have to be made to the others;
- limited local repetition when that is the clearer KISS solution, in particular
  when the copies may change independently.

A copy kept to check another (a test's independently derived expected value, an
oracle) is not repetition under this rule; `TESTING.md` governs it. Do not:

- force DRY when it creates indirection or speculative abstraction;
- keep repetition when it creates competing authority or duplicated moving facts;
- do either when it adds unnecessary recurring context cost.

For the documentation-specific application, follow
[`DOCUMENTATION-OWNERSHIP.md`](DOCUMENTATION-OWNERSHIP.md).

## Execution discipline

For longer work, coherent milestones and an orchestrator-supplied temporary checklist may be used; before claiming
completion, the executor must reread the checklist and verify every item against the actual diff and relevant files.

Before destructively discarding substantial experimental work that established
useful coupling, failure, migration, or verification evidence, preserve a local
recovery point when practical, such as a temporary commit, stash, or patch. A
recovery point is not review evidence and must not be pushed or merged merely
because it exists.

For routine branch integration, prefer the normal version-control or platform
merge machinery. Let it carry non-conflicting changes and inspect or resolve the
actual conflicting hunks; do not manually reconstruct an entire merge merely to
reproduce work the supported route already performs. Escalate to a more manual
integration method only when the normal route cannot preserve the required
semantics or exact source identity.

Before work, confirm the repository, branch, base, and exact source state that the
assignment requires. When an assignment says to start from current `main`, resolve
and synchronize the current branch tip before creating the task branch. A
prompt-supplied reference SHA is not an immutable stop condition unless the
assignment explicitly binds the task, review, reproduction, or evidence to that
exact identity.

Tool, command, option, file, branch, issue, and workflow names describe durable purpose, not temporary cleanup history
or the latest review complaint.

## Normal flow

For a normal issue:

1. Confirm the issue is sufficiently scoped and accepted for implementation.
2. Choose the [review route](#review-routes).
3. Create a short-lived branch from current `main`.
4. Implement code, tests, fixtures, examples, and relevant documentation on that branch.
5. Open a pull request to `main`, its body as [Pull requests and rebases](#pull-requests-and-rebases) says; a draft
   pull request may be opened early when visibility or feedback is useful.
6. Process review feedback on the same branch and pull request, unless the change is
   [built again](#build-ask-build-again).
7. Run the required verification and review the complete diff, as the [merge rules](#merge) assign it.
8. Merge after approval and passing checks ([Merge](#merge)), then delete the branch.

Every route, including the minimal one, uses this flow. A minimal-route pull request needs no issue, so step 1 does not
apply to it.

The pull request is the implementation handoff record.

Every pull request that fully completes an assigned issue must include the closing reference: `Closes #123`
Write one keyword per issue (`Closes #123, closes #124`): the forge and the landing tool close only the issue a keyword
names, and the landing tool only where the keyword begins a line or a sentence, or follows on a reference
(`Refs #1; closes #2`); its `check` names each issue that another keyword leaves open.

Use `Refs #123` only when the pull request is related to the issue but intentionally does not complete it.

A change or owner decision that removes, replaces or settles something closes the open issues it makes moot in the
same step, each with a one-line reason; the pull request body names them (owner, 2026-11-22).

A question to the owner stays open until they say a literal yes or pick an option. Anything else, such as a question
back or a thought, is no choice yet, often because the picture is not complete or the consequences are not clear to
them (owner, 2026-12-28). The record quotes that answer beside the question.

An owner decision is recorded on the day it is relayed as a comment headed **Owner decision** on the issue it settles or
that builds it: in his words, with what he wants it for and, where he decided on something he was shown, what that was;
with the date and who relayed it; a coordinator's notes are no record. A figure or a mechanism in it is his means and
not the decision, unless he says the figure is the point; where only the figure arrives, whoever records it asks what it
is for before anything is built on it (owner, 2026-12-18). A decision he gives with one example is about the principle
behind it: it holds for every case in the same situation, and only a case that is fundamentally different goes back to
him. A question to him names the other cases its principle covers, so that he knows he decides them too (owner,
2026-11-20). A decision on the language, the architecture, a stored format, or a security or compatibility boundary also
goes into its ADR, since it must stand somewhere lasting (owner, 2026-12-28): in a pull request of its own, opened that
day, also when the change that builds it is open, as that change may never land. It stands there as accepted with a line
`Not built: #N` that the building change removes, and with one line at each sentence of V30 or another accepted text it
will replace, naming that ADR and issue. V30 itself changes only with the build. Any other decision (a text, a time, a
screen) enters its canonical document with the change that builds it. A decision that only confirms accepted text needs
the comment alone (owner, 2026-12-06).

Agents still push back and propose a better way when they see a flaw or a simpler one. Nobody builds over an owner
decision or a model he stated before he has answered: a design, report, prototype, mock or plan that replaces or
reverses one says so in its first line and may show the replacement, and product work meanwhile follows his decision
or waits (owner, 2026-12-08). What the owner approved for a screen holds until he decides otherwise, so it does not
drift away from him unnoticed. A better idea is welcome: it goes to him as a proposal beside the current design, judged
on its own merits rather than on a coordinator's requirements, and nothing waits on it meanwhile (owner, 2026-12-19).
Any other open choice within an agent's authority is made by common sense, judged against the current architecture and
the guidance and perspectives in [`IMPLEMENTATION-AND-REVIEW.md`](review-and-audit/IMPLEMENTATION-AND-REVIEW.md) and
[`DESIGN-AND-REVIEW-UI.md`](ui/DESIGN-AND-REVIEW-UI.md) (or another fitting expert perspective where no rule covers it):
what is cheap to build and easy to change or remove afterwards is built and landed, except on a screen he approved
(below), and the owner is asked afterwards, with a screenshot where it shows, the item open (`owner: input`) until he
answers; landing it is not his approval. An order of his with several elements for one screen or one piece of work comes
back to him once, whole: each point holds for every state of that screen unless he says otherwise, and no step in
between is put to him as a question, since a result shown in steps asks him the same question several times (owner,
2026-12-18); one picture, or a before and after pair, of visible work under way goes to him as soon as there is one or
when something needs his judgment (owner, 2026-12-19). He is asked beforehand only when the choice is expensive to build
or costly to change afterwards; a change that depends on a choice costly to change afterwards holds its landing (`owner:
blocking`) (owner, 2026-12-15).

Before a question goes to him, look whether V30, the ADRs, the topic document or an owner decision on an issue already
answers it, or a nearly identical one. What he decided is not asked again, unless it turns out to cause a problem or you
see a better way that he missed ([What the owner agreed to](#what-the-owner-agreed-to)) (owner, 2026-11-13, 2026-11-14,
2026-11-15). What follows from a rule he already gave is told to him, with that rule, and not put to him as a choice;
ask him what his rules leave unclear or open. Where the rule works badly in a case, propose the one exception and say
why (owner, 2026-12-02, 2026-12-05, 2026-12-22, #7203).

**The design of what players see** (owner, 2026-12-19). The owner wants to be involved in the design of what players
see, without holding the Playroom back. Nothing he approved should change without him seeing it, and nobody should spend
days building a design he then finds ugly. So a new design is first tried cheaply as a prototype, made with care for
every element, and he sees it before it is built. A small touch that is easy to undo just lands, and he sees it
afterwards, except on a screen he approved: there he sees it first, and only what is visibly broken is repaired without
asking (owner, 2026-12-23). A picture in which only the pictured script is spelled anew, as the owner decided for the
language, lands without that look (owner, 2026-12-31). Keep only as many prototypes open as he can look at, since each
one falls further behind `main`. The steps that carry this out are means; they stand in [Design from the
function](ui/DESIGN-AND-REVIEW-UI.md#design-from-the-function), and how a maker and a sparring partner make a design in
[Design by sparring](ui/DESIGN-AND-REVIEW-UI.md#design-by-sparring).

### What the owner agreed to

What the owner agreed to is built, or it goes back to them first (owner, 2026-12-29). They have seen agents decide by
themselves that something did not matter, while the proposal they had said yes to promised it. Where promising less,
leaving out or doing it simpler changes what they could expect from an order, a decision or such a proposal, nobody
decides that for them: no builder, reviewer, coordinator or swarm.

Coming back on a decision is welcome, since the owner does not always know its consequences beforehand, and asked for
where another choice turns out much simpler: name the decision, what the other choice brings and what they would lose.
How much a choice means to them differs. Some are the heart of what they want to build; at others they had to pick one
of two that hardly differed, and are glad with the simplest one that is easiest to maintain. Where the record does not
say which it is, ask.

## Review routes

The route sets the plan, evidence, and [reviews](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#review-rounds) a pull
request needs. Roles are assignments for one piece of work, not persistent identities.

### Roles

- **Owner:** decides product behavior, product scope, and policy; can hold any merge.
- **Coordinator** (an orchestrator): schedules work, chooses routes, has a change [built again](#build-ask-build-again) at a sign, starts design rounds, posts the final review's items, decides how a non-converging review continues ([Review convergence](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#review-convergence)), approves, gives the landing order, one landing at a time, steps in where a process goes wrong, and is responsible for the repository as a whole, including ballast that would burden it later: all code and every test must add value, and what adds none is ballast; the coordinator judges each repair and each change as a whole as worth it, too large or ballast, and cuts what is too large or ballast before it lands, but nothing [the owner agreed to](#what-the-owner-agreed-to); a cut back to the code before a repair gets a light check by a review agent that it is clean and breaks nothing, not a full round (owner, 2026-12-09). That responsibility includes noticing, on its own judgement, when the architecture is starting to go wrong: it then finds out whether that is so, itself or by an open study, and tells the owner when it threatens the plans. It does so when it is needed and not on a schedule, since a coordinator is there to interpret and act on the unexpected, not to watch a count grow; what it notices outside its own area it passes to that area's coordinator (owner, 2026-12-18). Rules of thumb: [`ORCHESTRATION.md`](ORCHESTRATION.md). A coordinator neither reviews nor programs itself: every change, a one-sentence fix included, goes to a builder, and small fixes are bundled so one builder takes several (owner, 2026-11-26, 2026-11-28). The tooling coordinator may program itself, since it runs on the same model as its builders (owner, 2026-11-30). What it reads is a scope check: the merge's scope check with the hunks it or the pattern scan flags, a conflict resolved in a few lines ([Pull requests and rebases](#pull-requests-and-rebases)), its line on a pull request that changes its side's files ([Repository ownership](ORCHESTRATION.md#repository-ownership)), and the changed lines of a comment or wording-only repair ([The final review](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#the-final-review)).
- **Prototype maker:** answers the one open question a [separate prototype](#the-plan) is made for, in its own way,
  building only what shows the answer. Its start note gives the question, the bar and the stop, with only the limits the
  work really needs, not the solution, unless the owner or an accepted record decided one; one that asks for more it
  returns. Its answer says first what the prototype leaves out, then what it found that nobody asked about (owner,
  2026-12-15, 2026-12-16, 2026-12-19, 2026-12-21).
- **Builder:** builds, starts the code review rounds, repairs or builds again, and reports (owner, 2026-12-15,
  2026-12-29). After the coordinator's landing order it lands its change ([Merge](#merge)). A stack is landed by the
  builder of its top change, or, where that builder has ended, by one the coordinator names; the other builders end
  once approved unless the coordinator names their next task, and the approval hands their branches to the landing
  builder (owner, 2026-12-02). One builder builds a change across the line between the runtime and the compiler
  (owner, 2026-11-28).
- **Round reviewer:** runs design rounds and code review rounds (owner, 2026-12-15).
- **Independent final reviewer:** runs the final review. A different model only when the coordinator records why the
  round reviewer's model is not enough.

The coordinators' private repository `TeaseScript-AI/orchestration-notes` holds the role-to-model table
(`shared/model-roles.md`) and the coordinators' notes; its README names where evidence lives. This document names roles only and does not copy that repository's contents.

### Choosing the route

The coordinator names the route in the assignment. The builder confirms it or proposes another, and the coordinator
chooses again once the fix is known. Choose by what the planned change can break, not by its size, its component, or
the area the bug is in. A bug whose fix is not yet known starts light unless a trigger below is already visible. When
it is unclear whether a trigger holds, take the heavier route.

**Full route** when any of these holds:

1. **A contract changes:** something other work relies on, such as language syntax or semantics, a public or
   host API, a protocol between components, a stored or exchanged data format (saves, checkpoints, a database schema),
   a security or trust boundary, or which inputs complete, stop, or fail under a limit or budget. An additive field
   counts when it is persisted or part of a format, protocol, or API that others consume, whether or not anything reads
   the new field yet. Compatibility rules belong to the component's own documents, such as
   [Format evolution](runtime/FORMATS.md#format-evolution) and
   [Stability and future contracts](DATA-AND-API.md#stability-and-future-contracts); this section does not decide them.
2. **A rule that produces many outputs changes:** a generated message, check, derived type, format rule, or layout
   rule. Changing one literal string or one field does not count.
3. **A mechanism changes that other code builds on:** who owns some state, a lifecycle, the order or timing of
   asynchronous work, caching, or scheduling.
4. **The planned change has broad or hard-to-see effects:** it can alter behavior or cost in many places at once, or
   in ways one test cannot show, because it changes an ordering, timing, or concurrency mechanism, input handling shared
   by many paths, or growth with input size. A local guard with a deterministic regression test does not count.

**Light route** for a behavior change that meets none of them, such as a local repair with a reproduction or a local
guard with a deterministic regression test, and for a refactor or generator change meant to keep behavior.

**Minimal route** for a change with no behavior change: documentation, comments, identity rebases (the diff against the
new base equals the old diff), and test-only clean-ups that touch no test oracle or shared test helper (otherwise
the tooling route applies). [Test admission](TESTING.md#test-admission-and-consolidation) still applies to test
clean-ups. Its one review of the diff is the approval and no round, so its body names `Rounds: 0`; for a change of
documentation alone, `tools/check/rounds-line.mjs` reports more after the fact.

**Tooling route** for development tooling, whoever builds it, instead of the triggers and routes above (owner,
2026-11-22, 2026-11-27, 2026-11-30). A tool for agents (the forge tools, `focused-run`, the replay, `review-list`) gets
one review round; its builder checks its own repairs, and no further review follows. A check or shared test helper (CI
checks, lint rules, the repository checks, the landing tools, `tests/helpers/`, test oracles) gets at most two rounds
and no final review: round 2 checks round 1's repairs, its builder fixes a small point of round 2 itself, and a blocker
of round 2 goes to the coordinator, who has it verified or moves the change to the full route; a change to a check or
a comparison helper carries one negative test, showing it fails on wrong input. The last round's verdict
approves the head its builder's repairs give, which READY names. A finding outside the contract in a tool's header is a
nit.

The coordinator moves a pull request to the full route as soon as a finding shows a trigger, a problem family forms
across rounds ([Review convergence](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#review-convergence)), or a light-route
pull request still has open findings after its second round. There is no route beyond full.

| | Full | Light | Minimal |
| --- | --- | --- | --- |
| Compiler | a rule that changes diagnostics, emitted plans, or checks; charging, stop thresholds, or growth with input | a crash on one input; a generator change | docs, comments |
| Runtime | a checkpoint field; the protocol between runtime and Playroom; a value or format rule | a local error with a reproduction | a test clean-up that touches no oracle or shared helper |
| Playroom | who owns input state; the mechanism that orders asynchronous replies; a layout rule used everywhere | one component's layout fault; a guard against a double tap, with a deterministic regression test | wording in docs |
| Backend | a database migration; an API contract, including an additive field; authentication | a validation fix in one endpoint | config comments |
| Website front end | an API client contract; sign-in or session handling; a component or style rule used on every page | one page's fault, with a deterministic regression test | copy text |

### The plan

The plan is what the issue states ([Issue sizing](#issue-sizing)), with the coordinator's rulings on it, and the build
follows from it directly. The builder first looks which files other open work touches (`node
tools/issues/pull-request.mjs touching PATH [PATH …]`).

A separate prototype is made only for one open question whose answer can overturn the design, and which nobody can
answer by reading or measuring (owner, 2026-12-29). It ends when the question has its answer, "no" included, which its
maker posts on the issue with the prototype's branch. Somebody else tries to break it at once, and it gets no review
rounds. The build takes over what it taught, not its code. A screen's design goes as [Normal flow](#normal-flow) says.

A design the owner asks for, new or a redesign, starts from the problem and never from the earlier design. Where he
names an example to start from, as he did with T3 Code's shortcut settings, look first at how it does it, then shape
that for our own users: do not pass it over, and do not simply copy it, though the answer may turn out the same (owner,
2026-12-16). It states first what the thing is for and what that function needs, and justifies every choice, one
kept from the earlier design included, against the options it beat, with the same rigour either way; the options are
judged on later needs, extensibility and robustness as well as on today's (owner, 2026-12-02).

On the light route the builder stops and reports when its fix turns out to be a rule change or meets a trigger of the
full route. Where the right rule only shows when played, on either route, the builder first writes the deciding cases
with their expected answers, from the specification or the design and never from an engine's output, and plays the
candidate rules against them, on the device where the answer lives, before it builds (owner, 2026-12-15).

The **construction** is the mechanism a change uses to make its claim true; a **clause** is one property the
construction must guarantee.

A fault in a test that would let a wrong implementation pass goes on a correction list the builder works through without a further round; the tests are hardened once, before READY (owner, 2026-11-27, a trial).

New scope found during code review becomes a follow-up pull request by default, and what is built and holds for the
accepted plan lands under that plan's claim. A coordinator who keeps new scope in the open pull request records why
(owner, 2026-11-20).

A tool, check, proof or generator the change builds whose verdict an acceptance claim rests on, wherever it lives, an
evidence folder included, holds to [Rules over an open
set](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#rules-over-an-open-set) as the code it checks does: a check over code
forms fails every form it does not name, or the change narrows its claim to what the check resolves. Such a tool lives
under the script boundary in [Report what cost a wrong
turn](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#report-what-cost-a-wrong-turn), never loose in an evidence folder.
Anything a later reader needs from it, or from the reports it links, is summarised in the issue or an evidence file. A
shared check, CI shard or queue sizing that can change another track's verification is announced to that track's
coordinator before it is built.

When a plan or the work shows a change growing too large for one reviewer to review whole, the builder raises it with
its coordinator, who decides with common sense: growth that stays manageable is accepted; otherwise the change is split
into separate pull requests. Splitting a review instead is an emergency, not the route. A change cut at plan time keeps
each review whole, where a reviewer given more than it can finish stops at its first findings (owner decision,
2026-11-18). Where a large change is a mechanism with rows, it is cut at plan time into its mechanism, which goes the
full route, and its rows, which go the light route once the mechanism makes a missing row an error of the
repository's own build or checks (in the type checker, a type error) (owner, 2026-11-28).

### Build, ask, build again

The owner wants a foundation that can be built on, with the simplest code that does the job. A second build can be
simpler, also where the first is correct. Better to hear "again" at the start than to see one repair after another, or a
fourth type checker later. The pitfall is "one more repair and it is done": it seems the easy way, was taken very often,
and proved the harder one (owner, 2026-12-29). The steps below are the means, on the full and the light route. Whoever
sees one that does not serve this says so; it changes with the owner's yes.

- **The first build is made in earnest:** built to land and judged in full. On the full route it is profiled before its
  first review, on ordinary input and, where its work grows with input, on large, with one probe of the growth at the
  largest size: performance is easier to get right at once than to repair afterwards (owner, 2026-12-28).
- **Then comes the question.** At the first review the builder and the reviewer each answer, apart from each other:
  "With what you know now, if you had not started yet: what would you build differently, and what would that take
  away? And what would you keep as it is, and what shows that it is good?" The builder writes its answer before it
  starts the round, where the reviewer does not get it, and posts it on the pull request once the review stands there.
  The reviewer's is part of its review, with its ideas for the faults it found.

  They say what they would keep because that shows what was already good, and a second build that loses what the first
  did well is a regression too. Where one would keep what the other would change, the coordinator decides before the
  second build starts (owner, 2026-12-30). Each kept point names what shows that it is good, a test, a measurement or a
  case, so that it can be checked on the second build, where the tests that run again catch a wrong answer but not a
  good construction that is gone (the compiler coordinator, 2026-12-30).

  In the same way they answer: "What would a creator or player miss if we left this out, or did it much simpler?" It
  is there against work on what nobody would ever need, such as 173 lines to move a second error message (#9084).
  They judge as if there were users: that nobody uses or asks for it today is no answer (owner, 2026-12-29).
- **It promises less** when the reviewer shows that no construction can keep the promise, or answers "almost nothing"
  to what a creator or player would miss. The builder and the coordinator do not choose this by themselves, so that it
  does not become the new easy way, and [what the owner agreed to](#what-the-owner-agreed-to) goes back to the owner
  first. A cut that makes the promise smaller follows this too, except after the final review's last check. The signs
  below are judged on what remains.
- **Built again, or repaired.** The change is built again from nothing when one of these signs shows, whoever finds it
  and whatever the review's verdict, also when the code is correct:
  - a second fault with the same cause (a family), also one found during a repair or across the two builds;
  - the builder or the reviewer names a simpler construction, and what it takes away;
  - an ordinary next change would need knowledge of many files, or a fact is worked out in a second place.

  A sign is no finding. Without one, the review's findings go as
  [Realism and outcome](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#realism-and-outcome) says.
- **The signs decide, not the wish to be done** (owner, 2026-12-29). At a sign the builder stops, before the next repair
  or READY, and reports to the coordinator. Repair and landing wait for both answers and for every sign to be settled,
  also after an approval. The coordinator may always choose "again", without a reason. It cannot choose "repair" by
  itself while a sign shows: only a reviewer who built nothing of the change can say that the sign does not hold, with
  the reason on the pull request. "One more repair and it is done" is never such a reason, whoever says it.
- **The second build is the same builder's,** since it has learned from its own mistakes. Its thread is kept for this,
  however long idle; only where it is gone does a fresh builder take over, with its answers. It starts on a new branch
  from `main` (a stacked change's from its parent), with a pull request of its own that names the first; the first build
  is kept only to read, so that it is not polished. The scripts, tests and measurements stay, and run again on the new
  build. The assignment is the same function with the simplest code, not a wider claim. A new reviewer reads it whole
  and compares the two builds, looking first at the kept points. The better one goes on, also where that is the first,
  and the other's pull request is closed.
- **After a family, the cases come first.** Before the second build starts, the builder lists every case in which that
  fault can occur, each with its expected answer, and the second build gets them all right. A second build of GOD
  (#9256) became simpler and still had the family, since the builder's own list was short both times (owner,
  2026-12-29).
- **One second build is enough in most cases,** counted for the change, whichever build goes on. A family in that build
  goes into a [design round](#design-rounds), and the count starts again. On any other sign in it the new reviewer says
  whether it still holds; what holds is repaired, and a third build comes only from a design round.
- **At the final review the question is asked once more,** of the builder and of the final reviewer, again apart. The
  same signs hold, and whether a simpler construction is still worth a build is the final reviewer's to say. The
  coordinator looks what the first review missed.
- **One line on each pull request** says which signs showed, whether the change landed, was repaired or was built
  again, the lines and files of both builds, and afterwards whether a fault with the same cause came back (the owner's
  assistant, 2026-12-29).

The owner wants to hear from the coordinators, the compiler coordinator first, how this works out: what goes wrong, what
goes well, and their own ideas. They hear it straight away when a step makes the code worse, when it costs much and
brings little, or when a small change would make it bring more (owner, 2026-12-29). They ask it by name of two steps,
the builder's stop at a second fault with one cause and the list of cases before a second build: whether each helps, or
works the wrong way round and should go.

### Design rounds

A design round is there so that a family of faults is solved as a whole, not one member at a time: it starts when a
family shows in a change that was [built again](#build-ask-build-again), or when its invariant gains a clause each
round. The coordinator starts it; postponing it is the owner's decision (owner, 2026-11-23). The round reviewer designs
a construction with the whole family as the bar, weighs its performance with a profile, and writes a design report as
its comment on the pull request. The report first answers whether the accepted text decides the question at all, quoting
the deciding sentence or naming the gap where there is none; then whether one structure in the mechanism can close the
class, or whether the mechanism is blind to it, as a static check is to runtime provenance. A structure the builder
already has is a candidate the round tests, never a reason to skip it. The report also says whether the change is built
again from nothing or its code goes on. The builder builds from the report, with no addendum, and the next code round
reads the whole change, whatever the report keeps (owner, 2026-11-28); it asks [the question](#build-ask-build-again)
again. READY says where the build departed from the report and why (owner, 2026-12-15). The pull request's earlier
rounds stay visible.

A member that the report's construction does not cover, found after a design round, or a first report that finds the
mechanism blind and names no guard that proves the rest, starts the second design round, with no ruling in between; it
is the last. The build departs from the report only where a reviewer, before the repair, names the report's step that
was left out and shows that putting it back covers the family without another condition; anything else the report did
not cover. A departure is judged by [Realism and
outcome](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#realism-and-outcome), the report's clauses read as covering what
ordinary use reaches; one it makes a blocker or repairs alongside is repaired to the report, and a scoped round reads
it; a clause left unbuilt so is named in the pull request's Scope (owner, 2026-12-09). Where the second round also finds
the mechanism blind, or the first report already names that guard, shows it catching each member it found and does not
itself ask for a second round, the claim narrows to what the mechanism proves, and the issue and the pull request's
Scope name the residual class and the guard that does prove the invariant; a report that asks for one is not overruled
on its own guard, because a guard shown on the members found is not a closed list. A family that shows after the second
round is not repaired: the change promises less, and [what the owner agreed to](#what-the-owner-agreed-to) goes back to
them first.

When two attempts to build or design stall on the same unresolved question (in one change or in several; a family's
second member, which has its own route, is not this), first ask whether a rule is the cause, before either design round
starts: V30, an ADR, an owner decision or a design he approved that leaves the question open, or that a build, a brief
or a ruling reads more strictly than it says. A builder who meets a rule with more than one reading asks its coordinator
instead of choosing one, and a coordinator that rules on the second failure quotes the sentence that decides it, or
names the gap where none does. Where none does and the choice is the owner's to make beforehand (the language's
behaviour always; what a player sees unless it is a small touch that is easy to undo on a screen he has not approved,
which [Normal flow](#normal-flow) lets land and shows him afterwards), the coordinator stops spending rounds on it and
puts it to him at once as a decision that work waits on, never inside an update. The issue that asks for the decision
gets `owner: blocking`, a task that only waits on it says "Depends on #N", and the note to his assistant holds that one
question alone: the sentence or the gap, the readings, and what a creator or player meets under each in one small case.
Until he answers, the forms in question keep the base's behaviour and only work that does not depend on the choice goes
on. Any other choice is made as [Normal flow](#normal-flow) says. Where the rule is clear and a fact the mechanism lacks
is the cause, the steps above go on unchanged (owner, 2026-12-20,
[#7542](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/7542)). When something becomes
too complex to build, also under a clear rule, agents tell the owner so as soon as it shows (owner, 2026-12-25). A simpler
alternative beside it, with what a creator gains and loses, helps that choice.

A scope cut splits its residual:

- a part that another mechanism can guard is filed as that mechanism's item, and it is not `spare capacity`, because
  supported behavior stays unguarded until that guard exists;
- a part that no supported path reaches is closed with its reason and evidence, to the bar of a proven limit in
  [ADR 0019](decisions/0019-resource-limit-governance.md) when it concerns production behavior.

Only a residual that cannot bite stays in the backlog.

### Evidence

The evidence level is by default level 1 on the light route and level 2 on the full route. Level 3 applies
when the change alters a rule that produces many outputs, a stored or exchanged format, or limit behavior; in other
cases the coordinator judges whether it applies.

1. Focused tests and the component's checks.
2. Level 1, plus a before/after comparison over the component's corpus.
3. Level 2, plus the component's extended set.

Each component's row in [Checks and corpora by component](testing/RUN-CHECKS-AND-RECORD-EVIDENCE.md#checks-and-corpora-by-component)
defines its levels. Where a level has no corpus yet, READY states what it uses instead.

On the light route, the evidence is the landing's CI run plus, for a confirmed defect fix on a supported product path or real boundary,
the regression test that the [regression-test rule](testing/PROVE-REGRESSIONS-AND-COVERAGE.md#regression-test-rule) requires,
including its
exception: "When failing-before evidence cannot reasonably be supplied, document why and provide the strongest focused
reproduction available." A refactor, tooling, or generator change uses an identical before/after comparison instead. On
the minimal route, the evidence is the landing's CI run plus `git diff --check`.

When a pull request knowingly leaves at least one difference, on any route, each one is an issue with its witness,
linked from the issue the pull request closes, or named in its Scope where it closes none.

On the full route, the before/after comparison is classified. Each difference is in one class: identical; cost only
(work, time, memory, or size); limit behavior moved (what completes, stops, or fails under a limit); output added or
lost (a diagnostic, check, message, or field); or result changed. Each difference is also judged: an improvement,
neutral, or a regression. The comparison ledger proposes the judgement and a reviewer contests it with a case. A
difference that departs from accepted syntax, semantics or a recorded decision is a regression whatever its merit; when
the merit is worth changing the decision (not for a nitpick), the coordinator proposes that change to the owner, with
the case and what it improves, and work the answer does not block continues meanwhile (owner, 2026-11-10). A difference
that restores them is an improvement. A lost check is a regression and a blocker unless the change shows, from the
runtime's own code and by played cases, that every value reaching the checked place, also from a save the runtime wrote,
a host or stored data, is of a type the place takes; it is then a named difference recorded with that proof (owner,
2026-11-23). Any other difference is a finding for [Realism and outcome](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#realism-and-outcome) only when it is a regression, or when the change was meant to change nothing and the difference is in a normal compile or run: one that reaches no limit of the [resource-limit registry](RESOURCE-LIMITS.md), failing ones included (owner, 2026-12-09). "Identical to the base" is the bar only for a change meant to
change nothing (a speed-up, a clean-up, a move). A review asks for no improvement to be undone, and no round is spent on
a difference judged neutral. A cost-only difference is a regression only when the growth bar applies and is exceeded.
For the type checker a row over its growth gate is recorded with its figures; it does not hold back a change that
builds a rule, adds a check or repairs a defect, and in a change meant to change nothing it is judged as the sentence
before says (owner, 2026-11-16 and 2026-12-21; [Scaling
diagnostics](testing/BENCHMARK-AND-CHECK-SCALING.md#scaling-diagnostics)). The comparison ledger, an evidence file the issue links,
records every difference, one a review found included, with its class, its judgement, its extent and the case that shows
it, and includes the known differences.

The **growth bar** applies when the change alters a path whose work grows with input and an amplification risk is
credible; its method is in [Scaling diagnostics](testing/BENCHMARK-AND-CHECK-SCALING.md#scaling-diagnostics).

**Mutants** apply to each clause of a full-route construction:

- each mutant is a temporary patch, identified by the SHA-256 of the patch;
- it dies on a test for its own clause, not only on a shared assertion;
- a survivor needs a killing witness, or an equivalence argument in the evidence directory's mutant report;
- survivors are never reported as a bare count.

Evidence goes in a directory that READY names, where the coordinators' repository's README says, kept at least until
merge, with a `SHA256SUMS` manifest that `sha256sum -c SHA256SUMS` verifies from that directory; it leaves out
`commands.md`, a log that grows until the landing. The pull request summarises what a later reader needs from it.

### Builder messages and READY

The builder reports each event once, in its final message alone, or as the `t3-agent-messaging` skill says where its own
running work would hold that message: READY; a question, with the options and a
recommendation, continuing meanwhile on whatever the answer does not block; a finding or a ruling the builder contests,
with the reason, before it is repaired or built; a blocker; or a sign that
asks to [build again](#build-ask-build-again). It sends no status line and no one-line
notice (owner, 2026-11-28). The prototype maker reports its answer the same way.

A critical question is asked when something deserves asking, by a builder, a reviewer or a coordinator alike, of a plan,
a brief, a ruling or a finding, in the message its author already sends; the number is whatever is worth asking, and
none is invented to fill a place. A prototype's answer, a READY and a review comment each carry one line, `Critical
questions:`, with those questions or `none`: the line records that its author considered it, and is no duty to find one.

READY contains:

- the head SHA, the base branch and its SHA, and that it merges cleanly;
- what ran on the queue at that head and passed: `check-changed --quick` and the tests of what the change touches (its
  own CI run is not needed: [Merge](#merge), point 3);
- the evidence directory, and that its manifest verifies, where the route has evidence beyond CI and the pull
  request's own tests;
- for every comparison run, how many runs completed of how many were expected; a run that failed to complete is not
  complete; a count over the converted Teases names its set as `sx-ask --teases` prints it, and each later count of the
  same READY asks for that set (`--teases SET:all`), since the current set changes;
- every review round so far, as a link to its comment, with its verdict and the production and test lines its repairs added, and the change's production and test lines in all beside what its count credits (owner, 2026-12-09);
- departures from the accepted plan and, after a design round, each place where the build departed from the design
  report, with why (owner, 2026-12-15);
- for a second build, each [kept point](#build-ask-build-again) and whether it still stands (owner, 2026-12-30), with
  what shows it or, where it is gone, why (the compiler coordinator, 2026-12-30);
- each place where the change works out a fact that another part already answers, with the reason that part's answer
  could not be used, two cases that force the distinction, and what the change retires, so that what a change costs the next one is weighed at the approval
  and not found in a later study;
- friction met, as in
  [Report what cost a wrong turn](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#report-what-cost-a-wrong-turn);
- each lint disable, `@ts-expect-error` or `@ts-ignore`, skipped test and allowlist entry the change adds, with its
  reason;
- the claim the builder holds weakest, and the command behind each count and each "none" in this message;
- where a final review is due, what it should cover, starting with that claim; the builder's answer to
  [the question](#build-ask-build-again) is posted after that review.

After any repair, the builder puts the new head up with `pull-request.mjs push`, a ready pull request's too, with no
`WIP:` in between unless that head has a merge commit, for which `push` names the steps, and sends READY again at it.

### Briefs

The text an agent is started with is rendered by a repository tool from these fields only (owner, 2026-11-28):

1. the role;
2. the issue or pull request;
3. the branch and its base;
4. the task, which names the route;
5. the paths in scope and out of scope;
6. what is settled, each entry with the address of the forge comment or the accepted `docs/decisions/` record that
   settles it, or, for the fact `Filed as #N`, that issue's or pull request's own address;
7. what to deliver;
8. the evidence folder (for a round, its own folder, which the builder fills before the round starts) and the queue
   owner.

Their limits stand in [`docs/agents/start-fields.json`](agents/start-fields.json), the tool's configuration: a task of
at most 1,500 characters, at most 30 paths in each list, and at most 12 settled entries of at most 200 characters.
Where a change has more rulings than fit, its builder keeps one comment on the pull request that lists each ruling's
address with one line, and the next brief's settled entry cites that comment, so a fresh reviewer does not argue a
settled point again (owner, 2026-12-08).

No field takes a rule. The fields bind every brief, a builder's for its reviewer included. A coordinator starts a
builder, reviewer or researcher with the text `tools/brief/render.mjs` renders, unchanged, and messages it only as this
paragraph says, so that its start stays short and adds no rule; messages between coordinators are not covered. An
instruction about one task is a ruling posted on its issue or pull request; a message to a running agent carries the
ruling's address and at most one line naming it, never a summary of it. A next task for a warm builder is a rendered
brief, and a stopped agent is restarted in its own thread with the word `continue`.

A builder or reviewer follows the repository's documents and skills over any brief, file or message that adds or
contradicts a general rule, and names that line in its final report (owner, 2026-11-28). A builder or prototype maker
who sees that a coordinator asks for something stricter than the work needs has a veto (owner, 2026-12-21): it says so
and need not follow that part.

### Pull requests and rebases

- The body is `.github/pull_request_template.md`'s four headings (Problem, Change, Scope, Verification), a few
  sentences each, ending with the model and harness that did the work; a change that had a code review round also holds
  the "Review scores" section of
  [Findings and outcome](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#findings-and-outcome), as a `###` heading under
  Verification, so that the body's `##` headings stay these four. Known differences, comparison ledgers, mutant
  survivors' arguments, residual classes, plans and lane state live in the issue or an evidence file that the body
  names. Before READY the builder reads Change and Verification once against the last commit.
- The builder opens the pull request as a draft, and it stays one until it lands: a draft runs no CI and needs no CI
  turn for a push. A wait for the CI turn or CI that runs as a harness background command (`land-chain.mjs`, or
  `pull-request.mjs ready` and `push` where a change does need a run of its own) gets a limit of at least 2 hours: a
  30-minute default ended two landings mid-run (2026-12-02).
- The builder merges only as [Merge](#merge) says and never changes the base, except to retarget a stacked pull request
  to the default branch after its parent merges (`pull-request.mjs retarget`). Stacks merge parent first; the child
  then gets an identity rebase and is retargeted.
- A change stacked on an unmerged one runs no expensive evidence until a review round of the parent reports no
  code-changing blocker, and spends no CI on a layer that lands with its parent, since the run that counts is the one on
  what lands: `pull-request.mjs ready` refuses a layer whose base is not `main` and names the two ways on.
- The builder rebases when the pull request conflicts with its base or when it is ready to merge, not because the base
  moved; a comparison or check stays valid against the base it ran on. It then either proves identity (the diff against
  the new base equals the old diff, with line counts on both sides; `node tools/issues/reviewed-change.mjs '#N'` says it
  for the head last reviewed and finds both bases, `same-code.mjs --pair` for any two) or reruns the affected
  evidence. A rebase that changes the delta restarts the review rounds on the changed part, except a conflict resolved
  in a few lines that changes no behaviour, which the coordinator who approved reads as a scope check (owner,
  2026-11-22); on the full route, a further final review happens only when that change alters the construction.
- After a review, a wrong pushed head is repaired with a follow-up commit, not replaced: reviews and CI name heads by
  SHA, and the squash merge makes the commit count irrelevant. A force-push with a lease is right only for a rebase
  onto a moved base, which READY names with its `git range-diff`.

### Merge

The landing builder merges under the owner's standing authorization, after the approval and the coordinator's landing
order: a comment on the pull request, given with the approval unless something holds it, that names the list, each
change's approved head and, where the baseline key moves, the replay that stands. The builder does the mechanical work:
it assembles, runs and reads out the landing replay, lands, updates the records, cleans up, and reports the landed
commit and key; the coordinator judges and orders, and agrees landings with the other coordinators (owner,
2026-12-02). The report also carries the counters of the landed `main` (`tools/counters.mjs`). The landing's cleanup
queues their job, since compute goes through the queue (owner, 2026-12-01), so the builder submits none. The last line
of `land-chain.mjs`, or a line of `integration.mjs land`, says `the landing's counters are queue job …`, with the
command that waits for the job and reads it. The builder keeps the job's output with the landing's evidence
([Structure and friction](ORCHESTRATION.md#structure-and-friction)). Only where the queue did not take the job does the
landing print the command that submits it instead, for the builder to run.
A repair after the approval that changes the approved head returns to the coordinator before it lands, as
[Pull requests and rebases](#pull-requests-and-rebases) says. An owner hold always wins; item 7 of the merge
checklist below defines it. Approval is a review comment that names the head SHA and states that the change can land.
The author never approves its own change. On the minimal route, a reviewer agent's review of the diff is the approval
(owner, 2026-11-22); for a wish in `WISHES.xml`, the owner's own approval is (owner, 2026-12-04). Under the
role-to-model table's fallback, the fallback reviewer's approval is the approval, and the landed change is reviewed
afterwards as [Review rounds](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#review-rounds) says (owner, 2026-12-15).

The complete-diff review before merge is, where a final review ran, its delta item together with the coordinator's scope check: the file list against the plan, collateral or generated files,
debug code, secrets, unrelated changes, and stale documentation; the coordinator reads the hunks this check or the
pattern scan flags. Without a final review, the last round's reviewer confirms that the rounds together read the complete
diff, and reads any part none of them read; on the minimal route,
the approver does.

The landing replay (`tools/compiler-replay`) of a batch of one change is its builder's, on its head merged with `main`,
and the landing builder runs it again at landing unless the landed tree and the replayed head have the same baseline key or
`tools/same-code.mjs` shows that the keys differ only because of spacing and plain comments in the code that contributes
to the baseline key (owner, 2026-11-20, 2026-11-29). The builder reads the replay out against the changes' comparison
ledgers and reports what no ledger holds; the coordinator judges that remainder before the landing order.
Its packages part compiles the converted packages as a creator's compile does, so a change to the syntax screen, a gate
of the route or the store checks of single calls shows there, by outcome, code and hash. `tools/refusal-count.mjs` gives
the sentences that moved (#7905, #7360).
`tools/compiler-replay.mjs`'s `landing-submit`, `landing-read` and `landing-cleanup` queue the replay, read it against
each change's own replay, and after the landing delete its branches and the clone's branches `cleanup` leaves.
A builder runs `landing-submit` too, before the approval, on a LIST whose change has no "approval" yet: only its batch
gets GitHub's runners for the areas, which a `submit` by hand does not, and it leaves the queue's level `landing` free
(Q-790). `landing-cleanup --voided` cancels a replay that is not needed any more.
`landing-submit` needs `main`'s stored baseline: `sx-fill wait <main commit> --capped`, as a background command, returns
when it is complete (exit 0) or says on its last line what to run next (exit 3), so that nobody loops over a status text
(#7623).

Before the merge command, a mechanical pattern scan looks for generated files, debug code, and secrets;
`integration.mjs check` (below) runs it.

The merge checklist:

1. The head is unchanged since the last review that approved it, or differs from it only by a repair of comments
   or of a document's wording ([The final review](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#the-final-review)).
2. The base is the intended branch.
3. The pull request is mergeable and clean, `git diff --check` against the base passes, and CI is green on what lands:
   the integration pull request's run counts for every change in its list, one change or several. A change starts a CI
   run of its own (`pull-request.mjs ready`) only where its result is needed before that: a change to CI or to the
   dependencies, or one the queue's checks cannot judge (#7784). In a stack, a lower pull request's approval names every
   test that fails on its own head and why the pull request above it repairs it (owner, 2026-11-25).
4. Every review round on the pull request, including the final review, is a comment on it that names its head SHA;
   so is each design round's report.
5. The evidence manifest verifies, where the route has evidence beyond CI, and READY of a change to
   `src/type-inference/core/**` carries the whole frozen survey, unless `tools/same-code.mjs` shows each of its files
   there changed in spacing and plain comments only, or it touches only `core/messages/` and its list's top carries the
   survey ([`TESTING.md`](TESTING.md#frozen-retained-state)).
6. The complete-diff review and the pattern scan pass.
7. No owner hold is open: no `owner: blocking` label on the issue or the pull request, and no owner comment on the
   pull request asking to hold.
8. The project's records are updated with the merge: the issue, its labels, the tracker issues that list it, and any
   status document the change makes stale; for a change to what compiles or how scripts behave on the default route
   (not a tool, test, document or pure-move change), the landing
   builder adds one line to the Log of `~/notes/teasescript/importer-512-open-items.md`.
9. Merge by squash, as `AGENTS.md` prefers, delete the branch, and, when the pull request closes an issue, confirm it
   closed through `Closes #N`.

Approved changes may land together through one integration pull request, so that CI runs once and `main` moves once:
`node tools/issues/integration.mjs` (`--help` gives the list file's form, each change by its pull request). The list's
branch is `integration/<owner>-<N>`: `<owner>` the lane's coordinator (`o2`, `o4` or `tooling`), `<N>` the pull
request number of the list's top change. Before the approval, `check` on a list whose changes name no approval yet
prints the checklist's mechanical items and names what it leaves to whoever lands.
`assemble` builds the integration pull request from the approved heads, refusing a head no approval names and two
changes that touch one path unless the later one's head descends from the earlier one's (a stack) or Git joins them in
a list that `check` judges as joined (`LINE_LISTS` in `tools/issues/stacks.mjs`); `drop` removes a
change whose commit fails; `land` merges it with a merge commit, closes each included pull request with "Landed in #M as
<commit>", and cleans up what it can prove landed: the landed branches deleted on the forge (each deletion logged),
`in progress` off the closed issues, and the landed `main`'s baseline adopted when the landing moves its baseline key;
or carried over from the old key, or from the replayed head's, where only spacing and plain comments part them;
it names what it leaves, always the worktrees on a landed branch, which are their owners', and the shared clone's
branches, for the landing builder to remove when no other builder works there, each branch with the open pull requests
that have it as base or head. `cleanup` runs that part again;
`tools/issues/land-chain.mjs` runs assemble to land as one background command, limited as
[Pull requests and rebases](#pull-requests-and-rebases) says.
Changes that share another path are built and replayed as a stack; `assemble --dry-run` before a batch's replay shows a
refusal while it is cheap, which of those changes conflict, and an order to stack them in with the fewest conflicts.
After a red CI run, the builder reports it and its repair to the coordinator, whose approval must name the repaired
head, and then runs `land-chain` again with the same list: `assemble` rebuilds the branch under the same pull request,
so nothing is closed or deleted by hand. In a list of several, `drop` takes the red change out, so that the others need
not wait for its repair. Run `land-chain` again too when `land` refuses a head that `main` has moved past.

## Documentation ownership

Record material ownership or consolidation decisions in the
active issue, pull request, or review discussion; do not create a separate report unless the task requires one.

The agent implementing a change updates documentation affected by the implemented behavior in the same pull request
unless the task explicitly assigns that update elsewhere. Every pull request states its documentation impact, including
when no edit is needed.

Canonical documentation records actual implemented behavior and explicit deferred work, not an obsolete plan.

## Test expectations by change type

[`TESTING.md`](TESTING.md) defines the detailed repository testing strategy. The minimum verification for a
pull request depends on the behavior it changes:

| Change type | Minimum expected verification |
| --- | --- |
| Confirmed defect on a supported path or real boundary | Focused regression test and failing-before evidence for the reported root cause, or a documented reason it cannot reasonably be supplied |
| Stateful runtime change | Functional tests plus runtime resume-equivalence |
| External plan, snapshot, or checkpoint boundary | Valid cases and invalid-data rejection tests through the documented public boundary |
| RNG-dependent behavior | Fixed-seed deterministic comparison |
| Time-dependent behavior | Fake clock or equivalent deterministic source; no real waiting |
| Security boundary | Structured rejection, bounded work, and no uncontrolled host exception at the real documented boundary |
| Browser host/Playroom behavior | Real browser E2E after the concrete cross-origin boundary exists |

These requirements apply by relevance: a pull request need not run or add a test category whose layer the changed
behavior does not reach.

## Verification

Every pull request runs its relevant configured checks and reports exact commands and results. Use the exact
Node.js version declared in `.nvmrc` and confirm the effective environment before installing dependencies.
The code targets ES2025 (`tsconfig.json`'s `target`, the Playroom's `lib` in `player/vue/tsconfig.json` and its Vite
`build.target`), which Node 26 and current browsers implement; older browsers are not supported (owner, 2026-11-07).
Missing NVM is not itself a verification failure when another supported mechanism activated the required
version. Reuse earlier verification while the tested source/content and every relevant input, toolchain,
transformation or transport boundary, and mutable state the evidence depends on are proven equivalent. Revalidate only
when one of those can invalidate the earlier evidence; a different commit or head alone is not enough when exact
relevant tree/content equivalence is established. Do not repeat equivalent nested suites, unchanged digest checks, or
oversized routine fixtures unless they add distinct evidence.

```shell
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm run check
git diff --check
```

`pnpm run check` is the whole suite. It runs once for a change, in the CI run of the landing the change is part of
([Merge](#merge), point 3). Before READY a builder runs `check-changed --quick` and the tests it names for what the
change touches. A whole suite before the landing is for a change whose risk those tests cannot show; it then runs once,
at the head READY names, and READY says why. The reason is the owner's: computing is not spent on a run that tells
nothing new (2026-12-24).

The repository installs with pnpm, at the version `package.json`'s `packageManager` names, from `pnpm-lock.yaml`
(#2638): one store holds each package once for every worktree (`pnpm-workspace.yaml` turns on its global virtual store),
where npm installed a copy into each. `pnpm-workspace.yaml` also keeps the isolated layout without public hoisting and
approves only `vue-demi`'s build script: no other dependency's install script runs. Its `packageExtensions` give
dependency-cruiser the TypeScript and Vue compilers it loads without declaring them; without them `check:imports`
cannot see which imports the compiler erases. pnpm hardlinks package files from that store, so a dependency is changed with
`pnpm patch` and `pnpm patch-commit`, never by editing `node_modules`. `package.json` declares TypeScript 6.0.3, the
ESLint parser's and `vue-tsc`'s peer, which pnpm would otherwise resolve to the native compiler's TypeScript 7.

The canonical compiler is the `@typescript/native` npm alias pinned in `package.json`; build and typecheck use
its public `tsc` command. The separately pinned `ts-morph` package supports development-only codemods and
[lint exception parsing](LINTING.md). Do
not replace either dependency without an explicit dependency migration.

Run any change-specific playground, browser, security, migration, or integration checks. Report failures, warnings,
skipped checks, stale or contradictory documentation, and remaining risks.
Reconfirm the remote pull-request head before any head-sensitive action or handoff.
