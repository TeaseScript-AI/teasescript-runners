import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

// Its sibling modules load only after this guard: run as a lone copy outside its checkout, it says so in one line and
// exits 2 instead of failing on an import (#2366).
let siblings;
try {
  siblings = await Promise.all([
    import("./test-runner/costly-test-files.mjs"),
    import("./check/run-parallel.mjs"),
    import("./test-runner/test-shards.mjs"),
    import("./pnpm-install.mjs"),
    import("./test-runner/focused-run-route.mjs"),
    import("./player-texts/inputs.mjs"),
    import("./check/steps-at-once.mjs"),
    import("./moves/test-reach.mjs"),
    import("./check/diagnostic-tests.mjs"),
  ]);
} catch (error) {
  if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
  process.stderr.write(
    `check-changed: run it from its checkout, whose tools/ holds the modules it imports (${error.message}); on a ` +
      "branch that predates it, run main's from your worktree: node /opt/teasescript-agents/teasescript-main/current/tools/check-changed.mjs\n",
  );
  process.exit(2);
}
const [
  { costlyTestSeconds, otherTestSeconds },
  { summaryLine },
  {
    EVEN,
    HELD_LISTS,
    isSuiteTestPath,
    isTypeCoreTestFile,
    leftOutTestFiles,
    refusalEntries,
    shardFiles,
    suiteTestFiles,
  },
  { installMismatch },
  { checkChangedRoute, handOff, queuedLine },
] = siblings;
const { jobGate, stepEnv } = siblings[6];
const { testsReaching } = siblings[7];
const { changedDiagnostics, testsMentioning } = siblings[8];

// Runs before a push the checks CI fails on for what changed since a base (`check` lists them, last the compiled tests
// `test-runner/` selects); exit 0 passed, 1 failed, 2 cannot run. Run `--quick` before the first queue job: each check
// CI runs that is fast on the changed files (`quick`), changed type-core tests frozen (`frozenChanged`), then a line
// with its command for each it leaves, the other compiled tests among them.

// `--quick`'s last line names apart what the changed paths call for and did not run (`STILL NEEDED`, #8704). The exit
// status tells of what ran alone: most changes leave something.

// Of more than `NAMED_AT_MOST` compiled tests that line gives the count and `--quick --tests NAME`, which finds the same
// files again and runs them alone, or part i of N; the last line gives each NAME. Its own last line says how many ran,
// for a READY to quote.
//   node tools/check-changed.mjs --quick --tests NAME [--part i/N] [--base <ref>] [<file>...]

// `--needed` finds what `STILL NEEDED` names again, queues each as a job of its own and waits for all of it: the line
// `--quick` prints above its last one. It ends with what passed and what failed; exit 0 only when all passed, and
// `--quick` itself on the same files and base: before (`stateOf`), or as one more job.
//   node tools/check-changed.mjs --quick --needed [--base <ref>] [<file>...]

// Both modes end with such a line for each suite that they never run and the change can fail (`suitesLeft`): a pull
// request has no CI run of its own, so what nobody runs fails first in the landing's (#7791).

// On the LXC a `--quick` run whose change has no code file runs here, not on the queue: the document checks alone
// (`DOCUMENT_CHECKS`), light scripts that read files (#6862). A code file is a path another quick check reads: any path
// but documents (`isDocument`), and a document such a check reads, as the recursion check `docs/RESOURCE-LIMITS.md`.
// A run with a code file first runs its light checks here (`lightPlan`); where one fails, it ends and queues nothing.

//   node tools/check-changed.mjs [--merged] [--base <ref>], or --merged-checkout <commit> --base <ref>
//   node tools/check-changed.mjs --quick [--base <ref>] [--fix] [--text <file>]... [<file>...]; --commit <commit>
//   --base <ref>, without --fix, checks <commit> instead, in a temporary worktree with this checkout's node_modules
//   node tools/check-changed.mjs --print-base: runs nothing, prints the base a run without --base takes (focused-run's --base for a job)

/** The projects a changed path can belong to, each with the package scripts or commands that check it. */
export const PROJECTS = {
  typescript: {
    // (and the tests' fixture data, which only the tests read: CI runs them)
    claims: (path) =>
      (/^(?:src|tests|playground|player)\/.*\.(?:ts|mts|cts|tsx)$/u.test(path) &&
        !path.startsWith("player/vue/")) ||
      path.startsWith("tests/fixtures/") ||
      path === "tsconfig.json",
    checks: ["tsc"],
  },
  families: { claims: (path) => path.startsWith("tests/families/"), checks: ["test:families"] },
  "player-vue": {
    claims: (path) => path.startsWith("player/vue/") || path === "tools/vue-typecheck.cjs",
    checks: ["typecheck:player", "lint:design"],
  },
  // `test:lint`'s rule tests read far more than a claim can name: `.oxlintrc.json`, the tools that run and count them
  // (one by a computed path), and the repository's own sources and test helpers, which they lint as fixtures; a trace
  // found 859 tracked files (#2431). So it runs for every change that is not documentation only, as oxlint does, which
  // takes longer and runs beside it. Its claim stays, so that a path under it is not an unknown kind (every project).
  // (`tools/oxlint/tsconfig.json`, which `test:lint` compiles the rules with, extends the root one)
  "oxlint-rules": {
    claims: (path) => path.startsWith("tools/oxlint/") || path === "tsconfig.json",
    everyChange: true,
    checks: ["test:lint"],
  },
  tools: {
    claims: (path) =>
      /^tools\/(?:check\/|moves\/|test-runner\/)?[^/]+\.(?:mjs|cjs|js)$/u.test(path) ||
      path.startsWith("tools/repository-checks/") ||
      path === "knip.ts" ||
      // (the brief's start fields, which `tools/brief/brief.test.mjs` reads)
      path === "docs/agents/start-fields.json",
    checks: ["test:verification"],
  },
  // Prettier's configuration and ignore file change how every file formats, not only the changed ones.
  formatting: {
    claims: (path) => path === ".prettierrc.json" || path === ".prettierignore",
    checks: ["format:check"],
  },
  // (the shadcn rules resolve component imports through the root tsconfig's paths, then the Playroom's)
  "design-lint": {
    claims: (path) =>
      path === "eslint.design.config.mjs" ||
      path === "tsconfig.json" ||
      path === "player/vue/tsconfig.json",
    checks: ["lint:design", "test:lint:design"],
  },
};

/** Root configuration files that only the checks run for every change read: oxlint's, which `test:lint` reads too. */
const READ_BY_ALWAYS_RUN_CHECKS = new Set([".oxlintrc.json"]);

/** A documentation path selects no project's checks; its Markdown links are checked on every run (`doc links`). */
const isDocumentation = (path) =>
  path.endsWith(".md") || (path.startsWith("docs/") && path.endsWith(".txt"));
/**
 * A document: documentation, or another file under `docs/` that is not code (the brief's start fields, the brand
 * images), which no module imports, so that knip, the baseline inputs and the compiled tool tests need not read it.
 */
const isDocument = (path) =>
  isDocumentation(path) || (path.startsWith("docs/") && !CODE.test(path));

/**
 * The projects whose checks `paths` need. A project with `everyChange` is needed by every path but a document. A path
 * no project claims, documents and the configuration only the checks run for every change read aside, needs every
 * project: an unknown kind of path is checked by everything, never by nothing. A document needs only the projects that
 * claim it.
 */
export function projectsFor(paths) {
  const projects = new Set();
  for (const path of paths) {
    if (isDocumentation(path)) continue;
    const claiming = Object.keys(PROJECTS).filter((name) => PROJECTS[name].claims(path));
    if (isDocument(path)) {
      for (const name of claiming) projects.add(name);
      continue;
    }
    for (const name of Object.keys(PROJECTS)) if (PROJECTS[name].everyChange) projects.add(name);
    if (READ_BY_ALWAYS_RUN_CHECKS.has(path)) continue;
    for (const name of claiming.length > 0 ? claiming : Object.keys(PROJECTS)) projects.add(name);
  }
  // (in `PROJECTS`' order, whatever path came first)
  return new Set(Object.keys(PROJECTS).filter((name) => projects.has(name)));
}

/** Whether a path of `touched` calls for `check` by what it is, and not only as every change does (`everyChange`). */
export function callsFor(check, touched) {
  return touched.some((path) => {
    if (isDocumentation(path)) return false;
    const claiming = Object.values(PROJECTS).filter(({ claims }) => claims(path));
    return claiming.length === 0
      ? !isDocument(path)
      : claiming.some(({ checks }) => checks.includes(check));
  });
}

/** The checks `projects` run, each once although several projects name it, in the order the projects name them. */
export function checksOf(projects) {
  return [...new Set([...projects].flatMap((project) => PROJECTS[project].checks))];
}

/** What it never runs, named in its last line: no CI run comes before the landing's (#7791). */
export const NEVER_RUN = "the compiled test suite (CI runs it only at the landing)";
/** What it does not run, named in its last line, when it ran the tool tests (`tools/test-runner/tool-tests.mjs`). */
export const REST_NOT_RUN = "the rest of the compiled test suite (CI runs it only at the landing)";
/** What it does not run, named in its last line, when it ran the core's inventory tests too. */
export const CORE_REST_NOT_RUN =
  "the rest of the compiled test suite, the type core's other tests included (CI runs it only at the landing)";

/** What its last line also names as not run when a changed path is one `PLAYER_PATH` matches (#2484). */
export const PLAYER_BROWSER_SMOKE =
  "the Playroom's browser smoke (owed and run by nobody here or in CI: " +
  "node tools/player-smoke/queue-smoke.mjs --owner O --campaign C <a pushed commit>)";
/** The same as `--needed` runs it. */
const SMOKE_HERE =
  'node tools/player-smoke/queue-smoke.mjs --owner focused-run --campaign needed-smoke "$(git rev-parse HEAD)"';
/** The held tests' comparison, which queues its own jobs. */
const HELD_HERE =
  'node tools/test-runner/main-listing.mjs compare --commit "$(git rev-parse HEAD)"';

/**
 * The paths whose change `docs/testing/VERIFY-PLAYROOM-AND-BRIDGE.md` says needs the Playroom's browser smoke: the Playroom and
 * its fixture packages.
 */
const PLAYER_PATH = /^(?:player|tests\/fixtures\/packages)\//u;

/** The Playroom's preview checks, which no CI run plays either (#9582). */
export const PLAYER_PREVIEW = "the Playroom's preview checks";
const PREVIEW_LINE = "node tools/player-preview-checks.mjs";
/**
 * The folders and files whose change needs them: what their groups press and read, not all that a preview page loads,
 * so that the line keeps its meaning.
 */
const PREVIEW_PATHS = [
  // the tools menu, settings, fullscreen, the sidebar and the focus mark
  "player/vue/src/components/",
  "player/vue/src/shell/",
  "player/vue/src/style.css",
  "player/theme/palette.ts",
  // media playback
  "player/media/",
  "player/presentation/notices.ts",
  "player/vue/src/generatedAudio.ts",
  "player/vue/src/notifications/",
  "player/vue/src/session/useSessionMedia.ts",
  "player/vue/src/stage/",
  "player/vue/src/start-and-end/",
  // the wheel over the conversation, and the composer
  "player/vue/src/transcript/",
  "player/vue/src/interaction/",
  // what the preview shows
  "player/engine-bridge/development-scenario-build.ts",
  "player/vue/src/development/",
  // the checks' own modules
  "tools/failure-artifacts.mjs",
  "tools/player-preview-checks.mjs",
  "tools/player-preview-server.mjs",
  "tools/player-smoke/shown-within.mjs",
];
const owesPreview = (path) => PREVIEW_PATHS.some((start) => path.startsWith(start));

/** The core, a change to which prints the suites that pin its work. */
const CORE = "src/type-inference/core/";
/** The new type checker, which takes the core's place once it is whole (ADR 0033). */
const CHECKER = "src/type-inference/checker/";
/** The accepted record's pages, which merge by union. */
const ACCEPTED_RECORD = "docs/specifications/type-inference-accepted-record/";
/**
 * The paths whose change runs the pin-suite mapper, in both modes: the core; every `.ts` file under `tests/`, which it
 * reads for its marks and its net; and the mapper itself.
 */
const PINS_READ = (path) =>
  path.startsWith(CORE) ||
  (path.startsWith("tests/") && path.endsWith(".ts")) ||
  path === "tools/repository-checks/pin-suites.mjs";
/**
 * The pin-suite mapper's test, which also holds the families' rules (each bound a family records is pinned; `main` and
 * `measured` only at an admitted position): CI runs it in `test:verification`, which neither mode runs, so a family's
 * change passed here and failed CI (#5602). It reads what the mapper reads and the modules the mapper finds the suite's
 * test files through, which it copies.
 */
const PIN_RULES = "tools/repository-checks/pin-suites.test.mjs";
const PIN_RULES_MODULES = [
  PIN_RULES,
  "tools/test-runner/test-shards.mjs",
  "tools/test-runner/costly-test-files.mjs",
  "tools/fixture-git.mjs",
];
const PIN_RULES_READ = (path) => PINS_READ(path) || PIN_RULES_MODULES.includes(path);

/** The line a changed type-core test file that `tools/test-runner/costly-test-files.mjs` does not list prints (#2088). */
export const UNKNOWN_TO_COSTLY =
  "unknown to costly-test-files: run in full; the entry lands from CI at merge";

/**
 * The type-core test files among `paths` that `tools/test-runner/costly-test-files.mjs` does not list (#2088). The table lists every
 * type-core test file, so a new one is the unknown kind, and its default is the conservative one: it runs in full, as
 * every file does (`tools/test-runner/test-shards.mjs` counts it at `otherTestSeconds`), and the coordinator lands its entry from
 * the merge's CI runs. Another test file the table lacks is not unknown: the table lists only those of 10 s or more.
 */
export function unknownToCostly(paths) {
  return paths.filter(
    (path) =>
      path.startsWith("tests/") &&
      isSuiteTestPath(path.slice("tests/".length), ".test.ts") &&
      isTypeCoreTestFile(path) &&
      costlyTestSeconds[path.slice("tests/".length).replace(/\.ts$/u, ".js")] === undefined,
  );
}

