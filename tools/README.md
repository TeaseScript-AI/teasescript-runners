# Tools

One item per tool: what it answers and when to use it. Its header or README is a short, complete user text, maintainer
detail apart; frequent manual sequences are automated unasked (owner, 2026-11-29). Support modules, fixtures and
tests are left out; `pnpm run check:tools-readme` keeps the list complete. Agent tools (queue, `focused-run`, forge):
`/opt/teasescript-agents/README.md`.

## Checks and builds

- `check-changed.mjs`: CI's checks of a change; `--quick` before any queue job names the rest; on the LXC via
  `focused-run`.
- `check/`: `pnpm run check` (`run-check.mjs`), its side-by-side steps, CI's paths.
- `repository-checks/`: file checks that are no lint rule (links, paths, imports, workflow pins, this list).
- `oxlint/`: `pnpm run lint`, oxlint and the repository's lint checks; `pnpm run test:lint`, their tests.
- `design-lint/`: the Playroom's design lint, `pnpm run lint:design`; `pnpm run test:lint:design`, its tests.
- `build-typescript.mjs`: `pnpm run build:typescript`.
- `build-focused.mjs`: a focused run's TypeScript and stale Playroom bundle, also with a linked `node_modules`.
- `test-clean-typescript-build.mjs`: `pnpm run test:build:typescript`, that the build drops removed tests' output.
- `vue-typecheck.cjs`: `pnpm run typecheck:player`, the Vue type check.
- `test-output-filter.mjs`: `pnpm test`, the compiled tests, or named ones, with compact output.
- `run-mutants.mjs`: an `sx-job mutants` set run on this worktree, its edits kept.
- `test-runner/`: test runs' shards and costs; `ci-test-counts.mjs`, a CI run's totals; `measure-test-files.mjs`, each
  test file's seconds.
- `archive-replaced-heads.mjs`: a `pre-push` hook keeping a replaced or deleted ref's commit readable.

## Reviews, issues and structure

- `player-texts.mjs`: [Playroom texts and changes for UI review](player-texts/README.md).
- `review-list.mjs`: a review brief's lists (comments, tests, new exports).
- `accepted-record/`: an accepted-record entry's number (`entry-numbers.mjs`).
- `same-code.mjs`: whether a change or rebase keeps the running code; also two trees (`--trees`), a landing
  replay (`--baseline`).
- `brief/`: start briefs from fields (`render.mjs`); its hook `gate.mjs` is off.
- `counters.mjs`: the structure check's counters (lint disables, skipped tests, waiting lists); long and grown files.
- `reading-route-size.mjs`: the start route's size per role.
- `issues/`: the one way to create an issue (`create-issue.mjs`), open, check or retarget a pull request
  (`pull-request.mjs`), comment on or edit either (`write-issue.mjs`; read: `read-issue.mjs`); `integration.mjs`,
  a landing, check to cleanup; `land-chain.mjs`, turn to landing; `sync-labels.mjs`, the forge's labels;
  `ci-durations.mjs`, a READY's CI job times; `ci-failures.mjs`, a pull request's CI failures;
  `reviewed-change.mjs`, whether a change is still as last reviewed.
- `moves/`: a move or split's checks, writers and evidence, and `test-reach.mjs`.

## Compiler

- `probe.mjs`: `pnpm run probe`, compiles and plays a source or project; `--route`, in held modes;
  `--play`, cases; `--syntax`, their syntax; `--time`, times; `--promises`, checks' warnings.
- `time-compile.mjs`: a compile's cost on two trees.
- `compiler-replay.mjs`: a change's or landing's replay on the queue, its evidence and cleanup.
- `corpus/`: `baseline.sh`, the stored corpus baselines.
- `protected-names.mjs`: the names no case may declare.
- `refusal-count.mjs`: the route's refusals and warnings over packages, by kind.
- `form-count.mjs`: a syntax form's packages and held entries.
- `armed-test.mjs`: values that slip past the type checker.
- `analysis-sites.mjs`: errors by site; answer fields apart.
- `screen-census.mjs`: each function-place refusal's holder and reasons.
- `slice-conditions.mjs`: what the route's syntax-table rows walk, refuse and call.
- `retained-survey.mjs`: the type-core tests' frozen state: counts, files run.
- `generate-regex-case-pairs.mjs`: writes `src/regex-case-pairs.ts`.
- `generated-comparison/`: two trees' generated code (`bytes.mjs`) and plays (`base-head-play.mjs`); its version.

## Runtime and Playroom

- `benchmark-runtime.mjs`: a build's results against its baseline, or two builds' CPU time.
- `deep-save-route/`: a save's deep-value cases in three browsers' Workers.
- `player-browser-smoke.mjs`: `pnpm run test:player:browser` (queue).
- `player-smoke/`: whole run `queue-smoke.mjs`, review `clips/`, `phone-run.mjs`, timings, Pixel baseline
  `page-timed/`: `baseline.mjs`; helpers: `agent-outline tools/player-smoke/driver.mjs`.
- `player-pictures/`: the hosted Playroom's states pictured and measured (queue).
- `player-preview-checks.mjs`: `pnpm run test:player:preview`, a preview's checks.
- `player-firefox-camera.mjs`: `pnpm run test:player:firefox-camera`, the camera in Firefox.
- `player-gate/`: the Worker activation gate kit's measurements.
- `generated-build/`: a waiting fixture as a development package (`write-package.mjs`).
