# Agent instructions

## Start and authority

Start with the applicable `AGENTS.md` files, `README-FIRST.md`, and the assigned
issue or pull request. Use `README-FIRST.md` to load only the controlling topic
documents, accepted decisions, code, and tests needed for the task, then read
the sections that `docs/agents/README.md` names for your role. Before
implementation, read the sections of
`docs/review-and-audit/IMPLEMENTATION-AND-REVIEW.md` that
`docs/agents/README.md` names for your role, and each other section when its
case arises; reuse the document for final self-review or an explicitly assigned
pull-request review. Read
`docs/review-and-audit/AUDIT.md` only for an explicitly assigned audit; do not load
both routes by default. Read `CURRENT-DESIGN.md` for architecture-affecting or
broad cross-component work and `PHASE-STATUS.md` for milestone, gate,
integration-status, or current-capability work.

Planning documents, wishes, research, historical audits, examples, draft ADRs,
tests, issues, pull-request text, and review comments are not accepted authority
by themselves. A model preference, external convention, tool default, or
earlier agent suggestion is not a repository requirement.

Who decides what:

- **Not invented by an agent:** project-wide policy, numeric thresholds, style or
  readability limits, naming rules, compatibility promises, mandatory tools, or
  workflow gates.
- **The exception, development tooling and mechanical checks** (lint rules, CI
  and pre-push checks, test and review tooling): these need no owner approval.
  Whoever is responsible for the work adopts them with evidence, records them in
  their canonical document, and keeps them neither stricter than their purpose
  needs nor too loose to work.
- **The owner's:** product, language, architecture, security and compatibility
  decisions, and what counts as accepted behavior for a test to guard.
- **Strong requirement language** only for accepted behavior, real boundaries, or
  decisions recorded in a canonical source.
- **A durable rule** is proposed separately with evidence; after the approval
  that applies, record it canonically before treating it as authority.

Durable repository responsibility must not depend on a persistent agent identity.
Issue, branch, and pull-request assignments are temporary; agents do not become
owners by implementing, reviewing, or coordinating work. Durable rules must be
recoverable from their canonical repository source or accepted authority. See
`docs/DOCUMENTATION-OWNERSHIP.md`.

Before the next write after context loss or compaction, session resumption, a
changed branch or pull-request head, or a transition between implementation,
review, repair, verification, and publication, re-establish the exact repository
and branch/head; assigned issue or pull request; scope, exclusions, and
controlling authority; required checks; current worktree, diff, or review state;
remaining work; and permitted GitHub writes. Temporary task-state notes stay
outside the repository.

## Core boundaries

- Use English for source code, identifiers, comments, documentation, package metadata, editor text, and UI text.
- Do not silently change architecture, language semantics, security boundaries, or product scope.
- `.tease` is not TypeScript; advanced reusable code belongs in `.ts` libraries.
- Laravel is the only public backend.
- Keep one deterministic engine, one state model, and one save/checkpoint format.
- Preserve deterministic source evaluation order and explicit JSON-safe pause/resume state.
- Validate external, checkpoint, host, package, and future integration data at runtime.
- Do not add a dependency without documenting its need, alternatives, maintenance impact, and security impact.
- Do not weaken tests to hide failures.
- Do not record an experiment or inferred preference as accepted syntax or design. New syntax requires explicit Owner
  acceptance; after acceptance, synchronize the implementation and its canonical specification in the same change.
- Do not use tests to turn unsettled behavior or temporary implementation state into an implicit requirement. An
  accepted but unimplemented, deferred, or placeholder capability is not behavior to preserve; test what users rely on
  meanwhile, not an inventory of what is absent.

## Requirements, simplicity, and review

