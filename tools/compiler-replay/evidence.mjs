// The one evidence command for a type-checker change meant to keep behaviour (#2796): `evidence` queues it, and
// `evidence-report` (`evidence-inputs.mjs` reads it, `evidence-report.mjs`'s header the report and its exit status) reads
// it as one report.
//
//   node tools/compiler-replay.mjs evidence <base> <head> --owner <o> [--campaign <prefix>] [--areas set|""]
//     [--packages <folder>]... [--package-shards 16] [--timeout 3600] [--memory 6500] [--tests <dist/….js,…>]
//     [--two-trees] [--no-checks] [--priority <level>] [--dry]
//   node tools/compiler-replay.mjs evidence-report <prefix> --owner <o> [--results <folder>] [--manifest <file>]
//     [--json <file>] [--by-change [--jobs <id,id,…>] [--dry]]
//
// `<base>` and `<head>` are any commits origin serves (another branch's head too, for a stacked change), resolved to
// their SHAs. `evidence` queues the plan job (`<prefix>-plan`), the set (`<prefix>-set`, as `submit` queues it) and its
// owed job (`<prefix>-owed`, `plans.mjs --owed`), the three left out by `--areas ""` (without `--packages`, the checks
// job alone runs); with each `--packages` folder,
// every package below it, analysed and compiled as a creator compiles, through every gate of the route
// (`tests/families/packages.mjs`, `<prefix>-packages`, the folders as `--data`, each package bounded by `--timeout`
// seconds and `--memory` MB); the converted Teases are such a folder, whose current one `~/work/importer-corpus/README.md`
// names in its first lines; and one checkout of the head
// (`<prefix>-checks`) that records the checkout it runs in and the base it runs against, then runs `check-changed` and
// `pin-suites --run` against the base, then the `--tests` files, each a compiled test file `dist/….js` (a `.ts` path or
// any other is refused, a `.ts` one naming its `dist/` file); a failing step skips none after it. With `--no-checks`
// that job is not queued: the report judges the set and the packages alone and says that the checks were not asked
// (#7843); it is refused with `--tests`, and where nothing else is asked. It writes what it
// queued to `~/work/replay-evidence/<prefix>.json`, which the report reads: the trees, the packages' owed list
// (`packagesOwed`) and each package's input digest (`inputOf`), the corpus, whether `--two-trees` was asked, and every job
// by the id the queue gave it, with the script it was given, before the option that names an earlier run's record, and
// its Node: a job stopped or lost before it ran out is submitted again by `sx-job again <id>`, and the report holds
// that one to them. The Node is the major a commit's `.nvmrc` names: the base's for a job on both trees, as the queue
// takes its first commit's, and the head's for the checks, which run in the head's checkout and ask the queue for it.
// A prefix names one submission: one that has a manifest is refused (2), so that no later run is ever read as this
// one's; the manifest is claimed before anything is queued and dropped if the queue refuses the plan job or the batch.
// It covers no area: an area asked is refused, and a comparison's areas are read with `collect`.
// The set's and the packages' shards read their base from an earlier run's record where one fits, as `submit`'s set does
// (`base-records.mjs`, #7779), which its first lines say, but with `--two-trees`, as a landing's evidence runs; the
// report reads the same rows either way. Nothing outside the record's key decides a base's rows; other V8 options in
// `NODE_OPTIONS` are not in the key.
// `--priority` sets every job's level (`sx-job submit --priority`), as `landing-submit` asks `landing` (#7818); without
// it each job goes in at its campaign's.
// Each packages shard ends by compiling its packages whose diagnostics differ once more, on both trees: their errors and
// warnings, whole, which the report counts (`package-messages.mjs`, Q-833).
// It runs no mutants and no stop-position search: neither `--stops` nor `--demands`.
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { filesOf, inputOf, packagesOf } from "../../tests/families/packages.mjs";
import {
  FIRST_RUN_MEM,
  ROOT,
  SHARDS,
  Usage,
  usage,
  casesExport,
  casesFile,
  git,
  printDry,
  queue,
  quoted,
} from "./common.mjs";
import { manifestPath } from "./evidence-inputs.mjs";
import { messagesCommand } from "./package-changes.mjs";
import { baseRecords, queueBatch, recordsLine, staleList, withRecord } from "./base-records.mjs";
import { areasAt, levelOf, planSubmission, resultEnding, shardOf, submissions } from "./submit.mjs";