/** The long-lived branch: the default base (`branchedFrom`), and what a merge commit may merge (`strayMerges`). */
const TRUNK = "origin/main";

/** The base this run was given or found, as `options` returns it. */
let baseRef = TRUNK;

/**
 * The branch the change is merged into, for a queue job's `--merged-with`: the one `baseRef` names on `origin`; of a
 * commit, as a job is given its base, main where main holds it, else the one branch whose tip it is. Where none is, or
 * it is the change's own (a base since the last push), the caller fills it in, like the owner.
 */
function baseBranch() {
  const unknown = "<its base branch>";
  const own = git("branch", "--show-current");
  if (baseRef.startsWith("origin/") && baseRef !== `origin/${own}`)
    return baseRef.slice("origin/".length);
  const onTrunk = spawnSync("git", ["merge-base", "--is-ancestor", baseRef, TRUNK]).status === 0;
  if (baseRef === "main" || onTrunk) return "main";
  const name = "--format=%(refname:lstrip=3)";
  const tips = git("for-each-ref", name, "--points-at", baseRef, "refs/remotes/origin/");
  return /^.+$/u.test(tips) && tips !== own ? tips : unknown;
}

/** `queuedLine` for the change since `onto`, on its merge with its base branch. */
const queuedChange = (line, onto, parts = {}) =>
  queuedLine(line, onto, process.env, undefined, { ...parts, mergedWith: baseBranch() });

/**
 * The merge commits in `from..head` the workflow does not make (#2106): `<commit> <subject>: <why, what to do>`. A merge
 * passes when each later parent is on `TRUNK`, not on `base`; the first parent's line is unchecked. A lookup git cannot
 * answer, or a shallow clone's "no", fails as unproven; with `queueHint`, a merge of exactly the base's commit is named
 * first as the queue's merged checkout, and still fails.
 */
export function strayMerges(from, head, base, baseName, queueHint = false) {
  // (a shallow clone lacks history, so there git's "not an ancestor" proves nothing)
  const shallow = git("rev-parse", "--is-shallow-repository") === "true";
  // (true or false, or why git cannot answer)
  const holds = (ref, commit, name = ref) => {
    const lookup = spawnSync("git", ["merge-base", "--is-ancestor", commit, ref], {
      encoding: "utf8",
    });
    if (lookup.status === 0) return true;
    if (lookup.status === 1) return shallow ? `${name}: the clone is shallow` : false;
    return `${name}: ${lookup.stderr.trim().split("\n")[0] || `git exit ${lookup.status}`}`;
  };
  const refs = `${baseName}, ${TRUNK}`;
  const stray = [];
  for (const line of git("rev-list", "--merges", "--parents", `${from}..${head}`).split("\n")) {
    if (line === "") continue;
    const [commit, first, ...merged] = line.split(" ");
    const why = [];
    for (const parent of merged) {
      const short = parent.slice(0, 9);
      if (
        queueHint &&
        commit === head &&
        merged.length === 1 &&
        parent ===
          spawnSync("git", ["rev-parse", "--verify", "--quiet", `${base}^{commit}`], {
            encoding: "utf8",
          }).stdout.trim()
      ) {
        why.push(
          `merges ${short}, the base's commit itself, as the queue's merged checkout does: if this is one, run it as ` +
            `--merged-checkout ${first} --base ${baseName}; if you merged the base into your branch yourself, rebase ` +
            `onto ${baseName} instead`,
        );
        continue;
      }
      const onBase = holds(base, parent, baseName);
      if (onBase === true) {
        why.push(
          `merges ${short}, which the base already holds: a branch takes its own base's new commits by a rebase, not ` +
            `a merge: git rebase ${baseName} drops this merge (only main merged into a branch of another base passes)`,
        );
        continue;
      }
      const onTrunk = holds(TRUNK, parent);
      if (onBase === false && onTrunk === true) continue;
      const errors = [...new Set([onBase, onTrunk].filter((answer) => typeof answer === "string"))];
      why.push(
        errors.length > 0
          ? `merges ${short}, which git cannot place (${errors.join("; ")}): ` +
              (shallow ? "deepen the clone (git fetch --unshallow)" : `fetch ${refs}`) +
              " and run again"
          : `merges ${short}, which ${TRUNK} does not hold: rebase onto ${baseName} instead, or, if it has ` +
              `landed on main since your last fetch, fetch ${refs} and run again`,
      );
    }
    if (why.length > 0)
      stray.push(
        `${commit.slice(0, 9)} ${git("log", "-1", "--format=%s", commit)}: ${why.join("; ")}`,
      );
  }
  return stray;
}

/** The extensions `pnpm run format:check` covers, and its pattern. */
const FORMATTED = /\.(?:ts|tsx|cts|mts|js|jsx|cjs|mjs|vue)$/u;
const FORMAT_GLOB = "**/*.{ts,tsx,cts,mts,js,jsx,cjs,mjs,vue}";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

/**
 * The path names a Git command lists with `-z`, each as it is named: elsewhere Git quotes a name with a quote or, by
 * default, a non-ASCII character. (A name that is not UTF-8 reads with U+FFFD for its bad bytes.)
 */
const namesFrom = (...args) =>
  execFileSync("git", args, { encoding: "utf8" })
    .split("\0")
    .filter((name) => name !== "");

/**
 * Whether `dist/` is the queue's build of the checked tree: a job's built checkout at the commit `SX_BUILT_HEADS` names,
 * unchanged, tracked or not, and no `dist/` entry newer than `SX_BUILT_AT` (by modification time, as
 * `build-typescript.mjs` judges: an edit keeping the old time is not seen). Else it builds; the queue refuses that.
 */
function builtByQueue() {
  const here = realpathSync(process.cwd());
  const built = (process.env.SX_BUILT_HEADS ?? "")
    .split(":")
    .find((entry) => entry.slice(0, entry.lastIndexOf("=")) === here);
  const since = Number(process.env.SX_BUILT_AT) * 1000;
  if (built === undefined || !Number.isFinite(since) || !existsSync("dist")) return false;
  // (the folders too: a removed output changes only its folder's time)
  const written = [
    "dist",
    ...readdirSync("dist", { recursive: true }).map((path) => join("dist", path)),
  ].some((path) => lstatSync(path).mtimeMs > since);
  return (
    !written &&
    git("rev-parse", "HEAD") === built.slice(built.lastIndexOf("=") + 1) &&
    git("status", "--porcelain", "--untracked-files=all") === ""
  );
}

/** A reason the checks cannot run: exit 2. */
export class CannotRun extends Error {}

function cannotRun(message) {
  throw new CannotRun(message);
}

const USAGE =
  "usage: node tools/check-changed.mjs [--merged] [--base <ref>], or --merged-checkout <commit> --base <ref>, " +
  "or --quick [--base <ref>] [--fix] [--text <file>]... [<file>...], " +
  "or --quick --commit <commit> --base <ref> [--text <file>]... [<file>...], or --quick --tests <name> [--part i/N] " +
  "[--base <ref>] [<file>...], or --quick --needed [--base <ref>] [<file>...], or --print-base, or --help; on the LXC " +
  "it runs through focused-run";

/** Whether this run is `--quick`'s, which its last line says. */
const QUICK = process.argv.slice(2).includes("--quick");

/**
 * `argv` as `USAGE` takes it, else it cannot run: `--merged`, `--merged-checkout`'s commit (or null), `--quick`'s options
 * (`--commit`'s commit or null), and `--base`, which `--merged-checkout` and `--commit` need (undefined without one).
 */
function given(argv) {
  let merged = false;
  const flags = new Set();
  const texts = [];
  const files = [];
  const values = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--merged" && !merged) merged = true;
    else if (
      ["--quick", "--needed", "--fix", "--print-base"].includes(argument) &&
      !flags.has(argument)
    )
      flags.add(argument);
    else if (argument === "--text" && index + 1 < argv.length) texts.push(argv[(index += 1)]);
    else if (QUICK && !argument.startsWith("--")) files.push(argument);
    else if (
      ["--base", "--merged-checkout", "--commit", "--tests", "--part"].includes(argument) &&
      !values.has(argument) &&
      index + 1 < argv.length
    )
      values.set(argument, argv[(index += 1)]);
    else cannotRun(USAGE);
  }
  const mergedCheckout = values.get("--merged-checkout") ?? null;
  if (mergedCheckout !== null && (merged || !values.has("--base"))) cannotRun(USAGE);
  const quick = flags.has("--quick");
  if (quick ? merged || mergedCheckout !== null : flags.has("--fix") || texts.length > 0)
    cannotRun(USAGE);
  const commit = values.get("--commit") ?? null;
  // (`--fix` would rewrite files of the worktree, which is removed)
  if (commit !== null && (!quick || !values.has("--base") || flags.has("--fix"))) cannotRun(USAGE);
  const tests = values.get("--tests") ?? null;
  const part = values.get("--part") ?? null;
  // (`--commit`'s worktree has no build)
  if (tests !== null && (!quick || commit !== null || flags.has("--fix") || texts.length > 0))
    cannotRun(USAGE);
  if (part !== null && (tests === null || !/^[1-9]\d*\/[1-9]\d*$/u.test(part))) cannotRun(USAGE);
  const needed = flags.has("--needed");
  if (needed && (!quick || commit !== null || tests !== null || flags.has("--fix") || texts.length))
    cannotRun(USAGE);
  const printBase = flags.has("--print-base");
  if (printBase && argv.length > 1) cannotRun(USAGE);
  return {
    merged,
    mergedCheckout,
    quick,
    commit,
    tests,
    part,
    needed,
    fix: flags.has("--fix"),
    texts,
    files,
    printBase,
    ref: values.get("--base"),
  };
}

/**
 * `given(argv)` with its base: `--base`, else the open pull request's base, else `branchedFrom`'s, whose `line` naming
 * it a run prints.
 */
function options(argv) {
  const chosen = inQueuesMerge(given(argv));
  if (chosen.ref !== undefined) return chosen;
  const pr = spawnSync("gh", ["pr", "view", "--json", "baseRefName", "-q", ".baseRefName"], {
    encoding: "utf8",
  });
  if (pr.status === 0 && pr.stdout.trim() !== "")
    return { ...chosen, ref: `origin/${pr.stdout.trim()}` };
  const { ref, line } = branchedFrom();
  return { ...chosen, ref, line };
}

/**
 * `chosen` as `--merged-checkout`, whatever its `--base`, in a checkout that a queue job merged with its base
 * (`--merged-with`), which the queue's two variables prove (a named checkout's end in its name): HEAD is that merge, or
 * the commit itself where it held the base. From another base, what the merged one gained would count as the change.
 */
function inQueuesMerge(chosen) {
  if (chosen.mergedCheckout !== null || chosen.commit !== null) return chosen;
  for (const name of Object.keys(process.env).filter((key) => key.startsWith("SX_MERGED_HEAD"))) {
    const commit = process.env[name];
    const base = process.env[name.replace("HEAD", "BASE")];
    const [head, ...parents] = git("rev-list", "--parents", "-n", "1", "HEAD").split(" ");
    if (head === commit || parents.join(" ") === `${commit} ${base}`)
      return { ...chosen, merged: false, mergedCheckout: commit, ref: base };
  }
  return chosen;
}

/**
 * The base of a branch without a pull request: `TRUNK`, where HEAD's first-parent line meets its own (a merge of main
 * into the branch does not count; a lane stacked on another is given `TRUNK`), with a line naming that commit. Exit 2
 * when unproven: in a shallow clone, without `TRUNK`, or where the lines never meet (#2409).
 */
export function branchedFrom() {
  const pass = "name the base with --base";
  if (git("rev-parse", "--is-shallow-repository") === "true")
    cannotRun(
      `no --base and no pull request, and the clone is shallow: deepen it (git fetch --unshallow), or ${pass}`,
    );
  const line = spawnSync("git", ["rev-list", "--first-parent", TRUNK, "--"], { encoding: "utf8" });
  if (line.status !== 0)
    cannotRun(
      `no --base and no pull request, and no ${TRUNK} to tell the base by: fetch ${TRUNK}, or ${pass}`,
    );
  const trunk = new Set(line.stdout.split("\n"));
  const own = git("rev-list", "--first-parent", "HEAD", "--").split("\n");
  for (const [back, commit] of own.entries())
    if (trunk.has(commit))
      return {
        ref: TRUNK,
        line:
          `check-changed: no --base and no pull request: base ${TRUNK}, whose own line HEAD's leaves at ` +
          `${commit.slice(0, 9)}, ${back} commits back (a change stacked on another branch: --base origin/<that branch>)`,
      };
  return cannotRun(
    `no --base and no pull request, and HEAD's line never meets ${TRUNK}'s: ${pass}`,
  );
}

/**
 * `--merged-checkout`: the commit `name` names, once HEAD is proven to be it, or its merge with `ref`'s commit, the
 * commit first.
 */
function mergedCheckoutCommit(name, ref) {
  // (a commit's full SHA, and how the message names it: a full SHA as its first 9 characters)
  const commit = (of) => {
    let sha;
    try {
      sha = git("rev-parse", "--verify", "--quiet", `${of}^{commit}`);
    } catch {
      cannotRun(`no commit ${of}: fetch it`);
    }
    return [sha, of === sha ? sha.slice(0, 9) : `${of} (${sha.slice(0, 9)})`];
  };
  const [branch, branchName] = commit(name);
  const [base, baseName] = commit(ref);
  const [head, ...parents] = git("rev-list", "--parents", "-n", "1", "HEAD").split(" ");
  if (head === branch) return branch;
  if (parents.length === 2 && parents[0] === branch && parents[1] === base) {
    process.stdout.write(
      `check-changed: HEAD (${head.slice(0, 9)}) merges ${baseName} into ${branchName}; only ` +
        `${branchName}'s merge commits are judged\n`,
    );
    return branch;
  }
  return cannotRun(
    `--merged-checkout ${branchName}: HEAD (${head.slice(0, 9)}) is neither that commit nor its merge with ` +
      `${baseName}, whose first parent is that commit and second the base's`,
  );
}

/** The prefix of every temporary worktree `--merged` and `--commit` make. */
const TEMPORARY_PREFIX = join(tmpdir(), "check-changed-merged-");

