# Reading before starting

The repository holds more documentation than any agent can read up front. This page tells agents working on any part of
the TeaseScript platform what to read before they start.

Before starting, after the start route in [AGENTS.md](../../AGENTS.md) and [README-FIRST.md](../../README-FIRST.md),
read the sections of this document, [Builder rules](BUILDER.md),
[Implementation and review guidance](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md) and
[Development workflow](../DEVELOPMENT-WORKFLOW.md) that the table marks for your role: **B** a builder or a prototype
maker, on any review route, **R** a round reviewer, **F** an independent final reviewer, **C** a coordinator. In two
roles, read both roles' sections. A section is its heading and its text up to the next heading, so a child section has
its own row. A document with no rows here is read whole, and the reading instructions of `AGENTS.md` apply as
written. Builders and reviewers read Implementation and review guidance whole, without exception (owner, 2026-11-23).

Read these rules from the forge's `main`, fetched as the environment's page says, never from your checkout: a branch
carries its merge base's rules.

A worktree you start in without its own `node_modules`, as a reviewer's detached head, gets `install-worktree DIR`
first (a link to another checkout's: remove the link, not its target); pnpm refuses a layout shared with another
checkout, so run no pinned binary by hand instead. Builds, tests, plays and benchmarks, a reviewer's own cases
included, are queue jobs (`sx-job`, a reviewer's with `--for review`), not runs on the agents' host, through
`agent-heavy` either: a heavy run there slows every agent (owner, 2026-12-21). Light work stays there, such as a type
check alone through `focused-run` and the checks `check-changed` runs there itself; a measurement on the test phone
follows [its own instructions](../testing/VERIFY-PLAYROOM-AND-BRIDGE.md).

Every section binds whether or not you read it at the start. Read a section when its case in the last column arises,
and read any section you are unsure applies.

| Section | Startup roles | Otherwise read when |
| --- | --- | --- |
| [Reading before starting](#reading-before-starting) | B R F C |  |
| [Builder rules](BUILDER.md#builder-rules) | B C | Reviewing a builder's work, verification, brief, READY or report. |
| [Commits and pushes](BUILDER.md#commits-and-pushes) | B C | Reviewing a builder's work, verification, brief, READY or report. |
| [Turns cost the whole context](BUILDER.md#turns-cost-the-whole-context) | B C | Reviewing a builder's work, verification, brief, READY or report. |
| [What reads the source](BUILDER.md#what-reads-the-source) | B C | Reviewing a builder's work, verification, brief, READY or report. |
| [Review rounds you start](BUILDER.md#review-rounds-you-start) | B C | Reviewing a builder's work, verification, brief, READY or report. |
| [Stored baselines](BUILDER.md#stored-baselines) | B C | Reviewing a builder's work, verification, brief, READY or report. |
| [Fixes and families](BUILDER.md#fixes-and-families) | B C | Reviewing a builder's work, verification, brief, READY or report. |
| [The generator and runtime seam](BUILDER.md#the-generator-and-runtime-seam) | B C | Reviewing a builder's work, verification, brief, READY or report. |
| [Implementation and review guidance](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#implementation-and-review-guidance) | B R F C |  |
| [Prepare and implement](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#prepare-and-implement) | B R F C |  |
| [Input-driven scaling and native JavaScript resilience](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#input-driven-scaling-and-native-javascript-resilience) | B R F C | The change adds, changes or removes code, data or a format whose work, memory, serialized size or native stack or API use can grow with valid TeaseScript input or derived data, code in a type-core narrowing module, or the charging lint, or anything that verifies or documents one of these; or a scaling limitation is found. |
| [One home for each language rule](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#one-home-for-each-language-rule) | B R F C | The change adds, changes or removes a TeaseScript language rule (diagnostic texts and codes, the editor's syntax facts, completions and syntax help count) or an analysis that predicts runtime behavior, or anything that implements, verifies or documents one; or a second fix of one kind is made in one area. |
| [Rules over an open set](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#rules-over-an-open-set) | B R F C | The change adds, changes or removes a rule, check or tool that ranges over an open set (every option, caller, code form or value that reaches a boundary), which forms a rule supports, a charging-lint claim, or code in the objects-query module, or anything that verifies or documents one of these; or a review round is briefed after earlier rounds. |
| [Code that does not mislead](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#code-that-does-not-mislead) | B R F C |  |
| [Code structure](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#code-structure) | B R F C |  |
| [Report what cost a wrong turn](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#report-what-cost-a-wrong-turn) | B R F C |  |
| [Self-review and assigned review](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#self-review-and-assigned-review) | B R F C |  |
| [Review rounds](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#review-rounds) | B R F C |  |
| [The final review](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#the-final-review) | B R F C | A final review or a second whole reading is due, or its findings are repaired or re-checked. |
| [Findings and outcome](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#findings-and-outcome) | B R F C |  |
| [Review finding classes](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#review-finding-classes) | B R F C |  |
| [Blocking evidence](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#blocking-evidence) | B R F C |  |
| [Realism and outcome](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#realism-and-outcome) | B R F C |  |
| [Review convergence](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#review-convergence) | B R F C | A finding or fix has a sibling of its kind or problem family, in this round or an earlier one; a review or repair report from the second review round on is written or answered; or a repair, its scope, its evidence method or its escalation is chosen, narrowed or dropped for such a family. |
| [Proportional repair and owner escalation](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#proportional-repair-and-owner-escalation) | B R F C | A defect found outside the planned change, a technical limit to record, a type-core difference, a change to only a warning or a message's wording, a repair broader than its defect, or a decision for the owner. |
| [The type checker](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#the-type-checker) | B R F C | The change is to the type checker, or its brief names a phase. |
| [Development workflow](../DEVELOPMENT-WORKFLOW.md#development-workflow) | B R F C |  |
| [Guiding principle](../DEVELOPMENT-WORKFLOW.md#guiding-principle) | B R F C |  |
| [Issue sizing](../DEVELOPMENT-WORKFLOW.md#issue-sizing) |  | Filing, updating, labelling or splitting an issue. |
| [Requirement authority and review proportionality](../DEVELOPMENT-WORKFLOW.md#requirement-authority-and-review-proportionality) | B R F C |  |
| [KISS, pragmatic YAGNI, and DRY](../DEVELOPMENT-WORKFLOW.md#kiss-pragmatic-yagni-and-dry) | B R F C |  |
| [Execution discipline](../DEVELOPMENT-WORKFLOW.md#execution-discipline) | B C | Executing or integrating assigned work. |
| [Normal flow](../DEVELOPMENT-WORKFLOW.md#normal-flow) | B C | Taking a task through issue, branch, pull request, or handoff. |
| [What the owner agreed to](../DEVELOPMENT-WORKFLOW.md#what-the-owner-agreed-to) | B R F C |  |
| [Review routes](../DEVELOPMENT-WORKFLOW.md#review-routes) | B R F C |  |
| [Roles](../DEVELOPMENT-WORKFLOW.md#roles) | B R F C |  |
| [Choosing the route](../DEVELOPMENT-WORKFLOW.md#choosing-the-route) | B R F C |  |
| [The plan](../DEVELOPMENT-WORKFLOW.md#the-plan) | B R F C |  |
| [Build, ask, build again](../DEVELOPMENT-WORKFLOW.md#build-ask-build-again) | B R F C |  |
| [Design rounds](../DEVELOPMENT-WORKFLOW.md#design-rounds) |  | A family shows, or an invariant gains a clause in each round, in a change that was already built again, or a design round or a scope cut is proposed or assigned. |
| [Evidence](../DEVELOPMENT-WORKFLOW.md#evidence) | B R F C |  |
| [Builder messages and READY](../DEVELOPMENT-WORKFLOW.md#builder-messages-and-ready) | B C | Writing a prototype's answer, READY, a question or a review comment; all but the question carry a `Critical questions:` line. |
| [Briefs](../DEVELOPMENT-WORKFLOW.md#briefs) | B R F C |  |
| [Pull requests and rebases](../DEVELOPMENT-WORKFLOW.md#pull-requests-and-rebases) |  | Opening, marking ready, rebasing or retargeting a pull request, or correcting a pushed head after a review. |
| [Merge](../DEVELOPMENT-WORKFLOW.md#merge) | C | Approving a change or merging it. |
| [Documentation ownership](../DEVELOPMENT-WORKFLOW.md#documentation-ownership) |  | Opening a pull request, which states its documentation impact, or changing or reviewing documentation. |
| [Test expectations by change type](../DEVELOPMENT-WORKFLOW.md#test-expectations-by-change-type) |  | Planning a change's verification, or selecting or assessing its tests. |
| [Verification](../DEVELOPMENT-WORKFLOW.md#verification) | B R F C |  |