const DEFAULTS = { packageShards: 16, timeout: 3600, memory: 6500 };
const PLAN_ID = "<plan id>";
/** The packages' folders, with how many packages a whole owed list holds of how many it lists (`listed`), or "none". */
const packagesText = (folders, listed) =>
  folders.length === 0
    ? "none"
    : `${folders.join(", ")}${listed === undefined || listed === null ? "" : ` (owed ${listed.owed} of ${listed.listed} listed)`}`;
/** The held modes a package owes (`HELD_MODES`' names); the set's come from the head's tree, in its owed list. */
const HELD_NAMES = ["forward", "reversed", "forward, unshared", "reversed, unshared"];
/**
 * The packages' owed list, as an owed job writes one (`owed.mjs`): the packages below `folders` as `packagesOf` lists
 * them, their count as each folder's directories counted apart, the held modes each owes, and each shard's packages by
 * the selection the runner makes (`index % N`).
 */
export function packagesOwed(folders, shards) {
  const all = packagesOf(folders);
  const id = (p) => JSON.stringify([p.root, p.name]);
  const listed = folders.reduce(
    (sum, folder) =>
      sum +
      readdirSync(folder).filter((name) => statSync(path.join(folder, name)).isDirectory()).length,
    0,
  );
  return [
    { owed: { part: "packages", listed, modes: HELD_NAMES, sources: all.map(id) } },
    ...Array.from({ length: shards }, (_, at) => ({
      shard: {
        at: `${at}/${shards}`,
        sources: all.filter((_, index) => index % shards === at).map(id),
      },
    })),
    { end: { shards, sources: all.length } },
  ];
}

/**
 * A job of the campaign `<prefix>-<campaign>`: its name, owner, trees or checkout and inputs, bounds (`mem` only where
 * `FIRST_RUN_MEM` gives one) and command.
 */
const job = (name, campaign, { owner, prefix, trees, mem, timeout }, command) => [
  "--name",
  name,
  "--owner",
  owner,
  "--campaign",
  `${prefix}-${campaign}`,
  ...trees,
  ...(mem === undefined ? [] : ["--mem", mem]),
  "--timeout",
  timeout,
  "--",
  "bash",
  "-c",
  command,
];

/**
 * The step a packages shard ends with (`package-messages.mjs`), the head's own; a head from before it has none. Its
 * status is not the shard's: the report says whose errors and warnings it lacks.
 */
const messagesStep = (folders, bound) =>
  '[ ! -f "$SX_TREE_head/tools/compiler-replay/package-messages.mjs" ] || ' +
  `${messagesCommand(
    '"$SX_OUT/packages.jsonl"',
    folders,
    ["base", "head"].map((tree) => [tree, tree]),
    bound,
  )}; `;

