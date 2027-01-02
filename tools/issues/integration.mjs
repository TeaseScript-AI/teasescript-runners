import { execFile, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { linesBack, RECORD } from "../accepted-record/lines-back.mjs";
import {
  changedRows,
  inputKey,
  listAt,
  mayChangePictures,
  screensLine,
  touchesApproved,
} from "../player-pictures/approved.mjs";
import {
  compareRun,
  headRun,
  jobOf,
  landingPage,
  outstanding,
  readResult,
  recordLanded,
  storeOf,
  submitPictures,
} from "../player-pictures/screens.mjs";
import {
  overLimitNotice,
  overLimitReport,
  roundsOf,
  roundsOverLimit,
} from "../check/rounds-line.mjs";
import {
  headRunsPage,
  isDraftRun,
  minutes,
  passedRunsInto,
  pullOfRun,
  runTime,
} from "./ci-durations.mjs";
import {
  DRAFT_PREFIX,
  commentsAndReviews,
  forgeFromEnvironment,
  forgeList,
  forgeRequest,
  ForgeError,
  landedComment,
  redactingOutput,
  repositoryUrl,
  openPulls,
} from "./forge.mjs";
import {
  baselineInputs,
  cleanupPlaces,
  commitItems,
  headingsOf,
  headStores,
  landingCampaign,
  logDeleted,
  QUICK_MINUTES,
  queueCounters,
  startQuickChecks,
  some,
  sxFill,
  worktreesOf,
} from "./landing-steps.mjs";
import { run as pullRequest } from "./pull-request.mjs";
import {
  GitError,
  isAncestor,
  LINE_LISTS,
  mergeTree,
  numbersText,
  sameNumbers,
  short,
  stackBase,
  stackOrder,
} from "./stacks.mjs";
import { BUDGET_MINUTES, quote, turnScript } from "./turn.mjs";

// Several approved changes land through one integration pull request, those that share a path as a stack: one CI
// run, `main` moves once, and each change stays one commit on it (docs/DEVELOPMENT-WORKFLOW.md#merge).

export const CHECK = "CI / check (pull_request)";
const HOLD = "owner: blocking";
const PROGRESS = "in progress";
const HOLDERS = ["O2", "O4", "tooling", "none"];
const HEADINGS = ["Problem", "Change", "Scope", "Verification"];
// The passed runs into main a change's CI run is set against, and the rise above their median `check` marks: of the
// 170 passed runs into main of 2026-11-24 to 2026-11-28 with 20 before them, 8 (4.7%) ran more than 40% over the
// median of those 20 (13 over 30%, 19 over 25%), the documents-only short path's runs included.
const CI_REFERENCE_RUNS = 20;
// What can change the Playroom's screens: the Playroom, its journeys' packages, the picturing, its dependencies; of
// these only what `mayChangePictures` counts. Only a landing with such a change or a changed approved row is judged;
// a compiler, runtime, document or tool change is not (the owner, 2026-12-21: the comparison with the approved
// screens belongs to the review of a change that changes a screen, not to every landing).
const SCREEN = [
  /^player\//u,
  /^tests\/fixtures\/packages\//u,
  /^tools\/player-pictures\//u,
  /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/u,
];
const changesScreens = (path) =>
  mayChangePictures(path) && SCREEN.some((pattern) => pattern.test(path));
const JOURNEYS = "tools/player-pictures/journeys.mjs";
/** The text of `journeys.mjs` without its fixtures' scripts, whatever line Prettier puts them on. */
const withoutScripts = (text) =>
  text.replace(/^export const FIXTURES = \{$.*?^\};$/msu, (fixtures) =>
    fixtures.replace(/:\s+(["'])(?:\\.|(?!\1).)*\1,$/gmu, ": script,"),
  );
const CI_RISE = 0.4;
// The pages of a head's runs `check` reads for its pull request's run: 150 runs.
const CI_HEAD_PAGES = 3;
const BRANCH = /^integration\/[A-Za-z0-9]+-[1-9][0-9]*$/u;
const SHA = /^[0-9a-f]{40}$/u;
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)\b/giu;
const SAME_CODE = fileURLToPath(new URL("../same-code.mjs", import.meta.url));
// An evidence folder's log of commands, which grows until the landing, so no manifest lists it (docs/agents/BUILDER.md).
const LOG = "commands.md";
// What an install is made from: a landing commit that changes one does not match this repository's install, which
// check-changed then refuses, so CI runs its quick checks
const INSTALL_INPUT = /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/u;
// A failed fetch is tried this often, this long apart: right after a merge the forge can refuse a fetch it takes later.
const FETCH_TRIES = 3;
const FETCH_PAUSE_MS = 3000;
/**
 * What `fetch` gives, a run of Git, once it succeeds, `gone` says that no further try helps, or it failed `FETCH_TRIES`
 * times.
 */
export function tried(
  fetch,
  pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
  gone = () => false,
) {
  for (let tries = 1; ; tries++) {
    const run = fetch();
    if (run.status === 0 || gone() || tries === FETCH_TRIES) return run;
    pause(FETCH_PAUSE_MS);
  }
}
// (no maintenance: Git starts it after a fetch and waits for it, which took a minute and more in a clone of many refs)
const FETCH = ["fetch", "-q", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance"];
// The numbers a change moves for its own new contract, each stored or exchanged format's by its name. Two changes that
// move one to the same value would write the same line, which git joins without a word, and `main` would keep one number
// for two contracts (#6019, #8139): so each writes whose it is behind it, `= 119; // #9630`, and git sees two (#9721).
const NUMBERS = "^(export )?const ([A-Z0-9_]+_)?(VERSION|REVISION|ABI) = [0-9]+;( //.*)?$";
const NUMBERED = ["src", "player", "playground"];
const INTERFACE = "src/runtime/entries/abi.ts";
const USAGE = `usage:
  node tools/issues/integration.mjs check LIST [--wait M] [--fill-after]
  … integration.mjs assemble LIST [--dry-run | --local] [--fill-after]
  … integration.mjs drop LIST '#N' [--dry-run]
  … integration.mjs land LIST --holder none|O2|O4|tooling --by NAME [--dry-run] [--fill-after]
  … integration.mjs cleanup LIST

LIST is a JSON file holding the changes in merge order, each an open pull request ("adopt", "reviewed", "replayed"
and "evidence" optional):
  { "branch": "integration/<owner>-<n>", "title": "…", "by": "<model and harness>",
    "order": "<address of the coordinator's landing-order comment, on a pull request of LIST>",
    "adopt": "<the landing replay's campaign, for cleanup's sx-fill adopt --campaign>",
    "changes": [ { "pull": N, "head": "<sha>", "approval": "<address of the approving comment or review on #N>",
                   "reviewed": "<the head the final review read, for check>",
                  "replayed": "<the head the landing replay ran on, for check and cleanup>",
                   "evidence": "<absolute path of the change's evidence folder, holding SHA256SUMS, for check>" } ] }
A pull request's base is main, or in a stack the branch of a pull request listed before it. Every change has its own
pull request, which land closes; a branch without one has no place in LIST. The tool does not judge whether a comment
approves or orders the landing (docs/DEVELOPMENT-WORKFLOW.md#merge says what each is; whoever lands reads and picks
them): it checks that the approval is a comment on that pull request, or a submitted review of its head (COMMENT or
APPROVED, not dismissed), naming the head by its SHA or a prefix of at least 8 hex digits, and that the order is a
comment on one of LIST's pull requests naming every change's head so.
Every agent writes to the forge as one account, so neither shows who wrote it: the order is a step the tool checks,
not proof that the coordinator gave it.
A change whose "Rounds: N" is over its own files' limit (tools/check/rounds-line.mjs) is no refusal: check, assemble,
drop and land print a notice for it after their own output, an after-the-fact report that land names (owner,
2026-12-04).

check     before the approval, writing nothing; a change may list no "approval" yet, and LIST no "order", which
          check names: every reason assemble or land would refuse, then per change each comment and
          review on its pull request written or edited since the order comment, with its time, author and first
          line, to read for an owner's hold (it judges none: one account writes them all), whether its "evidence"
          manifest verifies (sha256sum --strict -c SHA256SUMS in that folder; a file missing or differing fails the
          item; LIST and commands.md, which change until the landing, are left out of the count, and named) and, on
          the commit it would land as, the merge checklist's items a tool can judge: head and base, the merge, git
          diff --check,
          the pattern scan (generated files by name, debug code and secrets on added lines, a secret by kind only),
          the baseline inputs it changes (listed at main or at its head; an added or deleted one named so), the files
          it grows over 2,000 lines, the lines of the accepted record that the change takes out and that commit would
          keep, as its pages merge by union (one fails the item, #8712), the items of its reading list that lack the
          builder's or the reviewer's answer (one fails the item, which prints them ready to fill in; none is asked of
          a pull request opened before the list, #9676), whether that commit keeps main's baseline key
          (tools/same-code.mjs --baseline
          from main's tip; a key that moves fails the item, naming its files, unless they differ in spacing and plain
          comments only, which needs no replay, or a landing replay LIST names as "replayed" stands for that commit or
          one above it), whether the landing replay on "replayed" stands for it
          (tools/same-code.mjs --baseline, run each time on the commit built from main's tip then; a replay to run
          again fails the item), where the commit changes or removes a row of tools/player-pictures/approved/, a
          comment or review on its pull request with a line "Owner decision: screens approved at <head>", which any
          change of an approved screen needs, however small, or the coordinator's "Screens: visibly broken on main,
          repaired at <head>", for a repair of only what anybody who looks sees is broken (docs/ui/PLAYROOM-UI.md,
          owner 2026-12-23), or the coordinator's "Screens: script text only, by <address of the owner's decision>, at
          <head>", who saw in each pair that only the pictured script is spelled anew, as the language changed (owner,
          2026-12-31), <head> its head's SHA or a prefix of 8 hex digits or more (#7503; the tool checks that a
          line is there, not which one fits, but takes the last only where, of the Playroom's files (SCREEN), the commit
          changes scripts alone; what src/ changes in a picture only that look finds; a missing one fails the item; a
          commit that only adds rows needs none,
          and land records its pictures for the owner to see), check-changed --quick's checks against
          the commit below it, as queue jobs (SX_JOB, default sx-job; owner landing-check, campaign landing-<branch>)
          submitted together and waited for once, named on standard error, with the pictures' job below, up to M
          minutes from its start (--wait, by default ${QUICK_MINUTES}, at most ${BUDGET_MINUTES}): the ones that count,
          submitted first; a lower change of a stack runs its own beside them, told and not waited for. An earlier
          check's job stands in for a new one, passed, failed with findings (sx-job again ID runs it afresh) or not
          ended, on the same main tip, command and commit tree; where main or the changes below moved also one whose
          change is the same, file by file, where it passed or does not count: a job over the whole list on main's tip
          (quick-list) then judges the rest, and a change of type-core tests runs its own again, as that job may leave
          them out. The change's other jobs not ended get a stop request. Each checks out main's tip with
          that commit as its patch (--checkout, --patch-from-commit), unbuilt (--no-build: the quick checks read no
          dist/), and runs them --base main's tip, a later
          change's own files that differ from main named, so that a check over the whole range from main (diff
          --check, comment limits, imports, ...) can list an earlier change's finding under a later change too; with
          each failed one's output, or one line saying why they could not
          run, naming the job, a failure too (but a lower change's, "not needed", as its stack's top is checked over
          it; one not ended in time stays queued, and the line passes on the wait's
          NOT ENDED reason: its bound, its 55-minute cap or the command's spent waits; a stack's top runs
          them over the whole stack, which lands as one, and a lower change's findings do not count, as its approval
          names what fails on its own head: docs/DEVELOPMENT-WORKFLOW.md#merge, point 3; a commit whose difference from
          main changes a package.json, pnpm-lock.yaml or pnpm-workspace.yaml leaves them to CI, as the worker has
          main's install;
          one with no file of its own that differs from main runs none), what differs
          from "reviewed" squashed onto the same parent, its body's ## headings and Rounds line, each issue its body
          names after a closing keyword that closes nothing and no change of LIST closes, each number it sets that main
          has set the same since it left main (the merge keeps such a line once, so a count that both raise stands one
          too low; told, no failure, as both may mean the same), and,
          whether or not it merges, the duration
          of its pull request's newest CI run on its head that is no draft's (a manual or another pull request's run
          is none) against the median of main's latest ${CI_REFERENCE_RUNS} passed runs (a rise over
          ${CI_RISE * 100}% marked); then that median, the other open pull requests that change its files, and what
          it leaves to whoever lands; where a change of LIST changes an approved row or the Playroom (player/, the
          journeys' packages under tests/fixtures/packages/, tools/player-pictures/, the dependency files: SCREEN
          in this file; a compiler, runtime, document or tool change takes no pictures, owner 2026-12-21), the
          screens of what lands: the pictures of the top commit, which
          tools/player-pictures/screens.mjs compares in the store from a whole set of a tree with the same picture
          inputs, every state pictured and each picture its approved row's there within rendering noise, and their
          page against main's approved set holding each approved picture it shows a change of (else the item
          fails); where none is, and one change of LIST is such a change, the pictures of its review (screens.mjs
          run on its head) stand if each is an approved row of the top commit; where neither is in the store, or
          the set left a state unpictured, it asks the queue for them (owner
          landing-check, campaign landing-screens-<owner>-<n>, desktop) once, takes that job's set once it has ended
          (again where it is cut short or leaves a state unpictured), waiting for it beside the quick checks (#7677),
          and says to check again where it has not ended by then; with "adopt"
          and a landing that moves
          main's baseline key, how many of that
          campaign's jobs (SX_JOB, default sx-job,
          status --campaign) hold the head store sx-fill adopt takes, how many that write one have not ended, or "no
          head store" where none does or will. Exit 2
          when a reason refuses or an item fails; 3 when only queue jobs that count have not ended: check again goes
          on from what has
assemble  squash each head onto main's tip as one commit "<title> (#N)" (a title's "WIP:" or "[WIP]" prefix left
          out), refuse two changes touching one path unless the later one's head descends from the earlier one's (a
          stack: it adds what it holds beyond that head and the main it holds) or Git joins them in one of
          ${Object.keys(LINE_LISTS).join(", ")}
          (lists, which check judges as joined), a change that moves a format's number to one main has, or without its
          pull request or issue behind it (the refusal gives the line to write), one that moves the oldest interface
          level (OLDEST_RUNTIME_ABI)
          and does not leave it at the level its commit has, and two changes, or one and main,
          that give one number of the accepted record to two entries or leave a pointer or index row of it wrong (drop
          too: its pages merge by union, so git calls it no conflict; check's quick checks judge it on the same
          commits), push the branch, open the pull
          request (refused, but with --dry-run or --local, where the screens of what lands do not hold as check judges them;
          pictures that are only not there yet, as where main moved since check, refuse nothing: it asks the queue for
          them as check does, or takes the job that runs, names it on its last line and goes on, and land judges them)
          A rerun of the list after a red CI run takes over its open pull request, whose head is the branch's tip and
          whose commits beyond main are the ones its body records, each of a change of LIST: it rebuilds the branch on
          main's tip, pushes it with a lease on that head and rewrites the pull request's title and body, so that the
          same pull request runs CI again. When those commits are instead the ones LIST builds on the main they hold,
          all but their committer and dates alike (a push whose rewrite failed), it rewrites only the title and body.
          Any other branch of that name it refuses, saying why; a fork's pull request from one is never the list's
drop      rebuild the branch on main's tip without #N, push it once, rewrite the pull request's body and LIST; when
          LIST's order is a comment on #N, give it an order on a pull request it keeps
land      when ${CHECK} passed on the head, the head contains main's tip, each commit is its approved head
          squashed onto the one before, the approvals and the order still name their heads and no "${HOLD}" label
          holds it, and the screens hold as check judges them on the commits it lands: merge with a merge
          commit, close each included pull request with "Landed in #M as <commit>" (and for one whose "Rounds: N" is
          over its files' limit, and one whose approved screens change, with their page, a paragraph naming it,
          which it also prints), give
          the turn back (FORGEJO_TURN, default /opt/apps/forgejo/turn.sh): for --holder none turn.sh release NAME,
          which leaves a turn NAME no longer holds as it is, else turn.sh set HOLDER NAME, which only a coordinator's
          NAME may run; then cleanup. NAME is whoever lands: a builder's queue owner name, or O2, O4 or tooling for a
          coordinator's own landing. It reads no comment for an owner's hold: whoever lands checks for one first. What
          fails after the merge is listed, to be done by hand.
cleanup   once main holds the merge commit of the branch's pull request that landed the list (merged, its merge commit
          merging its head, its body recording exactly LIST's changes in order with their heads) and below it the
          list's commits, each line done, already, left (kept, with why) or failed, so that a second run does only
          what is left:
          - "${PROGRESS}" off each closed issue the changes close; one still open is left;
          - when the landing moves main's baseline key (tools/same-code.mjs --baseline from the merge's first parent
            to the merge lists a file) and sx-fill baseline-status --capped calls the new main's baseline incomplete
            (a capped store of that key counts, as a capped landing replay's adopted one or a carried one):
            sx-fill adopt --campaign ADOPT (SX_FILL, default sx-fill), its start and end printed; left without
            "adopt"; where the key's files differ in spacing and plain comments only, sx-fill carry of main's store
            from that parent instead, with or without "adopt", and where they differ so from a commit LIST names as
            "replayed" whose store is complete, of that store. An adoption that stored the replay under the key of
            such a commit is carried over from there. One after which baseline-status still calls it
            incomplete (an adopt whose tree build ran out of time, say) failed, and the last line names the landed
            main and that command;
          - each change's branch and the integration branch deleted on the forge: each only at the landed head, a
            change's branch only while its refs/pull/N/head still holds that head, and none while an open pull
            request has the branch as its base or head; each deletion logged in LANDING_LOG_DIR
            (~/.local/state)/deleted-branches-<repository>-<date>.txt.
            In the clone LANDING_CLONE (default ~/src/wqaed401/teasescript-platform), each worktree on the branch is
            left, and named: worktrees are their owners'. The clone's branch is left, and named: Git cannot delete it
            safely while a builder works in the clone. Each branch left is named with the open pull requests on it.
          - tools/counters.mjs on the landed main against main before it, which the landing's report carries
            (docs/ORCHESTRATION.md "Structure and friction"), as a queue job (SX_JOB, default sx-job; owner
            landing-check, campaign landing-<branch>), named with the command that waits for it and prints its report;
            where the queue does not take it, left, with the whole command that submits it.
          Exit 1 only when a step failed.
--remote  the forge's git remote (default origin)
--dry-run assemble, drop and land: check and print what would be done; write nothing to the forge or LIST (check is
          cleanup's preview)
          assemble's takes a change without its "approval" yet, so list one that you still wait for too, and LIST
          without its "order": it names each and gives beside it every other reason assemble would refuse, but the
          screens, which check judges; exit 2 (Q-776).
          Where two changes share a path and neither stands on the other, assemble's names whether they conflict
          there and each number both set the same there, which a merge keeps once, also beside a conflict,
          and prints an order to stack the list in with the fewest conflicts, each with its two changes and
          paths; and a change that another has merged below it, with the merge to list it at (#8711). It reads the
          heads that are here, on the forge or not.
--local   assemble's checks and commits, here only: print the head and push and open nothing, also when the branch
          exists. The head of a landing replay (tools/compiler-replay.mjs): one chain of single-parent commits on
          main's tip, which check-changed's "merge commits" step passes. A replay comes before the approval and the
          order, so it takes LIST without them, and names each change without an approval (Q-790).
--fill-after
          assemble (but --local) and land refuse a landing that moves main's baseline key while no job of LIST's
          "adopt" campaign holds or will write a head store (cleanup cannot adopt one, and the landed baseline may
          need a full fill after the merge, #5958; check only names it), unless only spacing and plain comments move
          it or the store of a head LIST names as "replayed" is complete, as one made on GitHub; this lands it anyway,
          where a fill is intended. With check, a key that moves without a landing replay fails nothing.

Git runs in the current repository: it fetches and writes objects, never the checkout or a branch; a merge reads
the attributes (.gitattributes) of the tree merged into, not the checkout's. On a refusal
every reason and exit status 2; on a forge or git error exit status 1. A failed fetch is tried ${FETCH_TRIES} times,
${FETCH_PAUSE_MS / 1000} s apart, then reported with git's status and first error line; a ref the forge lacks is not.
`;

const OPTIONS = {
  holder: { type: "string" },
  by: { type: "string" },
  remote: { type: "string", default: "origin" },
  "dry-run": { type: "boolean", default: false },
  local: { type: "boolean", default: false },
  "fill-after": { type: "boolean", default: false },
  wait: { type: "string" },
  help: { type: "boolean", default: false },
};

// objects as the forge stores them: a replace ref or a graft here would show another commit under a pushed one's name
// (a graft file below a file is none)
const AS_STORED = { GIT_NO_REPLACE_OBJECTS: "1", GIT_GRAFT_FILE: "/dev/null/grafts" };

const oneLine = (value) =>
  typeof value === "string" && value.trim() !== "" && !/[\r\n]/u.test(value);
const namesHead = (text, head) =>
  (text.match(/\b[0-9a-f]{8,40}\b/giu) ?? []).some((token) => head.startsWith(token.toLowerCase()));
const CLOSING_LINE = /^\s*(?:[-*]\s+)?(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#\d/iu;
const CLOSING_CLAUSE =
  /(?<=[.;]\s+|\b(?:refs?|closes|fixes|resolves)\s+#\d+,\s+)(?:closes|fixes|resolves)\s+#(\d+)\b/giu;
/**
 * The issues `text` closes: each a closing keyword names in a line that begins with one, or where it begins a sentence,
 * whatever the one before is about, or follows on a reference ("Refs #1; closes #2", "Refs #1, closes #2"); not in a
 * line's `…` or "…" or a quoted line (`>`). One further in a sentence ("the next, #3, closes #4") closes nothing (#5380).
 */
export const closes = (text) =>
  text.split("\n").flatMap((line) => {
    const found = CLOSING_LINE.test(line)
      ? line.matchAll(CLOSING)
      : line.replace(/`[^`]*`|"[^"]*"|^\s*>.*/gu, "_").matchAll(CLOSING_CLAUSE);
    return [...found].map((match) => Number(match[1]));
  });
/**
 * The issues `text` names after a closing keyword that `closes` leaves open, each once with the words up to it: only a
 * reader can tell one meant to close from one a sentence mentions or denies.
 */
function unclosed(text) {
  const found = new Map(closes(text).map((issue) => [issue, null]));
  for (const line of text.split("\n"))
    for (const match of line.matchAll(CLOSING)) {
      const end = match.index + match[0].length;
      const words = `${end > 80 ? "…" : ""}${line.slice(Math.max(0, end - 80), end).trim()}`;
      if (!found.has(Number(match[1]))) found.set(Number(match[1]), words);
    }
  return [...found].filter(([, words]) => words !== null);
}
// A closed pull request's head ref is refs/pull/N/head once its branch is deleted; the label keeps the name.
const headName = (pull) =>
  pull.head?.ref?.startsWith("refs/") ? pull.head?.label : pull.head?.ref;
// A pull request from a fork has a branch of the same name in another repository.
const fromHere = (pull) => pull.head?.repo_id === pull.base?.repo_id;

function gitIn(cwd, env) {
  const spawn = (args, extraEnv = {}, input = undefined) =>
    spawnSync("git", args, {
      cwd,
      env: { ...env, ...AS_STORED, ...extraEnv },
      encoding: "utf8",
      input,
      maxBuffer: Infinity,
    });
  const git = (args, extraEnv, input) => {
    const result = spawn(args, extraEnv, input);
    if (result.status !== 0)
      throw new GitError(
        `git ${args.join(" ")}: ${(result.stderr || result.error?.message || "").trim()}`,
      );
    return result.stdout.trimEnd();
  };
  return { git, spawn };
}

/** How many forge reads, or processes beside each other, a step asks for at once: the host is shared. */
const AT_ONCE = 4;

/** What `give` gives for each of `items`, in their order, `most` at a time. */
async function atOnce(items, give, most = AT_ONCE) {
  const results = [];
  const waiting = items.entries();
  const work = async () => {
    for (const [at, item] of waiting) results[at] = await give(item, at);
  };
  await Promise.all(Array.from({ length: most }, work));
  return results;
}

/**
 * The list file's changes, or the reasons it is no list. With `unapproved` it takes a change without its approval yet.
 * `land` alone needs the order here: `check` and `assemble` name a missing one beside what else they find.
 */
function readList(path, readFile, step, unapproved) {
  const refusals = [];
  let list;
  try {
    list = JSON.parse(readFile(path));
  } catch (error) {
    return { refusals: [`${path}: ${error.message}`] };
  }
  const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  if (!isObject(list)) return { refusals: [`${path}: not a JSON object`] };
  const unknown = (entry, keys, name) => {
    for (const key of Object.keys(entry))
      if (!keys.includes(key)) refusals.push(`${name}: unknown key "${key}"`);
  };
  unknown(list, ["branch", "title", "by", "order", "adopt", "changes"], "the list");
  if (typeof list.branch !== "string" || !BRANCH.test(list.branch))
    refusals.push(`"branch" is not integration/<owner>-<n>: ${JSON.stringify(list.branch)}`);
  for (const key of ["title", "by"])
    if (!oneLine(list[key])) refusals.push(`"${key}" is not one non-empty line`);
  if (list.adopt !== undefined && !oneLine(list.adopt))
    refusals.push('"adopt" is not one non-empty line');
  if (!Array.isArray(list.changes) || list.changes.length === 0) {
    refusals.push('"changes" is not a non-empty list');
    return { refusals };
  }
  const changes = [];
  list.changes.forEach((entry, index) => {
    const name = `change ${index + 1}`;
    if (!isObject(entry)) {
      refusals.push(`${name}: not an object`);
      return;
    }
    if (entry.pull === undefined && entry.branch !== undefined) {
      refusals.push(
        `${name}: a change is listed by its pull request ("pull"), which land closes; open one for ${entry.branch}`,
      );
      return;
    }
    unknown(entry, ["pull", "head", "approval", "reviewed", "replayed", "evidence"], name);
    if (typeof entry.head !== "string" || !SHA.test(entry.head))
      refusals.push(`${name}: "head" is not a full lowercase commit SHA`);
    for (const key of ["reviewed", "replayed"])
      if (entry[key] !== undefined && (typeof entry[key] !== "string" || !SHA.test(entry[key])))
        refusals.push(`${name}: "${key}" is not a full lowercase commit SHA`);
    if (!(unapproved && entry.approval === undefined) && !oneLine(entry.approval))
      refusals.push(`${name}: "approval" is not one non-empty line`);
    if (!Number.isInteger(entry.pull) || entry.pull < 1)
      refusals.push(`${name}: "pull" is not a pull request number`);
    if (entry.evidence !== undefined && !(oneLine(entry.evidence) && isAbsolute(entry.evidence)))
      refusals.push(`${name}: "evidence" is not one line naming an absolute path`);
    changes.push({ ...entry, key: `#${entry.pull}` });
  });
  if (list.order === undefined ? step === "land" : !oneLine(list.order))
    refusals.push('"order" is not one non-empty line');
  for (const field of ["key", "head"]) {
    const seen = new Set();
    for (const change of changes) {
      if (seen.has(change[field])) refusals.push(`${change[field]} is listed twice`);
      seen.add(change[field]);
    }
  }
  return { list, changes, refusals };
}

/**
 * Fetches `ref`; returns the commit the forge names, or null when it has no such ref. FETCH_HEAD stays as it was: a
 * lander may hold a fetch there to merge. A fetch that fails `FETCH_TRIES` times throws, with git's status and
 * first error line.
 */
function fetchRef(ctx, ref) {
  // read again once when the ref moved between the fetch and the read
  for (let tries = 0; tries < 2; tries++) {
    if (!fetched(ctx, ref)) return null;
    const sha = remoteAt(ctx, ref);
    if (sha === undefined) return null;
    if (present(ctx, sha)) return sha;
  }
  throw new GitError(`${ref} on ${ctx.remote} moved while it was fetched: run again`);
}

/** Fetches `ref`: true, or false when the forge has no such ref (`ls-remote --exit-code`'s 2), which is not retried. */
function fetched(ctx, ref) {
  let missing = false;
  const run = tried(
    () => ctx.spawn([...FETCH, ctx.remote, ref]),
    ctx.pause,
    () => (missing = ctx.spawn(["ls-remote", "--exit-code", ctx.remote, ref]).status === 2),
  );
  if (run.status === 0) return true;
  if (missing) return false;
  const said = (run.stderr ?? "")
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim();
  const last =
    run.error !== undefined
      ? `git did not start: ${run.error.message}`
      : `${run.status === null ? `signal ${run.signal}` : `exit ${run.status}`}: ${said ?? "no message"}`;
  throw new GitError(
    `cannot fetch ${ref} from ${ctx.remote}: git fetch failed ${FETCH_TRIES} times; the last: ${last}`,
  );
}

/**
 * Fetches the head of each of `changes` that is not here. One that is here needs none: a fetch takes Git seconds in a
 * clone of many refs, also when it brings nothing.
 */
function fetchHeads(ctx, changes) {
  const refs = changes
    .filter(({ head }) => !present(ctx, head))
    .map(({ pull }) => `refs/pull/${pull}/head`);
  // (together, unless one of them fails or is not there)
  if (refs.length > 1 && ctx.spawn([...FETCH, ctx.remote, ...refs]).status === 0) return;
  for (const ref of refs) fetchRef(ctx, ref);
}

function fetchMain(ctx) {
  const main = fetchRef(ctx, "refs/heads/main");
  if (main === null) throw new GitError(`${ctx.remote} has no main`);
  return main;
}

async function tryGet(ctx, path) {
  try {
    return { data: (await forgeRequest(ctx.forge, ctx.fetch, "GET", path)).data };
  } catch (error) {
    if (error instanceof ForgeError) return { error: error.message };
    throw error;
  }
}

/**
 * Reads `change`'s pull request into it: its data, title, closing references and Rounds count. Returns the forge's
 * error, or nothing.
 */
async function readChange(ctx, change) {
  const pull = await tryGet(ctx, `/pulls/${change.pull}`);
  if (pull.error !== undefined) return pull.error;
  const { data } = pull;
  change.pullData = data;
  // an approved change may keep CI's work-in-progress prefix until it lands, so it has no run of its own (#3248)
  change.title = data.title.replace(DRAFT_PREFIX, "");
  change.closes = closes(data.body ?? "");
  change.rounds = roundsOf(data.body);
  change.branch = headName(data);
  return undefined;
}

/** The NUMBERS in the files `paths` at the commit `rev`, each `{ path, name, value, note }`, with what is behind the `;`. */
function numbersAt(ctx, rev, paths) {
  if (paths.length === 0) return [];
  // (what a person's Git settings can add to a line, off)
  const plain = ["--no-line-number", "--no-column", "--no-color"];
  const args = ["--literal-pathspecs", "grep", "-zE", ...plain, NUMBERS, rev, "--", ...paths];
  const found = ctx.spawn(args);
  // (1: none)
  if (found.status !== 0 && found.status !== 1)
    throw new GitError(`git ${args.slice(1, 8).join(" ")}: ${(found.stderr ?? "").trim()}`);
  const line = /^[^:]+:([^\0]+)\0(?:export )?const (\w+) = (\d+);(.*)$/gmu;
  return [...found.stdout.matchAll(line)].map(([, path, name, value, note]) => ({
    path,
    name,
    value: Number(value),
    note,
  }));
}

/**
 * Checks each change against the forge and `main`: its pull request and approval, its head, the paths it touches.
 * Fills in each change's pull request (readChange), author and `overLimit` (`roundsOverLimit` of its own files);
 * returns the refusals, a path that two changes touch (none of `LINE_LISTS`: `build` refuses a conflict there) with
 * whether they conflict there, by `stacks()` (`stackOrder`) if given.
 */
async function inspect(ctx, changes, main, stacks) {
  const refusals = [];
  const owners = new Map();
  const read = await atOnce(changes, async (change) => {
    const error = await readChange(ctx, change);
    // (only check and assemble's dry run and --local read a change without an approval, readList, and each names it)
    if (error !== undefined || change.approval === undefined) return { error };
    const what = `${change.key}: the approval`;
    return { approval: await commentAt(ctx, change.approval, what, change.head) };
  });
  fetchHeads(
    ctx,
    changes.filter((_, index) => read[index].error === undefined),
  );
  for (const [index, change] of changes.entries()) {
    const { key, head } = change;
    const { error, approval } = read[index];
    if (error !== undefined) {
      refusals.push(`${key}: ${error}`);
      continue;
    }
    const { pullData: data } = change;
    if (data.state !== "open") refusals.push(`${key} is ${data.merged ? "merged" : data.state}`);
    // In a stack a pull request may build on one listed before it, the base it is retargeted from after that one lands.
    const stackBases = changes.slice(0, index).map((earlier) => earlier.branch);
    if (data.base?.ref !== "main" && !stackBases.includes(data.base?.ref))
      refusals.push(
        `${key}'s base is ${data.base?.ref}, neither main nor the branch of a pull request listed before it`,
      );
    if (data.head?.sha !== head)
      refusals.push(`${key}'s head is ${data.head?.sha}, not the listed ${head}`);
    if (approval !== undefined) {
      change.approvalUrl = approval.comment?.html_url;
      if (approval.refusal !== undefined) refusals.push(approval.refusal);
      else if (approval.on !== change.pull)
        refusals.push(`${key}: the approval is a comment on ${approval.where}, not on ${key}`);
      else if (!namesHead(approval.comment.body ?? "", head))
        refusals.push(`${key}: the approval does not name the head ${head}`);
    }
    if (change.rounds === undefined) refusals.push(`${key}: its body has no "Rounds: N" line`);
    if (!present(ctx, head)) {
      const ref = `refs/pull/${change.pull}/head`;
      refusals.push(`${key}: no commit ${head} here or at ${ref} on the forge`);
      continue;
    }
    if (ctx.spawn(["merge-base", "--is-ancestor", head, main]).status === 0) {
      refusals.push(`${key}: the head ${head} is already in main`);
      continue;
    }
    change.author = ctx.git(["log", "-1", "--format=%an%x00%ae", head]).split("\0");
    const base = ctx.git(["merge-base", main, head]);
    const paths = ctx.git(["diff", "--name-only", "--no-renames", "-z", base, head]).split("\0");
    // (the change's own files, as `build` squashes it: from its stack's base, else from main; a stack base it
    // refuses is build's refusal)
    const lower = headBelow(ctx, changes, index);
    const stack = lower === undefined ? {} : stackBase(ctx, main, head, lower);
    const own =
      stack.base === undefined
        ? paths
        : ctx.git(["diff", "--name-only", "--no-renames", "-z", stack.base, head]).split("\0");
    change.overLimit = stack.refusal === undefined ? roundsOverLimit(data.body, own) : null;
    // (against the change's own base, as build squashes it: a stacked change builds on the number below it)
    const ownBase = stack.base ?? base;
    const numbered = own.filter((path) => NUMBERED.some((folder) => path.startsWith(`${folder}/`)));
    const atHead = numbersAt(ctx, head, numbered);
    // (few changes hold such a number)
    const holding = [...new Set(atHead.map(({ path }) => path))];
    const [before, onMain] = [ownBase, main].map((rev) => numbersAt(ctx, rev, holding));
    for (const { path, name, value: to, note } of atHead) {
      const [was, landed] = [before, onMain].map((numbers) =>
        numbers.find((each) => each.path === path && each.name === name),
      );
      const [from, now] = [was?.value, landed?.value];
      const isSame = (other) => other?.value === to && other.note === note;
      const isBack = from !== undefined && to < from;
      // (main's own, note and all: that of a change this one was stacked on)
      if (isSame(was) || (note && isSame(landed) && !isBack)) continue;
      // a number only rises: past main's value, and past the one it builds on
      const isTaken = (now !== undefined && now >= to) || isBack;
      if (!isTaken && (!was || (/^ \/\/ #\d+$/u.test(note) && note !== was.note))) continue;
      const next = isTaken ? Math.max(now ?? 0, from ?? 0) + 1 : to;
      refusals.push(
        `${key} ${from === undefined ? "introduces" : `moves ${name} from ${from} to`} ` +
          `${from === undefined ? `${name} at ${to}` : to}` +
          (isTaken
            ? `, but main has ${now ?? "none"}${from === undefined ? "" : ` and it builds on ${from}`}`
            : " without its own pull request or issue behind it") +
          `: write "= ${next}; // ${key}"` +
          (isTaken ? ", or, if it changes no format itself, merge main and keep main's line" : "") +
          ` (${path})`,
      );
    }
    for (const path of paths) {
      if (path === "" || Object.hasOwn(LINE_LISTS, path)) continue;
      const other = owners.get(path);
      // A change stacked on another of the list was built and checked on top of it, so it may touch its files.
      if (other !== undefined && !isAncestor(ctx, other.head, head))
        refusals.push(
          `${other.key} and ${key} both touch ${path}` +
            (stacks?.().atPath(other.key, key, path) ?? ""),
        );
      else owners.set(path, { key, head });
    }
  }
  return refusals;
}

/**
 * The comment at `address` (…#issuecomment-<id>) and the number of the issue or pull request it is on (`where`, its
 * address), or a refusal that begins with `what`. Given `head`, an approval's, a submitted review of that head too.
 */
async function commentAt(ctx, address, what, head) {
  const id = /#issuecomment-(\d+)$/u.exec(address)?.[1];
  if (id === undefined)
    return { refusal: `${what} is not a comment's address (…#issuecomment-<id>)` };
  const read = await tryGet(ctx, `/issues/comments/${id}`);
  if (read.error !== undefined) return { refusal: `${what}: ${read.error}` };
  // (Forgejo answers a review's address, …#issuecomment-<id>, with no comment: 204 and no body)
  if (read.data === null || typeof read.data !== "object")
    return head === undefined
      ? {
          refusal: `${what} ${address} is no comment (a review's address?): post it as a comment and name that`,
        }
      : reviewAt(ctx, address, id, what, head);
  const where = read.data.pull_request_url || read.data.issue_url || "nothing";
  const on = Number(/\/(?:pulls|issues)\/(\d+)$/u.exec(where)?.[1]);
  return { comment: read.data, on, where };
}

/**
 * The review at `address`, a pull request's …#issuecomment-<id>, as `commentAt` gives a comment: one submitted
 * (`COMMENT` or `APPROVED`), not dismissed, of `head`; or a refusal.
 */
async function reviewAt(ctx, address, id, what, head) {
  const where = /^(.*\/pulls\/(\d+))#issuecomment-\d+$/u.exec(address);
  if (where === null) return { refusal: `${what} ${address} is no comment` };
  let reviews;
  try {
    reviews = await forgeList(ctx.forge, ctx.fetch, `/pulls/${where[2]}/reviews`);
  } catch (error) {
    if (error instanceof ForgeError) return { refusal: `${what}: ${error.message}` };
    throw error;
  }
  const review = reviews.find(
    (each) => typeof each?.html_url === "string" && each.html_url.endsWith(`#issuecomment-${id}`),
  );
  if (typeof review?.body !== "string")
    return { refusal: `${what} ${address} is neither a comment nor a review of #${where[2]}` };
  if (review.state !== "COMMENT" && review.state !== "APPROVED")
    return {
      refusal: `${what} ${address} is a review in state ${review.state}, not COMMENT or APPROVED`,
    };
  if (review.dismissed === true) return { refusal: `${what} ${address} is a dismissed review` };
  if (review.commit_id !== head)
    return {
      refusal: `${what} ${address} is a review of ${review.commit_id}, not of the head ${head}`,
    };
  return { comment: review, on: Number(where[2]), where: where[1] };
}

/**
 * LIST's "order" comment, when the forge has it, and why it is no landing order for its changes: a comment on one of
 * their pull requests naming each head. `{ comment?, refusals }`.
 */
async function readOrder(ctx, list, changes) {
  if (list.order === undefined) return { refusals: [] };
  const order = await commentAt(ctx, list.order, "the order");
  if (order.refusal !== undefined) return { refusals: [order.refusal] };
  const { comment } = order;
  if (!changes.some((change) => change.pull === order.on))
    return {
      comment,
      refusals: [`the order is a comment on ${order.where}, not on a pull request of the list`],
    };
  const refusals = changes
    .filter((change) => !namesHead(comment.body ?? "", change.head))
    .map((change) => `the order does not name ${change.key}'s head ${change.head}`);
  return { comment, refusals };
}

/**
 * The comments and reviews on `change`'s pull request written or edited since the order `comment`, each with its time,
 * author and first line, to read for an owner's hold: the forge cannot tell the owner's from an agent's (one account).
 */
async function sinceOrder(ctx, change, comment) {
  const from = Date.parse(comment.created_at ?? "") || 0;
  let items;
  try {
    const { data } = await forgeRequest(
      ctx.forge,
      ctx.fetch,
      "GET",
      `/issues/${change.pull}/comments`,
    );
    items = await commentsAndReviews(ctx.forge, ctx.fetch, change.pull, data ?? [], true);
  } catch (error) {
    if (!(error instanceof ForgeError)) throw error;
    return { lines: [`since the order: not read: ${error.message}`], failed: true };
  }
  const time = (at) => Date.parse(at ?? "") || 0;
  const later = items.filter(
    (item) => item.comment !== comment.id && Math.max(time(item.at), time(item.updated)) >= from,
  );
  if (later.length === 0)
    return { lines: ["since the order: no comment or review"], failed: false };
  return {
    lines: [
      `since the order: ${later.length}, read each for an owner's hold:`,
      ...later.map(
        (item) =>
          `  ${item.at}${time(item.updated) >= from && time(item.at) < from ? ` (edited ${item.updated})` : ""} ` +
          `${item.user?.login ?? "?"} ${item.head}: ${oneLineOf(item.body)}`,
      ),
    ],
    failed: false,
  };
}

/** `text`'s first non-empty line, cut to 120 characters. */
const oneLineOf = (text) => {
  const line = (text ?? "").split("\n").find((each) => each.trim() !== "") ?? "";
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
};

/**
 * The screens of a landing (#7503; `commits` on `main`, in order), as USAGE's check describes them; with `submit`,
 * missing pictures are asked of the queue. `lines` and `reports` (where its rows change and it may land: `{ text,
 * unseen }`, what its pull request is told, and whether the owner sees it only then) go per change; `job` takes missing
 * pictures, `coming` is the refusal that says only that, `parted` that of the pictures there that differ.
 */
async function screensOf(ctx, list, changes, commits, main, submit) {
  // (each commit's approved set is some seventy files, nearly all the same as the one's before it: each read once)
  const git = (args, input) => {
    if (args[0] !== "cat-file" || args[1] !== "blob") return ctx.git(args, {}, input);
    if (!ctx.blobs.has(args[2])) ctx.blobs.set(args[2], ctx.git(args));
    return ctx.blobs.get(args[2]);
  };
  const tip = commits.at(-1);
  const refusals = [];
  const lines = [];
  const reports = [];
  const before = commits.map((sha) => listAt(git, `${sha}^`));
  const rows = commits.map((sha, index) => changedRows(before[index], listAt(git, sha)));
  const files = commits.map((sha) =>
    git(["diff", "--name-only", "--no-renames", "-z", `${sha}^`, sha])
      .split("\0")
      .filter((path) => path !== "" && changesScreens(path)),
  );
  const touched = files.map((paths, index) => rows[index].length > 0 || paths.length > 0);
  const touches = touched.includes(true);
  if (!touches || (listAt(git, main) === null && listAt(git, tip) === null)) {
    const why = touches
      ? "not judged: main has no approved set"
      : "no Playroom file changes, so no pictures (the owner, 2026-12-21)";
    return {
      lines: changes.map(() => `screens: ${why}`),
      landing: `screens: ${why}`,
      refusals,
      reports,
    };
  }
  const inputs = inputKey(git, tip);
  const whole = (run) => run !== undefined && !Object.values(run.pictures).includes(null);
  let result = readResult(ctx.screens, inputs);
  // (the owner, 2026-12-21: where one change of the list is judged, its review's run stands for what lands while each
  // of its pictures is an approved row that lands, rather than picturing again because main moved since)
  let reviewed;
  if (!whole(result) && touched.filter(Boolean).length === 1) {
    const change = changes[touched.indexOf(true)];
    const run = headRun(git, ctx.screens, change.head);
    const parts = whole(run) ? outstanding(ctx.screens, run, listAt(git, tip)) : undefined;
    if (parts?.names.length === 0) [result, reviewed] = [run, change];
  }
  if (!whole(result)) result = picturesOf(ctx, list, main, tip, inputs, submit) ?? result;
  const differing = (names, page) =>
    `what lands: ${names.length} pictures differ from its approved rows (${names.join(", ")}): ` +
    `${page}; the change that alters them records them: screens.mjs run --pull N, then record --pull N ` +
    `in a checkout of its head, or each change of the list alone where they differ only together`;
  let page;
  let job;
  let coming;
  let parted;
  if (result?.why !== undefined) {
    refusals.push(`what lands: ${result.why}`);
    job = result.job;
    if (job !== undefined) {
      coming = `what lands: ${result.why}`;
      // (a set that lacks a state, which the queue takes again)
      const some = readResult(ctx.screens, inputs);
      const { names } = some ? outstanding(ctx.screens, some, listAt(git, tip)) : { names: [] };
      if (names.length > 0) parted = differing(names, some.page);
    }
    result = undefined;
  } else if (result === undefined)
    refusals.push(
      `what lands has no pictures (picture inputs ${inputs.slice(0, 12)}): integration.mjs check LIST asks them of the queue`,
    );
  else {
    // (the pairs the owner sees: against main's set, which a reused run may not have been compared with)
    const shown = landingPage(ctx.screens, result, listAt(git, main), main);
    page = shown.page;
    const { names, failed } = outstanding(ctx.screens, result, listAt(git, tip));
    if (failed.length > 0)
      refusals.push(
        `what lands: ${failed.length} states not pictured (${failed.join(", ")}): ${page}; check LIST takes them again`,
      );
    if (names.length > 0) refusals.push(differing(names, page));
    if (shown.missing.length > 0)
      refusals.push(
        `what lands: the page lacks main's approved pictures of ${shown.missing.join(", ")}, not kept on this host: ${page}`,
      );
  }
  for (const [index, change] of changes.entries()) {
    if (rows[index].length === 0) {
      lines.push("screens: no approved row changes");
      reports.push(undefined);
      continue;
    }
    const altered = touchesApproved(rows[index], before[index], before[0]);
    const added = count(rows[index].length - altered.length, "new picture");
    if (altered.length === 0) {
      lines.push(
        `screens: ${added}, no approved one changed: a new design needs the owner's look at its prototype, which this ` +
          "does not check",
      );
      reports.push({
        text: `Screens: ${added}, no approved one changed; the owner sees them now`,
        unseen: true,
      });
      continue;
    }
    const changed =
      `${count(altered.length, "approved picture")} change (${altered.join(", ")})` +
      (altered.length === rows[index].length ? "" : `, ${added}`);
    // (a Forgejo issue's comments come in one reply, as sinceOrder reads them)
    const comments = await forgeRequest(
      ctx.forge,
      ctx.fetch,
      "GET",
      `/issues/${change.pull}/comments`,
    );
    const items = await commentsAndReviews(
      ctx.forge,
      ctx.fetch,
      change.pull,
      comments.data ?? [],
      true,
    );
    const found = new Set(items.map((item) => screensLine(item.body, change.head)));
    const decision = [...found].find((by) => by?.startsWith(`${repositoryUrl(ctx.forge)}/`));
    // (what else than a pictured script can have changed the screens)
    const others = files[index].filter((path) => {
      if (path !== JOURNEYS) return !/^tests\/fixtures\/packages\/.*\.tease$/u.test(path);
      const [was, is] = [`${commits[index]}^`, commits[index]].map((rev) =>
        withoutScripts(git(["show", `${rev}:${path}`])),
      );
      return was !== is;
    });
    if (found.has("owner")) {
      lines.push(`screens: ${changed}; the owner approved them`);
      reports.push({
        text: "Screens: its approved pictures changed (approved by the owner)",
        unseen: false,
      });
    } else if (found.has("repair")) {
      const broken = "a visible break on main, repaired: the pairs go to the owner";
      lines.push(`screens: ${changed}; ${broken} after landing`);
      reports.push({
        text: `Screens: its approved pictures changed (${broken} now)`,
        unseen: true,
      });
    } else if (decision !== undefined && files[index].length > 0 && others.length === 0) {
      const spelled = `only the pictured script's spelling, by the owner's decision ${decision}`;
      lines.push(`screens: ${changed}; ${spelled}`);
      reports.push({ text: `Screens: its approved pictures changed (${spelled})`, unseen: false });
    } else {
      const old = items.some((item) => /^[*_\s]*Screens: small\b/imu.test(item.body ?? ""));
      const why =
        `${changed}; it lands once ${change.key} carries the line that fits. ` +
        `"Owner decision: screens approved at ${change.head}": the owner saw this change of an approved screen, ` +
        `which even a small touch needs before it lands. ` +
        `"Screens: visibly broken on main, repaired at ${change.head}", the coordinator's: main's screen is broken ` +
        `for anybody who looks, and the change repairs only that.` +
        ` "Screens: script text only, by <address of the owner's decision>, at ${change.head}", the coordinator's: ` +
        `in each pair only the pictured script is spelled anew, as the owner decided for the language.` +
        (decision === undefined
          ? ""
          : ` That line does not count here: the change ${others.length > 0 ? `changes more than pictured scripts (${others.join(", ")})` : "changes no pictured script"}, ` +
            "so it needs the owner's look.") +
        (old ? ` Its line "Screens: small, …" no longer counts (owner, 2026-12-23).` : "");
      refusals.push(`${change.key}: ${why}`);
      lines.push(`screens: ${why}`);
      reports.push(undefined);
    }
  }
  const landing =
    result !== undefined
      ? `screens of what lands: ${reviewed === undefined ? "pictured" : `the pictures of ${reviewed.key}'s review at ${short(reviewed.head)}, taken`} ` +
        `by queue job ${result.job}, against main ${short(main)}: ${page}`
      : "screens of what lands: none taken";
  return { lines, landing, refusals, reports, page, job, coming, parted };
}

/**
 * The pictures' result for `tip` (inputs `inputs`): the newest queue job of this landing check, by submission (the
 * queue lists by state: #7589), that ended with every state pictured; a newer one that pictured fewer (a timeout)
 * is no reading, so an older whole set stands. Else `{ why, job }`: why there is none yet and the job that takes them,
 * newly queued where none runs; without `submit`, undefined there, or only why where one that ended took none.
 */
function picturesOf(ctx, list, main, tip, inputs, submit) {
  const campaign = `landing-screens-${list.branch.replace(/^integration\//u, "")}`;
  const name = `screens-${inputs.slice(0, 12)}`;
  const listed = spawnSync(
    ctx.env.SX_JOB || "sx-job",
    [
      "status",
      "--campaign",
      campaign,
      "--owner",
      "landing-check",
      "--json",
      "--fields",
      "id,name,state,submitted",
    ],
    { cwd: ctx.cwd, env: ctx.env, encoding: "utf8" },
  );
  let jobs = [];
  try {
    jobs = listed.status === 0 ? JSON.parse(listed.stdout) : [];
  } catch {
    jobs = [];
  }
  const git = (args, input) => ctx.git(args, {}, input);
  let again = "";
  let running;
  const newest = jobs
    .filter((job) => job?.name === name)
    .toSorted((a, b) => (b.submitted ?? 0) - (a.submitted ?? 0));
  for (const { id, state } of newest) {
    let job;
    try {
      job = jobOf(id, ctx.env, ctx.cwd);
    } catch {
      continue;
    }
    if (ctx.spawn(["cat-file", "-e", `${job.commit}^{commit}`]).status !== 0) continue;
    if (inputKey(git, job.commit) !== inputs) continue;
    if (!["done", "failed", "cancelled"].includes(state)) {
      running ??= id;
      continue;
    }
    if (job.out === undefined || !existsSync(`${job.out}/pictures.json`)) {
      again ||= `queue job ${id} (${state}) left no pictures; `;
      continue;
    }
    try {
      const result = compareRun({
        git,
        store: ctx.screens,
        out: job.out,
        job: id,
        main: job.main,
        commit: job.commit,
      });
      const failed = Object.keys(result.pictures).filter((name) => result.pictures[name] === null);
      if (failed.length === 0) return result;
      again ||= `queue job ${id} did not picture ${failed.join(", ")}; `;
    } catch (error) {
      again ||= `queue job ${id} took no whole set (${error.message}); `;
    }
  }
  if (running !== undefined)
    return {
      why: `${again}its pictures, queue job ${running}, have not ended: check again once they have`,
      job: running,
    };
  if (!submit)
    return again === ""
      ? undefined
      : { why: `${again}integration.mjs check LIST asks the queue for them again` };
  try {
    const id = submitPictures(
      ctx.env,
      { owner: "landing-check", campaign, name, main, commit: tip },
      ctx.cwd,
    );
    return {
      why: `${again || "no pictures yet: "}queue job ${id} takes them; check again once it has ended`,
      job: id,
    };
  } catch (error) {
    return { why: `${again || "no pictures, and "}the queue took no job: ${error.message}` };
  }
}

/** The last head listed before `index` that `changes[index]`'s head descends from: the change it is stacked on. */
function headBelow(ctx, changes, index) {
  return changes
    .slice(0, index)
    .map((change) => change.head)
    .findLast((earlier) => isAncestor(ctx, earlier, changes[index].head));
}

/** The tree of `head` squashed onto `tip` (from the stack base of `below`, the head below, if any), or why not. */
function squashTree(ctx, tip, head, below) {
  const from = below === undefined ? {} : stackBase(ctx, tip, head, below);
  return from.refusal === undefined ? mergeTree(ctx, tip, head, from.base) : from;
}

/** Why `change` cannot land on `tip`, from what `squashTree` gave, as `build` and `land` refuse it; or undefined. */
function squashRefusal(ctx, tip, change, { tree, conflicts, refusal }) {
  if (refusal !== undefined) return `${change.key}: ${refusal}`;
  if (conflicts !== undefined)
    return `${change.key} does not merge onto main cleanly: ${conflicts.join(", ")}`;
  return staleOldest(ctx, tip, change, tree);
}

/**
 * The refusal of `tree`, `change` as it lands on `tip`, where it moves the oldest interface level to another than its
 * level; or undefined. One rebased over a change that raised the level alone can take the next level and leave the oldest
 * at that change's, whose code then loads and stops midway (#9492).
 */
function staleOldest(ctx, tip, change, tree) {
  const [before, after] = [tip, tree].map((rev) =>
    Object.fromEntries(numbersAt(ctx, rev, [INTERFACE]).map(({ name, value }) => [name, value])),
  );
  const { OLDEST_RUNTIME_ABI: oldest, RUNTIME_ABI: level } = after;
  if (oldest === undefined || oldest === before.OLDEST_RUNTIME_ABI || oldest === level)
    return undefined;
  return (
    `${change.key}: OLDEST_RUNTIME_ABI becomes ${oldest} while RUNTIME_ABI is ${level}: a change that moves the ` +
    `oldest level leaves it at the new one: set it to ${level} (${INTERFACE})`
  );
}

/**
 * The branch's commits on `main`: each change squashed onto the one before; on a refusal, those built before it.
 * `stamps[i]`, if given, sets the committer and dates of the i-th commit (heldChain).
 */
function build(ctx, changes, main, stamps = []) {
  let tip = main;
  const commits = [];
  for (const [index, change] of changes.entries()) {
    // A change stacked on an earlier one of the list adds what it holds beyond that one's head and the main it holds.
    const below = headBelow(ctx, changes, index);
    const squash = squashTree(ctx, tip, change.head, below);
    const refused = squashRefusal(ctx, tip, change, squash);
    if (refused !== undefined) return { refusal: refused, commits };
    const { tree } = squash;
    if (tree === ctx.git(["rev-parse", `${tip}^{tree}`]))
      return { refusal: `${change.key} changes nothing on main`, commits };
    const subject = `${change.title} (#${change.pull})`;
    // its commits' bodies under the subject, oldest first, so `git log` on main keeps each change's reason (#3204);
    // main's commits a stacked head merged in are not its own
    const bodies = ctx
      .git([
        "log",
        "--reverse",
        "--format=%b",
        change.head,
        `^${tip}`,
        ...(below === undefined ? [] : [`^${below}`]),
      ])
      .trim();
    const [name, email] = change.author;
    // on stdin: a body may pass the 128 KiB one argument may hold (E2BIG; a ledger's 161 KB, #3238)
    tip = ctx.git(
      ["commit-tree", tree, "-p", tip, "-F", "-"],
      { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, ...stamps[index] },
      bodies ? `${subject}\n\n${bodies}\n` : `${subject}\n`,
    );
    commits.push({ change, sha: tip, subject });
  }
  return { commits, tip };
}

function pullBody(list, commits) {
  const lines = [
    "## Problem",
    "",
    commits.length === 1
      ? "One approved change lands through an integration pull request."
      : `${commits.length} approved changes land together: one CI run, and \`main\` moves once.`,
    "",
    "## Change",
    "",
    "Each change is one commit on this branch, squashed from its approved head, in merge order. On green the branch " +
      "merges with a merge commit, so each change stays one commit on `main`.",
    "",
  ];
  commits.forEach(({ change, sha }, index) => {
    lines.push(
      `${index + 1}. **#${change.pull}** "${change.title}": commit \`${sha}\`, head \`${change.head}\`, ` +
        `approved in ${change.approvalUrl}`,
    );
  });
  const closing = [...new Set(commits.flatMap(({ change }) => change.closes))];
  lines.push(
    "",
    "## Scope",
    "",
    'Nothing but these commits. After the merge each included pull request is closed with "Landed in" this one.',
  );
  if (closing.length > 0) lines.push("", ...closing.map((issue) => `Closes #${issue}`));
  lines.push(
    "",
    "## Verification",
    "",
    "Each commit is its approved head merged onto the commit before it (`git merge-tree`), and no two changes touch " +
      "one path unless the later one is stacked on the earlier or the path is a list with a check of its own. The full " +
      "check is this pull request's CI.",
    "",
    `Rounds: ${Math.max(...commits.map(({ change }) => change.rounds))} (the most of its changes')`,
    "",
    `Assembled with \`tools/issues/integration.mjs\` by ${list.by}.`,
    "",
  );
  return lines.join("\n");
}

// The integration pull request's lines naming each change's pull request, landed commit and head (pullBody).
const LANDED_LINE =
  /^\d+\. \*\*#(\d+)\*\* .*: commit `([0-9a-f]{40})`, head `([0-9a-f]{40})`, approved in /gmu;
const recordsOf = (body) =>
  [...(body ?? "").matchAll(LANDED_LINE)].map(([, at, commit, from]) => ({
    pull: Number(at),
    commit,
    from,
  }));

const describe = (commits) => commits.map(({ sha, subject }) => `  ${sha} ${subject}\n`).join("");

/** The open pull request from this repository's `branch` into main, if any. */
export async function openPull(ctx, branch) {
  const open = await openPulls(ctx.forge, ctx.fetch);
  return open.find(
    (pull) => pull.head?.ref === branch && pull.base?.ref === "main" && fromHere(pull),
  );
}

/** The pull requests from `branch` of this repository into main, open or closed, oldest first. */
async function pullsFrom(ctx, branch) {
  const query = `state=all&base=main&head=${encodeURIComponent(branch)}`;
  return (await forgeList(ctx.forge, ctx.fetch, `/pulls?${query}`))
    .filter((pull) => headName(pull) === branch && pull.base?.ref === "main" && fromHere(pull))
    .sort((a, b) => a.number - b.number);
}

/** Pushes `tip` to the branch; `lease` is the branch's expected current commit, null for a new branch. */
function push(ctx, branch, tip, lease) {
  const ref = `refs/heads/${branch}`;
  const args = ["push", "-q", ctx.remote, `${tip}:${ref}`];
  if (lease !== null) args.splice(2, 0, `--force-with-lease=${ref}:${lease}`);
  ctx.git(args);
}

/**
 * The open pull request from the list's branch into main that a rerun takes over: its head the branch's tip, its
 * commits beyond main single-parent ones its body records, each of a change of the list, or, once `inspected`, the ones
 * LIST builds (heldChain: a push whose body rewrite failed). Returns {} without the branch, else { pull, tip }, { pull,
 * tip, held } or { refusal }.
 */
async function earlierRun(ctx, list, changes, main, inspected) {
  const { branch } = list;
  const tip = fetchRef(ctx, `refs/heads/${branch}`);
  if (tip === null) return {};
  const refuse = (why) => ({ refusal: `${branch} already exists on the forge${why}` });
  const pulls = await pullsFrom(ctx, branch);
  const pull = pulls.find((each) => each.state === "open");
  if (pull === undefined) {
    const landed = pulls.findLast((each) => each.merged);
    return refuse(
      landed === undefined
        ? " without an open pull request from it into main: delete it if nothing on it is needed, or name " +
            "another branch in LIST"
        : `, and #${landed.number} from it is merged: integration.mjs cleanup LIST deletes it`,
    );
  }
  const number = `#${pull.number}`;
  if (pull.head?.sha !== tip)
    return refuse(
      ` at ${tip}, not ${number}'s head ${pull.head?.sha}: see what was pushed to it, and run again once ` +
        `${number}'s head is the branch's tip`,
    );
  const commits = ctx
    .git(["rev-list", "--reverse", "--first-parent", `${main}..${tip}`])
    .split("\n")
    .filter(Boolean);
  const records = recordsOf(pull.body);
  // a second parent would bring commits the rebuild drops
  const recorded =
    commits.length > 0 &&
    commits.join(" ") === records.map((each) => each.commit).join(" ") &&
    commits.every(
      (sha) => ctx.git(["rev-list", "--parents", "-n", "1", sha]).split(" ").length === 2,
    );
  if (!recorded) {
    const held = inspected ? heldChain(ctx, changes, commits) : undefined;
    if (held !== undefined) return { pull, tip, held };
    return refuse(
      `, and its commits beyond main are neither the ones ${number}'s body records nor the ones LIST builds: ` +
        `close ${number} and delete the branch if nothing on it is needed, then run again`,
    );
  }
  const listed = new Set(changes.map((change) => change.pull));
  const others = records.filter((each) => !listed.has(each.pull)).map((each) => `#${each.pull}`);
  if (others.length > 0)
    return refuse(
      `, and ${number} holds ${others.join(", ")}, which LIST does not: list them, or drop them from ` +
        `${number} first (integration.mjs drop)`,
    );
  return { pull, tip };
}

/**
 * `commits`, the branch's beyond main, when they are what build makes of LIST on the main they hold: built again
 * there with each one's committer and dates, the same commits, by name, so byte for byte (a build refusal is none).
 */
function heldChain(ctx, changes, commits) {
  const below =
    commits.length === 0 ? undefined : ctx.spawn(["rev-parse", "--verify", "-q", `${commits[0]}^`]);
  if (below?.status !== 0) return undefined;
  const stamps = commits.map((sha) => {
    const [name, email, committed, authored] = ctx
      .git(["log", "-1", "--date=raw", "--format=%cn%x00%ce%x00%cd%x00%ad", sha])
      .split("\0");
    return {
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: email,
      // with "@", Git takes a raw date of few digits too ("0 +0000" alone is an invalid date)
      GIT_COMMITTER_DATE: `@${committed}`,
      GIT_AUTHOR_DATE: `@${authored}`,
    };
  });
  let built;
  try {
    built = build(ctx, changes, below.stdout.trim(), stamps);
  } catch (error) {
    // a stamp Git does not take again is no commit build reproduces
    if (error instanceof GitError) return undefined;
    throw error;
  }
  const same =
    built.refusal === undefined &&
    built.commits.map(({ sha }) => sha).join(" ") === commits.join(" ");
  return same ? commits : undefined;
}

/** The line of `assemble` that names the queue job of the pictures land will judge. */
const picturesAsked = (job) =>
  `the pictures of what lands, queue job ${job}, have not ended: land judges them\n`;
/** That job, in what `assemble` said. */
export const askedPictures = (said) =>
  /^the pictures of what lands, queue job (\S+), have not ended/mu.exec(said)?.[1];

/**
 * What the screens of `commits`, which assemble pushes or has pushed, refuse, and the line it ends with, `asked`, where
 * their pictures are only not there yet: main can move between check, which asks the queue for them, and the turn.
 */
async function screensBeforePush(ctx, list, changes, commits, main) {
  // (not --dry-run, which land-chain runs before check, whose run asks the queue for the pictures)
  if (ctx.dryRun) return { refusals: [], asked: "" };
  const { refusals, job, coming, parted } = await screensOf(
    ctx,
    list,
    changes,
    commits,
    main,
    true,
  );
  return {
    refusals: refusals.flatMap((why) => (why === coming ? (parted ?? []) : why)),
    asked: coming === undefined ? "" : picturesAsked(job),
  };
}

/**
 * What `built` of `changes` on `main` doubles in the accepted record (`doubledIn`), or else leaves wrong in its pointers
 * and index (`misplacedIn`); their reader is loaded for that alone.
 */
async function wrongRecord(ctx, changes, main, built) {
  if (ctx.spawn(["diff", "--quiet", main, built.tip, "--", RECORD]).status === 0) return [];
  let found;
  try {
    found = await import("../accepted-record/doubled.mjs");
  } catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
    return [
      "the list changes the accepted record, whose reader needs this checkout's packages: run pnpm install --offline --frozen-lockfile",
    ];
  }
  const own = built.commits.map(({ change: { key, head }, sha }, index) => {
    const below = headBelow(ctx, changes, index);
    const from =
      below === undefined
        ? ctx.git(["merge-base", main, head])
        : stackBase(ctx, `${sha}^`, head, below).base;
    return { key, head, from, sha };
  });
  const doubled = found.doubledIn(ctx, { main, tip: built.tip, changes: own });
  return doubled.length > 0
    ? doubled
    : found.misplacedIn(ctx, { main, tip: built.tip, changes: own });
}

async function assemble(ctx, list, changes) {
  const main = fetchMain(ctx);
  let order;
  const stacks = ctx.dryRun ? () => (order ??= stackOrder(ctx, changes, main)) : undefined;
  const refusals = await inspect(ctx, changes, main, stacks);
  if (stacks !== undefined)
    ctx.out.write(
      stacks()
        .lines.map((line) => `${line}\n`)
        .join(""),
    );
  const earlier = ctx.local
    ? {}
    : await earlierRun(ctx, list, changes, main, refusals.length === 0);
  if (earlier.refusal !== undefined) refusals.push(earlier.refusal);
  // (readList: in a dry run they refuse, but hide no reason that assemble finds once they are there; --local names the
  // approvals. A missing order refuses assemble itself too)
  const missing = changes
    .filter(({ approval }) => approval === undefined)
    .map(({ key }) => `${key}: no "approval" listed yet`);
  if (list.order === undefined && !ctx.local) missing.push('no "order" listed yet');
  if (refusals.length > 0) return { refusals: [...(ctx.local ? [] : missing), ...refusals] };
  if (earlier.held !== undefined) {
    const unadopted = unadoptable(ctx, list, main, earlier.tip);
    if (unadopted !== undefined) return { refusals: [...missing, unadopted] };
    if (missing.length > 0) return { refusals: missing };
    const { refusals, asked } = await screensBeforePush(ctx, list, changes, earlier.held, main);
    if (refusals.length > 0) return { refusals };
    const rewritten = await rewriteBody(ctx, list, changes, earlier);
    ctx.out.write(asked);
    return rewritten;
  }
  const built = build(ctx, changes, main);
  if (built.refusal !== undefined)
    return { refusals: [...(ctx.local ? [] : missing), built.refusal] };
  const wrong = await wrongRecord(ctx, changes, main, built);
  if (ctx.local && wrong.length > 0) return { refusals: wrong };
  if (ctx.local) {
    ctx.out.write(
      `${built.tip} on main ${main}, built here and not pushed:\n${describe(built.commits)}` +
        missing.map((line) => `${line}\n`).join(""),
    );
    return {};
  }
  // (after --local, which builds the landing replay's head before any head store can exist)
  const unadopted = unadoptable(ctx, list, main, built.tip);
  const refused = [...missing, ...wrong, ...(unadopted === undefined ? [] : [unadopted])];
  if (refused.length > 0) return { refusals: refused };
  const shas = built.commits.map(({ sha }) => sha);
  const screens = await screensBeforePush(ctx, list, changes, shas, main);
  if (screens.refusals.length > 0) return { refusals: screens.refusals };
  const { pull, tip } = earlier;
  const body = pullBody(list, built.commits);
  if (ctx.dryRun) {
    ctx.out.write(
      `would push ${list.branch} at ${built.tip} on main ${main}` +
        `${pull === undefined ? "" : ` over #${pull.number}'s head ${tip}`}:\n${describe(built.commits)}` +
        (pull === undefined
          ? `would open "${list.title}" into main:`
          : `would rewrite #${pull.number}'s title to "${list.title}" and its body:`) +
        `\n\n${body}`,
    );
    return {};
  }
  push(ctx, list.branch, built.tip, tip ?? null);
  let shown = pull;
  if (pull === undefined)
    shown = (
      await forgeRequest(ctx.forge, ctx.fetch, "POST", "/pulls", {
        head: list.branch,
        base: "main",
        title: list.title,
        body,
      })
    ).data;
  else
    await forgeRequest(ctx.forge, ctx.fetch, "PATCH", `/pulls/${pull.number}`, {
      title: list.title,
      body,
    });
  ctx.out.write(
    `${describe(built.commits)}#${shown.number} ${shown.html_url ?? `${repositoryUrl(ctx.forge)}/pulls/${shown.number}`}` +
      `${pull === undefined ? "" : `, rebuilt from ${tip}`}\n${screens.asked}`,
  );
  return {};
}

/** Rewrites the title and body of `pull`, whose head `tip` holds the commits LIST builds (earlierRun's `held`). */
async function rewriteBody(ctx, list, changes, { pull, tip, held }) {
  const commits = held.map((sha, index) => ({
    change: changes[index],
    sha,
    subject: `${changes[index].title} (#${changes[index].pull})`,
  }));
  const body = pullBody(list, commits);
  const what = `#${pull.number}'s title and body, for its head ${tip}, which holds LIST's commits`;
  if (ctx.dryRun) {
    ctx.out.write(`would rewrite ${what}, to "${list.title}" and:\n\n${body}`);
    return {};
  }
  await forgeRequest(ctx.forge, ctx.fetch, "PATCH", `/pulls/${pull.number}`, {
    title: list.title,
    body,
  });
  ctx.out.write(`${describe(commits)}rewrote ${what}; pushed nothing\n`);
  return {};
}

async function drop(ctx, list, changes, key, listPath) {
  const kept = changes.filter((change) => change.key !== key);
  if (kept.length === changes.length)
    return { refusals: [`no change ${key}; the changes: ${changes.map((c) => c.key).join(", ")}`] };
  if (kept.length === 0)
    return { refusals: [`${key} is the only change: close the pull request instead`] };
  const pull = await openPull(ctx, list.branch);
  if (pull === undefined)
    return { refusals: [`no open pull request from ${list.branch} into main`] };
  const main = fetchMain(ctx);
  const refusals = await inspect(ctx, kept, main);
  if (refusals.length > 0) return { refusals };
  const built = build(ctx, kept, main);
  if (built.refusal !== undefined) return { refusals: [built.refusal] };
  const wrong = await wrongRecord(ctx, kept, main, built);
  if (wrong.length > 0) return { refusals: wrong };
  const index = changes.findIndex((change) => change.key === key);
  const entries = list.changes.filter((_, at) => at !== index);
  if (ctx.dryRun) {
    ctx.out.write(
      `would push ${list.branch} at ${built.tip} on main ${main} (now ${pull.head.sha}):\n${describe(built.commits)}` +
        `would rewrite #${pull.number}'s body and drop ${key} from ${listPath}\n`,
    );
    return {};
  }
  push(ctx, list.branch, built.tip, pull.head.sha);
  await forgeRequest(ctx.forge, ctx.fetch, "PATCH", `/pulls/${pull.number}`, {
    body: pullBody(list, built.commits),
  });
  ctx.writeFile(listPath, `${JSON.stringify({ ...list, changes: entries }, null, 2)}\n`);
  ctx.out.write(
    `${describe(built.commits)}#${pull.number} without ${key}; ${listPath} rewritten\n`,
  );
  return {};
}

/**
 * The commits of `main..head`, when they are one chain of single-parent commits on `main`, each a change of the list
 * in order, squashed from its head onto the one before; otherwise the refusals. `number` is the integration pull
 * request's.
 */
function chainOf(ctx, changes, main, head, number) {
  const commits = ctx
    .git(["rev-list", "--reverse", "--first-parent", `${main}..${head}`])
    .split("\n")
    .filter(Boolean);
  // Each commit's one parent is the one before, the first's main's tip: a second parent could bring an older main.
  const unchained = commits.filter((sha, index) => {
    const parents = ctx.git(["rev-list", "--parents", "-n", "1", sha]).split(" ").slice(1);
    return parents.join(" ") !== (index === 0 ? main : commits[index - 1]);
  });
  if (unchained.length > 0)
    return {
      refusals: [
        `#${number}'s commits are not one chain of single-parent commits on main's tip ${main}: ` +
          unchained.join(", "),
      ],
    };
  const subjects = commits.map((sha) => ctx.git(["log", "-1", "--format=%s", sha]));
  const expected = changes.map((change) => `${change.title} (#${change.pull})`);
  if (subjects.join("\n") !== expected.join("\n"))
    return {
      refusals: [
        `#${number}'s commits are not the list's changes in order:\n  ${subjects.join("\n  ")}\n` +
          `expected:\n  ${expected.join("\n  ")}`,
      ],
    };
  const refusals = changes.flatMap((change, index) => {
    const sha = commits[index];
    const squash = squashTree(ctx, `${sha}^`, change.head, headBelow(ctx, changes, index));
    const refused = squashRefusal(ctx, `${sha}^`, change, squash);
    if (refused !== undefined) return [refused];
    return squash.tree === ctx.git(["rev-parse", `${sha}^{tree}`])
      ? []
      : [
          `${change.key}'s commit is not its approved head ${change.head} squashed onto the one before`,
        ];
  });
  if (refusals.length > 0) return { refusals };
  return { commits };
}

async function land(ctx, list, changes, holder, by) {
  const refusals = [];
  if (!HOLDERS.includes(holder)) refusals.push(`--holder is one of ${HOLDERS.join(", ")}`);
  if (!oneLine(by)) refusals.push("--by is one non-empty line");
  const pull = await openPull(ctx, list.branch);
  if (pull === undefined) refusals.push(`no open pull request from ${list.branch} into main`);
  if (refusals.length > 0) return { refusals };
  const number = pull.number;
  const head = pull.head.sha;
  const main = fetchMain(ctx);
  if (fetchRef(ctx, `refs/heads/${list.branch}`) !== head)
    return { refusals: [`${list.branch} on the forge is not #${number}'s head ${head}`] };
  if (ctx.spawn(["merge-base", "--is-ancestor", main, head]).status !== 0)
    refusals.push(
      `the head ${head} does not contain main's tip ${main}: rebuild it (drop, or assemble anew)`,
    );
  if (pull.mergeable === false) refusals.push(`#${number} is not mergeable`);
  const status = (await forgeRequest(ctx.forge, ctx.fetch, "GET", `/commits/${head}/status`)).data;
  const check = (status?.statuses ?? []).find((entry) => entry.context === CHECK);
  if (check?.status !== "success")
    refusals.push(`${CHECK} is ${check?.status ?? "missing"} on the head ${head}`);
  const held = (item, name) => {
    if ((item.labels ?? []).some((label) => label.name === HOLD))
      refusals.push(`${name} has "${HOLD}"`);
  };
  held(pull, `#${number}`);
  refusals.push(...(await inspect(ctx, changes, main)));
  refusals.push(...(await readOrder(ctx, list, changes)).refusals);
  for (const change of changes)
    if (change.pullData !== undefined) held(change.pullData, change.key);
  for (const issue of new Set(changes.flatMap((change) => change.closes ?? []))) {
    const closed = await tryGet(ctx, `/issues/${issue}`);
    if (closed.error !== undefined)
      refusals.push(`#${issue}, which a change closes: ${closed.error}`);
    else held(closed.data, `#${issue}`);
  }
  if (refusals.length === 0) {
    const unadopted = unadoptable(ctx, list, main, head);
    if (unadopted !== undefined) refusals.push(unadopted);
  }
  if (refusals.length > 0) return { refusals };
  const chain = chainOf(ctx, changes, main, head, number);
  if (chain.refusals !== undefined) return chain;
  const screens = await screensOf(ctx, list, changes, chain.commits, main, false);
  if (screens.refusals.length > 0) return { refusals: screens.refusals };
  const { page } = screens;
  const included = changes.map((change, index) => {
    const shown = screens.reports[index];
    const reports = [
      change.overLimit ? overLimitReport(change.overLimit) : undefined,
      shown === undefined ? undefined : `${shown.text}: ${page}`,
    ].filter((report) => report !== undefined);
    return {
      pull: change.pull,
      sha: chain.commits[index],
      report: reports.length === 0 ? undefined : reports.join("\n\n"),
      ...(shown?.unseen ? { page } : {}),
    };
  });
  const turn = turnScript(ctx.env);
  // A chain gives the turn back only under its own NAME; passing it on is a coordinator's, which turn.sh judges.
  const turnArgs = holder === "none" ? ["release", by] : ["set", holder, by];
  if (ctx.dryRun) {
    ctx.out.write(
      `would merge #${number} at ${head} with a merge commit, then:\n` +
        included
          .map(
            ({ pull, sha, report }) =>
              `  #${pull}: "Landed in #${number} as ${sha}"${report ? ` and "${report}"` : ""}, closed\n`,
          )
          .join("") +
        `  ${turn} ${turnArgs.join(" ")}\n  cleanup, as integration.mjs cleanup LIST says\n`,
    );
    return {};
  }
  await forgeRequest(ctx.forge, ctx.fetch, "POST", `/pulls/${number}/merge`, {
    Do: "merge",
    head_commit_id: head,
  });
  ctx.out.write(`#${number} merged at ${head}\n`);
  // After the merge each step runs on; what failed is reported and left to the caller.
  const failed = [];
  // (the pictures that land without the owner's look, for the tooling coordinator's hourly check to pass on)
  const unseen = included.filter((each) => each.page !== undefined);
  if (unseen.length > 0)
    try {
      const at = new Date().toISOString();
      const address = (pull) => `${repositoryUrl(ctx.forge)}/pulls/${pull}`;
      recordLanded(
        ctx.screens,
        unseen.map(({ pull, sha, page }) => ({
          at,
          pull,
          address: address(pull),
          commit: sha,
          page,
        })),
      );
      ctx.out.write(
        `screens: the pictures of ${count(unseen.length, "change")} recorded for the owner\n`,
      );
    } catch (error) {
      failed.push(
        `recording the pictures for the owner in ${ctx.screens.folder}: ${error.message}`,
      );
    }
  for (const { pull, sha, report } of included)
    try {
      await forgeRequest(ctx.forge, ctx.fetch, "POST", `/issues/${pull}/comments`, {
        body: landedComment(number, sha, report),
      });
      await forgeRequest(ctx.forge, ctx.fetch, "PATCH", `/pulls/${pull}`, { state: "closed" });
      ctx.out.write(`#${pull} closed: landed as ${sha}\n`);
      if (report) ctx.out.write(`#${pull}: ${report}\n`);
    } catch (error) {
      if (!(error instanceof ForgeError)) throw error;
      failed.push(`#${pull} ("Landed in #${number} as ${sha}", close): ${error.message}`);
    }
  // Piped, so that what the script prints reaches the redacting output, never the terminal directly.
  const turned = spawnSync(turn, turnArgs, { encoding: "utf8", env: ctx.env });
  ctx.out.write(turned.stdout ?? "");
  // (release's exit 3: NAME does not hold the turn, which stays as the line above shows)
  if (turnArgs[0] === "release" && turned.status === 3)
    ctx.out.write(`turn: ${by} does not hold it; left as it is\n`);
  else if (turned.status !== 0)
    failed.push(
      `${turn} ${turnArgs.join(" ")}: ${(turned.stderr || turned.error?.message || `exit ${turned.status}`).trim()}`,
    );
  let cleaned;
  try {
    cleaned = await cleanup(ctx, list, changes);
  } catch (error) {
    // after the merge every failure is reported with the rest, never in their place
    cleaned = { refusals: [error.message] };
  }
  if (cleaned.refusals !== undefined)
    failed.push(`cleanup: ${cleaned.refusals.join("; ")}: run integration.mjs cleanup LIST`);
  else if (cleaned.failed > 0)
    failed.push(
      `cleanup: ${cleaned.failed} failed (above): run integration.mjs cleanup LIST again${cleaned.absent}`,
    );
  if (failed.length > 0)
    throw new ForgeError(`merged, but not done; do these by hand:\n${failed.join("\n")}`);
  return {};
}

const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const present = (ctx, sha) => ctx.spawn(["cat-file", "-e", `${sha}^{commit}`]).status === 0;
/**
 * What differs between `change`'s commit `sha` and its "reviewed" head squashed onto the same parent: from `below`, the
 * head it is stacked on, or the reviewed head of `lower`, the change of that head, when the reviewed one was built on it.
 */
function sinceReviewed(ctx, change, sha, below, lower) {
  const { reviewed } = change;
  if (reviewed === undefined) return "since reviewed: no reviewed head given";
  if (reviewed === change.head) return "since reviewed: none, the head is the reviewed head";
  if (!present(ctx, reviewed))
    ctx.spawn(["fetch", "-q", "--no-tags", "--no-write-fetch-head", ctx.remote, reviewed]);
  if (!present(ctx, reviewed))
    return `since reviewed: the reviewed head ${reviewed} is neither here nor on the forge`;
  const from = [below, lower?.reviewed].find(
    (candidate) =>
      candidate !== undefined && present(ctx, candidate) && isAncestor(ctx, candidate, reviewed),
  );
  const { tree, conflicts, refusal } = squashTree(ctx, `${sha}^`, reviewed, from);
  if (refusal !== undefined)
    return `since reviewed ${short(reviewed)}: ${refusal}: compare by hand`;
  if (conflicts !== undefined)
    return (
      `since reviewed ${short(reviewed)}: it does not merge onto the same parent (${some(conflicts)}): ` +
      (lower !== undefined && lower.reviewed === undefined
        ? `give the change below it, ${lower.key}, a "reviewed" head too, or compare by hand`
        : "compare by hand")
    );
  const differ = ctx
    .git(["diff", "--name-only", "--no-renames", "-z", tree, sha])
    .split("\0")
    .filter(Boolean);
  if (differ.length === 0) return `since reviewed ${short(reviewed)}: the same content`;
  const stat = ctx.git(["diff", "--shortstat", "--no-renames", tree, sha]).trim();
  return `since reviewed ${short(reviewed)}: ${stat}: ${some(differ)}`;
}

/** The open pull requests outside the list that change one of `files`, as `pull-request.mjs touching` prints them. */
async function othersTouching(ctx, changes, files) {
  if (files.length === 0) return { lines: [] };
  let text = "";
  let errors = "";
  const status = await pullRequest({
    argv: ["touching", ...files],
    cwd: ctx.cwd,
    env: ctx.env,
    fetch: ctx.fetch,
    stdout: { write: (chunk) => (text += chunk) },
    stderr: { write: (chunk) => (errors += chunk) },
  });
  if (status !== 0) return { error: errors.trim().split("\n")[0] };
  const own = new Set(changes.map((change) => `#${change.pull}`));
  return {
    lines: text
      .split("\n")
      .filter((line) => line !== "" && line !== "none" && !own.has(line.split(" ")[0])),
  };
}

/** The milliseconds of main's latest passed CI runs on no listed head, or `{ error }`; `get` reads the forge. */
async function mainRuns(get, changes) {
  try {
    const heads = new Set(changes.map((change) => change.head));
    return (await passedRunsInto(get, "main", CI_REFERENCE_RUNS, heads)).map(runTime);
  } catch (error) {
    if (error instanceof ForgeError) return { error: error.message };
    throw error;
  }
}

/**
 * `{ line, failed? }`: the newest CI run of `change`'s pull request on its head that is no draft's (a manual run or
 * another pull request's on that commit is not its check), its duration and status set against `main`'s runs.
 */
async function ciOf(get, change, main) {
  const runs = [];
  let run;
  let read = false;
  try {
    for (let page = 1; page <= CI_HEAD_PAGES && run === undefined && !read; page++) {
      const listed = await headRunsPage(get, change.head, page);
      runs.push(
        ...listed.runs.filter(
          (each) => each.event === "pull_request" && pullOfRun(each)?.number === change.pull,
        ),
      );
      run = runs.find((each) => !isDraftRun(each));
      read = listed.last;
    }
  } catch (error) {
    if (error instanceof ForgeError) return { line: `not read: ${error.message}`, failed: true };
    throw error;
  }
  if (run === undefined) {
    const where = read ? "on the head" : `in the newest ${CI_HEAD_PAGES} pages of runs on the head`;
    return {
      line:
        runs.length === 0
          ? `no run of ${change.key} ${where}`
          : `no run of ${change.key} ${where} but a draft's, which runs no check`,
    };
  }
  const ms = runTime(run);
  if (ms === undefined) return { line: `run ${run.index_in_repo} ${run.status}` };
  const own = `${minutes(ms)} ${run.status} (run ${run.index_in_repo})`;
  if (!Array.isArray(main) || main.length === 0) return { line: own };
  const middle = median(main);
  if (ms === middle) return { line: `${own}, as main's median` };
  const rise = ms / middle - 1;
  // up to the next tenth of a percent (less a float's error), so that an unequal run never reads 0.0% and a marked
  // one never the bound
  const tenths = Math.max(1, Math.ceil(Math.abs(rise) * 1000 - 1e-9));
  const by = `${(tenths / 10).toFixed(1)}% ${rise > 0 ? "over" : "under"} main's median`;
  return { line: `${own}, ${by}${rise > CI_RISE ? `: a clear rise, over ${CI_RISE * 100}%` : ""}` };
}

/** The line of `check` with the lower changes of a stack whose own quick checks found something its top answers for. */
export const TOLD = "not counted, as the top of its stack is checked over it: the quick checks of ";
/** The line of `check` with the numbers a change and `main` set the same. */
export const TWICE =
  "set the same twice, and kept once (a count that both raise must count both): ";

/** Prints what assemble would refuse and each change's mechanical merge checklist items; returns the exit status. */
async function check(ctx, list, changes) {
  const out = (line) => ctx.out.write(`${line}\n`);
  const since = Date.now();
  const main = fetchMain(ctx);
  const refusals = await inspect(ctx, changes, main);
  const order = await readOrder(ctx, list, changes);
  refusals.push(...order.refusals);
  const get = async (path) => (await forgeRequest(ctx.forge, ctx.fetch, "GET", path)).data;
  const mainCi = await mainRuns(get, changes);
  // build needs each head here and its author, which inspect reads where the pull request reads and its head is here,
  // not in main
  const built = changes.every((change) => change.author !== undefined)
    ? build(ctx, changes, main)
    : { commits: [] };
  if (built.refusal !== undefined) refusals.push(built.refusal);
  for (const refusal of refusals) out(`refused: ${refusal}`);
  const onMain = baselineInputs(ctx, main);
  const compare = baselineComparison(ctx);
  const replays = [
    ...new Set(changes.map((change) => change.replayed).filter((sha) => sha !== undefined)),
  ];
  let failed = refusals.length > 0;
  // (what fails only as a queue job has not ended: a rerun goes on from there)
  let waits = false;
  const shas = built.commits.map(({ sha }) => sha);
  const pictured = () => screensOf(ctx, list, changes, shas, main, true);
  let screens = built.tip === undefined ? undefined : await pictured();
  const beside = screens?.job === undefined ? [] : [{ job: screens.job, name: "pictures" }];
  // (its own work and the submits so far come off the wait)
  const left = () => Math.max(1, ctx.waitMinutes - Math.floor((Date.now() - since) / 60_000));
  const checks = quickRuns(ctx, changes, built.commits, main, list.branch, beside, left);
  const items = built.commits.map(({ change, sha }) => {
    // (an input the change adds is listed at its head only; one it deletes, at main only)
    const atHead = baselineInputs(ctx, change.head);
    const inputs =
      onMain === null && atHead === null ? null : new Set([...(onMain ?? []), ...(atHead ?? [])]);
    return commitItems(ctx, `${sha}^`, sha, inputs);
  });
  const files = [...new Set(items.flatMap((each) => each.files))];
  const folders = [...new Set(changes.flatMap((change) => change.evidence ?? []))];
  const manifests = new Map();
  // while the queue's jobs run: the forge's run of each listed head, whatever git or the trial merge make of it, the
  // other pull requests, and the keys and the evidence (two at a time: the queue's wait and a submit run beside them)
  const [ci, others] = await Promise.all([
    atOnce(changes, (change) => ciOf(get, change, mainCi)),
    othersTouching(ctx, changes, files),
    // (where a replay stands for the top commit, it does for each below: then only the changes that name it are left)
    atOnce(
      [main, ...replays.filter((sha) => present(ctx, sha)), ...folders],
      async (from) => {
        if (folders.includes(from)) {
          manifests.set(
            from,
            await manifest(from, [resolve(ctx.cwd, ctx.listPath), join(from, LOG)]),
          );
          return;
        }
        const own = shas.filter((_, at) => at === shas.length - 1 || changes[at].replayed === from);
        if (from !== main) await compare.ahead(from, own);
        if (from === main || (own.length > 0 && compare(from, own.at(-1)).status !== 0))
          await compare.ahead(from, shas);
      },
      AT_ONCE - 2,
    ),
    checks.ended,
  ]);
  // (after the wait, in which an owner's hold can come)
  const later = await atOnce(changes, (change) =>
    order.comment === undefined ? undefined : sinceOrder(ctx, change, order.comment),
  );
  const { runs: quick, whole } = checks.results();
  // (the wait for the quick checks was for the pictures' job too)
  if (beside.length > 0) screens = await pictured();
  const told = [];
  const twice = [];
  for (const [index, change] of changes.entries()) {
    const title = change.title === undefined ? "" : ` "${change.title}"`;
    // what the forge has of the listed head, and its evidence folder
    const headLines = () => {
      failed ||= ci[index].failed === true || later[index]?.failed === true;
      out(`  CI: ${ci[index].line}`);
      for (const line of later[index]?.lines ?? []) out(`  ${line}`);
      if (change.evidence === undefined) return;
      const evidence = manifests.get(change.evidence);
      failed ||= evidence.failed;
      out(`  evidence: ${evidence.line}`);
    };
    if (!present(ctx, change.head)) {
      out(`${change.key}${title}: head ${change.head} is not here`);
      headLines();
      continue;
    }
    const base = ctx.git(["merge-base", main, change.head]);
    const behind = Number(ctx.git(["rev-list", "--count", `${base}..${main}`]));
    out(
      `${change.key}${title}: head ${short(change.head)} into ${change.pullData?.base?.ref ?? "?"}, from main ` +
        `${short(base)} (${behind === 0 ? "main's tip" : `${count(behind, "commit")} behind main's tip`})`,
    );
    headLines();
    const commit = built.commits[index];
    if (commit === undefined) {
      out(
        built.refusal !== undefined && index === built.commits.length
          ? "  merges: no (above)"
          : "  not judged: refused above",
      );
      continue;
    }
    const below = headBelow(ctx, changes, index);
    out(
      `  merges: as ${short(commit.sha)} on ${index === 0 ? "main's tip" : "the change before"}` +
        (below === undefined ? "" : `, stacked on ${short(below)}`),
    );
    failed ||= items[index].failed;
    for (const line of items[index].lines) out(`  ${line}`);
    const tip = built.commits[index - 1]?.sha ?? main;
    const from = below === undefined ? base : stackBase(ctx, tip, change.head, below).base;
    const same = sameNumbers(ctx, { from, head: change.head, tip, tree: commit.sha }, []);
    const { answersOf } = await import("../reading-list.mjs");
    const { head, pull: number } = change;
    const reading = await answersOf({ ...ctx, base: from, head, number }).catch((error) => {
      if (!(error instanceof ForgeError)) throw error;
      return { lines: [`reading list: not read: ${error.message}`], missing: 1 };
    });
    failed ||= reading.missing > 0;
    for (const line of reading.lines) out(`  ${line}`);
    if (same.length > 0) {
      const [{ path, text }] = same;
      const other = ctx.git([
        "log",
        "-1",
        "--format=%s",
        `-S${text}`,
        tip,
        `^${change.head}`,
        "--",
        path,
      ]);
      twice.push(`${change.key} and ${other === "" ? "main" : `"${other}"`}: ${numbersText(same)}`);
    }
    // (its own replay first, whose comparison the replay's item below reuses; a commit above it holds its change)
    const key = keyKept(
      compare,
      main,
      built.commits.slice(index).map(({ sha }, at) => ({ sha, key: changes[index + at].key })),
      replays
        .filter((sha) => present(ctx, sha))
        .sort((x, y) => (y === change.replayed) - (x === change.replayed)),
      { owned: change.replayed !== undefined, fillAfter: ctx.fillAfter },
    );
    failed ||= key.failed;
    for (const line of key.lines) out(`  ${line}`);
    if (change.replayed !== undefined) {
      const replay = replayStands(ctx, compare, change.replayed, commit.sha);
      failed ||= replay.failed;
      for (const line of replay.lines) out(`  ${line}`);
    }
    if (screens !== undefined) out(`  ${screens.lines[index]}`);
    const { top, label, result } = quick[index];
    const lines = quickLines(result, label);
    if (lines.failed && top !== index) {
      const over = `${changes[top].key} above it is checked over its stack`;
      if (lines.names === undefined)
        lines.lines = [
          quick[top].result.notRun
            ? `${label}: left to CI, as for ${changes[top].key} above it`
            : `${label}: not needed: ${over}`,
        ];
      else {
        lines.lines.push(`  not counted: ${over}`);
        told.push(`${change.key} (${lines.names.join(", ")})`);
      }
    } else if (lines.waits) waits = true;
    else failed ||= lines.failed;
    for (const line of lines.lines) out(`  ${line}`);
    const lower = changes.find((earlier) => earlier.head === below);
    const back = linesBack(ctx, {
      base: below ?? base,
      old: change.head,
      head: commit.sha,
      onto: built.commits[index - 1]?.sha ?? main,
    });
    if (back.length > 0) {
      failed = true;
      const shown = back
        .slice(0, 3)
        .map((each) => `${each.page}:${each.line} "${each.text.slice(0, 60)}"`);
      out(
        `  accepted record: would keep lines that the change takes out, as its pages merge by union: ${shown.join(", ")}` +
          `${back.length > 3 ? ` and ${back.length - 3} more` : ""}; rebase the change and take them out there`,
      );
    }
    out(`  ${sinceReviewed(ctx, change, commit.sha, below, lower)}`);
    if (change.approval === undefined) out("  approval: none listed yet");
    const headings = headingsOf(change.pullData?.body);
    out(
      `  body: ${headings.join(", ") || "no ## headings"}` +
        (headings.join("|") === HEADINGS.join("|") ? "" : ` (not ${HEADINGS.join(", ")})`) +
        `; Rounds: ${change.rounds ?? "none"}`,
    );
    for (const [issue, words] of unclosed(change.pullData?.body ?? ""))
      if (!changes.some((each) => each.closes?.includes(issue)))
        out(
          `  leaves #${issue} open, as its closing keyword begins no line or sentence (right where it is only mentioned): "${words}"`,
        );
  }
  if (screens === undefined) out("screens of what lands: not judged: LIST does not build (above)");
  else {
    // (pictures that are only not there yet come with their job; where one differs already, no wait helps)
    const coming = ({ coming, parted }, why) => why === coming && parted === undefined;
    failed ||= screens.refusals.some((why) => !coming(screens, why));
    waits ||= screens.refusals.some((why) => coming(screens, why));
    out(screens.landing);
    for (const refusal of screens.refusals) out(`  refused: ${refusal}`);
  }
  if (whole !== undefined) {
    const lines = quickLines(whole, "quick checks of the whole list");
    if (lines.waits) waits = true;
    else failed ||= lines.failed;
    for (const line of lines.lines) out(line);
  }
  if (told.length > 0) out(`${TOLD}${told.join("; ")}`);
  if (twice.length > 0) out(`${TWICE}${twice.join("; ")}`);
  out(`order: ${list.order ?? "none listed yet"}`);
  if (!Array.isArray(mainCi)) {
    failed = true;
    out(`CI on main: not read: ${mainCi.error}`);
  } else
    out(
      mainCi.length === 0
        ? "CI on main: no passed run into main to compare"
        : `CI on main: median ${minutes(median(mainCi))} of the latest ${count(mainCi.length, "passed run")} into main` +
            ` (${minutes(Math.min(...mainCi))} to ${minutes(Math.max(...mainCi))}); a run over ${CI_RISE * 100}%` +
            " above it is marked",
    );
  if (others.error !== undefined) {
    failed = true;
    out(`other open pull requests on these files: not read: ${others.error}`);
  } else
    out(
      `other open pull requests on these files: ${others.lines.length === 0 ? "none" : `\n  ${others.lines.join("\n  ")}`}`,
    );
  // (cleanup's key: the merge's tree is the tip's, which build gives only for the whole list)
  const landedKey = built.tip === undefined ? undefined : compare(main, built.tip);
  const moves = landedKey !== undefined && landedKey.error === undefined && movesCode(landedKey);
  const stored = moves ? storedReplay(ctx, list, built.tip) : undefined;
  if (landedKey === undefined) out("adoption: not judged: LIST does not build (above)");
  else if (landedKey.error !== undefined)
    out("adoption: not judged: the baseline key could not be compared (above)");
  else if (moves)
    out(
      stored !== undefined
        ? "adoption: none: the landing moves main's baseline key; where the landed baseline is incomplete, cleanup " +
            `carries the store of the replayed ${short(stored)} over (sx-fill carry)`
        : list.adopt === undefined
          ? 'adoption: the landing moves main\'s baseline key and LIST names no "adopt" campaign; cleanup will leave ' +
            "the adoption"
          : `adoption: the landing moves main's baseline key; where the landed baseline is incomplete, cleanup runs ` +
            `sx-fill adopt --campaign ${list.adopt}`,
    );
  else if (!keepsKey(landedKey))
    out(
      "adoption: none: the landing moves main's baseline key in spacing and plain comments only; cleanup carries " +
        "main's stored baseline over (sx-fill carry)",
    );
  // (the head stores matter only to an adoption: a landing that keeps the key has none to fill or adopt, #5240)
  if (list.adopt !== undefined && moves) {
    const stores = headStores(ctx.env, list.adopt);
    const jobs = `the ${count(stores.jobs, "job")} of ${list.adopt}`;
    const coming = `${stores.coming} of ${jobs} write one and have not ended`;
    if (stores.error !== undefined) out(`head stores: not read: ${stores.error}`);
    else if (stores.held === 0 && stores.coming > 0) out(`head stores: none yet; ${coming}`);
    else if (stores.held === 0)
      out(
        stored !== undefined
          ? "head stores: none to adopt: the replayed head's store is complete"
          : "no head store: the baseline will be filled, not adopted " +
              (stores.jobs === 0
                ? `(no job matches ${list.adopt})`
                : `(none of ${jobs} holds out/head-store/)`),
      );
    else out(`head stores: ${stores.held} of ${jobs}${stores.coming > 0 ? `; ${coming}` : ""}`);
  }
  const unlisted = changes.filter((change) => change.evidence === undefined).map(({ key }) => key);
  out(
    "left to whoever lands, as the merge checklist assigns each: whether each approval approves its head and the " +
      "order is the coordinator's; the scope check and each line the scan names; the change since the reviewed " +
      `head; an owner's hold open on a pull request of the list${order.comment === undefined ? "" : " (what came since the order is listed above)"}` +
      (unlisted.length === 0
        ? ""
        : `; the evidence manifest of ${unlisted.join(", ")} where its route has evidence beyond CI`),
  );
  return { status: failed ? 2 : waits ? 3 : 0 };
}

/**
 * Whether `folder`'s SHA256SUMS verifies there, every file it lists present and equal: `{ line, failed }`. A file of
 * `growing`, which changes until the landing, is left out where it is listed, and named (#7523, Q-874).
 */
async function manifest(folder, growing) {
  if (!existsSync(folder)) return { line: `${folder}: no such folder`, failed: true };
  const sums = join(folder, "SHA256SUMS");
  const out = [];
  const rows = existsSync(sums)
    ? readFileSync(sums, "utf8")
        .split("\n")
        .filter((row) => {
          const name = /^[0-9a-f]{64} [ *](.+)$/u.exec(row)?.[1];
          if (name === undefined || !growing.includes(resolve(folder, name))) return true;
          out.push(name);
          return false;
        })
    : undefined;
  const run = await new Promise((done) =>
    execFile(
      "sha256sum",
      ["--strict", "-c", rows === undefined ? "SHA256SUMS" : "-"],
      { cwd: folder, encoding: "utf8", maxBuffer: Infinity },
      (error, stdout, stderr) =>
        done({ error, status: error === null ? 0 : error.code, stdout, stderr }),
    ).stdin.end(rows?.join("\n")),
  );
  const without =
    out.length === 0 ? "" : `; not counted, as changed until the landing: ${out.join(", ")}`;
  // (an exit status is a number; any other code says that it did not run, or not to its end)
  if (typeof run.status !== "number")
    return { line: `${folder}: not verified: ${run.error.message}`, failed: true };
  const lines = run.stdout.split("\n").filter(Boolean);
  const verified = lines.filter((line) => line.endsWith(": OK")).length;
  if (run.status === 0)
    return { line: `${folder}: ${count(verified, "file")} verify${without}`, failed: false };
  const failing = lines.filter((line) => !line.endsWith(": OK"));
  const said = run.stderr.split("\n").find((line) => line.trim() !== "");
  return {
    line: `${folder}: fails: ${some([...failing, ...(said === undefined ? [] : [said])], "; ")}${without}`,
    failed: true,
  };
}

/** The counts that end what `same-code.mjs --baseline` says of one landed commit: how many differ, and are not compared. */
const COMPARED = /^\d+ changed files .*, (\d+) differ, (\d+) not compared$/u;

/**
 * `same-code.mjs --baseline` (SAME_CODE) as `compare(a, b)`: `{ status, lines }`, its exit status and output lines,
 * or `{ error }` where it could not compare. Each pair runs once in a step; `compare.ahead(a, all)` compares `a` with all of a
 * list beside other work, in one process, since each comparison alone parses every file of the pile below it again.
 */
function baselineComparison(ctx) {
  const ran = ctx.compared;
  const options = { cwd: ctx.cwd, env: { ...ctx.env, ...AS_STORED }, encoding: "utf8" };
  const compare = (a, b) => {
    const pair = `${a} ${b}`;
    if (!ran.has(pair)) {
      const result = spawnSync(process.execPath, [SAME_CODE, "--baseline", a, b], options);
      ran.set(
        pair,
        result.status === 0 || result.status === 1 || result.status === 2
          ? {
              status: result.status,
              lines: result.stdout.split("\n").filter((line) => line !== ""),
            }
          : {
              error:
                (result.stderr ?? "").trim() || result.error?.message || `exit ${result.status}`,
            },
      );
    }
    return ran.get(pair);
  };
  compare.ahead = async (a, all) => {
    const left = all.filter((b) => !ran.has(`${a} ${b}`));
    if (left.length === 0) return;
    const said = await new Promise((done) =>
      execFile(
        process.execPath,
        [SAME_CODE, "--baseline", a, ...left],
        { ...options, maxBuffer: 1 << 28 },
        (_, stdout) => done(stdout),
      ),
    );
    // (what one that failed did not give is compared, or its error read, when it is asked for)
    let lines = [];
    let at = 0;
    for (const line of said.split("\n").filter((each) => each !== "")) {
      lines.push(line);
      const counts = COMPARED.exec(line);
      if (counts === null) continue;
      const status = counts[1] !== "0" ? 1 : counts[2] !== "0" ? 2 : 0;
      ran.set(`${a} ${left[at]}`, { status, lines });
      at += 1;
      lines = [];
    }
  };
  return compare;
}

/** Whether a `compare` that ran lists no file, its one line the counts: the two commits' baseline keys are one. */
const keepsKey = (compared) => compared.lines.length === 1;

/**
 * Whether a `compare` that ran lists a file with more than spacing and plain comments changed. Two keys that differ
 * without one hold the same code: no replay is due, and `sx-fill carry` keeps the one's store for the other (#8119).
 */
const movesCode = (compared) => compared.status !== 0;

/**
 * The head LIST names as "replayed" whose store is complete already, and of the code of `tip`'s baseline key, if any:
 * made on GitHub for the replay (`compiler-replay submit --github`), which leaves no job a head store to adopt. Where
 * spacing and plain comments part the two keys, cleanup carries the store over.
 */
function storedReplay(ctx, list, tip) {
  return list.changes.find(({ replayed }) => {
    if (replayed === undefined) return false;
    const key = baselineComparison(ctx)(replayed, tip);
    if (key.error !== undefined || movesCode(key)) return false;
    return sxFill(ctx.env, ["baseline-status", replayed, "--capped"]).status === 0;
  })?.replayed;
}

/**
 * The refusal of a landing from `main` to `tip` that moves main's baseline key while no job of LIST's "adopt" campaign
 * holds or will write a head store: cleanup cannot adopt one, and a full fill may follow the merge (#5958). None where
 * only spacing and plain comments move it, with `--fill-after`, with no campaign named, where a replayed head's store
 * is there already (`storedReplay`), or where the key or the queue cannot be read (check names those).
 */
function unadoptable(ctx, list, main, tip) {
  if (ctx.fillAfter || list.adopt === undefined) return undefined;
  const key = baselineComparison(ctx)(main, tip);
  if (key.error !== undefined || !movesCode(key)) return undefined;
  const stores = headStores(ctx.env, list.adopt);
  if (stores.error !== undefined || stores.held > 0 || stores.coming > 0) return undefined;
  if (storedReplay(ctx, list, tip) !== undefined) return undefined;
  return (
    `the landing moves main's baseline key and no job of ${list.adopt} holds or will write a head store: cleanup ` +
    "cannot adopt one, and the landed baseline may need a full fill after the merge. Run the landing replay first " +
    '(compiler-replay landing-submit) and name its campaign as "adopt", or give --fill-after where a fill is intended'
  );
}

/**
 * `{ lines, failed }`: whether the landing commit `landing[0].sha` keeps the baseline key of `main`, by `compare` (no
 * file of the key differs). A key that moves fails unless only spacing and plain comments move it, or the landing
 * replay on one of `replays` stands for that commit or one above it in `landing`, `{ sha, key }` in order, the top one
 * asked first after its own: main's tip after the landing holds the change. With `fillAfter` no moved key fails.
 */
function keyKept(compare, main, landing, replays, { owned, fillAfter }) {
  const moved = compare(main, landing[0].sha);
  if (moved.error !== undefined)
    return { lines: [`baseline key: could not compare with main's: ${moved.error}`], failed: true };
  if (keepsKey(moved)) return { lines: ["baseline key: main's"], failed: false };
  if (!movesCode(moved)) {
    const files = count(moved.lines.length - 1, "file");
    return {
      lines: [
        `baseline key: moves from main's in spacing and plain comments only (${files}): no landing replay is due`,
      ],
      failed: false,
    };
  }
  const [own, ...above] = landing;
  for (const { sha, key } of [...(owned ? [own] : []), ...above.toReversed(), own])
    for (const replayed of replays)
      if (compare(replayed, sha).status === 0) {
        const which = sha === own.sha ? "it" : `${key}'s landing commit above it`;
        return {
          lines: [
            `baseline key: moves from main's; the landing replay on ${short(replayed)} stands for ${which}`,
          ],
          failed: false,
        };
      }
  if (fillAfter)
    return {
      lines: [
        `baseline key: moves from main's (${count(moved.lines.length - 1, "file")}); no landing replay, as --fill-after says`,
      ],
      failed: false,
    };
  return {
    lines: [
      'baseline key: moves from main\'s, and no "replayed" of LIST stands for it or a commit above it: run the ' +
        'landing replay, or name the head it ran on as "replayed"',
      ...moved.lines.map((line) => `  ${line}`),
    ],
    failed: true,
  };
}

/**
 * `{ lines, failed }`: whether the landing replay on `replayed` stands for the landing commit `commit`, by
 * `compare`: its lines that are not `same` follow a replay to run again.
 */
function replayStands(ctx, compare, replayed, commit) {
  if (!present(ctx, replayed))
    return { lines: [`landing replay: the replayed head ${replayed} is not here`], failed: true };
  const ran = compare(replayed, commit);
  const on = `on ${short(replayed)} for ${short(commit)}`;
  if (ran.error !== undefined)
    return { lines: [`landing replay ${on}: could not compare: ${ran.error}`], failed: true };
  if (ran.status === 0)
    return {
      lines: [
        `landing replay ${on}: stands, its baseline inputs differ in spacing and plain comments at most`,
      ],
      failed: false,
    };
  const differing = ran.lines.filter((line) => !line.startsWith("same "));
  return {
    lines: [`landing replay ${on}: run it again`, ...differing.map((line) => `  ${line}`)],
    failed: true,
  };
}

/**
 * Starts each built commit's quick checks (USAGE, check): a stack's top runs them over the whole stack and is what
 * counts; one that changes an install input or has no file of its own runs none. `{ ended, results }` as
 * startQuickChecks: per index `{ top, label, result }`, and `whole`, the job over all that lands, where one ran.
 */
function quickRuns(ctx, changes, commits, main, branch, beside, minutes) {
  const downOf = changes.map((_, index) => {
    const down = headBelow(ctx, changes, index);
    return changes.findIndex((earlier) => earlier.head === down);
  });
  const upper = (at) => downOf.findIndex((down, later) => later > at && down === at);
  const runs = [];
  const requests = [];
  let whole;
  for (const [index, commit] of commits.entries()) {
    let top = index;
    while (upper(top) !== -1) top = upper(top);
    let bottom = index;
    if (top === index) while (downOf[bottom] !== -1) bottom = downOf[bottom];
    const label =
      bottom === index ? "quick checks" : `quick checks over its stack from ${changes[bottom].key}`;
    const base = bottom === 0 ? main : commits[bottom - 1].sha;
    const changed = (from) =>
      ctx
        .git(["diff", "--name-only", "--no-renames", "-z", from, commit.sha])
        .split("\0")
        .filter((file) => file !== "");
    const patch = changed(main);
    const touched = bottom === 0 ? patch : changed(base).filter((file) => patch.includes(file));
    const installs = patch.some((file) => INSTALL_INPUT.test(file));
    runs[index] = { top, label };
    if (installs)
      runs[index].result = {
        notRun: changed(base).some((file) => INSTALL_INPUT.test(file)) ? "it" : "below",
      };
    else if (touched.length === 0) runs[index].result = { nothing: true };
    else
      requests.push({
        index,
        name: `quick-${changes[index].key.replace(/^#/u, "")}`,
        commit: commit.sha,
        files: bottom === 0 ? undefined : touched,
        span: index - bottom + 1,
        counted: top === index,
      });
    // (what lands, as one: none where the last job is already over all of it)
    if (index === changes.length - 1 && bottom !== 0 && !installs)
      whole = { name: "quick-list", commit: commit.sha, span: index + 1, counted: true };
  }
  const started = startQuickChecks(
    { ...ctx, env: { ...ctx.env, ...AS_STORED } },
    main,
    landingCampaign(branch),
    requests,
    { minutes, beside, whole },
  );
  const results = () => {
    const given = started.results();
    for (const [at, { index }] of requests.entries()) runs[index].result = given[at];
    return { runs, whole: given[requests.length] };
  };
  return { ended: started.ended, results };
}

/**
 * `{ lines, failed, unable, waits, names }` of one quick-checks run (quickRuns), the first line `label`'s: `clean`; or
 * the failed checks' `names`, then each one's `FAIL` line and output; or one line saying why they could not run, naming
 * its queue job. `unable`: the run, or a check of it, could not run (no `FAIL` line, or check-changed did not exit 1);
 * `waits`: its job has not ended.
 */
function quickLines(result, label) {
  if (result.notRun)
    return {
      lines: [
        `${label} not run: ${result.notRun === "it" ? "the change" : "a change below it"} alters its dependencies; CI runs them`,
      ],
      failed: false,
    };
  if (result.nothing)
    return { lines: [`${label}: none: no file of its own differs from main's tip`], failed: false };
  if (result.status === undefined)
    return {
      lines: [`${label}: could not run: ${result.unable}`],
      failed: true,
      unable: true,
      waits: result.waits,
    };
  const { job, status, stdout, said, earlier, carried } = result;
  const on = carried ? ` on main ${short(earlier)}, its change the same since` : "";
  if (status === 0) return { lines: [`${label}: clean${on}`], failed: false };
  // a failed check's output follows its `FAIL` line, each line indented; the tool's own lines are not
  const failures = [];
  let block;
  for (const line of stdout.split("\n"))
    if (line.startsWith("FAIL ")) failures.push((block = [line]));
    else if (block !== undefined && line.startsWith("  ")) block.push(line);
    else block = undefined;
  if (failures.length === 0)
    return {
      lines: [`${label}: could not run (queue job ${job}): ${said.join("; ") || `exit ${status}`}`],
      failed: true,
      unable: true,
    };
  const names = failures.map(([first]) => first.slice("FAIL ".length));
  const again =
    earlier === undefined ? "" : `, an earlier check's${on}: sx-job again ${job} runs it afresh`;
  return {
    names,
    lines: [
      `${label}: failed (queue job ${job}${again}): ${names.join(", ")}`,
      ...[...failures.flat(), ...said].map((line) => `  ${line}`),
    ],
    failed: true,
    unable: status !== 1,
  };
}

/**
 * The cleanup after a landing (USAGE, cleanup): prints a line per step, and adoption's start and end; returns the count
 * of failed steps with `absent`, what its last line ends with ("" or the landed main without a complete baseline and
 * the command that adopts it), or the refusals when the list has not landed.
 */
async function cleanup(ctx, list, changes) {
  const main = fetchMain(ctx);
  const pulls = await pullsFrom(ctx, list.branch);
  if (pulls.length === 0) return { refusals: [`no pull request from ${list.branch} into main`] };
  // a landing: merged, its merge commit on main and of two parents, the second its head
  const lands = (each) => {
    const sha = String(each.merge_commit_sha ?? "");
    if (!each.merged || !SHA.test(sha) || !present(ctx, sha) || !isAncestor(ctx, sha, main))
      return false;
    const parents = ctx.git(["rev-list", "--parents", "-n", "1", sha]).split(" ").slice(1);
    return parents.length === 2 && parents[1] === each.head?.sha;
  };
  // the list's: its body records the list's changes in order with their heads, so that one closed unmerged after a red
  // CI run is none, nor another list's from a branch of the same name; failing one, the newest recording the list's
  // pull requests in order, or the newest, only so that the checks below say why it refuses
  const landings = pulls.filter(lands);
  const recordsList = (withHeads) => (each) =>
    recordsOf(each.body)
      .map((record) => (withHeads ? `${record.pull} ${record.from}` : record.pull))
      .join(",") ===
    changes.map((change) => (withHeads ? `${change.pull} ${change.head}` : change.pull)).join(",");
  const exact = landings.findLast(recordsList(true));
  const pull = exact ?? landings.findLast(recordsList(false)) ?? landings.at(-1);
  if (pull === undefined) {
    const merged = pulls.findLast((each) => each.merged);
    const names = pulls.map((each) => `#${each.number}`).join(", ");
    return {
      refusals: [
        merged === undefined
          ? `${names} from ${list.branch} ${pulls.length === 1 ? "is" : "are"} not merged`
          : `#${merged.number}'s merge commit ${merged.merge_commit_sha || "(none)"} is no merge of its head ` +
            `${merged.head?.sha} on main ${main}`,
      ],
    };
  }
  const number = pull.number;
  const merge = pull.merge_commit_sha;
  const [parent, head] = ctx.git(["rev-list", "--parents", "-n", "1", merge]).split(" ").slice(1);
  // The landing's own record binds each change to the head it landed: a list edited since names no other.
  const landed = new Map(recordsOf(pull.body).map((record) => [record.pull, record]));
  const refusals = [];
  for (const change of changes) {
    const record = landed.get(change.pull);
    if (record === undefined)
      refusals.push(`${change.key}: #${number}'s body lists no ${change.key}`);
    else if (record.from !== change.head)
      refusals.push(
        `${change.key}: the listed head ${change.head} is not the one #${number} landed, ${record.from}`,
      );
    const error = await readChange(ctx, change);
    if (error !== undefined) refusals.push(`${change.key}: ${error}`);
    else if (!present(ctx, change.head)) fetchRef(ctx, `refs/pull/${change.pull}/head`);
    if (!present(ctx, change.head)) refusals.push(`${change.key}: no commit ${change.head} here`);
  }
  if (exact === undefined)
    refusals.push(
      `#${number}'s body does not record exactly the list's changes, in order, with their heads`,
    );
  if (refusals.length > 0) return { refusals };
  const chain = chainOf(ctx, changes, parent, head, number);
  if (chain.refusals !== undefined) return chain;
  const moved = changes.filter(
    (change, index) => landed.get(change.pull).commit !== chain.commits[index],
  );
  if (moved.length > 0)
    return {
      refusals: moved.map(
        (change) => `${change.key}: its commit on main is not the one #${number}'s body names`,
      ),
    };

  const counts = { done: 0, already: 0, left: 0, failed: 0 };
  let absent = "";
  const say = (state, text) => {
    counts[state] += 1;
    ctx.out.write(`${state}: ${text}\n`);
  };
  // Runs `act`, then says `text` done; a failure is said, and the next step runs.
  const step = async (text, act) => {
    try {
      await act();
      say("done", text);
    } catch (error) {
      say("failed", `${text}: ${error.message}`);
    }
  };

  const issues = new Set([
    ...closes(pull.body ?? ""),
    ...changes.flatMap((change) => change.closes),
  ]);
  for (const issue of issues) {
    const read = await tryGet(ctx, `/issues/${issue}`);
    if (read.error !== undefined) {
      say("failed", `#${issue}: ${read.error}`);
      continue;
    }
    const label = (read.data.labels ?? []).find((each) => each.name === PROGRESS);
    if (read.data.state !== "closed")
      say("left", `#${issue} is still open: #${number} did not close it`);
    else if (label === undefined) say("already", `#${issue} is closed without "${PROGRESS}"`);
    else
      await step(`#${issue}: "${PROGRESS}" removed`, async () => {
        await forgeRequest(ctx.forge, ctx.fetch, "DELETE", `/issues/${issue}/labels/${label.id}`);
      });
  }

  const compare = baselineComparison(ctx);
  const key = compare(parent, merge);
  if (key.error !== undefined)
    say(
      "failed",
      `baseline key: could not compare ${short(merge)}'s with its first parent's: ${key.error}`,
    );
  else if (keepsKey(key)) say("already", "the landing keeps main's baseline key: nothing to adopt");
  else {
    const carries = !movesCode(key);
    const what =
      `the landing moves main's baseline key (${count(key.lines.length - 1, "file")}` +
      `${carries ? ", in spacing and plain comments only" : ""})`;
    // (--capped: after a capped landing replay main has its capped store only, #5857)
    const status = sxFill(ctx.env, ["baseline-status", merge, "--capped"]);
    const capped = (read) => (/capped at 256/u.test(read.said) ? ", capped at 256" : "");
    const replays =
      carries || status.status !== 1
        ? []
        : [...new Set(changes.map((change) => change.replayed))].filter(Boolean);
    for (const sha of replays)
      if (!present(ctx, sha))
        ctx.spawn(["fetch", "-q", "--no-tags", "--no-write-fetch-head", ctx.remote, sha]);
    // the commit whose complete store holds the same code's results: under the new key they need no fill (#8119), and
    // an adoption of the replay that stored them would have nothing to do (#9734)
    const storedAt = () => (carries ? parent : storedReplay(ctx, list, merge));
    let stored = status.status === 1 ? storedAt() : undefined;
    if (status.status === 0)
      say("already", `${what}; the baseline of ${short(merge)} is complete${capped(status)}`);
    else if (status.status !== 1)
      say("failed", `${what}; sx-fill baseline-status ${merge} --capped: ${status.said}`);
    else if (list.adopt === undefined && stored === undefined)
      say(
        "left",
        `${what}, and LIST names no "adopt" campaign: sx-fill want ${merge} fills its baseline, or after a landing ` +
          "replay sx-fill adopt --campaign '<the replay's>'",
      );
    else {
      const ran = [];
      let after;
      // runs sx-fill with `words`, its start and end printed, and reads the landed baseline's status after it
      const store = (name, words) => {
        const command = [ctx.env.SX_FILL || "sx-fill", ...words].map(quote).join(" ");
        ctx.out.write(`${name}: ${command} starts at ${new Date().toISOString()}\n`);
        const { status: exit, said } = sxFill(ctx.env, words);
        ctx.out.write(
          `${name}: ended at ${new Date().toISOString()}, exit ${exit}:\n    ${said}\n`,
        );
        ran.push({ name, command });
        after = sxFill(ctx.env, ["baseline-status", merge, "--capped"]);
      };
      if (stored === undefined) {
        store("adoption", ["adopt", "--campaign", list.adopt]);
        // (it stores a replay under the key of the commit it ran on, which comments alone can part from the merge's)
        if (after.status === 1) stored = storedAt();
      }
      if (stored !== undefined) store("carry", ["carry", stored, merge]);
      const name = ran.map((each) => each.name).join(" and ");
      const command = ran.map((each) => each.command).join("; ");
      const done =
        stored === undefined
          ? "adopted"
          : `carried over${carries ? "" : ` from the replayed ${short(stored)}`}`;
      const lost = replays.filter((sha) => !present(ctx, sha));
      if (after.status === 0)
        say(
          "done",
          `${what}; ${done}: the baseline of ${short(merge)} is complete${capped(after)}`,
        );
      else if (after.status === 1) {
        absent = `; no complete baseline of the landed main ${merge}: run ${command}`;
        say(
          "failed",
          `${what}; the ${name} left the baseline of ${short(merge)} incomplete: ${after.said}` +
            (lost.length === 0
              ? ""
              : `; the replayed ${lost.map(short).join(", ")} is not here: whether its store carries over is not judged`),
        );
      } else
        say(
          "failed",
          `${what}; after the ${name}, sx-fill baseline-status ${merge} --capped: ${after.said}`,
        );
    }
  }

  const places = cleanupPlaces(ctx.env, ctx.forge.repository);
  const hasClone =
    spawnSync("git", ["-C", places.clone, "rev-parse", "--git-dir"], { env: ctx.env }).status === 0;
  if (!hasClone)
    say(
      "left",
      `no clone at ${places.clone} (LANDING_CLONE): its branches and worktrees not looked at`,
    );
  let open;
  try {
    open = await openPulls(ctx.forge, ctx.fetch);
  } catch (error) {
    say("failed", `the open pull requests, without which no branch is deleted: ${error.message}`);
  }
  const targets = [
    ...changes.map((change) => ({
      name: change.branch,
      tip: change.head,
      key: change.key,
      kept: `refs/pull/${change.pull}/head`,
    })),
    // its commits are on main, which keeps them
    { name: list.branch, tip: head, key: `#${number}` },
  ];
  for (const target of open === undefined ? [] : targets)
    try {
      await retire(ctx, target, { places, hasClone, say, step, open });
    } catch (error) {
      say("failed", `branch ${target.name}: ${error.message}`);
    }
  // (a job, not a run here: half a minute or more on several cores, #8250)
  const counters = queueCounters(ctx, landingCampaign(list.branch), parent, merge);
  if (counters.unable !== undefined)
    say(
      "left",
      `the landing's counters: ${counters.unable}; to submit them: ${counters.command.map(quote).join(" ")}`,
    );
  else
    say(
      counters.earlier ? "already" : "done",
      `the landing's counters are queue job ${counters.job}: ${counters.read}`,
    );
  ctx.out.write(
    `cleanup of #${number}: ${Object.entries(counts)
      .filter(([, n]) => n > 0)
      .map(([state, n]) => `${n} ${state}`)
      .join(", ")}${absent}\n`,
  );
  return { failed: counts.failed, absent };
}

/** The commit `ref` names on the forge, or undefined. */
function remoteAt(ctx, ref) {
  return ctx
    .git(["ls-remote", ctx.remote, ref])
    .split("\n")
    .find((line) => line.endsWith(`\t${ref}`))
    ?.split("\t")[0];
}

/**
 * Retires the landed branch `name` at `tip`: deletes it on the forge, only at `tip`, when no open pull request is based
 * on it or comes from it and `kept` (a change's refs/pull/N/head) still holds `tip` there, and logs the deletion. The
 * clone's worktrees on it and its branch it only names: worktrees are their owners', and Git cannot delete the branch
 * safely while a builder works in the clone. Each branch it leaves it names with the open pull requests on it.
 */
async function retire(ctx, { name, tip, key, kept }, { places, hasClone, say, step, open }) {
  if (typeof name !== "string" || name === "" || name === "main") {
    say("left", `${key}'s branch: the forge names none but ${JSON.stringify(name)}`);
    return;
  }
  const on = open.flatMap(({ number, base, head }) =>
    base?.ref === name
      ? [`#${number}, based on it`]
      : head?.ref === name
        ? [`#${number}, whose branch it is`]
        : [],
  );
  const stands = on.length > 0 ? `open on it: ${on.join("; ")}` : "no open pull request on it";
  if (on.length > 0) {
    say("left", `branch ${name} (${stands})`);
    if (hasClone) inClone(ctx, places, name, tip, stands, say);
    return;
  }
  const onForge = remoteAt(ctx, `refs/heads/${name}`);
  const keeper = kept === undefined ? tip : remoteAt(ctx, kept);
  if (onForge === undefined) say("already", `branch ${name} is not on the forge`);
  else if (onForge !== tip)
    say(
      "left",
      `branch ${name} on the forge (its tip ${short(onForge)} is not the landed ${short(tip)}; ${stands})`,
    );
  else if (keeper !== tip)
    say(
      "left",
      `branch ${name} on the forge (${kept} is ${keeper === undefined ? "absent" : short(keeper)}, ` +
        `not the landed ${short(tip)}, so no ref would keep it; ${stands})`,
    );
  else
    await step(`branch ${name} deleted on the forge`, () => {
      ctx.git([
        "push",
        "-q",
        `--force-with-lease=refs/heads/${name}:${tip}`,
        ctx.remote,
        `:refs/heads/${name}`,
      ]);
      try {
        logDeleted(places.log, name, tip);
      } catch (error) {
        throw new Error(
          `deleted, but not logged (${error.message}): append "${name} ${tip}" to ${places.log}`,
        );
      }
    });
  if (!hasClone) return;
  inClone(ctx, places, name, tip, stands, say);
}

/**
 * Names the clone's worktrees on branch `name` as left for their owners, and the branch, if any, for whoever lands, with
 * what `stands` says of the open pull requests on it.
 */
function inClone(ctx, places, name, tip, stands, say) {
  for (const tree of worktreesOf(places.clone, ctx.env))
    if (tree.branch === name)
      say(
        "left",
        `worktree ${tree.path} on ${name} (worktrees are their owners', not the landing's)`,
      );
  const local = spawnSync(
    "git",
    ["-C", places.clone, "rev-parse", "--verify", "-q", `refs/heads/${name}`],
    { env: ctx.env, encoding: "utf8" },
  ).stdout.trim();
  if (local !== "")
    say(
      "left",
      `branch ${name} in the clone at ${short(local)}` +
        (local === tip ? "" : `, not the landed ${short(tip)}`) +
        ` (${stands})` +
        ": delete it once no builder works in the clone",
    );
}

/**
 * Runs the tool; returns its exit status. Git runs in `cwd`; `readFile` and `writeFile` reach the list file; `pause(ms)`
 * waits between fetches.
 */
export async function run({
  argv,
  env,
  fetch,
  stdout: out,
  stderr: errors,
  cwd,
  readFile,
  writeFile,
  pause,
}) {
  const stdout = redactingOutput(out, env);
  const stderr = redactingOutput(errors, env);
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true }));
  } catch (error) {
    stderr.write(`${error.message}\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    stdout.write(USAGE);
    return 0;
  }
  const [step, listPath, key, ...rest] = positionals;
  const arity = { check: 2, assemble: 2, drop: 3, land: 2, cleanup: 2 }[step];
  if (arity === undefined || positionals.length !== arity || rest.length > 0) {
    stderr.write(USAGE);
    return 2;
  }
  if (step === "land" && (values.holder === undefined || values.by === undefined)) {
    stderr.write(`land needs --holder and --by\n${USAGE}`);
    return 2;
  }
  if (values.local && (step !== "assemble" || values["dry-run"])) {
    stderr.write(`--local goes with assemble alone, without --dry-run\n${USAGE}`);
    return 2;
  }
  if ((step === "check" || step === "cleanup") && values["dry-run"]) {
    stderr.write(`${step} takes no --dry-run: check is the preview, and writes nothing\n${USAGE}`);
    return 2;
  }
  if (values["fill-after"] && !["check", "assemble", "land"].includes(step)) {
    stderr.write(`--fill-after goes with check, assemble and land\n${USAGE}`);
    return 2;
  }
  const waitMinutes = Number(values.wait ?? QUICK_MINUTES);
  if (
    values.wait !== undefined &&
    (step !== "check" || !/^[1-9]\d*$/u.test(values.wait) || waitMinutes > BUDGET_MINUTES)
  ) {
    stderr.write(
      `--wait goes with check, a whole number of minutes from 1 to ${BUDGET_MINUTES}\n${USAGE}`,
    );
    return 2;
  }
  const unapproved =
    step === "check" || (step === "assemble" && (values["dry-run"] || values.local));
  const { list, changes, refusals } = readList(listPath, readFile, step, unapproved);
  if (refusals.length > 0) {
    stderr.write(`${refusals.join("\n")}\n`);
    return 2;
  }
  let forge;
  try {
    forge = forgeFromEnvironment(env);
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 2;
  }
  const ctx = {
    forge,
    fetch,
    env,
    out: stdout,
    errors: stderr,
    waitMinutes,
    remote: values.remote,
    dryRun: values["dry-run"],
    local: values.local,
    fillAfter: values["fill-after"],
    listPath,
    writeFile,
    cwd,
    pause,
    screens: storeOf(env),
  };
  Object.assign(ctx, gitIn(cwd, env), {
    histories: new Map(),
    blobs: new Map(),
    compared: new Map(),
  });
  const steps = {
    check: () => check(ctx, list, changes),
    assemble: () => assemble(ctx, list, changes),
    drop: () => drop(ctx, list, changes, `#${key.replace(/^#/u, "")}`, listPath),
    land: () => land(ctx, list, changes, values.holder, values.by),
    cleanup: () => cleanup(ctx, list, changes),
  };
  try {
    const result = await steps[step]();
    // (after the step's own output, whose first line `compiler-replay landing-submit` reads)
    for (const change of changes)
      if (change.overLimit) stdout.write(`${overLimitNotice(change.key, change.overLimit)}\n`);
    if (result.refusals !== undefined) {
      stderr.write(`${result.refusals.join("\n")}\n`);
      return 2;
    }
    return result.status ?? (result.failed > 0 ? 1 : 0);
  } catch (error) {
    stderr.write(
      `${error instanceof ForgeError || error instanceof GitError ? error.message : error.stack}\n`,
    );
    return 1;
  }
}

if (import.meta.main)
  process.exitCode = await run({
    argv: process.argv.slice(2),
    env: process.env,
    fetch: globalThis.fetch,
    stdout: process.stdout,
    stderr: process.stderr,
    cwd: process.cwd(),
    readFile: (path) => readFileSync(path, "utf8"),
    writeFile: (path, text) => writeFileSync(path, text),
  });
