// One's own scenarios in the Playroom in Chromium, Firefox and WebKit, on one commit or several, each answer beside the
// others (#8651). As one background command:
//
//   node tools/player-smoke/three-engines.mjs SCENARIOS.mjs TREE... --owner O --campaign C [--packages FOLDER]
//     [--with FILE]... [--engines chromium,firefox,webkit] [--only NAME,...] [--together N] [--limit SECONDS]
//     [--for review|ready]
//
// TREE is a pushed commit, or COMMIT+FILE for that commit with a patch (`git diff COMMIT > FILE`). Each is one queue job,
// which builds the tree where it is patched and plays every scenario in the engines side by side. Each is played by the
// runner of the checkout this command runs in, so that answers differ by the trees alone; only a FILE that changes the
// runner is played with its own. COMMIT is of 6 December 2026 or later, when the hosted Playroom came. It prints, per
// scenario, each answer once with the engines and trees that gave it, a long one cut, then names the folder of each job,
// where `plays.jsonl` has all whole.
// --with sends a file SCENARIOS.mjs reads or imports, which lies beside it there; --together plays N scenarios at once
// in each engine (1 unless given); --limit is how long one may take (60 s unless given). A job ends after 10 minutes:
// divide more over several commands with --only.
//
// SCENARIOS.mjs exports `scenarios` as PLAYER_SMOKE_EXTRA's module does: an object of async functions by name, and
// FOLDER holds packages as PLAYER_SMOKE_EXTRA_PACKAGES' does (`tools/player-browser-smoke.mjs`). Both are read here
// first, and nothing is queued for a job that would refuse them. Where that cannot be told here, as for a module that
// loads what only the job has, the command says so and queues. Each scenario is called with
//
//   open(NAME, options)  the package NAME, FOLDER's or a test package, on a fresh page with nothing stored, past Start:
//                        gives { page, room, button, keys }: Playwright's page, and the page or frame with the Playroom
//     hosted: true       in a room: a host's page of another origin frames the Playroom; `room` is that frame
//     phone: true        a phone's size with touch, Start tapped
//     screen: true       in a window on a screen of its own, where keys("Shift+Tab") is a key of the keyboard: one sent
//                        through `page` reaches the page whatever has the focus, also where the browser's bar has it
//     before: async (page) => …   before the page opens: an init script, a clock
//     start: async (button) => …  presses Start another way, such as by key; null leaves the page before Start, where
//                                 `button` is Start and `room(page)` gives a hosted room once it is there, also for a
//                                 package that does not compile
//   serve(async (request, response) => …)   sees each request of this scenario first and answers it, or returns false,
//                                     at once or later: a line that is slow, breaks off or gives an error
//   engine, out, pause(ms)            the engine's name, and a folder for files such as a picture
//
// and what it returns, as JSON, is its answer. It asserts nothing by itself. A scenario that throws, or gives no answer in
// time, is STOPPED with the reason and a picture of its page (`ENGINE/stopped-NAME.png`), and the next goes on; so is one
// whose package does not compile, with each error and its place, where the page would only never show Start.
//
//   export const scenarios = {
//     async focusAfterChoice({ open, pause }) {
//       const { page, room } = await open("house", { hosted: true });
//       await room.getByRole("button", { name: "Leave", exact: true }).click();
//       await pause(500);
//       return { focus: await room.evaluate(() => document.activeElement.tagName) };
//     },
//   };
//
// Each scenario plays once: play a surprising answer again before you rely on it. An error that no scenario waited for,
// such as a wait for a popup left behind, is printed below the table and stops nothing.
//
// Known of the workers: they have no sound card, on which Firefox alone fails every sound; mute it in `before`
// (`HTMLMediaElement.prototype.play`) where that matters. While the browser's bar has the focus, Firefox there still says
// `document.hasFocus()` and gives the window no `blur`: only which keys reach the page tells. WebKit names Shift+Tab's
// key "Unidentified". At a phone's size, Firefox leaves the real keys with the first window where the page opens another.
// In a tree with a patch Debug cannot look back ("Couldn't show this point."): only an unchanged build reads its
// recordings, so commit and push the change to play that.
// Not here: a real phone (`phone-run.mjs`), and what only Chromium's debugging port does, such as discarding a tab
// (PLAYER_SMOKE_EXTRA gives that port, and its module can import the smoke's own helpers that open, start and continue a
// room: `scenarios/releases.mjs` on the direct page, `scenarios/hosted.mjs` on a host's page).
//
// Exit status: 0 once every scenario answered everywhere, alike or not; 1 where one stopped or gave no answer, or the
// queue took no job; 2 for a usage error; 3 where the jobs had not ended after 50 minutes, with the command that waits
// on: the same --owner and --campaign with --wait ID... A job of `three-engines-run.mjs`, queued by hand too, itself ends
// with 0 where every scenario answered, 10 where one stopped, and another status where it could not play them all.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const SELF = "tools/player-smoke/three-engines.mjs";
const RUNNER = "tools/player-smoke/three-engines-run.mjs";
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** What plays a tree: laid over it, so that no answer comes from an older runner. */
const RUNNER_FILES = [
  SELF,
  RUNNER,
  "tools/player-smoke/real-keys.mjs",
  "tools/player-smoke/script-refusal.mjs",
  "tools/player-smoke/phone-tabs.mjs",
  "tools/player-gate/lib/engines.mjs",
  "tools/test-runner/focused-run-route.mjs",
];
/** What the runner needs of a tree and a commit from before 6 December 2026 lacks. */
const HOST = "playground/parent-host.ts";
const FIXTURES = "tests/fixtures/packages";
const ENGINES = ["chromium", "firefox", "webkit"];
/** The file of a job's results with a line for each engine and each scenario it played. */
export const PLAYS = "plays.jsonl";
/** The exit status of a job in which every engine played and a scenario stopped: none that `sx-job` ends with itself. */
export const STOPPED = 10;
const WAIT = "50m";
/** `sx-job wait`'s exit statuses for jobs that had not ended: its bound ran out, or the command's budget of waits. */
const NOT_ENDED = [3, 4];
/** A longer answer is cut in the printed table; the job's folder has it whole. */
const SHOWN = 600;

