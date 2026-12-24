// One's own scenarios in the Playroom in Chromium, Firefox and WebKit, on one commit or several, each answer beside the
// others (#8651). As one background command:
//
//   node tools/player-smoke/three-engines.mjs SCENARIOS.mjs TREE... --owner O --campaign C [--packages FOLDER]
//     [--with FILE]... [--engines chromium,firefox,webkit] [--only NAME,...] [--together N] [--limit SECONDS]
//     [--for review|ready]
//
// TREE is a pushed commit, or COMMIT+FILE for that commit with a patch (`git diff COMMIT > FILE`). Each is one queue job,
// which builds the tree where it is patched and plays every scenario in the engines side by side. It prints, per
// scenario, each answer once with the engines and trees that gave it, then names the folder of each job. --with sends a
// file SCENARIOS.mjs reads or imports, which lies beside it there; --together plays N scenarios at once in each engine (1
// unless given); --limit is how long one may take (60 s unless given). A job ends after 10 minutes: divide more over
// several commands with --only.
//
// SCENARIOS.mjs exports `scenarios` as PLAYER_SMOKE_EXTRA's module does: an object of async functions by name, and
// FOLDER holds packages as PLAYER_SMOKE_EXTRA_PACKAGES' does (`tools/player-browser-smoke.mjs`). Each is called with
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
//       await room.getByRole("button", { name: "Go" }).click();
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
// key "Unidentified". Not here: a real phone (`phone-run.mjs`), and what only Chromium's debugging port does, such as
// discarding a tab (PLAYER_SMOKE_EXTRA gives that port).
//
// Exit status: 0 once every scenario answered everywhere, alike or not; 1 where one stopped or gave no answer, or the
// queue took no job; 2 for a usage error; 3 where the jobs had not ended after 50 minutes, with the command that waits
// on: the same --owner and --campaign with --wait ID...
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const SELF = "tools/player-smoke/three-engines.mjs";
const RUNNER = "tools/player-smoke/three-engines-run.mjs";
const ENGINES = ["chromium", "firefox", "webkit"];
/** The file of a job's results with a line for each engine and each scenario it played. */
export const PLAYS = "plays.jsonl";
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
  const engines = values.engines.split(",");
  const unknown = engines.find((engine) => !ENGINES.includes(engine));
  if (unknown !== undefined) return `no engine ${unknown} (${ENGINES.join(", ")})`;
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

/** `sx-job submit`'s arguments for the play of one of `options.trees`. */
export function submitArgs(options, { commit, patch, label }) {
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
    ["--", "bash", "-c"],
    [
      `cd "$SX_CHECKOUT" && node ${RUNNER} "$SX_IN/"${quoted(basename(scenarios))} --out "$SX_OUT"`,
      ...(packages === undefined ? [] : [`--packages "$SX_IN/packages"`]),
      ...play.map(quoted),
      // (the queue places a job by the tools its command names)
      "# playwright",
    ].join(" "),
  ].flat();
}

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
      const cut =
        answer.length > SHOWN ? `${answer.slice(0, SHOWN)}… (${answer.length} characters)` : answer;
      lines.push(`  ${by}: ${cut}`);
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

/** Why `options` cannot be played, found here and not after the job's wait, or null. */
function refusal({ scenarios, beside, packages, trees }) {
  for (const path of [scenarios, ...beside, packages, ...trees.map(({ patch }) => patch)])
    if (path && !existsSync(path)) return `no ${resolve(path)}`;
  const read = spawnSync(process.execPath, ["--check", scenarios], { encoding: "utf8" });
  if (read.status !== 0) return read.stderr.trim();
  for (const { commit } of trees) {
    const known = spawnSync("git", ["cat-file", "-e", `${commit}^{commit}`]).status === 0;
    if (known && spawnSync("git", ["cat-file", "-e", `${commit}:${RUNNER}`]).status !== 0)
      return `${commit} is from before this tool: it lacks ${RUNNER}, so play a commit on a main that has it`;
  }
  return null;
}

function main(argv) {
  const options = readOptions(argv);
  const wrong = typeof options === "string" ? `${options}\n${usage()}` : null;
  const cannot = wrong ?? (options.ids === undefined ? refusal(options) : null);
  if (cannot !== null) {
    console.error(`three-engines: ${cannot}`);
    return 2;
  }
  const { owner, campaign } = options;
  const waitOn = (jobs) =>
    `node ${SELF} --owner ${owner} --campaign ${campaign} --wait ${jobs.join(" ")}`;
  let { ids } = options;
  if (ids === undefined) {
    ids = [];
    for (const tree of options.trees) {
      const submitted = sx(submitArgs(options, tree), ["ignore", "pipe", "pipe"]);
      const id = submitted.stdout?.match(/^[0-9a-f]{12,}$/mu)?.[0];
      if (submitted.status !== 0 || id === undefined) {
        console.error(
          `${submitted.stderr ?? ""}three-engines: the queue did not take ${tree.label}`,
        );
        if (ids.length > 0) console.error(`three-engines: for what it did take: ${waitOn(ids)}`);
        return 1;
      }
      console.log(`three-engines: ${tree.label} is job ${id}`);
      ids.push(id);
    }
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
        console.log(`three-engines: ${label}: an error no scenario waited for: ${stray}`);
  for (const { label, exit, folder, said } of jobs) {
    console.log(`three-engines: ${label}: ${join(folder, "out")}`);
    if (exit !== 0)
      console.log(`three-engines: ${label} ended with ${exit ?? "no exit"}:\n${said}`);
  }
  return whole && jobs.every(({ exit }) => exit === 0) ? 0 : 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