/**
 * Removes `directory`, a temporary worktree of the repository at `repository`, and returns `null`; or, when
 * `directory` is not one this tool made (its absolute path under `TEMPORARY_PREFIX`) and registered as a worktree of
 * that repository, removes nothing and returns why.
 */
export function removeTemporaryWorktree(directory, repository) {
  const real = (path) => (existsSync(path) ? realpathSync(path) : resolve(path));
  if (resolve(directory) !== directory || !directory.startsWith(TEMPORARY_PREFIX))
    return `${directory} is not a temporary worktree of check-changed`;
  const listed = spawnSync("git", ["-C", repository, "worktree", "list", "--porcelain"], {
    encoding: "utf8",
  }).stdout.split("\n");
  if (!listed.includes(`worktree ${real(directory)}`) && !listed.includes(`worktree ${directory}`))
    return `${directory} is not a worktree of ${repository}`;
  if (
    spawnSync("git", ["-C", repository, "worktree", "remove", "--force", directory]).status !== 0
  ) {
    rmSync(directory, { recursive: true, force: true });
    spawnSync("git", ["-C", repository, "worktree", "prune"]);
  }
  return null;
}

/** The checks running now, each its own process group, so `stop` reaches their children too. */
const running = new Set();
const stop = () => {
  for (const child of running)
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {}
};

/** The formatter CI's version pins: `agent-prettier` on the LXC, else the installed one when its version is the pin. */
function prettier() {
  if (spawnSync("agent-prettier", ["--version"], { stdio: "ignore" }).status === 0)
    return ["agent-prettier"];
  const pinned = JSON.parse(readFileSync("package.json", "utf8")).devDependencies?.prettier;
  if (!existsSync("node_modules/prettier/package.json"))
    cannotRun(
      "node_modules has no prettier: install the repository's with `pnpm install --frozen-lockfile`",
    );
  const installed = JSON.parse(readFileSync("node_modules/prettier/package.json", "utf8")).version;
  if (installed !== pinned)
    cannotRun(
      `node_modules has prettier ${installed}, but package.json pins ${pinned}: install the repository's with ` +
        "`pnpm install --frozen-lockfile`",
    );
  return [process.execPath, "node_modules/prettier/bin/prettier.cjs"];
}

/**
 * The checks this run started, in order, the verdicts of those that ended, and, once every check has started, the
 * project checks no changed path needs, and the Playroom's browser checks a changed path owes: what the last line
 * names (`lastLine`).
 */
const progress = {
  started: [],
  ended: new Map(),
  notNeeded: null,
  owed: [],
  // (the compiled tests a failed fast check kept from starting, with why)
  stopped: [],
  // (`REST_NOT_RUN` or `CORE_REST_NOT_RUN` once it runs compiled tests)
  notRun: NEVER_RUN,
};

/** The gate every check waits at for its turn, so that no more run at once than `jobGate` gives (#7280). */
let gate = null;

/** Sets `gate` before any check or `--fix` runs: a figure `jobGate` cannot read is a run that cannot run. */
function openGate() {
  try {
    gate = jobGate();
  } catch (error) {
    cannotRun(error.message);
  }
}

/**
 * A check's run, once the gate lets it start: its verdict, seconds and output; `shown` prints the output also when it
 * passes. One whose turn comes after a signal has ended the run does not start.
 */
function run(name, command, args, shown = false) {
  progress.started.push(name);
  return gate(
    () =>
      new Promise((resolve) => {
        if (ended) {
          resolve({ name, passed: false, seconds: 0, output: "", shown, code: null });
          return;
        }
        const start = performance.now();
        const child = spawn(command, args, {
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
          env: stepEnv(),
        });
        running.add(child);
        let output = "";
        child.stdout.on("data", (chunk) => (output += chunk));
        child.stderr.on("data", (chunk) => (output += chunk));
        child.on("error", (error) => {
          progress.ended.set(name, false);
          resolve({ name, passed: false, seconds: 0, output: error.message, shown, code: null });
        });
        child.on("close", (code) => {
          running.delete(child);
          progress.ended.set(name, code === 0);
          const seconds = (performance.now() - start) / 1000;
          resolve({ name, passed: code === 0, seconds, output, shown, code });
        });
      }),
  );
}

/** A check that has already ended (the merge-commit scan, in this process): its result, which the last line counts. */
function settled(name, passed, seconds, output) {
  progress.started.push(name);
  progress.ended.set(name, passed);
  return { name, passed, seconds, output, shown: false };
}

/**
 * The last line (#2106), so that no run, also one that cannot run or is stopped, can be read as one that ran more: what
 * ran, failed, and did not run, a check a signal stopped, a project check no changed path needs and the compiled suite
 * included. `--quick`'s names what the changed paths call for apart from what no change runs there (`always`, #8704).
 */
function lastLine() {
  if (leftRun !== null) return leftRun();
  if (QUICK) {
    const { ok, skipped, failed, notRun, done, light } = quickProgress;
    const seconds = (performance.now() / 1000).toFixed(1);
    if (light)
      return (
        `check-changed --quick: failed: ${failed.join(", ")}; ${ok} other light checks ok` +
        `${skipped.length > 0 ? `, could not run here: ${skipped.join(", ")}` : ""}; nothing queued, and the other ` +
        `checks NOT RUN: repair this, then run it again (${seconds} s)`
      );
    const { needed = [], always = [] } = Object.groupBy(notRun, (left) =>
      left.always ? "always" : "needed",
    );
    // (with the name `--tests` takes: a builder typed one from the words alone, Q-883)
    const names = (list) =>
      list.map(({ name, tests }) => (tests ? `${name} (--tests ${tests.key})` : name)).join(", ");
    return (
      `check-changed --quick: ${done ? "" : "not finished: "}${ok} ok, failed: ${failed.join(", ") || "none"}` +
      `${needed.length > 0 ? `; STILL NEEDED for this change, not run: ${names(needed)}` : ""}` +
      `; ${skipped.length} skipped${skipped.length > 0 ? ` (${skipped.join(", ")})` : ""}` +
      `${always.length > 0 ? `; left by every quick run: ${names(always)}` : ""} (${seconds} s)`
    );
  }
  const owed = progress.owed.map((name) => ({ name, status: "NOT RUN" }));
  if (progress.notNeeded === null)
    return `check-changed: ${summaryLine([{ name: "every check", status: "NOT RUN" }, ...owed])}`;
  const verdict = (name) =>
    progress.ended.has(name) ? (progress.ended.get(name) ? "PASS" : "FAIL") : "ABORTED";
  return `check-changed: ${summaryLine([
    ...progress.started.map((name) => ({ name, status: verdict(name) })),
    ...progress.notNeeded.map((name) => ({ name, status: "NOT RUN" })),
    ...progress.stopped.map((name) => ({ name, status: "NOT RUN" })),
    { name: progress.notRun, status: "NOT RUN" },
    ...owed,
  ])}`;
}

/**
 * A temporary worktree of this repository at `commit`, which `cleanups` removes, with the repository's `node_modules`
 * linked (none when it has none, which the install check then names); returns its path.
 */
function temporaryWorktree(commit, cleanups) {
  const repository = git("rev-parse", "--show-toplevel");
  const directory = mkdtempSync(TEMPORARY_PREFIX);
  const added = spawnSync("git", ["worktree", "add", "--quiet", "--detach", directory, commit], {
    encoding: "utf8",
  });
  if (added.status !== 0) {
    // (not registered, so `removeTemporaryWorktree` would refuse it)
    rmSync(directory, { recursive: true, force: true });
    cannotRun(
      `no temporary worktree at ${commit}: ${(added.stderr || added.error?.message || "").trim()}`,
    );
  }
  cleanups.push(() => {
    const refused = removeTemporaryWorktree(directory, repository);
    if (refused !== null) {
      process.stderr.write(`check-changed: left ${directory} in place: ${refused}\n`);
      process.exitCode = 2;
    }
  });
  const modules = join(repository, "node_modules");
  if (existsSync(modules)) symlinkSync(realpathSync(modules), join(directory, "node_modules"));
  return directory;
}

/**
 * `--merged`: HEAD merged into the base's commit in a temporary worktree (`temporaryWorktree`). The process then runs
 * in that worktree, and the base it compares with is the base's commit.
 */
function enterMerge(ref, cleanups) {
  const head = git("rev-parse", "HEAD");
  let baseCommit;
  try {
    baseCommit = git("rev-parse", `${ref}^{commit}`);
  } catch {
    cannotRun(`no commit ${ref}: fetch it, or name one with --base`);
  }
  if (git("status", "--porcelain") !== "")
    process.stderr.write(
      "check-changed: warning: uncommitted changes are not in HEAD, so not in the merge\n",
    );
  const directory = temporaryWorktree(baseCommit, cleanups);
  // (git asks a merge for a committer even with `--no-commit`, and a CI runner or a fresh worker has none)
  const identity = ["-c", "user.name=check-changed", "-c", "user.email=check-changed@localhost"];
  const merge = spawnSync(
    "git",
    ["-C", directory, ...identity, "merge", "--quiet", "--no-commit", "--no-ff", head],
    { encoding: "utf8" },
  );
  if (merge.status !== 0) {
    const conflicts = namesFrom("-C", directory, "diff", "-z", "--name-only", "--diff-filter=U");
    cannotRun(
      `HEAD does not merge into ${ref} (${baseCommit.slice(0, 9)}): ${conflicts.join(", ") || merge.stderr.trim()}`,
    );
  }
  process.chdir(directory);
  process.stdout.write(
    `check-changed: the merge of HEAD (${head.slice(0, 9)}) into ${ref} (${baseCommit.slice(0, 9)})\n`,
  );
  return baseCommit;
}

/**
 * The code files the import check cruises (outside `tests/fixtures/`), and what else changes what it finds: these
 * files, and any entry under `src/values/`, which its rule B4 reads itself.
 */
const CODE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|vue)$/u;
const IMPORTS_READS = new Set([
  "tsconfig.json",
  "player/vue/tsconfig.json",
  "package.json",
  "tools/repository-checks/imports-waiting.json",
]);
/** The version check, and the record it compares with the base's: a change to either runs it. */
const GENERATOR_VERSION_TOOL = "tools/generated-comparison/version.mjs";
const GENERATOR_OUTPUTS = "tests/fixtures/generator-version/outputs.txt";
/**
 * The test of the lists the compiled tests are selected by (`test-runner/test-uses.test.mjs`, #5250, #5336), and beside
 * it each quick tool test that walks the suite's test files itself, by its call of `suiteTestFiles` (`testListTests`,
 * Q-871): they read every module under `tests/` but the fixtures, and the lists and the modules that decide them.
 */