const usage = () =>
  readFileSync(new URL(import.meta.url), "utf8")
    .split("\n")
    .slice(3, 6)
    .map((line) => line.replace(/^\/\/ {3}/u, ""))
    .join("\n");

/** `argv` read, or a string that says what is wrong with it. */
export function readOptions(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        owner: { type: "string" },
        campaign: { type: "string" },
        packages: { type: "string" },
        with: { type: "string", multiple: true, default: [] },
        engines: { type: "string", default: ENGINES.join(",") },
        only: { type: "string" },
        together: { type: "string", default: "1" },
        limit: { type: "string", default: "60" },
        for: { type: "string" },
        wait: { type: "boolean", default: false },
      },
    });
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS_")) throw error;
    return error.message;
  }
  const { values, positionals } = parsed;
  if (!values.owner || !values.campaign) return "--owner and --campaign are needed";
  const { owner, campaign } = values;
  if (values.wait)
    return positionals.length > 0 && positionals.every((id) => /^[0-9a-f]{12,}$/u.test(id))
      ? { owner, campaign, ids: positionals }
      : "--wait takes the ids of the jobs";
  const [scenarios, ...named] = positionals;
  if (named.length === 0) return "a module of scenarios and a commit are needed";
  if (values.only === "") return "--only names no scenario";
  const engines = values.engines.split(",");
  const unknown = engines.find((engine) => !ENGINES.includes(engine));
  if (unknown !== undefined) return `no engine ${unknown} (${ENGINES.join(", ")})`;
  const again = engines.find((engine, index) => engines.indexOf(engine) < index);
  if (again !== undefined)
    return `${again} is named twice: a command plays a scenario once in an engine, so give a second play a command of its own`;
  for (const name of ["together", "limit"])
    if (!/^[1-9]\d*$/u.test(values[name])) return `--${name} takes a whole number from 1`;
  const trees = named.map((tree) => {
    const at = tree.indexOf("+");
    return at < 0
      ? { commit: tree, patch: null, label: tree.slice(0, 10) }
      : {
          commit: tree.slice(0, at),
          patch: tree.slice(at + 1),
          label: `${tree.slice(0, Math.min(at, 10))}+${basename(tree.slice(at + 1))}`,
        };
  });
  const twice = trees.find(({ label }, index) => trees.findIndex((t) => t.label === label) < index);
  if (twice !== undefined) return `two trees are both ${twice.label}`;
  return {
    owner,
    campaign,
    scenarios,
    trees,
    engines,
    beside: values.with,
    packages: values.packages,
    only: values.only,
    together: values.together,
    limit: values.limit,
    who: values.for,
  };
}