/** `evidence`: queue the run and record what it queued. */
export function evidence({ positional: [base, head], options }) {
  if (head === undefined || options.owner === undefined) throw usage("evidence");
  const asked = (options.areas ?? "set").split(",").filter(Boolean);
  const areas = asked.filter((name) => name !== "set");
  if (areas.length > 0)
    throw usage(
      "evidence",
      `--areas ${areas.join(",")}: the evidence command reads the set and the packages; read the areas with collect`,
    );
  const folders = [options.packages ?? []].flat().map((folder) => path.resolve(folder));
  for (const folder of folders)
    if (!existsSync(folder)) throw usage("evidence", `--packages ${folder}: no such folder`);
  const packageShards = Number(options["package-shards"] ?? DEFAULTS.packageShards);
  const timeout = Number(options.timeout ?? DEFAULTS.timeout);
  const memory = Number(options.memory ?? DEFAULTS.memory);
  if (![packageShards, timeout, memory].every((n) => Number.isInteger(n) && n > 0))
    throw usage("evidence", "--package-shards, --timeout and --memory take positive whole numbers");
  const commit = (ref) => git("rev-parse", "--verify", `${ref}^{commit}`);
  const [baseSha, headSha] = [commit(base), commit(head)];
  const [baseNode, headNode] = [baseSha, headSha].map(
    (sha) => /\d+/u.exec(git("show", `${sha}:.nvmrc`))[0],
  );
  const prefix = options.campaign ?? `evidence-${headSha.slice(0, 9)}`;
  // (a prefix is one submission: its manifest is never rewritten, so no later run is read as this one's)
  if (existsSync(manifestPath(prefix)))
    throw new Usage(
      `${prefix} names a run already (${manifestPath(prefix)}): give this one another --campaign`,
    );
  const tests = (options.tests ?? "").split(",").filter(Boolean);
  const checked = options["no-checks"] !== true;
  if (!checked && tests.length > 0)
    throw usage("evidence", "--tests run in the checks job: leave out --no-checks");
  if (!checked && !asked.includes("set") && folders.length === 0)
    throw usage("evidence", "--no-checks without the set or a package asks for nothing");
  for (const file of tests) {
    const normal = path.posix.normalize(file);
    if (normal === file && /^dist\/.+\.js$/u.test(file)) continue;
    const source = normal.replace(/^dist\//u, "");
    const hint =
      source.endsWith(".ts") && !source.startsWith("../")
        ? `, here dist/${source.slice(0, -3)}.js`
        : "";
    throw usage("evidence", `--tests ${file}: give a compiled test file, dist/….js${hint}`);
  }
  const at = { owner: options.owner, prefix };
  const level = levelOf({ priority: options.priority });
  const trees = ["--commit", `base=${baseSha}`, "--commit", `head=${headSha}`];
  const jobs = [];
  const cases = asked.includes("set") ? casesFile() : null;
  const plan =
    cases === null
      ? null
      : planSubmission(baseSha, headSha, {
          ...at,
          cases,
          areas: [...areasAt(ROOT, headSha)].map((folder) => ({ name: path.basename(folder) })),
        });
  if (cases !== null) {
    const [set] = submissions(baseSha, headSha, { ...at, baseline: false, cases, plan: PLAN_ID });
    for (let i = 0; i < SHARDS; i += 1) jobs.push(shardOf(set, i));
    jobs.push(
      job(
        "owed-set",
        "owed",
        { ...at, trees: [...trees, "--data", cases], timeout: "1h" },
        `${casesExport(cases)}node "$SX_TREE_head/tests/families/plans.mjs" ` +
          `"$SX_TREE_base" "$SX_TREE_head" corpus --shard 0/${SHARDS} --owed > "$SX_OUT/owed.jsonl" ` +
          '2>"$SX_OUT/owed.err" < /dev/null',
      ),
    );
  }
  for (let i = 0; i < (folders.length > 0 ? packageShards : 0); i += 1)
    jobs.push(
      job(
        `packages-${i}of${packageShards}`,
        "packages",
        {
          ...at,
          trees: [...trees, ...folders.flatMap((folder) => ["--data", folder])],
          mem: FIRST_RUN_MEM.packages,
          timeout: "12h",
        },
        `node "$SX_TREE_head/tests/families/packages.mjs" "$SX_TREE_base" "$SX_TREE_head" ` +
          `${folders.map((folder) => `--root ${quoted(folder)}`).join(" ")} --shard ${i}/${packageShards} ` +
          `--timeout ${timeout} --memory ${memory} --out "$SX_OUT/packages.jsonl" > "$SX_OUT/packages.log" ` +
          `2>"$SX_OUT/packages.err" < /dev/null; rc=$?; tail -1 "$SX_OUT/packages.log"; ` +
          `${resultEnding("$SX_OUT/packages.log", "packages")}${messagesStep(folders, { timeout, memory })}exit $rc`,
      ),
    );
  const steps = [
    ["check-changed", `node tools/check-changed.mjs --base ${baseSha}`],
    ["pin-suites", `node tools/repository-checks/pin-suites.mjs --base ${baseSha} --run`],
    ...(tests.length === 0
      ? []
      : [["tests", `node tools/test-output-filter.mjs ${tests.map(quoted).join(" ")}`]]),
  ];
  const checksJob = () =>
    job(
      "checks",
      "checks",
      {
        ...at,
        // (check-changed builds the head's TypeScript for its tool and core inventory tests, a build the queue refuses
        // in a tree it built without a reason)
        trees: [
          "--checkout",
          headSha,
          // (without it the queue takes `main`'s: a job of a checkout alone names no commit)
          "--node",
          headNode,
          "--rebuild",
          "check-changed builds TypeScript for its tests",
        ],
        mem: FIRST_RUN_MEM.checks,
        timeout: "3h",
      },
      // (its first line the checkout it runs in and the base it runs against, as it finds them: the report binds them)
      `cd "$SX_CHECKOUT" || exit 90; ` +
        `printf '{"observed":{"head":"%s","base":"%s"}}\\n' "$(git rev-parse HEAD)" ` +
        `"$(git rev-parse --verify ${baseSha}^{commit})" > "$SX_OUT/checks.jsonl"; first=0; ` +
        // (every step runs whatever an earlier one gave, so that one failure hides no other; the job exits with the
        // first non-zero status)
        steps
          .map(
            ([name, command]) =>
              `${command} > "$SX_OUT/${name}.log" 2>&1 < /dev/null; rc=$?; ` +
              `echo '{"step":"${name}","status":'$rc'}' >> "$SX_OUT/checks.jsonl"; [ $first -ne 0 ] || first=$rc`,
          )
          .join("; ") +
        "; exit $first",
    );
  if (checked) jobs.push(checksJob());
  const manifest = {
    prefix,
    base: baseSha,
    head: headSha,
    set: asked.includes("set"),
    packages: folders,
    owed: folders.length === 0 ? null : packagesOwed(folders, packageShards),
    packageShards,
    bound: { timeout, memory },
    tests,
    ...(checked ? {} : { checks: false }),
    ...(options["two-trees"] ? { twoTrees: true } : {}),
    jobs: [],
    inputs: {
      corpus: cases,
      packages: Object.fromEntries(
        packagesOf(folders).map((pkg) => [
          JSON.stringify([pkg.root, pkg.name]),
          inputOf(filesOf(pkg.folder)),
        ]),
      ),
    },
  };
  process.stdout.write(
    `set: ${manifest.set ? "yes" : "no"}; areas: none (read them with collect)\n`,
  );
  const listed = manifest.owed?.[0].owed;
  process.stdout.write(
    `packages: ${packagesText(folders, listed && { owed: listed.sources.length, listed: listed.listed })}\n`,
  );
  process.stdout.write(`jobs: ${jobs.length}${plan === null ? "" : ", after the plan job"}\n`);
  // (each job's script before `withRecord`: a job of the same script and trees asks the same)
  const scripts = jobs.map((args) => args.at(-1));
  const parts = options["two-trees"]
    ? []
    : [
        ...(cases === null ? [] : [["set", SHARDS, { cases }]]),
        ...(folders.length === 0
          ? []
          : [["packages", packageShards, { roots: folders, timeout, memory }]]),
      ];
  const stale = parts.length === 0 ? undefined : staleList(baseSha);
  if (stale !== undefined) process.stderr.write(`running both trees: ${stale}\n`);
  for (const [part, shards, input] of stale === undefined ? parts : []) {
    const found = baseRecords(part, shards, { base: baseSha, head: headSha, ...input });
    process.stderr.write(recordsLine(part, shards, found));
    for (const [at, args] of jobs.entries()) jobs[at] = withRecord(args, found);
  }
  if (options.dry) {
    printDry((plan === null ? jobs : [plan, ...jobs]).map((args) => [...level, ...args]));
    return 0;
  }
  // (the prefix claimed before anything is queued, then its jobs recorded by their ids, as the queue gave them)
  const file = manifestPath(prefix);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(manifest, null, 1)}\n`, { flag: "wx" });
  let ids;
  let planId;
  try {
    if (plan !== null) {
      [planId] = queue(["submit", ...level, ...plan]);
      if (planId === undefined) throw new Usage("sx-job submit printed no id for the plan job");
    }
    const named = jobs.map((args) => [
      ...level,
      ...args.map((a, at) =>
        args[at - 1] === "--in-result" && a === `plan=${PLAN_ID}` ? `plan=${planId}` : a,
      ),
    ]);
    ids = queueBatch(named, (text) => process.stderr.write(text));
  } catch (error) {
    rmSync(file, { force: true });
    throw error;
  }
  // (a batch the queue answered with another count of ids leaves the claim without jobs: its report says so)
  if (ids.length !== jobs.length || new Set(ids).size !== ids.length)
    throw new Usage(
      `sx-job submit-batch gave ${ids.length} ids for ${jobs.length} jobs: ${file} records none`,
    );
  const valueOf = (args, option) => args[args.indexOf(option) + 1];
  manifest.jobs = [
    ...(planId === undefined
      ? []
      : [{ id: planId, name: "plan", part: "plan", script: plan.at(-1), node: baseNode }]),
    ...jobs.map((args, i) => {
      const part = valueOf(args, "--campaign").slice(prefix.length + 1);
      const node = part === "checks" ? headNode : baseNode;
      return { id: ids[i], name: valueOf(args, "--name"), part, script: scripts[i], node };
    }),
  ];
  writeFileSync(file, `${JSON.stringify(manifest, null, 1)}\n`);
  for (const id of [...(planId === undefined ? [] : [planId]), ...ids])
    process.stdout.write(`${id}\n`);
  process.stdout.write(
    `campaigns: ${prefix}-{plan,set,packages,owed,checks}; report: evidence-report ${prefix}\n`,
  );
  return 0;
}