KISS is primary. Requirement authority, pragmatic YAGNI and DRY are in `docs/DEVELOPMENT-WORKFLOW.md`; finding classes,
blocking evidence, review lenses, convergence and proportional repair in
`docs/review-and-audit/IMPLEMENTATION-AND-REVIEW.md`. A blocker needs a supported public or trusted
path, a concrete consequence, and reproducible evidence. Needless complexity blocks as
`IMPLEMENTATION-AND-REVIEW.md#realism-and-outcome` says. These proportionality rules do not weaken accepted behavior,
deterministic execution, serializable checkpoints, or validation at real external, host, checkpoint, persistence,
package, and security boundaries. Before adding, removing, or materially changing tests, read
`docs/TESTING.md#test-admission-and-consolidation`. Before claiming a project limitation, proposing infrastructure, or
presenting owner options, verify the relevant capability through the smallest authoritative evidence set. Report
material shared-workflow failures.

## Work and editing

Before substantive work, state the expected files, acceptance criteria, and
major risks or unresolved decisions, then continue in small verifiable steps.
Describe the size of work by complexity, not by time estimates.
Use targeted reads and edits. For ordinary repository-local QA, prefer precise validation terms such as `invalid`,
`malformed`, `external`, or `negative`; reserve explicit security terminology for actual security or trust-boundary
work. Keep successful output
compact; do not print or quote complete large files, diffs, or logs without a
concrete need, but preserve actionable warnings, failures, and diagnostics. Keep long editable drafts out of
chat and repository scratch files; use a temporary file unless it is a
deliverable.

Keep all text (documentation, comments, issues, pull requests, reviews, reports)
as short as its meaning allows: every sentence, heading, example and repeated
fact must earn its recurring reading cost. Correct existing wording before
appending an amendment, and never cut meaning, authority, conditions, order,
exceptions or clarity to save words. Use preservation-aware
edits; full-file creation or replacement is only for a new file or intentional
total replacement. Inspect the changed hunks from each coherent edit batch, run
`git diff --check`, and run proportionate focused checks. Before commit, handoff,
or merge, review the complete diff for collateral or generated files, debug code,
secrets, unrelated changes, and stale documentation; at merge, the review route in
`docs/DEVELOPMENT-WORKFLOW.md` says who does this. Follow
`docs/DOCUMENTATION-OWNERSHIP.md` for non-trivial documentation edits and
reviews.

If required input remains unavailable, stop equivalent retries, record the exact
missing input and checked alternatives, and request the smallest concrete owner
action that unblocks the work.

For supported parser, compiler, plan, runtime, action, state, checkpoint, or
host behavior, verify through the real public or trusted path. New author-facing
syntax and source-reachable observable behavior require representative
source-to-runtime coverage. Follow `docs/TESTING.md`; do not add unrelated
fuzzing infrastructure, dependencies, or production hooks.

## Verification and Git

Run configured formatting, linting, type checking, build, relevant tests,
playground checks, and `git diff --check`. Report exact commands, failures,
warnings, skipped checks, and remaining risks. `pnpm run check` is the normal
complete suite; use full-output variants only as diagnostic reruns when compact
output is insufficient. Run focused compiled Node test files through
`tools/test-output-filter.mjs` by default; use direct full reporter output only
when compact failure information is insufficient for diagnosis.

Immediately before changing repository content or a ref, confirm that the
assigned task and `docs/DEVELOPMENT-WORKFLOW.md` permit the write, and make it
with normal Git and the forge. Do not improvise a lower-level source-publication
route.

Keep `main` stable. Do not make substantive changes directly on
`main`, push to another agent's branch without an explicit handoff, or silently
combine unrelated work. Never force-push or rewrite `main`. Process review
feedback on the same branch and pull request. Make small logical commits with
concise English imperative messages. Prefer squash merge after approval and
passing checks, as defined in `docs/DEVELOPMENT-WORKFLOW.md#merge`, then delete
the branch.

The owner or coordinator selects scheduling. Backlog, wish, and planning entries do not schedule themselves.
Follow `docs/DEVELOPMENT-WORKFLOW.md` for universal issue, branch, pull-request,
review, documentation, merge, and verification rules.