/** A word as a shell reads it back whole. */
const quoted = (word) => `'${word.replaceAll("'", `'\\''`)}'`;

/** The scenarios of `extra` (`readExtra`) that `only` names, all without it; throws for a name the module lacks. */
export function chosen({ module, scenarios }, only) {
  const names = only?.split(",");
  const unknown = names?.filter((name) => !scenarios.some(([known]) => known === name)) ?? [];
  if (unknown.length > 0) throw new Error(`${module} has no scenario ${unknown.join(", ")}`);
  return scenarios.filter(([name]) => names?.includes(name) ?? true);
}

/**
 * `sx-job submit`'s arguments for the play of one of `options.trees`; `runner` is a folder with the `RUNNER_FILES` that
 * play it, undefined where it has its own.
 */
export function submitArgs(options, { commit, patch, label }, runner) {
  const { owner, campaign, scenarios, engines, beside, packages, only, together, limit } = options;
  const { who } = options;
  const play = [
    ["--tree", label],
    ["--engines", engines.join(",")],
    ["--together", together],
    ["--limit", limit],
    only === undefined ? [] : ["--only", only],
  ].flat();
  return [
    ["submit", "--owner", owner, "--campaign", campaign, "--name", `plays-${label}`],
    ["--class", "light", "--timeout", "10m"],
    who === undefined ? [] : ["--for", who],
    // The queue asks why a job for READY is not merged with its base.
    who === "ready" ? ["--unmerged", "a play shows the commit it names"] : [],
    ["--checkout", commit],
    patch === null ? [] : ["--patch", patch, "--patch-as-is", "a play compares the patch it names"],
    [scenarios, ...beside].flatMap((file) => ["--in", file]),
    packages === undefined ? [] : ["--in", `packages=${packages}`],
    runner === undefined ? [] : ["--in", `runner=${runner}`],
    ["--", "bash", "-c"],
    [
      `cd "$SX_CHECKOUT" &&`,
      ...(runner === undefined ? [] : [`cp -r "$SX_IN/runner/." . &&`]),
      `node ${RUNNER} "$SX_IN/"${quoted(basename(scenarios))} --out "$SX_OUT"`,
      ...(packages === undefined ? [] : [`--packages "$SX_IN/packages"`]),
      ...play.map(quoted),
      // (the queue places a job by the tools its command names)
      "# playwright",
    ].join(" "),
  ].flat();
}

/** `text` as the table shows it: a longer one is cut, which the job's folder has whole. */
const shown = (text) =>
  text.length > SHOWN ? `${text.slice(0, SHOWN)}… (${text.length} characters)` : text;

/**
 * The table of `jobs`, each `{ label, told }` with the lines its play told, first what it was to play: per scenario each
 * answer once, after the engines that gave it (`ENGINE on TREE` with several trees, TREE where all its engines did);
 * `whole` where every scenario answered everywhere.
 */
export function layOut(jobs) {
  const columns = jobs.flatMap(({ label, told }) =>
    (told[0]?.engines ?? []).map((engine) => ({ engine, label })),
  );
  const played = jobs.every(({ told }) => told.length > 0);
  const enginesOf = (label, among) =>
    among.flatMap((column) => (column.label === label ? [column.engine] : [])).join(", ");
  const names = (given) => {
    if (jobs.length === 1) return enginesOf(jobs[0].label, given);
    return jobs
      .flatMap(({ label }) => {
        const engines = enginesOf(label, given);
        if (engines === "") return [];
        return engines === enginesOf(label, columns) ? label : `${engines} on ${label}`;
      })
      .join("; ");
  };
  const scenarios = new Set(jobs.flatMap(({ told }) => told[0]?.scenarios ?? []));
  const lines = [];
  let whole = played;
  for (const scenario of scenarios) {
    const answers = new Map();
    for (const column of columns) {
      const { told } = jobs.find(({ label }) => label === column.label);
      const line = told.find((t) => t.scenario === scenario && t.engine === column.engine);
      const answer =
        line === undefined
          ? "NO ANSWER"
          : line.stopped === undefined
            ? JSON.stringify(line.answer)
            : `STOPPED: ${line.stopped}`;
      if (line?.stopped !== undefined || line === undefined) whole = false;
      answers.set(answer, [...(answers.get(answer) ?? []), column]);
    }
    lines.push(scenario);
    for (const [answer, given] of answers) {
      const by = played && answers.size === 1 && given.length > 1 ? "all" : names(given);
      lines.push(`  ${by}: ${shown(answer)}`);
    }
  }
  return { lines, whole };
}

/** What the job in `folder` told: its tree, its lines, and its exit status, `null` while it has not ended. */
function readJob(folder) {
  const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);
  const meta = JSON.parse(read(join(folder, "meta.json")) ?? "{}");
  const told = (read(join(folder, "out", PLAYS)) ?? "")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
  return {
    folder,
    told,
    label: told[0]?.tree ?? basename(folder),
    exit: meta.exit ?? null,
    said: (read(join(folder, "stderr")) ?? "").trim().split("\n").slice(-6).join("\n"),
  };
}

const sx = (args, stdio) => spawnSync("sx-job", args, { encoding: "utf8", stdio });

/**
 * Reads the scenarios and packages that `readExtra`'s variables name as the job does, in a process of its own: exit 1
 * says why the job would refuse them, 3 that the module does not load here, which proves nothing where it takes
 * something only the job has, such as Playwright or the played commit's files.
 */
const READ = `
  import { pathToFileURL } from "node:url";
  const [extra, tool, fixtures, only] = process.argv.slice(1);
  const { readExtra } = await import(extra);
  const { chosen } = await import(tool);
  try {
    chosen(await readExtra(process.env, fixtures), only || undefined);
    process.exit(0);
  } catch (error) {
    // A file that is to lie beside the module and does not is missing in the job too.
    const missing = error.cause?.url?.startsWith(pathToFileURL(process.env.SX_IN).href);
    console.error(error.message);
    process.exit(error.message.includes(": cannot import ") && !missing ? 3 : 1);
  }`;

const git = (...args) => spawnSync("git", args, { encoding: "utf8" });

/** The files `patch` changes, by their paths before and after it. */
const patched = (patch) =>
  patch === null
    ? []
    : [...readFileSync(patch, "utf8").matchAll(/^(?:---|\+\+\+) [ab]\/(.+)$/gmu)].map(
        ([, path]) => path,
      );

/** The names of `tree`'s own test packages, or null where this repository does not know its commit. */
function fixtureNames({ commit, patch }) {
  const listed = git("ls-tree", "-d", "--name-only", `${commit}:${FIXTURES}`);
  if (listed.status !== 0) return null;
  const added = patched(patch).flatMap((path) =>
    path.startsWith(`${FIXTURES}/`) ? [path.slice(FIXTURES.length + 1).split("/", 1)[0]] : [],
  );
  return [...listed.stdout.split("\n").filter((name) => name !== ""), ...added];
}

/** Why the job of `tree` would refuse the module or its packages, which lie in `folder` as in the job, or null. */
function moduleRefusal({ scenarios, packages, only }, tree, folder) {
  const names = fixtureNames(tree);
  if (names === null)
    console.error(
      `three-engines: ${tree.label} is not in this repository, so what it cannot play shows in its job alone`,
    );
  const fixtures = mkdtempSync(join(folder, "fixtures-"));
  for (const name of names ?? []) mkdirSync(join(fixtures, name), { recursive: true });
  const { status, stderr } = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      READ,
      new URL("extra.mjs", import.meta.url).href,
      import.meta.url,
      fixtures,
      only ?? "",
    ],
    {
      encoding: "utf8",
      cwd: ROOT,
      timeout: 30_000,
      env: {
        ...process.env,
        PLAYER_SMOKE_EXTRA: join(folder, "in", basename(scenarios)),
        PLAYER_SMOKE_EXTRA_PACKAGES: packages === undefined ? "" : join(folder, "in/packages"),
        SX_IN: join(folder, "in"),
        SX_OUT: folder,
        SX_CHECKOUT: ROOT,
      },
    },
  );
  if (status === 0) return null;
  // Named by where they are, not by the copies.
  const said = stderr
    .trim()
    .replaceAll(fixtures, `${tree.label}:${FIXTURES}`)
    .replaceAll(join(folder, "in", basename(scenarios)), resolve(scenarios))
    .replaceAll(join(folder, "in/packages"), resolve(packages ?? ""));
  if (status === 1) return said;
  console.error(
    `three-engines: queued without a check of the scenarios: ${said || "no answer in 30 s"}`,
  );
  return null;
}

/** Why `options` cannot be played, found here and not after the job's wait, or null; `folder` is an empty one. */
function refusal(options, folder) {
  const { scenarios, beside, packages, trees } = options;
  for (const path of [scenarios, ...beside, packages, ...trees.map(({ patch }) => patch)])
    if (path && !existsSync(path)) return `no ${resolve(path)}`;
  const read = spawnSync(process.execPath, ["--check", scenarios], { encoding: "utf8" });
  if (read.status !== 0) return read.stderr.trim();
  const given = [scenarios, ...beside].map((file) => [file, basename(file)]);
  if (packages !== undefined) given.push([packages, "packages"]);
  for (const [path, name] of given) cpSync(path, join(folder, "in", name), { recursive: true });
  for (const tree of trees) {
    const known = git("cat-file", "-e", `${tree.commit}^{commit}`).status === 0;
    if (known && git("cat-file", "-e", `${tree.commit}:${HOST}`).status !== 0)
      return `${tree.commit} is from before the hosted Playroom (6 December 2026), which the runner needs: play a later commit`;
    const refused = moduleRefusal(options, tree, folder);
    if (refused !== null) return refused;
  }
  return null;
}

/** Queues a job for each of `options.trees`: their ids, or null where the queue did not take one. */
function queue(options, folder, waitOn) {
  const laid = join(folder, "runner");
  for (const file of RUNNER_FILES) cpSync(join(ROOT, file), join(laid, file));
  const ids = [];
  for (const tree of options.trees) {
    const own = patched(tree.patch).some((path) => RUNNER_FILES.includes(path));
    const submitted = sx(submitArgs(options, tree, own ? undefined : laid), [
      "ignore",
      "pipe",
      "pipe",
    ]);
    const id = submitted.stdout?.match(/^[0-9a-f]{12,}$/mu)?.[0];
    if (submitted.status !== 0 || id === undefined) {
      console.error(`${submitted.stderr ?? ""}three-engines: the queue did not take ${tree.label}`);
      if (ids.length > 0) console.error(`three-engines: for what it did take: ${waitOn(ids)}`);
      return null;
    }
    console.log(
      `three-engines: ${tree.label} is job ${id}${own ? ", with its patch's runner" : ""}`,
    );
    ids.push(id);
  }
  return ids;
}

function main(argv) {
  const options = readOptions(argv);
  if (typeof options === "string") {
    console.error(`three-engines: ${options}\n${usage()}`);
    return 2;
  }
  const { owner, campaign } = options;
  const waitOn = (jobs) =>
    `node ${SELF} --owner ${owner} --campaign ${campaign} --wait ${jobs.join(" ")}`;
  let { ids } = options;
  if (ids === undefined) {
    const folder = mkdtempSync(join(tmpdir(), "three-engines-"));
    try {
      const cannot = refusal(options, folder);
      if (cannot !== null) {
        console.error(`three-engines: ${cannot}`);
        return 2;
      }
      ids = queue(options, folder, waitOn);
    } finally {
      rmSync(folder, { recursive: true });
    }
    if (ids === null) return 1;
  }
  const waited = sx(["wait", ...ids, "--max", WAIT], "ignore");
  const jobs = ids.map((id) => readJob(join(homedir(), "jobs/results", owner, campaign, id)));
  if (NOT_ENDED.includes(waited.status) && jobs.some(({ exit }) => exit === null)) {
    console.log(
      `three-engines: NOT ENDED within the wait (${WAIT}); the jobs stay queued; to wait on, in a new command: ${waitOn(ids)}`,
    );
    return 3;
  }
  const { lines, whole } = layOut(jobs);
  for (const line of lines) console.log(line);
  for (const { label, told } of jobs)
    for (const { stray } of told)
      if (stray !== undefined)
        console.log(`three-engines: ${label}: an error no scenario waited for: ${shown(stray)}`);
  for (const { label, exit, folder, said } of jobs) {
    console.log(`three-engines: ${label}: ${join(folder, "out")}`);
    if (exit !== 0 && exit !== STOPPED)
      console.log(`three-engines: ${label} ended with ${exit ?? "no exit"}:\n${said}`);
  }
  return whole && jobs.every(({ exit }) => exit === 0) ? 0 : 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