const TEST_LISTS = "tools/test-runner/test-uses.test.mjs";
const testListTests = () => [
  TEST_LISTS,
  ...namesFrom("ls-files", "-z", "tools/*.test.mjs").filter(
    (test) =>
      !SLOW_TOOL_TESTS.has(test) &&
      existsSync(test) &&
      /\bsuiteTestFiles\(/u.test(readFileSync(test, "utf8")),
  ),
];
/** Each as a check of its own, as one change often fails several and a failure prints its first `SHOWN` lines. */
const testListChecks = () =>
  testListTests().map((test) => [test === TEST_LISTS ? "test lists" : test, node(test)]);
const TEST_LISTS_READS = (path) =>
  (path.startsWith("tests/") && !path.startsWith("tests/fixtures/") && /\.m?[jt]s$/u.test(path)) ||
  [
    TEST_LISTS,
    "tools/check/document-tests.txt",
    "tools/test-runner/test-uses.mjs",
    "tools/test-runner/tool-tests.mjs",
    "tools/test-runner/test-shards.mjs",
    "tools/test-runner/source-reader-tests.mjs",
    "tools/test-runner/core-inventory-tests.mjs",
  ].includes(path);
/** The test that every issue the held lists name has its row, and the files it reads. */
const CORE_REFUSAL_ISSUES = "tools/test-runner/core-refusal-issues.test.mjs";
const CORE_REFUSAL_ISSUES_READS = [
  CORE_REFUSAL_ISSUES,
  ...HELD_LISTS,
  "tests/helpers/core-refusal-issues.tsv",
];
/**
 * The core inventory test `--quick` runs, from its source, so that it never waits for a build (#8704): it reads the
 * core's source at run time and imports Node's modules alone. An import of another module fails there, by its name.
 */
const KEPT_TEST = "tests/type-core/type-core-kept.test.ts";
const KEPT_BUILT = "dist/tests/type-core/type-core-kept.test.js";
/** The paths whose change runs the entries README check: the page's folder, the check, and how it reads Markdown. */
const ENTRIES_README_READS = (path) =>
  path.startsWith("src/runtime/entries/") ||
  path === "tools/repository-checks/entries-readme.mjs" ||
  path === "tools/repository-checks/markdown.mjs";
/** The paths whose change runs the tools README check: the folder it lists and holds, and the top `.gitignore`. */
const TOOLS_README_READS = (path) => path.startsWith("tools/") || path === ".gitignore";
const { PLAYER_TEXT_TOOL, PLAYER_TEXT_TABLE, selectsTextCheck } = siblings[5];
function playerTextInputsChanged(touched) {
  const registered =
    existsSync(PLAYER_TEXT_TOOL) ||
    existsSync(PLAYER_TEXT_TABLE) ||
    touched.includes(PLAYER_TEXT_TOOL) ||
    touched.includes(PLAYER_TEXT_TABLE);
  return registered && touched.some(selectsTextCheck);
}
/** The paths whose change runs the workflows check: the folders it reads and the check. */
const WORKFLOWS_READS = (path) =>
  path.startsWith(".github/workflows/") ||
  path.startsWith(".forgejo/workflows/") ||
  path === "tools/repository-checks/workflows.mjs";
/** CI's check that the families' baseline inputs list is current: any file but a document can join it by an import. */
const BASELINE_INPUTS_CHECK = [process.execPath, ["tests/families/baseline-inputs.mjs", "--check"]];
/** The check of the messages that only the run gives, and beside it its list, without their endings. */
const RUNTIME_ONLY_MESSAGES = "tools/repository-checks/runtime-only-messages";
/** CI's check that the player path's list of readers is current: any file but a document can add a reader. */
const PLAYER_READERS_CHECK = [process.execPath, ["tools/check/player-readers.mjs", "--check"]];

/**
 * Which of `touched` the families' baseline inputs list names, here or at `mergeBase`, as READY reports them
 * (`docs/agents/BUILDER.md`): a deleted or renamed input is only in the base's list, which the landing reads.
 */
function listedInputs(touched, mergeBase) {
  const path = "tests/families/baseline-inputs.txt";
  let list;
  try {
    list = new Set(readFileSync(path, "utf8").split("\n"));
  } catch {
    return `${path} cannot be read`;
  }
  try {
    const base = execFileSync("git", ["show", `${mergeBase}:${path}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of base.split("\n")) list.add(line);
  } catch {
    // (no list at the base: the change adds it, and this one is the whole of it)
  }
  const hits = touched.filter((path) => list.has(path));
  return hits.length === 0
    ? "the change touches none of its files"
    : `the change touches ${hits.length} of its files: ${hits.join(", ")}`;
}
/**
 * The type core's own lint checks `--quick` runs (`tools/oxlint/run.mjs --type-core`), each with the paths it reports
 * on (recursion also reads the limits' page): a change to a dependency they resolve elsewhere, or to `tsconfig.json`,
 * is left to the lint. Their own code is under `tools/oxlint/`, whose change runs the whole lint, these included.
 */
const TYPE_CORE_READS = {
  "charged-iteration": (path) => path.startsWith(CORE),
  "message-words": (path) => path.startsWith("src/") && !path.startsWith("src/runtime/"),
  "obligation-inventory": (path) => path.startsWith(CORE),
  recursion: (path) =>
    path.startsWith(CORE) ||
    path.startsWith(CHECKER) ||
    path.startsWith("src/compiler/javascript/") ||
    path === "docs/RESOURCE-LIMITS.md",
  "retained-state": (path) =>
    path.startsWith("src/type-inference/") || path.startsWith("tests/helpers/"),
  "site-keys": (path) => path.startsWith("tests/helpers/") || path.startsWith("tests/families/"),
  "written-constants": (path) => path.startsWith("src/"),
};
/**
 * The comment forecasts' rules over every file, a minute or two: `--quick` judges the changed files by them (its oxlint
 * and citations lines, #8909), and names the whole only where a file left alone can come to cite wrongly
 * (`breaksCitations`). A change to the lint's own files runs the whole lint.
 */
const COMMENT_FORECASTS = {
  name: "other files' citations of the accepted record",
  line: "node tools/oxlint/run.mjs --checks comment-forecasts",
};
/** The modules by which that check reads the record's pages. */
const READS_RECORD = /^tools\/(?:accepted-record\/[^/]+|repository-checks\/markdown)\.mjs$/u;
/** Whether the change takes a heading or a table's label from a page of the accepted record, or changes how it is read. */
const breaksCitations = (mergeBase, touched) =>
  touched.some((path) => READS_RECORD.test(path)) ||
  (touched.some((path) => path.startsWith(ACCEPTED_RECORD)) &&
    /^-(?:#|\| `)/mu.test(git("diff", "-U0", mergeBase, "--", ACCEPTED_RECORD)));
/**
 * The project checks (`PROJECTS`) `--quick` runs as the full run does, each under a minute here (2026-11-25: tsc 10 s,
 * typecheck:player 25 s, test:lint:design 11 s, test:families 9 s); those its design lint line (over every source when
 * selected) and format line (Prettier's verdict on a file reads only it and the configuration, whose change formats
 * all) cover; and any other a change selects it names with its command (test:lint took 73 s, test:verification 200 s).
 */
const QUICK_RUNS = ["tsc", "typecheck:player", "test:lint:design", "test:families"];
const QUICK_COVERS = new Set(["lint:design", "format:check"]);
/** The seconds of changed type-core tests, by CI's measure of each, that `--quick` runs frozen (`frozenChanged`). */
const FROZEN_SECONDS = 60;
const FROZEN = "changed type-core tests, frozen";
/** The checks of `--quick` that can read `dist/`, which the build before the frozen run rewrites: it waits for them. */
const READ_DIST = new Set(["changed tools' tests", "test:families"]);
/**
 * The tool tests `--quick` names instead of running, those of 20 s or more on a loaded worker (2026-12-22): they took
 * 1,177 of the 1,426 seconds of all 144 files, and the rest 2 s each. A new slow one runs until it is listed here.
 */
const SLOW_TOOL_TESTS = new Set([
  "tools/archive-replaced-heads.test.mjs",
  "tools/check-changed-tool-tests.test.mjs",
  "tools/check-changed.test.mjs",
  "tools/check/run-check.test.mjs",
  "tools/compiler-replay/submit.test.mjs",
  "tools/issues/integration.test.mjs",
  "tools/issues/land-chain.test.mjs",
  "tools/moves/pure-move-check-bindings.test.mjs",
  "tools/moves/pure-move-check.test.mjs",
  "tools/moves/reconstruct-move.test.mjs",
  "tools/moves/split-write.test.mjs",
  "tools/player-texts/cli.test.mjs",
  "tools/repository-checks/imports.test.mjs",
  "tools/repository-checks/regression-cases.test.mjs",
  "tools/run-mutants.test.mjs",
  "tools/same-code.test.mjs",
  "tools/slice-conditions.test.mjs",
]);
/** The exit statuses that are a finding, not a failure to run, of a check whose tool does not exit 1 alone for one. */
const FINDING_STATUSES = { "diff --check": [1, 2], tsc: [1, 2], "typecheck:player": [1, 2] };
/** A failed check prints this many of its own output's non-blank lines. */
const SHOWN = 20;
/** The document checks: the quick checks that read only documents, or a document and listings, as light scripts. */
const DOCUMENT_CHECKS = new Set([
  "diff --check",
  "em dashes",
  "history lines",
  "doc links",
  "readme paths",
  "entries readme",
  "tools readme",
  "accepted record",
  "citations",
]);

/**
 * `--quick`'s verdicts so far and what it leaves to the full run, for its last line; `done` once all have printed;
 * `light` where the light checks alone ran, before the queue.
 */
const quickProgress = { ok: 0, skipped: [], failed: [], notRun: [], done: false, light: false };

/** `names` as a series: `a, b and c`. */
const series = (names) => names.join(", ").replace(/, (?=[^,]+$)/u, " and ");

/**
 * The compiled tests `touched` selects: the tool tests, the families runner's, and by the checked tree's lists, where
 * it has them, the core's inventories, the source readers and the frozen subset. `name` says which, `core` whether
 * the inventories are among them, `toolAlone` the tool tests no other list selects; `say` prints how many the type core's list leaves out.
 */
async function compiledTests(touched, say = (line) => process.stdout.write(line)) {
  const read = touched.filter((path) => !isDocument(path));
  const documentation = touched.filter(isDocument);
  // (a list's `select`, or a refusal when the list does not load)
  const selected = async (what, chosen, url, select) => {
    if (!chosen) return [];
    try {
      return await select(await import(url));
    } catch (error) {
      return cannotRun(`the ${what} cannot be selected: ${error.message}`);
    }
  };
  // (the checked tree's own list, the merge's under `--merged`; null in a tree without one)
  const treeList = (path) => (existsSync(path) ? pathToFileURL(resolve(path)).href : null);
  const inventoryList = treeList("tools/test-runner/core-inventory-tests.mjs");
  const readerList = treeList("tools/test-runner/source-reader-tests.mjs");
  const subsetList = treeList("tools/test-runner/frozen-subset-tests.mjs");
  const toolTests = await selected(
    "tool tests",
    read.length > 0,
    new URL("./test-runner/tool-tests.mjs", import.meta.url).href,
    (list) => list.toolTestFiles(),
  );
  const coreInventories = await selected(
    "core's inventory tests",
    inventoryList !== null && read.some((path) => path.startsWith(CORE)),
    inventoryList,
    (list) => list.coreInventoryTestFiles(),
  );
  const sourceReaders = await selected(
    "source-reader tests",
    readerList !== null && touched.length > 0,
    readerList,
    (list) => list.sourceReaderTestFiles(read, ".", documentation),
  );
  const frozenSubset = await selected(
    "frozen subset",
    subsetList !== null && read.length > 0,
    subsetList,
    async (list) => list.frozenSubsetTestFiles((await import("ts-morph")).ts, read),
  );
  const runnerTests =
    existsSync("tests/families-runner") && read.some(RUNNER_TESTS_READ)
      ? suiteTestFiles("tests", ".test.ts")
          .filter((test) => test.startsWith(RUNNER_TESTS))
          .map((test) => `dist/tests/${test.replace(/\.ts$/u, ".js")}`)
      : [];
  const names = [
    ...(toolTests.length > 0 ? ["tool tests"] : []),
    ...(coreInventories.length > 0 ? ["core inventory tests"] : []),
    ...(sourceReaders.length > 0 ? ["source-reader tests"] : []),
    ...(frozenSubset.length > 0 ? ["the frozen subset"] : []),
    ...(runnerTests.length > 0 ? ["the families runner's tests"] : []),
  ];
  const others = [...coreInventories, ...sourceReaders, ...frozenSubset, ...runnerTests];
  const chosen = [...new Set([...toolTests, ...others])].sort();
  let leftOut;
  // (a file the type core's list leaves out whole is left out here too, as the suite leaves it out, #5692)
  try {
    leftOut = new Set(
      leftOutTestFiles("dist/tests", ".test.js").map((name) => `dist/tests/${name}`),
    );
  } catch (error) {
    return cannotRun(
      `the type core's list of left-out test files cannot be read: ${error.message}`,
    );
  }
  const files = chosen.filter((file) => !leftOut.has(file));
  if (files.length < chosen.length)
    say(
      `left out ${chosen.length - files.length} selected test files whose script the type core refuses ` +
        `(${HELD_LISTS.join(", ")}, #5692)\n`,
    );
  return {
    name: series(names),
    names,
    files,
    toolAlone: toolTests.filter((file) => !others.includes(file)),
    core: coreInventories.length > 0,
  };
}

/** `--tests`' and `--needed`'s last line, once what they run is known. */
let leftRun = null;

/** The most compiled tests a line of `--quick` names; of more it names none, as a few pass for the whole list (#8720). */
const NAMED_AT_MOST = 20;

/** A part's listed seconds: 339 test files in 18 queue jobs took 0.8 of theirs, 0.3 to 2 by machine (2026-12-24). */
const PART_SECONDS = 600;
const ONE_AFTER_ANOTHER = { ...EVEN, testFilesAtOnce: 1 };

/** Part `index` of `count` of the compiled test `files`, about as long as the others. */
const partOf = (files, index, count) =>
  shardFiles(
    files.map((file) => file.slice("dist/tests/".length)),
    index,
    count,
    ONE_AFTER_ANOTHER,
  ).map((file) => `dist/tests/${file}`);

/** A name the shell would split or expand is quoted, so a command runs exactly these files. */
const quoted = (file) => (/^[\w./-]+$/u.test(file) ? file : `'${file.replaceAll("'", "'\\''")}'`);

/**
 * The command that runs the compiled tests `files` by `line`, for the change since `onto`: as many queue jobs of the
 * campaign `name` as their listed seconds make parts, each by `line`'s option `part`; one job, or a run where there is
 * no queue, goes without that option.
 */
function partsCommand(line, part, files, onto, name) {
  const seconds = files.reduce(
    (sum, file) => sum + (costlyTestSeconds[file.slice("dist/tests/".length)] ?? otherTestSeconds),
    0,
  );
  const parts = Math.ceil(seconds / PART_SECONDS);
  const whole = line.replace(` ${part}`, "");
  return compiledCommand(parts > 1 ? line : whole, onto, { whole, name, parts });
}

/**
 * What `--quick` leaves of the compiled tests as `key`: its line's name, how many of `total` and the command, for the
 * change since `onto` narrowed to the paths `named`; `tests` is what `--tests key` runs, under the variables `env`.
 */
function leftTests(
  { name, key, files, detail = `${files.length} files`, always, env = {} },
  onto,
  named,
) {
  const left = { name, always, tests: { key, files, env } };
  const variables = Object.entries(env)
    .map((pair) => `${pair.join("=")} `)
    .join("");
  if (files.length <= NAMED_AT_MOST) {
    const run = [`${variables}node tools/test-output-filter.mjs`, ...files.map(quoted)].join(" ");
    return { ...left, detail, ...compiledCommand(run, onto) };
  }
  const part = "--part {i1}/{n}";
  const line = [
    `node tools/check-changed.mjs --quick --tests ${key} --base ${onto}`,
    part,
    ...named.map(quoted),
  ].join(" ");
  return { ...left, detail, ...partsCommand(line, part, files, onto, `quick-${key}`) };
}

/**
 * `--tests key`: runs the compiled tests that `--quick`'s line of that name stands for, or their `part`, and none of the
 * checks, as its last line says. A run that passes without the counts of each file is a failure.
 */
async function runLeftTests(change, key, part) {
  const { notRun } = await quickPlan({ ...change, texts: [] }, () => {});
  const named = notRun.flatMap(({ tests }) => (tests === undefined ? [] : [tests]));
  const left = named.find((tests) => tests.key === key);
  if (left === undefined)
    cannotRun(
      `--tests ${key}: this change leaves none of that name (${named.map((tests) => tests.key).join(", ") || "none at all"})`,
    );
  const [index, count] = (part ?? "1/1").split("/").map(Number);
  if (index > count) cannotRun(`--part ${part}: no such part`);
  const files = partOf(left.files, index, count);
  if (files.length === 0) cannotRun(`--part ${part}: no file of ${left.files.length} falls to it`);
  const ran = new Set();
  let verdict = "not finished";
  leftRun = () =>
    `check-changed --quick --tests ${key}${part === null ? "" : `, part ${part}`}: ${ran.size} of ${files.length} test files ran` +
    `${part === null ? "" : `, of ${left.files.length} in all parts`}: ${verdict} (${(performance.now() / 1000).toFixed(1)} s); ` +
    "NONE OF THE CHECKS ran, which `node tools/check-changed.mjs --quick` runs";
  const child = spawn(process.execPath, ["tools/test-output-filter.mjs", ...files], {
    stdio: ["ignore", "pipe", "inherit"],
    detached: true,
    env: { ...process.env, ...left.env },
  });
  running.add(child);
  let rest = "";
  child.stdout.setEncoding("utf8").on("data", (text) => {
    process.stdout.write(text);
    const lines = (rest + text).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      const file = /^ℹ (dist\/tests\/.+?\.test\.js): /u.exec(line)?.[1];
      if (files.includes(file)) ran.add(file);
    }
  });
  const code = await new Promise((resolve) => {
    child.on("error", () => resolve(2));
    child.on("close", (status) => resolve(status ?? 1));
  });
  running.delete(child);
  if (ended) return null;
  const passed = code === 0 && ran.size === files.length;
  verdict = passed ? "passed" : "FAILED";
  return passed ? 0 : code || 1;
}

/**
 * What runs compiled tests: the `line` for a queue job, in `parts`, and the whole `command`, which queues it on `onto`,
 * the change's base, with the tree the queue built (it refuses a command that builds that again), or, where there is no
 * queue, is the build and the tests (`whole`).
 */
function compiledCommand(line, onto, { whole = line, name, parts } = {}) {
  const queued = queuedChange(line, onto, { name, parts });
  return {
    line,
    parts,
    command: queued === line ? `pnpm run --silent build:focused && ${whole}` : queued,
  };
}

/** The pinning suites the mapper's `output` lists, but those `ran`, as an entry left to run since `onto`; or none. */
function pinningLeft(output, ran, onto) {
  const pinning = [...output.matchAll(/^ {2}(dist\/tests\/\S+)/gmu)]
    .map(([, file]) => file)
    .filter((file) => !ran.includes(file));
  if (pinning.length === 0) return [];
  const line = `node tools/repository-checks/pin-suites.mjs --base ${onto} --run`;
  const name = `${pinning.length} pinning suite${pinning.length === 1 ? "" : "s"} listed`;
  return [{ name, line, command: queuedChange(line, onto) }];
}

/** What a pass of `--quick` stands for: the tree of the folder as it is, new files too, and the change's base. */
function stateOf(mergeBase) {
  const index = git("rev-parse", "--git-path", `check-changed-index-${process.pid}`);
  const env = { ...process.env, GIT_INDEX_FILE: resolve(index) };
  try {
    copyFileSync(git("rev-parse", "--git-path", "index"), index);
    execFileSync("git", ["add", "-A"], { env, stdio: "pipe" });
    return `${execFileSync("git", ["write-tree"], { env, encoding: "utf8" }).trim()} ${mergeBase}\n`;
  } finally {
    rmSync(index, { force: true });
  }
}

/** The line, in the checkout's own Git folder, with the last state (`stateOf`) that `--quick` passed on. */
const passedOn = () => git("rev-parse", "--git-path", "check-changed-quick-passed");

/** The entry of `--needed` for what `--quick` itself runs. */
const QUICK_CHECKS = "quick checks";
/** What its job takes as `focused-run` queues it: a type error is one of its findings, and hides no other. */
const REPORTS_TYPES = " --no-typecheck 'check-changed reports its own type check'";

/**
 * `--needed`: runs what `quickPlan` leaves that the change calls for, and `--quick` where it has not passed on this
 * state, each entry as queue jobs of its own, or here where it queues its own (`here`), and waits for all of it: 0 when
 * all passed, 1 when one failed, 3 when one still runs.
 */
async function runNeeded(change, onto) {
  // (what starts here only waits)
  gate = (start) => start();
  const { checks, notRun, ran } = await quickPlan({ ...change, onto, texts: [] }, () => {});
  const [, mapper] = checks.find(([name]) => name === "pin suites");
  const pinned = typeof mapper === "string" ? null : await run("pin suites", ...mapper);
  if (ended) return null;
  if (pinned?.passed === false) {
    quickProgress.failed.push("pin suites");
    process.stdout.write(failure("pin suites", mapper, pinned));
    cannotRun("nothing queued: pin suites failed (above)");
  }
  const needed = [...pinningLeft(pinned?.output ?? "", ran, onto), ...notRun].filter(
    ({ always }) => !always,
  );
  const state = stateOf(change.mergeBase);
  const before = existsSync(passedOn()) && readFileSync(passedOn(), "utf8") === state;
  const quickLine = [
    "node tools/check-changed.mjs --quick --base",
    onto,
    ...change.named.map(quoted),
  ];
  if (!before) needed.unshift({ name: QUICK_CHECKS, line: quickLine.join(" ") });
  const own = needed.filter(({ here }) => here !== undefined);
  if (
    own.length > 0 &&
    (git("status", "--porcelain") !== "" || git("branch", "-r", "--contains", "HEAD") === "")
  )
    cannotRun(
      `nothing queued: ${series(own.map(({ name }) => name))} need a pushed commit: commit and push, then run this again`,
    );
  if (baseBranch().startsWith("<"))
    cannotRun("nothing queued: name the base branch, --base origin/<branch>");
  // (the smoke's name says in brackets that nobody runs it)
  const states = needed.map(({ name }) => ({
    name: name.replace(/ \(.*/u, ""),
    state: "still running",
    where: "",
  }));
  if (before)
    states.push({ name: QUICK_CHECKS, state: "passed", where: " (before, on this state)" });
  leftRun = () => {
    const those = (state) =>
      states
        .filter((one) => one.state === state)
        .map(({ name, where }) => name + where)
        .join(", ") || "none";
    const rest = states.some(({ state }) => state === "still running");
    return (
      `check-changed --quick --needed: passed: ${those("passed")}; FAILED: ${those("failed")}` +
      `${rest ? `; NOT ENDED: ${those("still running")}` : ""} (${(performance.now() / 1000).toFixed(0)} s)`
    );
  };
  const judge = (at, state, where = "") => Object.assign(states[at], { state, where });
  const campaign = `needed-${basename(process.cwd())}`;
  const jobs = await Promise.all(
    needed.map(async ({ name, tests, line, command, parts, here }, at) => {
      if (here !== undefined) return [];
      const job = (tests?.key ?? name).replaceAll(/[^\w.:-]+/gu, "-");
      const as =
        `--owner focused-run --campaign ${campaign} --name ${job} --for ready` +
        (name === QUICK_CHECKS ? REPORTS_TYPES : "");
      const submit = queuedChange(line ?? command, onto, { parts, as });
      const { passed, output } = await run(name, "bash", ["-c", submit]);
      if (passed) {
        const ids = output.match(/^[\da-z]{6,40}$/gmu) ?? [];
        judge(at, "still running", ` (sx-job wait ${ids.join(" ")})`);
        return ids;
      }
      judge(at, "failed", " (not queued, above)");
      process.stdout.write(`${name} was not queued: ${output}`);
      return [];
    }),
  );
  const ids = jobs.flat();
  await Promise.all([
    ids.length === 0 ? null : waitFor(ids, jobs, judge),
    ...needed.map(async ({ name, here }, at) => {
      if (here === undefined) return;
      const { code, output } = await run(name, "bash", ["-c", here]);
      if (ended) return;
      // (whole, also of a pass: the held tests' comparison passes with changes a builder must read)
      process.stdout.write(`${here}\n${output}`);
      judge(at, code === 0 ? "passed" : code === 3 ? "still running" : "failed", " (above)");
    }),
  ]);
  if (ended) return null;
  if (!before && change.named.length === 0 && states[0].state === "passed")
    writeFileSync(passedOn(), state);
  if (states.some(({ state }) => state === "failed")) return 1;
  return states.every(({ state }) => state === "passed") ? 0 : 3;
}

/** Waits for the queue's `ids`, prints the wait's lines of what did not pass, and `judge`s each entry of `jobs`. */
async function waitFor(ids, jobs, judge) {
  const waited = await run("the queue's jobs", "sx-job", ["wait", ...ids, "--max", "50m"]);
  if (ended) return;
  if (!waited.passed)
    for (const line of waited.output.split("\n"))
      if (!/^$|^\S+ {2}\S+ {2}done {2}|^sx-job wait: (?!NOT ENDED)/u.test(line))
        process.stdout.write(`${line}\n`);
  const fields = ["--json", "--fields", "id,state"];
  const { output } = await run("their states", "sx-job", ["status", ...ids, ...fields]);
  const states = new Map(JSON.parse(output).map(({ id, ...job }) => [id, job]));
  for (const [at, own] of jobs.entries()) {
    const failed = own.filter((id) => ["failed", "cancelled"].includes(states.get(id).state));
    if (failed.length > 0) judge(at, "failed", ` (sx-job log ${failed.join(" ")})`);
    else if (own.length > 0 && own.every((id) => states.get(id).state === "done"))
      judge(at, "passed");
  }
}

/**
 * The compiled files of the type-core tests `changed` holds, for `--quick` to run frozen (`frozen-changed.mjs`, #6084):
 * the quickest first, up to FROZEN_SECONDS together, and the rest as `left`.
 */
function frozenChanged(changed) {
  const leftOut = new Set(
    existsSync("tests") ? leftOutTestFiles("tests", ".test.ts").map((name) => `tests/${name}`) : [],
  );
  const seconds = (path) =>
    costlyTestSeconds[path.slice("tests/".length).replace(/ts$/u, "js")] ?? otherTestSeconds;
  const runs = [];
  const left = [];
  let total = 0;
  for (const path of changed
    .filter((path) => /^tests\/type-core\/.*\.test\.ts$/u.test(path) && !leftOut.has(path))
    .sort((a, b) => seconds(a) - seconds(b))) {
    total += seconds(path);
    (total <= FROZEN_SECONDS ? runs : left).push(`dist/${path.replace(/ts$/u, "js")}`);
  }
  return { runs, left };
}

/** The folder of the compiled tests of the families' runner, and the paths that decide them: its code and theirs. */
const RUNNER_TESTS = "families-runner/";
const RUNNER_TESTS_READ = (path) =>
  /^tests\/(?:families\/[^/]+\.(?:mjs|json|sh)|(?:helpers\/)?families-runner\/.+)$/u.test(path);

/** The code whose change can move a recorded play: the plan, the engine and the generator (O2 on #8939, 2026-12-28). */
const MOVES_PLAYS = /^src\/(?:plan|runtime|compiler\/javascript)\//u;
/**
 * The tests of `suite` under `tests/runtime/` and `tests/bridge/` that play against a record: one of their name in
 * `expected/` beside them, or one their text names, as where several share it.
 */
export const recordedPlays = (suite) =>
  suite.filter((file) => {
    const test = file.replace(/^dist\/(.*)\.test\.js$/u, "$1");
    if (!/^tests\/(?:runtime|bridge)\//u.test(test)) return false;
    const record = join(dirname(test), "expected", basename(test));
    return (
      existsSync(record) ||
      existsSync(`${record}.json`) ||
      readFileSync(`${test}.test.ts`, "utf8").includes("expected/")
    );
  });

/**
 * The suites `touched` can fail that neither mode runs, for their cost, each with its command (`onto`, `named`: as for
 * `leftTests`); the whole one is `rest`, left whatever changed (`always`). A change to `src/` or a held file can free
 * held tests, whose entries then fail (#7711), or alter a recorded row of one, which no other run shows (Q-788): two
 * queue shards of 5 to 23 minutes. One that another file frees, the whole suite finds, but for a file held whole.
 */
function suitesLeft(touched, rest, onto, named = []) {
  if (touched.every(isDocument)) return [{ name: rest, always: true }];
  const held = new Set([...HELD_LISTS, ...(refusalEntries("tests") ?? []).map(({ file }) => file)]);
  const suite = suiteTestFiles("tests", ".test.ts").map(
    (test) => `dist/tests/${test.replace(/ts$/u, "js")}`,
  );
  const shard = "--shard={i1}/{n}:even";
  return [
    ...(touched.some((path) => path.startsWith("src/") || held.has(path))
      ? [
          {
            name: "held tests the change frees or alters",
            detail:
              "an entry left in the held lists for a freed one fails; push the commit first, and start it on the LXC, not in a job; " +
              "--matching REGEX answers sooner, for the held files a pattern of the changed forms matches",
            command: HELD_HERE,
            here: HELD_HERE,
          },
        ]
      : []),
    ...(touched.some((path) => path.startsWith(CORE))
      ? [
          leftTests(
            {
              name: "the type core's suite",
              key: "type-core",
              files: suite.filter((file) =>
                /^dist\/tests\/type-core(?:-production)?\/(?!checker\/)/u.test(file),
              ),
            },
            onto,
            named,
          ),
        ]
      : []),
    ...(touched.some((path) => path.startsWith(CHECKER))
      ? [
          leftTests(
            {
              name: "the new type checker's suite",
              key: "checker",
              files: suite.filter((file) =>
                file.startsWith("dist/tests/type-core-production/checker/"),
              ),
            },
            onto,
            named,
          ),
        ]
      : []),
    ...(touched.some((path) => MOVES_PLAYS.test(path))
      ? [
          leftTests(
            { name: "the recorded plays", key: "recorded-plays", files: recordedPlays(suite) },
            onto,
            named,
          ),
        ]
      : []),
    {
      name: rest,
      always: true,
      ...partsCommand(`node tools/test-output-filter.mjs ${shard}`, shard, suite, onto, "suite"),
    },
  ];
}

/** The line that names a suite or check left out, with the command that runs it. */
const notRunLine = ({ name, detail, command }) =>
  `not run ${name}${detail ? ` (${detail})` : ""}: ${command}\n`;

/**
 * The tool tests (`test:verification`'s files) that load a `touched` module of `tools/` or `tests/`, a deleted one too, over any
 * number of modules (`testsReaching`'s `loads`), but those that another quick check runs for this change.
 */
function toolTestsLoading(touched) {
  const changed = touched.filter((path) => /^(?:tools|tests)\//u.test(path) && CODE.test(path));
  if (changed.length === 0) return [];
  const modules = new Set([...namesFrom("ls-files", "-z", "tools", "tests"), ...changed]);
  const own = [
    [PIN_RULES, PIN_RULES_READ],
    ...testListTests().map((test) => [test, TEST_LISTS_READS]),
    [CORE_REFUSAL_ISSUES, (path) => CORE_REFUSAL_ISSUES_READS.includes(path)],
  ]
    .filter(([, reads]) => touched.some(reads))
    .map(([test]) => test);
  return testsReaching(".", changed, modules, { loads: true })
    .map(({ test }) => test)
    .filter(
      (test) =>
        test.startsWith("tools/") &&
        test.endsWith(".test.mjs") &&
        !test.startsWith("tools/oxlint/") &&
        !own.includes(test) &&
        existsSync(test),
    );
}

/**
 * The compiled tests a change to the tests' own code can fail (#8801: a stored hash of a text that a helper writes): the
 * `changed` test files and those that load a changed helper, over any number of modules, but those left out whole.
 */
function testsLoading(changed) {
  const own = changed.filter((path) => path.startsWith("tests/") && CODE.test(path));
  if (own.length === 0) return [];
  const leftOut = new Set(leftOutTestFiles("tests", ".test.ts").map((name) => `tests/${name}`));
  return testsReaching(".", own, new Set([...namesFrom("ls-files", "-z", "tests"), ...own]), {
    loads: true,
  })
    .map(({ test }) => test)
    .filter((test) => test.endsWith(".test.ts") && !leftOut.has(test))
    .map((test) => `dist/${test.replace(/ts$/u, "js")}`);
}

const node = (script, ...args) => [process.execPath, [script, ...args]];

/** Whether a change to `touched` has oxlint check every file: a rule or its configuration. */
const lintsAll = (touched) =>
  touched.some((path) => path === ".oxlintrc.json" || path.startsWith("tools/oxlint/"));

/**
 * The quick checks that take seconds, `checks`, each its name, its command or, when no changed path concerns it, why it
 * is skipped, and whether it is no light one for this change, as where it reads every file; with the files Prettier formats and its
 * command. On the LXC they run before the queue is asked for the rest (`lightFailures`).
 */
async function lightPlan({ mergeBase, touched, changed, texts }) {
  const [{ isLinted }, { ROUTE }] = await Promise.all([
    import("./oxlint/files.mjs"),
    import("./reading-route-size.mjs"),
  ]);
  const touches = (test) => touched.some(test);
  const named = (...paths) => touches((path) => paths.includes(path));
  const routed = new Set([
    ...ROUTE.everyTask,
    ROUTE.workflow.path,
    ...ROUTE.whenNeeded.map(({ path }) => path),
  ]);
  const formatted = changed.filter((path) => FORMATTED.test(path));
  const linted = changed.filter(isLinted);
  const unlinted = touched.filter((path) => !linted.includes(path));
  // (a change to what a check reads besides the files, its configuration, a rule or a stylesheet, checks every file)
  const formatAll = named(".prettierrc.json", ".prettierignore");
  const lintAll = lintsAll(touched);
  const routeDocuments = changed.filter((path) => routed.has(path));
  // (a change to the history check or to the route's list reads the whole route)
  const historyTool = named(
    "tools/repository-checks/history-lines.mjs",
    "tools/reading-route-size.mjs",
  );
  const formatter = prettier();
  const checks = [
    [
      "diff --check",
      touched.length > 0 ? ["git", ["diff", "--check", mergeBase]] : "no file changed",
    ],
    [
      "format",
      formatAll || formatted.length > 0
        ? [
            formatter[0],
            [...formatter.slice(1), "--check", ...(formatAll ? [FORMAT_GLOB] : formatted)],
          ]
        : "no file Prettier formats changed",
      formatAll,
    ],
    [
      "oxlint",
      lintAll
        ? node("tools/oxlint/run.mjs")
        : linted.length > 0
          ? node("tools/oxlint/run.mjs", "--files", ...linted)
          : "no linted file changed",
      lintAll,
    ],
    // (what the oxlint line cannot name: documents and other text, and what the lint's lists say of a deleted file)
    [
      "citations",
      lintAll
        ? "the oxlint line reads every file"
        : unlinted.length > 0
          ? node("tools/oxlint/comments/check-comment-forecasts.mjs", ...unlinted)
          : "no other file changed",
    ],
    [
      "comments",
      linted.length > 0
        ? node("tools/oxlint/comments/check-comment-limits.mjs", "--base", mergeBase)
        : "no linted file changed",
    ],
    [
      "em dashes",
      changed.length + texts.length > 0
        ? node("tools/repository-checks/em-dashes.mjs", ...changed, ...texts)
        : "no file changed",
    ],
    [
      "history lines",
      historyTool || routeDocuments.length > 0
        ? node("tools/repository-checks/history-lines.mjs", ...(historyTool ? [] : routeDocuments))
        : "no start-route document changed",
    ],
    // (any added, removed or renamed file can break a link or a named path: both run for every change)
    [
      "doc links",
      touched.length > 0 ? node("tools/repository-checks/doc-links.mjs") : "no file changed",
    ],
    [
      "readme paths",
      touched.length > 0 ? node("tools/repository-checks/readme-paths.mjs") : "no file changed",
    ],
    [
      "entries readme",
      touches(ENTRIES_README_READS)
        ? node("tools/repository-checks/entries-readme.mjs")
        : "no file of src/runtime/entries/ changed",
    ],
    [
      "tools readme",
      touches(TOOLS_README_READS)
        ? node("tools/repository-checks/tools-readme.mjs")
        : "no file of tools/ or the top .gitignore changed",
    ],
    [
      "accepted record",
      touches((path) => path.startsWith(ACCEPTED_RECORD))
        ? node("tools/accepted-record/pointers.mjs")
        : "no page of the accepted record changed",
    ],
    [
      "workflows",
      touches(WORKFLOWS_READS)
        ? node("tools/repository-checks/workflows.mjs")
        : "no workflow changed",
    ],
    [
      "imports list",
      named("tools/repository-checks/imports-waiting.json", "tools/repository-checks/imports.mjs")
        ? node("tools/repository-checks/imports.mjs", "--base", mergeBase)
        : "no change to the imports waiting list",
    ],
    [
      "generator version",
      named(GENERATOR_OUTPUTS, GENERATOR_VERSION_TOOL)
        ? node(GENERATOR_VERSION_TOOL, "--base", mergeBase)
        : "no change to the generator's outputs record",
    ],
    [
      "runtime-only messages",
      touches((path) => path.startsWith("src/") || path.startsWith(RUNTIME_ONLY_MESSAGES))
        ? node(`${RUNTIME_ONLY_MESSAGES}.mjs`)
        : "no file of src/ or the check's list changed",
    ],
    // (a list entry's issue without a row there failed first in CI, #6428)
    [
      "core refusal issues",
      !named(...CORE_REFUSAL_ISSUES_READS)
        ? "no change to the core refusal list or its issues"
        : existsSync(CORE_REFUSAL_ISSUES)
          ? node(CORE_REFUSAL_ISSUES)
          : `this tree has no ${CORE_REFUSAL_ISSUES}`,
    ],
    ...(!touches(TEST_LISTS_READS)
      ? [["test lists", "no module under tests/ or of the test lists changed"]]
      : existsSync(TEST_LISTS)
        ? testListChecks()
        : [["test lists", `this tree has no ${TEST_LISTS}`]]),
    [
      "baseline inputs",
      touches((path) => !isDocument(path)) ? BASELINE_INPUTS_CHECK : "only documentation changed",
    ],
    [
      "player readers",
      touches((path) => !isDocument(path)) ? PLAYER_READERS_CHECK : "only documentation changed",
      // (the list follows the tests and what they name; a change to `src/` alone is most likely none to it)
      !touches((path) => /^(?:tests|playground|player|tools)\//u.test(path)),
    ],
  ];
  return { checks, formatted, formatter };
}

/**
 * `--quick`'s plan for a change: its `checks`, each a name with its command or why it is skipped, and what it leaves
 * to the full run (`notRun`), whose jobs start from `onto`. `--text` files join the em-dash check; a check's own tool
 * changing runs it. The comment check reads all of the change, the link, import, knip and type checks the tree. `say`
 * prints the compiled tests' selection's note.
 */
async function quickPlan(
  { mergeBase, onto = mergeBase, touched, changed, texts, named: onlyThese = [] },
  say,
) {
  const {
    checks: light,
    formatted,
    formatter,
  } = await lightPlan({ mergeBase, touched, changed, texts });
  const { isLinted } = await import("./oxlint/files.mjs");
  const touches = (test) => touched.some(test);
  const lintAll = lintsAll(touched);
  const typeCore = Object.keys(TYPE_CORE_READS).filter((name) => touches(TYPE_CORE_READS[name]));
  const projects = projectsFor(touched);
  const selected = checksOf(projects);
  const compiled = await compiledTests(touched, say);
  const frozen = frozenChanged(changed);
  const kept = compiled.files.includes(KEPT_BUILT) && !frozen.runs.includes(KEPT_BUILT);
  // (a file that passes frozen passes plain: the instrument only refuses more)
  const left = compiled.files.filter(
    (file) => !(kept && file === KEPT_BUILT) && !frozen.runs.includes(file),
  );
  const { fast: toolTests = [], slow: slowToolTests = [] } = Object.groupBy(
    toolTestsLoading(touched),
    (test) => (SLOW_TOOL_TESTS.has(test) ? "slow" : "fast"),
  );
  const notRun = [];
  const leave = (tests) => {
    if (tests.files.length > 0) notRun.push(leftTests(tests, onto, onlyThese));
  };
  leave({
    name: FROZEN,
    key: "frozen",
    files: frozen.left,
    detail: `over ${FROZEN_SECONDS} s in all, ${frozen.left.length} of ${frozen.left.length + frozen.runs.length} files`,
    env: { RETAINED_FREEZE: "all" },
  });
  // (`test:verification` holds them)
  if (slowToolTests.length > 0 && !callsFor("test:verification", touched))
    notRun.push({
      name: "changed tools' slow tests",
      command: `node tools/test-runner/node-test.mjs ${slowToolTests.join(" ")}`,
    });
  for (const check of selected)
    if (!QUICK_RUNS.includes(check) && !QUICK_COVERS.has(check))
      notRun.push({
        name: check,
        always: !callsFor(check, touched),
        detail:
          check === "test:verification" && toolTests.length > 0
            ? "all but the changed tools' tests that ran"
            : undefined,
        command: `pnpm run ${check}`,
      });
  // (CI's check that the build drops a removed test's output, which builds twice: neither mode runs it)
  notRun.push({
    name: "test:build:typescript",
    always: true,
    command: "pnpm run test:build:typescript",
  });
  // (the tool tests are selected by every change but a document's: called for by one to a tool, to the test itself or to
  // a helper it loads)
  const loaded = testsLoading(changed);
  const tools = touches((path) => path.startsWith("tools/") && !isDocument(path));
  const { always = [], needed = [] } = Object.groupBy(left, (file) =>
    tools || !compiled.toolAlone.includes(file) || loaded.includes(file) ? "needed" : "always",
  );
  const other = compiled.names.filter((name) => name !== "tool tests");
  leave({
    name: needed.some((file) => compiled.toolAlone.includes(file)) ? compiled.name : series(other),
    key: "selected",
    files: needed,
  });
  leave({ name: "tool tests not called for", key: "uncalled-tools", files: always, always: true });
  const suites = suitesLeft(
    touched,
    compiled.files.length === 0 ? NEVER_RUN : compiled.core ? CORE_REST_NOT_RUN : REST_NOT_RUN,
    onto,
    onlyThese,
  );
  const inSuites = new Set(suites.flatMap(({ tests }) => tests?.files ?? []));
  // (those another line names, a suite's too, or a check of this run plays, are left out)
  const unnamed = (file) =>
    !compiled.files.includes(file) &&
    !frozen.runs.includes(file) &&
    !frozen.left.includes(file) &&
    !inSuites.has(file);
  const loading = loaded.filter(unnamed);
  leave({
    name: "changed tests and those that load a changed test helper",
    key: "loading",
    files: loading,
  });
  // (no import leads to them)
  const diagnostics = changedDiagnostics(mergeBase, touched);
  const mentioning = testsMentioning(diagnostics)
    .map((test) => `dist/${test.replace(/ts$/u, "js")}`)
    .filter((file) => unnamed(file) && !loading.includes(file));
  leave({
    name: "tests that mention a changed diagnostic",
    key: "diagnostic",
    files: mentioning,
    detail: `${mentioning.length} files: ${series([...diagnostics.codes, ...(diagnostics.words.length > 0 ? ["words it no longer writes"] : [])])}`,
  });
  if (!lintAll && breaksCitations(mergeBase, touched))
    notRun.push({ ...COMMENT_FORECASTS, command: queuedChange(COMMENT_FORECASTS.line, onto) });
  notRun.push(...suites);
  if (touches(owesPreview))
    notRun.push({
      name: PLAYER_PREVIEW,
      line: PREVIEW_LINE,
      command: queuedChange(PREVIEW_LINE, onto),
    });
  if (touches((path) => PLAYER_PATH.test(path)))
    notRun.push({ name: PLAYER_BROWSER_SMOKE, here: SMOKE_HERE });
  const designSource = /^player\/vue\/src\/.*\.(?:vue|ts)$/u;
  // (and wherever the full run selects `lint:design`, which `QUICK_COVERS` leaves to this line)
  const designAll =
    selected.includes("lint:design") ||
    touches(
      (path) =>
        ["eslint.design.config.mjs", "tsconfig.json"].includes(path) ||
        path.startsWith("tools/design-lint/") ||
        (path.startsWith("player/vue/") && !designSource.test(path)),
    );
  const design = designAll ? ["player/vue/src"] : changed.filter((path) => designSource.test(path));
  const checks = [
    ...light,
    [
      "type core",
      lintAll
        ? "the oxlint line runs them"
        : typeCore.length > 0
          ? node("tools/oxlint/run.mjs", "--type-core", ...typeCore)
          : "no file the type core's checks read changed",
    ],
    // (each reads every linted file: a deleted one too can change what it finds)
    [
      "own lint checks",
      lintAll
        ? "the oxlint line runs them"
        : touches(isLinted)
          ? node(
              "tools/oxlint/run.mjs",
              "--checks",
              "comment-declarations",
              "waiting-overrides",
              ...(touches((path) => path.startsWith("src/runtime/") || path === "src/plan/model.ts")
                ? ["expression-kinds"]
                : []),
            )
          : "no linted file changed",
    ],
    [
      "design lint",
      design.length > 0
        ? [
            "node_modules/.bin/eslint",
            [
              "--config",
              "eslint.design.config.mjs",
              "--ext",
              ".vue,.ts",
              "--max-warnings",
              "0",
              "--no-warn-ignored",
              ...design,
            ],
          ]
        : "no Playroom source changed",
    ],
    [
      "player texts",
      playerTextInputsChanged(touched)
        ? node(PLAYER_TEXT_TOOL, "check")
        : "no Playroom text input changed",
    ],
    [
      "imports",
      touches(
        (path) =>
          (CODE.test(path) && !path.startsWith("tests/fixtures/")) ||
          IMPORTS_READS.has(path) ||
          path.startsWith("src/values/"),
      )
        ? node("tools/repository-checks/imports.mjs")
        : "no code file or entry of src/values/ changed",
    ],
    // (knip reads the whole program: any file but a document can orphan an export or a file)
    [
      "knip",
      touches((path) => !isDocument(path))
        ? node("node_modules/knip/bin/knip.js")
        : "only documentation changed",
    ],
    [
      "changed tools' tests",
      toolTests.length > 0
        ? node(
            relative(process.cwd(), join(import.meta.dirname, "test-runner/node-test.mjs")),
            ...toolTests,
          )
        : slowToolTests.length > 0
          ? "only slow ones load a changed file: they are left below"
          : "no test under tools/ loads a changed file",
    ],
    [
      "type-core-kept",
      kept
        ? node("tools/test-output-filter.mjs", KEPT_TEST)
        : compiled.files.includes(KEPT_BUILT)
          ? "the frozen run has it"
          : "no change selects it",
    ],
    ...QUICK_RUNS.map((check) => [
      check,
      !selected.includes(check)
        ? "no changed path needs it"
        : check === "tsc"
          ? ["node_modules/.bin/tsc", ["--noEmit", "-p", "tsconfig.json"]]
          : ["pnpm", ["run", "--silent", check]],
    ]),
    [
      FROZEN,
      frozen.runs.length > 0
        ? node(
            relative(process.cwd(), join(import.meta.dirname, "test-runner/frozen-changed.mjs")),
            ...frozen.runs,
          )
        : frozen.left.length > 0
          ? "only slow ones changed: their line names them"
          : "no type-core test file changed",
    ],
    [
      "pin suites",
      touches(PINS_READ)
        ? node("tools/repository-checks/pin-suites.mjs", "--base", mergeBase)
        : "no file the pin-suite mapper reads changed",
    ],
    [
      "pin-suite rules",
      touches(PIN_RULES_READ) ? node(PIN_RULES) : "no file the pin-suite rules read changed",
    ],
  ];
  // (the compiled tests its checks run, by their built files)
  const ran = [...frozen.runs, ...(kept ? [KEPT_BUILT] : [])];
  return { checks, notRun, ran, formatted, formatter };
}

/**
 * Why the check `how` (its program and arguments) cannot run, found before it starts: its package script, its program
 * or its script file is missing; else null.
 */
function cannotStart([command, args]) {
  if (command === "pnpm") {
    const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts ?? {};
    return Object.hasOwn(scripts, args[2]) ? null : `no package script ${args[2]}`;
  }
  const file = command === process.execPath ? args[0] : command.includes("/") ? command : null;
  return file === null || existsSync(file) ? null : `no ${file}`;
}

/** Whether `plan` (`quickPlan`'s) runs the document checks alone, each one that can start (`cannotStart`). */
const documentChecksAlone = ({ checks }) =>
  checks.every(
    ([name, how]) =>
      typeof how === "string" || (DOCUMENT_CHECKS.has(name) && cannotStart(how) === null),
  );

/** Whether exit `code` of check `name` is a finding: 1, and 2 when it cannot run, but for those `FINDING_STATUSES` names. */
const isFinding = (name, code) => (FINDING_STATUSES[name] ?? [1]).includes(code);

/** What a failed check prints: `FAIL <name>` and its first `SHOWN` lines of output, indented. */
function failure(name, how, { output, code, unable }) {
  const why = unable ?? (code === null ? "no exit status" : `exit ${code}`);
  // (without the passing tests a test run prints before what failed)
  const lines = output.split("\n").filter((line) => !/^\s*(?:✔.*)?$/u.test(line));
  const command = [how[0] === process.execPath ? "node" : how[0], ...how[1]].join(" ");
  // (not `--quick --fix`, which focused-run refuses, as a queue job cannot write here)
  const unformatted = [...output.matchAll(/^\[warn\] (\S+)$/gmu)].map(([, file]) => file);
  return (
    [
      `FAIL ${name}${isFinding(name, code) ? "" : ` (could not run: ${why})`}`,
      ...[
        ...lines.slice(0, SHOWN),
        ...(lines.length > SHOWN ? [`(${lines.length - SHOWN} more lines: ${command})`] : []),
        ...(name === "format" && unformatted.length > 0
          ? [`(rewrite them: pnpm exec prettier --write ${unformatted.join(" ")})`]
          : []),
      ].map((line) => `  ${line}`),
    ].join("\n") + "\n"
  );
}

/** Starts each of `checks` that has a command, and gives its result, or `null` for one that is skipped. */
function launch(checks, untracked) {
  const readers = [];
  const launched = checks.map(([name, how]) => {
    if (typeof how === "string") return null;
    const unable = cannotStart(how);
    if (unable !== null)
      return Promise.resolve({ name, passed: false, seconds: 0, output: "", code: null, unable });
    if (name === FROZEN) return Promise.all(readers).then(() => run(name, ...how));
    const result = run(name, ...how);
    if (READ_DIST.has(name)) readers.push(result);
    return result;
  });
  // (`git diff` leaves untracked files out; against an empty file Git exits 3 for a whitespace error, 1 for none)
  // (with nothing changed the first check is skipped: `null`, which the loop below reads as skipped)
  if (launched[0] !== null)
    launched[0] = launched[0].then((result) => {
      for (const path of untracked) {
        const one = spawnSync("git", ["diff", "--no-index", "--check", "/dev/null", path], {
          encoding: "utf8",
        });
        if (one.status === 1) continue;
        result = { ...result, passed: false, output: result.output + one.stdout + one.stderr };
        if (one.status !== 3) result.code = one.status ?? null;
        else if (result.code === 0) result.code = 2;
      }
      return result;
    });
  return launched;
}

/**
 * The light checks of a code change (`lightPlan`), run here before the queue is asked for all of them (Q-793): 1 with
 * what failed printed, and nothing queued; else null, as one that cannot run here is the queue's to judge. Of 100 failed
 * runs in a day, 69 had one of these fail, 51 of them nothing else, told a median of 8 minutes after the start.
 */
async function lightFailures({ run: { untracked }, plan: { checks } }) {
  const results = await Promise.all(launch(checks, untracked));
  if (ended) return null;
  quickProgress.light = true;
  for (const [index, { name, passed, ...result }] of results.entries()) {
    if (passed) quickProgress.ok += 1;
    else if (isFinding(name, result.code)) {
      quickProgress.failed.push(name);
      process.stdout.write(failure(name, checks[index][1], result));
    } else quickProgress.skipped.push(name);
  }
  return quickProgress.failed.length > 0 ? 1 : null;
}

/**
 * `--quick`: `quickPlan`'s checks on the changed files, a line each in order (`ok <name> <s>s`, `skipped <name>
 * (<why>)`, or `FAIL <name>` and its first `SHOWN` lines of output, indented), then `not run <name>: <command>` for each
 * left to the full run, or `approved`'s plan (`quickHere`'s). `--fix` writes Prettier first. Named files narrow
 * the change.
 */
async function quick(
  { mergeBase, onto = mergeBase, named, touched, changed, untracked, fix, texts, commit = null },
  approved = null,
) {
  for (const text of texts) if (!existsSync(text)) cannotRun(`--text ${text}: no such file`);
  const plan =
    approved ??
    (await quickPlan({ mergeBase, onto, named, touched, changed, texts }, (line) =>
      process.stdout.write(line),
    ));
  const { checks, formatted } = plan;
  const [formatter, ...formatterArgs] = plan.formatter;
  const notRun = quickProgress.notRun;
  notRun.push(...plan.notRun);
  // (before the checks start, so that they read the rewritten files)
  let rewrote = [];
  if (fix && formatted.length > 0)
    rewrote = spawnSync(
      formatter,
      [...formatterArgs, "--write", "--list-different", ...formatted],
      { encoding: "utf8" },
    )
      .stdout.split("\n")
      .filter((line) => line !== "");
  const launched = launch(checks, untracked);
  let unableToRun = false;
  for (const [index, [name, how]] of checks.entries()) {
    if (launched[index] === null) {
      quickProgress.skipped.push(name);
      process.stdout.write(`skipped ${name} (${how})\n`);
      continue;
    }
    const { passed, seconds, output, code, unable } = await launched[index];
    // (a signal has ended the run, and printed its last line)
    if (ended) return null;
    if (passed) {
      quickProgress.ok += 1;
      const fixed =
        name === "format" && rewrote.length > 0 ? ` (rewrote ${rewrote.join(", ")})` : "";
      // (READY says whether the change touches a listed input: the step's own pass says only that the list is current)
      const inputs =
        name === "baseline inputs"
          ? `: the list is current; ${listedInputs(touched, mergeBase)}`
          : "";
      // (the pin-suite mapper's list names compiled tests to run, as the full run shows it)
      const listed = name === "pin suites" && output.trim() !== "" ? `${output.trimEnd()}\n` : "";
      // (the mapper's own pass says only that it could name them, #8704)
      notRun.unshift(...pinningLeft(listed, plan.ran, onto));
      process.stdout.write(`ok ${name} ${seconds.toFixed(1)}s${fixed}${inputs}\n${listed}`);
      continue;
    }
    quickProgress.failed.push(name);
    if (!isFinding(name, code)) unableToRun = true;
    process.stdout.write(failure(name, how, { output, code, unable }));
  }
  if (commit !== null && notRun.some(({ command }) => command !== undefined))
    process.stdout.write(`run the commands below in a checkout of ${commit}, not in this one\n`);
  for (const left of notRun) if (left.command !== undefined) process.stdout.write(notRunLine(left));
  if (notRun.some(({ always }) => !always) && queuedChange("", onto) !== "")
    process.stdout.write(
      `all still needed, as one background command (timeout 3300000 ms): node tools/check-changed.mjs --quick --needed ` +
        `${["--base", baseRef, ...named.map(quoted)].join(" ")}\n`,
    );
  quickProgress.done = true;
  const after = installMismatch();
  if (after !== null) {
    process.stderr.write(
      `check-changed: node_modules changed while the checks ran, so their verdicts do not count: ${after}\n`,
    );
    return 2;
  }
  return unableToRun ? 2 : quickProgress.failed.length > 0 ? 1 : 0;
}

/** The run's checks, or, given `approved` (`quickHere`'s), that run's plan, selected once. */
async function check(cleanups, approved) {
  if (approved !== null) {
    if (approved.line !== undefined) process.stdout.write(`${approved.line}\n`);
    openGate();
    return approved.light ? lightFailures(approved) : quick(approved.run, approved.plan);
  }
  const {
    merged,
    mergedCheckout,
    ref,
    quick: isQuick,
    commit,
    tests,
    part,
    needed,
    fix,
    texts,
    files,
    printBase,
    line,
  } = options(process.argv.slice(2));
  if (printBase) {
    process.stdout.write(`${ref}\n`);
    return null;
  }
  openGate();
  baseRef = ref;
  if (line !== undefined) process.stdout.write(`${line}\n`);
  // (the branch's commit: read before `--merged` enters its worktree, whose HEAD is the base's commit)
  const head =
    mergedCheckout === null ? git("rev-parse", "HEAD") : mergedCheckoutCommit(mergedCheckout, ref);
  let mergeBase;
  if (merged) mergeBase = enterMerge(ref, cleanups);
  else {
    if (commit !== null) {
      let sha;
      try {
        sha = git("rev-parse", "--verify", "--quiet", `${commit}^{commit}`);
      } catch {
        cannotRun(`no commit ${commit}: fetch it`);
      }
      process.chdir(temporaryWorktree(sha, cleanups));
    }
    try {
      mergeBase = git("merge-base", "HEAD", ref);
    } catch {
      cannotRun(`no merge-base of HEAD and ${ref}: fetch it, or name one with --base`);
    }
  }
  // (what a queue job for the caller's own worktree starts from: under a merge `mergeBase` is the base's own commit,
  // which that worktree need not descend from)
  const onto = merged || mergedCheckout !== null ? git("merge-base", head, ref) : mergeBase;
  const mismatch = installMismatch();
  if (mismatch !== null) cannotRun(mismatch);
  // (the guard judged the install; pnpm's own check before a run refuses one linked from elsewhere, as --merged's is)
  process.env.pnpm_config_verify_deps_before_run = "false";

  // (a temporary worktree has no untracked file but the linked `node_modules`)
  const touched = touchedSince(mergeBase, !merged && commit === null);
  const changed = touched.filter((path) => existsSync(path));
  if (tests !== null)
    return runLeftTests({ mergeBase, ...quickChange(touched, files, ref, mergeBase) }, tests, part);
  if (needed) return runNeeded({ mergeBase, ...quickChange(touched, files, ref, mergeBase) }, onto);
  if (isQuick)
    return quick({
      mergeBase,
      onto,
      ...quickChange(touched, files, ref, mergeBase),
      fix,
      texts,
      commit: commit === null ? null : git("rev-parse", "HEAD"),
    });
  if (touched.some(owesPreview))
    progress.owed.push(`${PLAYER_PREVIEW} (a queue job: ${PREVIEW_LINE})`);
  if (touched.some((path) => PLAYER_PATH.test(path))) progress.owed.push(PLAYER_BROWSER_SMOKE);
  const projects = projectsFor(touched);
  process.stdout.write(
    `check-changed: ${touched.length} changed files since ${ref} (${mergeBase.slice(0, 9)}); ` +
      `projects: ${[...projects].join(", ") || "none"}\n`,
  );
  const unknown = unknownToCostly(changed);
  if (unknown.length > 0) process.stdout.write(`${unknown.join(", ")}: ${UNKNOWN_TO_COSTLY}\n`);

  const formatted = changed.filter((path) => FORMATTED.test(path));
  const [formatter, ...formatterArgs] = prettier();
  // (before the checks start: one that cannot be selected stops the run before any check runs)
  const compiled = await compiledTests(touched);
  // (a signal during the selection has ended the run, and removed `--merged`'s worktree)
  if (ended) return null;
  const scan = performance.now();
  // (under --merged-checkout, the head's own merge of the base is the builder's: no queue hint)
  const stray = strayMerges(
    mergeBase,
    head,
    merged ? mergeBase : ref,
    ref,
    mergedCheckout === null,
  );
  const scanSeconds = (performance.now() - scan) / 1000;
  // (the fast checks: no type check, project test or build; the project checks start with them)
  const fast = [
    run("diff --check", "git", ["diff", "--check", mergeBase]),
    settled(
      "merge commits",
      stray.length === 0,
      scanSeconds,
      stray.map((line) => `${line}\n`).join(""),
    ),
    ...(formatted.length > 0
      ? [run("format", formatter, [...formatterArgs, "--check", ...formatted])]
      : []),
    run("oxlint", process.execPath, ["tools/oxlint/run.mjs"]),
    run("comments", process.execPath, [
      "tools/oxlint/comments/check-comment-limits.mjs",
      "--base",
      mergeBase,
    ]),
    run("imports list", process.execPath, [
      "tools/repository-checks/imports.mjs",
      "--base",
      mergeBase,
    ]),
    ...(touched.some((path) => path === GENERATOR_OUTPUTS || path === GENERATOR_VERSION_TOOL)
      ? [run("generator version", process.execPath, [GENERATOR_VERSION_TOOL, "--base", mergeBase])]
      : []),
    ...(touched.some(TEST_LISTS_READS) && existsSync(TEST_LISTS)
      ? testListChecks().map(([name, how]) => run(name, ...how))
      : []),
    // (test:verification covers this when selected; a list-only edit needs the standalone check)
    ...(touched.some((path) => CORE_REFUSAL_ISSUES_READS.includes(path)) &&
    !checksOf(projects).includes("test:verification") &&
    existsSync(CORE_REFUSAL_ISSUES)
      ? [run("core refusal issues", process.execPath, [CORE_REFUSAL_ISSUES])]
      : []),
    run("knip", process.execPath, ["node_modules/knip/bin/knip.js"]),
    run("doc links", process.execPath, ["tools/repository-checks/doc-links.mjs"]),
    run("imports", process.execPath, ["tools/repository-checks/imports.mjs"]),
    run("readme paths", process.execPath, ["tools/repository-checks/readme-paths.mjs"]),
    ...(playerTextInputsChanged(touched)
      ? [run("player texts", process.execPath, [PLAYER_TEXT_TOOL, "check"])]
      : []),
    ...(touched.some(ENTRIES_README_READS)
      ? [run("entries readme", process.execPath, ["tools/repository-checks/entries-readme.mjs"])]
      : []),
    ...(touched.some(TOOLS_README_READS)
      ? [run("tools readme", process.execPath, ["tools/repository-checks/tools-readme.mjs"])]
      : []),
    ...(touched.some(WORKFLOWS_READS)
      ? [run("workflows", process.execPath, ["tools/repository-checks/workflows.mjs"])]
      : []),
    ...(touched.some((path) => !isDocument(path))
      ? [run("baseline inputs", ...BASELINE_INPUTS_CHECK)]
      : []),
    ...(touched.some((path) => !isDocument(path))
      ? [run("player readers", ...PLAYER_READERS_CHECK)]
      : []),
    ...(touched.some(PINS_READ)
      ? [
          run(
            "pin suites",
            process.execPath,
            ["tools/repository-checks/pin-suites.mjs", "--base", mergeBase],
            true,
          ),
        ]
      : []),
    ...(touched.some(PIN_RULES_READ)
      ? [run("pin-suite rules", process.execPath, [PIN_RULES])]
      : []),
  ];
  const checks = [
    ...fast,
    ...checksOf(projects).map((check) =>
      check === "tsc"
        ? run("tsc", "node_modules/.bin/tsc", ["--noEmit", "-p", "tsconfig.json"])
        : run(check, "pnpm", ["run", "--silent", check]),
    ),
  ];
  const selected = checksOf(projects);
  progress.notNeeded = checksOf(Object.keys(PROJECTS)).filter((check) => !selected.includes(check));
  // Each check's verdict prints as soon as it ends, a failure's or a shown check's output with it.
  const report = ({ name, passed, seconds, output, shown }) =>
    process.stdout.write(
      `${passed ? "PASS" : "FAIL"}  ${name.padEnd(18)} ${seconds.toFixed(1)}s\n` +
        (passed && !shown
          ? ""
          : `\n--- ${name} ---\n${output}${output.endsWith("\n") ? "" : "\n"}`),
    );
  const results = await Promise.all(
    checks.map(async (check) => {
      const result = await check;
      // (once a signal has ended the run, no more verdicts are printed)
      if (!ended) report(result);
      return result;
    }),
  );
  if (ended) return null;
  const fastFailed = results.slice(0, fast.length).filter(({ passed }) => !passed);
  // (after the other checks, so that none reads `dist/` while the build writes it; one run of both sets, each file once)
  if (compiled.files.length > 0) {
    // (a failed fast check is a failed run: the build and the compiled tests would only add minutes before it ends)
    if (fastFailed.length > 0)
      progress.stopped.push(
        `${compiled.name} (not started, nor the build: ${fastFailed.map((result) => result.name).join(", ")} failed)`,
      );
    else {
      progress.notRun = compiled.core ? CORE_REST_NOT_RUN : REST_NOT_RUN;
      const built = builtByQueue();
      if (built)
        process.stdout.write(
          `check-changed: ${compiled.name} run on dist/ as the queue built it: this job's tree is still that commit, unchanged\n`,
        );
      results.push(
        await run(compiled.name, "sh", [
          "-c",
          `${built ? "" : "pnpm run --silent build:focused && "}node tools/test-output-filter.mjs "$@"`,
          "sh",
          ...compiled.files,
        ]),
      );
      if (ended) return null;
      report(results.at(-1));
    }
  }
  for (const left of suitesLeft(touched, progress.notRun, onto))
    if (left.command !== undefined) process.stdout.write(notRunLine(left));
  // (an install, or the one a `node_modules` link leads to, can change while the checks run)
  const after = installMismatch();
  if (after !== null) {
    process.stderr.write(
      `check-changed: node_modules changed while the checks ran, so their verdicts do not count: ${after}\n`,
    );
    return 2;
  }
  return results.every(({ passed }) => passed) ? 0 : 1;
}

/**
 * Every path the change since `mergeBase` touches, as it selects checks: a deleted one, whose project's checks or
 * test:lint can then fail (#2431), and both sides of a move, which only `--no-renames` lists, each as it is named
 * (`namesFrom`); with `untracked`, the untracked paths too. The checks that read the files get those that exist.
 */
function touchedSince(mergeBase, untracked) {
  return [
    ...new Set([
      ...namesFrom("diff", "-z", "--name-only", "--no-renames", mergeBase),
      ...(untracked ? namesFrom("ls-files", "-z", "--others", "--exclude-standard") : []),
    ]),
  ];
}

/**
 * `--quick`'s change: the `touched` paths, those of them that exist (`changed`) and the untracked ones, each narrowed
 * to the named `files`; a named file the change does not touch is most likely a typo: it cannot run.
 */
function quickChange(touched, files, ref, mergeBase) {
  const named = files.map((file) => relative(process.cwd(), resolve(file)).split(sep).join("/"));
  const untouched = named.filter((path) => !touched.includes(path));
  if (untouched.length > 0)
    cannotRun(`not changed since ${ref} (${mergeBase.slice(0, 9)}): ${untouched.join(", ")}`);
  const narrow = (paths) =>
    named.length > 0 ? paths.filter((path) => named.includes(path)) : paths;
  return {
    named,
    touched: narrow(touched),
    changed: narrow(touched.filter((path) => existsSync(path))),
    untracked: narrow(namesFrom("ls-files", "-z", "--others", "--exclude-standard")),
  };
}

/** `quickHere`'s run where it is the whole of `argv`'s `--quick` (#6862), else null. */
export async function documentsOnlyQuick(argv) {
  const here = await quickHere(argv);
  return here?.light ? null : here;
}

/**
 * What of a `--quick` run of `argv` runs here, its plan run as approved (a file saved since adds no check), or null: no
 * `--commit`, the install current, each `--text` there. For documents alone it is the whole run, where its plan is
 * document checks alone that can each start; for a code change it is the `light` checks.
 */
export async function quickHere(argv) {
  if (!argv.includes("--quick")) return null;
  try {
    const { commit, tests, ref, files, texts, fix, line } = options(argv);
    if (commit !== null || installMismatch() !== null || !texts.every((text) => existsSync(text)))
      return null;
    let mergeBase;
    try {
      mergeBase = git("merge-base", "HEAD", ref);
    } catch {
      return null;
    }
    baseRef = ref;
    const change = quickChange(touchedSince(mergeBase, true), files, ref, mergeBase);
    const run = { mergeBase, ...change, fix, texts };
    if (change.touched.every(isDocument)) {
      const plan = await quickPlan({ mergeBase, ...change, texts }, () => {});
      return documentChecksAlone(plan) ? { line, plan, run } : null;
    }
    // (focused-run refuses `--fix`)
    if (tests !== null || fix) return null;
    const { checks } = await lightPlan(run);
    const light = checks.filter(
      ([, how, heavy]) => typeof how !== "string" && !heavy && cannotStart(how) === null,
    );
    return { light: true, plan: { checks: light }, run };
  } catch (error) {
    if (error instanceof CannotRun) return null;
    throw error;
  }
}

/** Whether `argv` is none that `USAGE` names, so that no run of it is worth handing over. */
function misused(argv) {
  try {
    given(argv);
    return false;
  } catch (error) {
    if (error instanceof CannotRun) return true;
    throw error;
  }
}

/** Whether the run's end is decided (`main`'s `end`): from then on nothing changes its status or its last line. */
let ended = false;

async function main() {
  const argv = process.argv.slice(2);
  // (on the LXC, `--quick` too, unless focused-run or CI started the run or its change has documents alone: the queue
  // first)
  const command = process.env.FOCUSED_RUN_COMMAND || undefined;
  const { usage, handOff: handedTo, refusal } = checkChangedRoute(process.env, argv, command);
  if (usage) {
    process.stdout.write(`check-changed: ${USAGE}\n`);
    return;
  }
  if (refusal !== undefined) {
    process.stderr.write(`${refusal}\n`);
    process.exitCode = 2;
    return;
  }
  // (refused here, at once: focused-run would queue it first; `--needed` queues its jobs itself)
  if (misused(argv) || argv.includes("--needed")) return runChecks();
  const here = handedTo === undefined ? null : await quickHere(argv);
  if (here?.light) {
    process.stderr.write(
      "check-changed: its light checks run here first, some 10 to 30 s; the queue gets the run only where they pass\n",
    );
    await runChecks(here);
    if (ended) return;
  }
  const approved = here?.light ? null : here;
  // (before the run, so that a file saved during it is no part of what passed)
  const state =
    here === null || here.run.fix || here.run.named.length > 0 ? null : stateOf(here.run.mergeBase);
  if (approved !== null)
    process.stderr.write(
      "check-changed: documents alone, no code file: the document checks run here, not on the queue\n",
    );
  else if (handedTo !== undefined) {
    process.stderr.write(
      "check-changed: on this host it runs through focused-run, which says where; a `timeout` around it, or " +
        "FOCUSED_RUN_WITHIN=SECONDS, bounds the wait alone: a job the queue took by then stays there, and the last " +
        "line names it\n",
    );
    // (focused-run starts a `--quick` run once more for its light checks, but for one that says when it began them)
    const FOCUSED_RUN_LIGHT = String(Math.floor((Date.now() - performance.now()) / 1000));
    process.exitCode = await handOff(
      handedTo,
      import.meta.filename,
      argv,
      { FOCUSED_RUN_LIGHT, ...process.env },
      process.cwd(),
    );
  }
  if (approved !== null || handedTo === undefined) await runChecks(approved);
  if (state !== null && process.exitCode === 0) writeFileSync(passedOn(), state);
}

/**
 * The run of `process.argv`'s checks on this host, with no route: `main`'s once its route keeps the run here, with the
 * plan `quickHere` approved. Light checks that pass end nothing: the caller goes on to the queue.
 */
export async function runChecks(approved = null) {
  const cleanups = [];
  const cleanup = () => {
    stop();
    for (const step of cleanups) step();
  };
  /**
   * The run's one end, whichever path comes first: a normal end, one that cannot run, or a signal. It stops the checks,
   * cleans up, then writes the last line, once; a later call, as a signal during that, or while the last line waits for
   * a slow reader, changes nothing. A cleanup that refuses (exit 2) outranks a verdict, not a signal. The last line
   * follows a blank one, unless the run could not start its checks.
   */
  const end = (code, { exit = false, blank = true } = {}) => {
    if (ended) return;
    ended = true;
    cleanup();
    const status = process.exitCode === 2 && code < 2 ? 2 : code;
    process.exitCode = status;
    process.stdout.write(`${blank && !QUICK ? "\n" : ""}${lastLine()}\n`, () => {
      if (exit) process.exit(status);
    });
  };
  // (installed until the process exits, or the light checks passed: what follows them has its own)
  const signals = [
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ].map(([signal, code]) => [signal, () => end(code, { exit: true })]);
  for (const [signal, stopped] of signals) process.on(signal, stopped);
  let code;
  try {
    code = await check(cleanups, approved);
  } catch (error) {
    if (!(error instanceof CannotRun)) {
      cleanup();
      throw error;
    }
    if (!ended) process.stderr.write(`check-changed: ${error.message}\n`);
    end(2, { blank: false });
    return;
  }
  if (code !== null) end(code);
  else if (approved?.light) for (const [signal, stopped] of signals) process.off(signal, stopped);
}

if (import.meta.main) await main();
