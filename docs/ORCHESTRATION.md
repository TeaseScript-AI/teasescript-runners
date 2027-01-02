# Orchestration: rules of thumb for coordinators

Practical guidance on the coordinator's role ([Roles](DEVELOPMENT-WORKFLOW.md#roles)) across any part of the TeaseScript
platform, written for a coordinator starting without prior context. These are rules of
thumb, not requirements, except [Repository ownership](#repository-ownership), which records an owner's decision, the
two rules on rulings and figures in [Messages](#messages), [Filling builder places](#filling-builder-places), and the
owner's order in [The owner](#the-owner) that a correction from him is fixed where the wrong idea came from. The
accepted workflow is [`DEVELOPMENT-WORKFLOW.md`](DEVELOPMENT-WORKFLOW.md), which this document does not repeat and which
wins where the two differ. Practice specific to one machine or tool belongs in that environment's documentation, and
live state in the coordinators' repository. Coordinators keep no rule files of their own: their content goes into the
repository's documents or goes (owner, 2026-11-28).

**Work from intent** (owner, 2026-12-19). Everyone here does their best work when they have room for it. So a brief, a
ruling or a document says what the work is for and what the owner wants, and trusts whoever does it to find the way.
Steps, guidelines and ideas help, so nobody has to reinvent the wheel, and anyone may take a better way that serves the
same intent. Sometimes a firm rule is needed; then it says why. When something goes wrong, first ask which intent was
unclear and make that clearer where it lives. A new rule or exception comes last, because rules pile up, their
exceptions grow, and the intent gets lost.

## State

Keep a roster in the coordinators' repository: each lane, its current item, what it waits on and the open
[friction](FRICTION.md#known-friction) issues that touch its files or tools, and one line per open pull request
listing each review round's findings by their nouns. On resume, read the roster and the latest log lines, not the
transcript, then re-establish each lane's state from GitHub before the next write, as `AGENTS.md` requires.
When a child's work is done, clean up after it as the agent environment's `/opt/agent-stack/ORCHESTRATION.md`
"Cleanup after a child" says; that section is the canonical text.

## Messages

Messages follow events, as [Builder messages and READY](DEVELOPMENT-WORKFLOW.md#builder-messages-and-ready) describes
for the builder.

Each incoming message gets the same four questions, in this order, before anything else:

1. What does the lane need from you now, a ruling or a decision, and can you give it in this turn?
2. What will it need next that you can already see, such as a rebase rule once the main branch moved, the bar its
   measurement will be judged by, or the next round's scope? Post that now, with its conditions.
3. Which claim in it gates a write of yours, such as a verdict, "CI green" or "evidence complete"? Read that claim from
   its source.
4. Which fact in it must reach other lanes ([Facts that cross lanes](#facts-that-cross-lanes))?

Answer "nothing to do" only when all four are empty, and update the lane's line in the roster either way. Then check
the shape of the turn end: a turn that ends with open jobs names the wait that wakes it, and a READY names its head and
its evidence. A missing piece is asked for in the same turn.

- A ruling about one task is posted whole on its issue or pull request; the message to the lane carries its address
  ([Briefs](DEVELOPMENT-WORKFLOW.md#briefs)).
- A builder reports each event once, in its final message alone, and sends no status line or one-line notice
  ([Builder messages and READY](DEVELOPMENT-WORKFLOW.md#builder-messages-and-ready)).
- When a builder's turn must end without an event, its final message is one `WAITING: <what>` line, and the
  coordinator takes no action on it. It is the harness's required final output, not a progress note.
- Do not wake an idle builder for something it need not act on now; put it in the next real message.
- A question a lane repeats after you answered means its turns predate the answer: steer the running turn once with
  the same ruling; never re-decide.
- When two of your rulings cross a lane's turns, the later one names what the earlier one said and what to undo.
- Relay a review verdict only after reading the review comment itself: a builder's summary of its own round omits the
  findings it has already repaired.
- Read a report to its end before ruling. A ruling names its evidence (a code line, a job id, a comment) and its
  fallback; a ruling against a recommendation names that recommendation and the reason.
- A line number, count, SHA or time in a note or report comes from a command's output, never from memory.
- A builder that waits on a job ends its turn with the wait that wakes it, never with the job alone. Treat a silent or
  empty completion as a harness event until the thread's own items show otherwise: verify it there, then wake the lane
  again with the job's state.

## Briefs

A brief is filled in from the fields of [Briefs](DEVELOPMENT-WORKFLOW.md#briefs). What it asks for follows the
workflow's requirements for [the plan](DEVELOPMENT-WORKFLOW.md#the-plan),
[READY](DEVELOPMENT-WORKFLOW.md#builder-messages-and-ready), and
[the final review](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#the-final-review).

- Never ask for a fixed number of findings ("the top 10"): the agent stops when it reaches it. Bound the cost by the
  scope and the job limits instead; a fixed number of cases to construct is a different thing and stays allowed.
- Before sending, read the brief as its receiver would. Would it stop early, miss part of the scope (the code, its
  documentation, similar names), or not know what "done" means? Fix the brief rather than following up.
- The paths name the files the package will touch; the open `friction` issues in them and the order against other
  open pull requests in the same files are posted on its issue. The builder judges them at HEAD 0
  ([Code structure](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#code-structure)).
- The final review's items are also bounded: named cases, campaigns of a stated size, and evidence the reviewer samples
  rather than every run. The final reviewer's only write stays one comment on the pull request.
- To complete a deliverable an agent left incomplete, continue that same session: it has read the material and knows
  its unreported candidates. A fresh session is for an independent check.
- A design-round record states every code fact as read, probed or unverified, and a conditional acceptance lists its
  conditions in the record itself.
- Research starts only with an early visible deliverable and a stop criterion.
- The brief of a full-route build names the point at which it goes to review: which cases come out, one run of each
  check, and the profile. Without such a point one first build went on hardening itself for eleven hours. A find that
  arrives while it is being built is kept for its reviewer; only one that changes an expected answer reaches the
  builder, as a ruling (the compiler coordinator, 2026-12-30, comment 196631 on #7927).

## Pacing

- Start work once it is clear ([Normal flow](DEVELOPMENT-WORKFLOW.md#normal-flow)), and let running work finish. This
  is about load and pacing; a repair cycle that does not converge follows
  [Review convergence](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#review-convergence) instead.
- Correct course in small steps, not by abrupt stops or reversals. Stop running work only when continuing does real
  harm.
- An agent idle beyond its prompt-cache lifetime re-reads its whole context at full cost on the next wake, and that
  cost grows with the thread. An agent whose message you just read is warm; otherwise judge warmth by the clock: the
  thread's last activity against the cache lifetime.
- Work that belongs together goes to the same builder while it is warm; when it is cold (idle 55 minutes or more,
  Codex 25; owner, 2026-12-15), it goes to a fresh builder, with a brief that points at the issue (owner, 2026-11-28).
  Never give a cold builder new work; a builder stopped mid-task is restarted in its own thread, as the
  `subagent-delegation` skill says, and a [second build](DEVELOPMENT-WORKFLOW.md#build-ask-build-again) goes to the
  builder of the first, however cold. The lane keeps the issue current as it goes, so a restart needs nothing
  else. A lane that resumes correctly from it keeps its worktree and queue ownership.
- A lane that waits ends its turn with a wait no longer than the cache lifetime, and re-arms it inside the run, so it
  keeps itself warm.
- At each periodic check, read what each lane waits on from the roster ([State](#state)): the thread's last activity
  only tells you whether that line is stale. A lane that would go cold before the next check gets the ruling when it
  waits on you, or bounded preparatory work when it waits on another lane (its next item's first reading, its
  description draft, a probe). A lane whose wait is armed gets no wake to keep it warm, and none gets an empty wake; new work that
  can start still goes to a free place ([Filling builder places](#filling-builder-places)). The work that depends on
  the event, such as another lane's merge, still wakes when that event occurs.
- At each periodic check, read the review round comments posted on your open pull requests since the last check; for
  each, look for a sign, and where it does not approve or close, decide in that turn whether a round is owed
  ([Findings and outcome](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#findings-and-outcome)) and whether the change
  is to be [built again](DEVELOPMENT-WORKFLOW.md#build-ask-build-again) or a design round is due
  ([Design rounds](DEVELOPMENT-WORKFLOW.md#design-rounds)), and post a ruling only where that differs from
  what its builder is doing.
- An observation is not an instruction: weigh it, or ask, before changing work because of it.

## Filling builder places

Each builder place does the most valuable work that can start now (owner, 2026-12-02).

- **Value** follows the owner's goals (the milestones whose goal the owner approved, marked as his), what another
  coordinator waits on, and defects found. A coordinator's own milestone is its to-do list and carries no owner weight.
- **Every owner goal keeps moving:** none stands still while it has work that can start.
- **Work can start unless it needs code that has not landed.** A file it shares with open work is no reason to wait:
  its builder builds and rebases later.
- **Value counts the queue:** work whose evidence must wait behind a full queue brings nothing nearer. A place then
  goes to work that needs little of it (tests, tools, documents), or stays empty (owner, 2026-12-04).
- **Judgement, both ways:** nothing is started just to keep a builder busy, and a place stays empty only when nothing
  worth doing can start; the coordinator then says why.
- **The source is all open work.** A list of the coordinator's own may help it remember; it is never the pool.

**Main things first** (owner, 2026-12-21). "Ik wil dat de hoofdzaken eerst op orde zijn en daarna de subzaken." ("I
want the main things in order first, and the details after.") For the Playroom the main thing is that he can playtest
real Teases in it himself and feel how it works: "simpel beginnen … en dat we dan langzamerhand complexere teases doen"
("start simple … and then gradually do more complex Teases"). He waits for word that it is far enough along for him to
start. Speed work counts, because he needs it to test well. "Er zijn gewoon bugs, die mogen best opgelost worden, maar
nitpicks, er moet wel een mens last van hebben." ("There are simply bugs, and they may well be fixed, but nitpicks: a
person must actually be bothered by them.") A small visual bug, such as digits that touch a ring, may be fixed without
him; the nitpicks he goes through with the coordinator once, later, as one list, when he can feel the Playroom himself.
This is his intent for how work is chosen and judged, not a rule.

A coordinator adds an issue to one of the owner's milestones, or takes one out, as the issue fits that milestone's
goal; the goal itself is the owner's.

## Merge

The landing builder completes the [merge checklist](DEVELOPMENT-WORKFLOW.md#merge), an owner hold (item 7) included.
The tools run its mechanical checks and refuse where one fails: `tools/issues/integration.mjs`, whose list names your
landing-order comment as `"order"` and each change's evidence folder as `"evidence"`, and whose `check` lists each
comment written since the order, to read for a hold; `tools/issues/land-chain.mjs`, assembly to landing as one
background command; and `tools/compiler-replay.mjs landing-submit | landing-read | landing-cleanup` for the landing
replay. Yours is the judgement: the replay's remainder that no ledger holds, before the landing order. Keep your roster
and overview from the builder's report of the landed commit and key; the project's records are the builder's (item 8).

Evidence gathered at an earlier head carries to the final head only by a file-level diff that touches nothing the
result depends on, recorded with the evidence per result; otherwise it reruns.

## Parallel lanes

A lane owns a folder or a set of folders, and every file in them, plus one chain of plans; it is not an agent. One agent works in it at a time;
the agent is kept while the chain is open and released at its end. Lanes run in parallel; items that change the same
function land one after the other: the second plans meanwhile, and builds on or rebases onto the new base once the
first has merged. Because the shared function
changed, that rebase changes the second item's delta, so its affected evidence reruns and its review rounds restart on
the changed part ([Pull requests and rebases](DEVELOPMENT-WORKFLOW.md#pull-requests-and-rebases)). This is not a stack
and not an identity rebase. While a pull request waits on a design round, its lane builds its next item that can start.

## Structure and friction

You own the structure of the whole: each pull request can be reasonable while the whole drifts. After each landing its
cleanup queues `node tools/counters.mjs --json --base <main before the landing>` on the landed `main` and names the
job; the landing's builder keeps the output with the landing's evidence and reports it with the landed commit. Compare
its counters and its list of files with the last output kept, and ask the question
[Code structure](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#code-structure)
asks of each file over 2,000 lines the landing added lines to or brought over, which the report's
`structureQuestionChanges` lists, and of each function in its `grownFunctions`, which grew over 30 days; keep the
answer as one line in your overview. In the new type checker it is asked at every landing, whatever the size
([Simplify first](review-and-audit/TYPE-CHECKER.md#simplify-first)). Where the answer is a split that makes the
architecture easier to follow, plan it as its own pull request, scheduled between packages.
Before a package, the friction issues in the files it will touch are posted on its issue, and HEAD 0 decides each
([Briefs](#briefs)); the check after the merge then finds only what the package added.

Triage each [friction](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#report-what-cost-a-wrong-turn) line the moment it
arrives, since a coordinator whose context is compacted forgets it. A line not worth fixing (the fix adds no value or
costs more than the problem) gets no issue, and its record says why. One worth fixing is fixed now, or filed at once
as [`FRICTION.md`](FRICTION.md) describes, with its `Schedule:` line; a rule proposal is no fix, so it is filed too
while it waits for its decision. Friction may be reported often, and judging a line not worth fixing is normal.

Your own wrong turns are lines too. Keep the triage with your state. At each structure check, add the friction
counts: lines per class since the last check, with their dispositions, and open issues per class with the age of the
oldest, against the last check's counts. No open issue waits to be promoted: [`FRICTION.md`](FRICTION.md#priority) says
when an issue is being built, waiting or free, and that a coordinator starts no other builder while one of its issues is
free.

Count the tax as well as the reports. The same run of `tools/counters.mjs` counts across the repository the lint
disables, `@ts-expect-error` and `@ts-ignore` directives, and skipped tests; compare them with the last check. The number
rises visibly even when nobody reports it. A count that rises two packages running is a `tool contract` item.

## Facts that cross lanes

A measurement one lane makes that changes a rule another lane runs under (a runner's cap, a baseline's limit, a shared
source that stalls on the main branch) reaches every lane in the same turn, and the rule it corrects is corrected in the
repository document that holds it, not only in the lane's thread.

A result that changes a premise of open work (an experiment, a measurement, a handover) goes, with its limit and its
witness, onto the issue that work runs under and into its next brief, in the turn it is read; a note that it was read is
no record of what it said.

A new or changed rule reaches its readers in the turn it exists, and only through the repository's documents and
skills. A new or changed rule, an owner decision included, goes in the turn it arrives as one ruling on each running change
it affects, posted on that
change's issue or pull request; the builder gets the ruling's address in one message (owner, 2026-11-28;
[Briefs](DEVELOPMENT-WORKFLOW.md#briefs)).

## Measurement

A conditional ruling names the measurement that must confirm it, and the builder runs that
measurement before spending the full series. Measure instead of asserting, and when a measurement refutes your own
premise, correct it in the open.

## The owner

- Keep messages short, with the owner's action first.
- Never present your own conclusion as the owner's.
- Appearance and other product choices, and policy, are the owner's ([Roles](DEVELOPMENT-WORKFLOW.md#roles)): he wants
  close control of what creators and players experience, the language and the Playroom. How it works under the hood is
  the coordinator's, also where a change makes the compiler or the runtime do what the accepted language rules already
  say (owner, 2026-11-17, 2026-12-22, #7611), and also where an accepted ADR has a sentence on it: one that says how
  something is built, and not what a creator or player meets, does not become his decision by standing in a text he
  agreed to (owner, 2026-12-29, in the words of his assistant, comment 196391 on #7927). So is a choice that keeps
  today's behavior; a builder labelling either an owner decision is corrected, not forwarded. What he asked of the
  construction, such as fast by design and simple enough to keep changing, stays his, and so do architecture, security
  and compatibility decisions (`AGENTS.md`).
- Development tooling and mechanical checks, and the procedures coordinators run with them (checklists, triage), are
  the coordinators' to decide (owner, 2026-11-07; `AGENTS.md`). Before one lands, get feedback from the
  other coordinator, if there is one, and from the builders who will use it, and weigh it critically. The owner wants
  them well built, worded so they are not misread, and neither too strict nor too loose, and to be told in plain
  words what each one changes. A disagreement between coordinators goes to the owner.
- Show the exact wording of any persistent change.
- A report or comment outside our own project, such as at T3 Code, a browser or a library, needs the owner's yes, never
  an agent's own initiative (owner, 2026-09-29). His order to report it is that yes: do not ask again (owner,
  2026-12-21). For T3 Code's own feedback tool (`t3_feedback`) he gave a standing yes: a coordinator may report friction
  in T3 Code there without asking, since that is what the tool is switched on for (owner, 2026-12-30). The compiler
  coordinator reads this as holding for every agent, and for that tool only: an issue or a comment at T3 Code's tracker
  still needs his yes.
- Questions for the owner go to the owner's assistant (owner, 2026-11-15).
- **The owner's rules are carried out as they stand.** A clear rule is never built otherwise, also not for the time
  being. Is it hard to build, or does it turn out badly in a case, then come to the owner with that case and ask whether
  the rule may be changed; until they answer, the rule stands (owner, 2027-01-02, after a warning was built where their
  rule says an error: "je kunt niet een regel invullen met het […] tegenovergestelde van mijn regel. Dan kom jij bij mij
  en vraagt je of de regel aangepast mag worden."). Where two of them clash, or one can be read in two ways, ask the
  owner: the script, the rules that meet, and what each gives. Nobody puts one rule before another by themselves. Where
  the work cannot wait on that answer, fill it in for the time being with what follows from the owner's own rules, and
  send the question at once all the same. Such an answer is marked as not decided wherever it stands, and is never
  recorded or passed on as the owner's, by a coordinator or by their assistant (owner, 2027-01-02, after a ruling in the
  night had turned around a rule they had settled the evening before: "dan ga je mij […] vragen"; "hij mag dan […] zelf
  kiezen zodat het project door kan gaan. Maar de […] vraag komt op mij hier te staan").
- A correction from the owner is fixed where the wrong idea came from. In the turn it arrives, find what led you to
  it, such as a document, a plan, your notes or a brief, and change that to his whole meaning, not its narrowest
  reading, so the correction survives a compaction. A note that he corrected you is no fix (owner, 2026-12-21: on
  20 December he said a V30 rule is worth building whether or not a Tease uses it; the compiler coordinator noted it
  only as "not a reason against a build" and kept ranking work by Teases freed, until he had to say it again).
- An owner decision is in force from the moment he gives it; the pull request that records it only writes it down, so
  nobody waits for its landing (owner, 2026-12-21).
- When work does not go smoothly, the owner wants to hear it, so that action can be taken: as soon as you see work
  stall or fail again and again, tell him through his assistant, plainly and on its own, never tucked into an update.
  Do not start work that cannot succeed because something it needs is missing; it only burns the budget. This is his
  intent, not a rule to satisfy to the letter: he does not always have the exact words (owner, 2026-12-21: six
  attempts failed on one missing piece of the type checker in two days while new ones kept starting).
- When the owner gives an order without a timing, the coordinator plans the work where it fits best, at its own pace:
  it may be the next item, or come after several others or a day later, but not as far off as next week. It stays on
  the plan instead of disappearing into the open issue list. 'Immediately' means now; 'at the first moment' means next,
  without needlessly disturbing work already running. How it stays on the plan, through a milestone or otherwise, is
  the coordinator's choice (owner, 2026-12-19). A correction the order carries is not planned: it is fixed at its
  source in the turn it arrives, as above.

## Between coordinators

- Agree the interfaces between your lanes and theirs explicitly.
- Tell the other coordinator when you change a file both of you depend on.
- Say when a campaign of yours will take more than its share of the queue or the model budget, before it starts.
- A question to another coordinator carries your own answer, so the reply is a yes or a correction.
- A pull request lands after its approval and the landing order, with CI as the
  [merge checklist](DEVELOPMENT-WORKFLOW.md#merge) asks, one landing at a time, agreed with the other coordinators; a
  builder rebases as [Pull requests and rebases](DEVELOPMENT-WORKFLOW.md#pull-requests-and-rebases) says. After a
  landing, the other coordinators read `main` and its baseline key themselves (`sx-fill key <commit>`). Send one of
  them a line only where it must act on the landing: it waits on it, a file on its side was moved or renamed, the
  landing changes a rule or a tool its lanes run under
  ([Facts that cross lanes](#facts-that-cross-lanes)), or the new key's store cannot be used yet.

## Repository ownership

Owner's decision of 2026-11-09, agreed by both coordinators the same day and corrected by both on 2026-11-14; the
tooling orchestrator's scope is the owner's decision of 2026-11-17, and the rule for a change to a document is the three
coordinators' own, left to them by the owner that day. Rules and handoffs point here instead of restating it. The owner
decides what the product and the language are; ownership here is who schedules a file's structure and changes and
whose line a pull request needs, by coordinator role, not by agent. It does not decide who builds: one builder builds a
change across the line between the runtime and the compiler ([Roles](DEVELOPMENT-WORKFLOW.md#roles)).

This list decides whose read a pull request needs. A pull request that changes files on another coordinator's side gets
that coordinator's line on the pull request, a scope check, asked for when it is ready; a pull request inside one side
needs none. For a change to a document on another coordinator's side no yes is asked and no message is sent: the pull
request's body names the file and what changes, and that coordinator corrects it afterwards if needed.

### The three scopes

- **The compiler coordinator's:** `src/type-inference/`, `src/compiler/`, `src/plan/` (whole: `model.ts` and
  `validation/`), `tests/type-core/`, `tests/families/`, `tools/compiler-replay*`, `docs/specifications/`. Also the rest
  of the language: `src/parser/`, `src/semantic/`, `src/static-types/`, the language and editor tooling
  (`src/language-tooling.ts`, `src/language-tooling/`, `src/editor/`; a grammar change breaks it, so the one who changes
  the grammar owns it), and their tests (`tests/parser/`, `tests/semantic/`, `tests/language-tooling/`, `tests/plan/`,
  `tests/compiler-javascript/`, `tests/type-core-production/`, `tests/families-runner/`, `tests/fixtures/type-core/`).
  Exceptions inside the other sides' defaults: `tools/oxlint/type-core/`,
  `tools/probe.mjs`, `tools/moment-table/`, the compiler entries inside a
  repository-wide tool (the pin-suite list, the compiler's costly entries), `docs/TEASESCRIPT-REFERENCE.md` (with the
  V30 specification, the compiler's canonical text; new syntax still needs the owner's acceptance),
  `tests/helpers/type-core*` and `tests/runtime/language/otherwise-fallback.test.ts`.
- **The runtime and Playroom coordinator's:** `src/runtime/`, `player/`, `tests/player/`, `tests/bridge/`,
  `tests/runtime/`, `tests/helpers/generated-play/`, `tools/generated-comparison/`, `docs/` as a tree (except
  `docs/specifications/` and `docs/LINTING.md`), and the runtime's and the Playroom's own test tools
  (`tools/player-gate/`, `tools/player-smoke/`, `tools/player-*.mjs`, `tools/deep-save-route/`,
  `tools/benchmark-runtime.mjs`,
  `tools/session-work-census.mjs`, `tools/activation-work-checks.mjs`). Also
  `tests/generated-play/`, `tests/playground/`, `playground/`, `examples/`, `benchmarks/`, and the top-level
  grouping of `tests/` and `src/` (see the folder-move refinement). Also the importer from SexScript to TeaseScript
  (sexscript-importer/, on the side branch poc/sexscript-importer), the playtester, and the catalog of converted
  Teases, which is deployed outside this repository (owner, 2026-12-06). Also `autoplayer/` with `tests/autoplayer/`.
- **The tooling orchestrator's:** `tools/` as repository-wide tooling, `tools/oxlint/` and `tools/repository-checks/`
  included, except the tools the two scopes above name, and the top-level grouping of `tools/`; the forge's CI
  (`.forgejo/workflows/`, `.github/workflows/`); the lock file `pnpm-lock.yaml` and `pnpm-workspace.yaml` (#3066);
  `docs/LINTING.md`; the labels and the issue script; and the central job
  queue, which lives outside this repository. A check that would refuse a side's code as it stands on the main branch,
  or a change to which tests run for a side's folders, to the shards, or to the memory a families run gets, also gets
  that side's coordinator's line.
- **Top-level `src/*.ts` files, and `tests/helpers/`, `tests/fixtures/` and `tests/property/` outside the folders
  above:** by who uses the file; asked when in doubt.

The runtime executes and validates the plan, so a pull request that changes the plan's format (an instruction's or
expression's shape in `src/plan/model.ts`, a format revision), the plan's validation (`src/plan/validation.ts`,
`src/plan/validation-support.ts`, `src/plan/validation/`, `src/plan/instruction-stream-analyses.ts` and its folder), or
`src/plan/slot-order.ts` or `src/plan/resume-rows.ts`, which decide what a saved frame holds, or
`src/plan/effect-facts.ts` or `src/plan/say-staging.ts`, which decide what the runtime copies, stages and keeps to undo,
also gets the runtime and Playroom coordinator's line; other changes under `src/plan/`, such as analyses over the plan,
need none. The runtime's own boundaries (checkpoint, host and package data) stay the runtime and Playroom coordinator's.

### The rule for shared entries

A top-level file under `src/` that parses, analyses, lowers or types the language is the compiler coordinator's.
`src/message-markup.ts` is the runtime and Playroom coordinator's: a value the runtime and the Playroom read, whose
persisted-tree validation is a runtime boundary. Feature suites that compile source and run the engine
(`compact-interactions`, `file-transfers`, `project-globals`, `regex`, `list-functions`, `value-check-forms`) are the
runtime and Playroom coordinator's while they are one file; when one is split at its families, the parsing half goes to
the compiler coordinator with the split.

### The folder-move refinement

The runtime and Playroom coordinator executes the top-level grouping moves of `tests/` and `src/`, and the tooling
orchestrator those of `tools/` (the folder plan, the test-runner change that lets `tests/` have one level of folders,
the pure-move PRs decided by `git diff -M`, tsc, `check:imports`, knip and equal test counts). The names and membership
of the compiler's folders are the compiler coordinator's. One folder plan, approved before its HEAD 0 by every
coordinator whose folders it moves; each of them but the one who executes it is a required reviewer of the move PR.

### Instructions that steer agents

Skills, the reading route and process documents have no fixed owner. What changes how the owner works with agents, or
frustrates the owner when it goes wrong, is agreed with the owner first. What does not touch the owner, a coordinator
fixes when hitting the problem; when unsure, ask.

**Open:** `src/regex.ts` and `src/regex-engine.ts` have no single owner (shared by the compiler, validation and the
runtime per the docblock); noted 2026-11-09 at the regex test split, to be decided when a change to them needs an owner.
