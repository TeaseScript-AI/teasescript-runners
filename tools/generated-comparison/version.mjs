#!/usr/bin/env node
// That the generator's version moves with its output (#3294): a save names its code by the plan, the generator's
// version and the runtime's interface, so a change of what a form gives for a plan that form generated before the
// change must move `GENERATOR_VERSION` (`src/compiler/javascript/model.ts`; ADR 0028 point 1). A form that starts to
// generate a plan it refused moves nothing (#4485).
//
//   node tools/generated-comparison/version.mjs --base REV   (in the repository's top folder; no build)
//   node tools/generated-comparison/version.mjs --base REV --same-release
//   node tools/generated-comparison/version.mjs write        (from a built checkout)
//
// `write` compiles the whole set, so on the agents' host it starts nothing and prints this (`RENEW`): a queue job on your
// worktree, its uncommitted changes too, writes both files, and the `files:` line near its end names their FOLDER. Leave
// both files alone until they are back: the copy replaces a program you add meanwhile.
//
//   sx-job submit --owner <you> --wait --max 50m --worktree-onto $(git merge-base HEAD origin/main) -- bash -c '
//     cd "$SX_CHECKOUT" && node tools/generated-comparison/version.mjs write &&
//     cp tests/fixtures/generator-version/{outputs.txt,programs.jsonl} "$SX_OUT"'
//   cp FOLDER/{outputs.txt,programs.jsonl} tests/fixtures/generator-version/
//
// The set is `tests/fixtures/generator-version/programs.jsonl`: one project per line, `{ files, options }` for
// `compileProject`, sorted by key, the first 16 hex digits of the line's SHA-256: the distinct compilations of at most
// 20,000 characters, with a plan, that the tests under `tests/compiler-javascript/` made at the seven commits #3294's
// plan names, deleted tests' included, one for each distinct plan with its two outputs.
// It grows by hand: a change that admits a form, or changes the output for a form no program of the set shows, adds a
// line holding a program of that form (its test's source and options, as `compileProject` takes them) anywhere in the
// file, and `write` puts each line in its place. The record, `outputs.txt` beside it, is `generator N`, N the
// version, then per program `<key> <plan> <release> <debug>`: the first 16 hex digits of the SHA-256 of the plan's
// JSON, and of each form's module and table JSON with the version left out (the module's first line's and the table's
// `generator`), or `error:` and those of the error's name and message; `none none none` where no plan is given.
// `tests/compiler-javascript/generator-version*.test.ts` hold that the build gives the record and that N is
// `GENERATOR_VERSION`; `write` writes it so (`tests/helpers/generated-play/generator-outputs.ts`).
// `write` then prints how many rows have no plan, and each new one by key and line, without its diagnostic's code.
//
// `--base REV` compares the record with REV's, which CI gives as a pull request's merge base: every key of REV's must
// have a row, so that no program with a plan leaves the comparison; only one whose row at REV is `none none none` may
// leave the set, as it has no output to compare (#8385). Every key whose plan digests are equal and of which a form
// that generated at REV (a digest not `error:`) gives another digest requires N above REV's, and N below REV's fails
// alone. A record missing at REV, a commit, passes once the tree's record is well formed. So a record
// renewed for other output of an unchanged plan under the base's version fails, and of two such changes that took one
// number the one that lands second fails once its head holds the first, as the forge requires. With `--same-release`,
// for a change meant to leave the release form as it is, such as one of the debug form that moves N, every key of
// REV's that has a row must also have REV's release digest, a refusal's included, whatever its plan.
// Not seen, so not proved: a change of output that no program of the set shows, and one for a program whose plan the
// change also changes.
//
// Exit status: 0 passed, 1 failed (each reason on a line), 2 cannot run (arguments, REV, a record malformed or that
// cannot be read, on either side).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { heavyToolRoute } from "../test-runner/focused-run-route.mjs";

const OUTPUTS = "tests/fixtures/generator-version/outputs.txt";
const PROGRAMS = "tests/fixtures/generator-version/programs.jsonl";
const DIGEST = /^[0-9a-f]{16}$/u;
const FORM = /^(?:[0-9a-f]{16}|error:[0-9a-f]{16})$/u;
const USAGE =
  "usage: node tools/generated-comparison/version.mjs --base REV [--same-release] | write";

class CannotRun extends Error {}

/** How an agent renews the record: the header's queue command, and the copy back. */
export const RENEW = `sx-job submit --owner <you> --wait --max 50m --worktree-onto $(git merge-base HEAD origin/main) -- bash -c '
  cd "$SX_CHECKOUT" && node tools/generated-comparison/version.mjs write &&
  cp tests/fixtures/generator-version/{outputs.txt,programs.jsonl} "$SX_OUT"'
cp FOLDER/{outputs.txt,programs.jsonl} tests/fixtures/generator-version/`;

/** What a reader of `RENEW` has to know. */
export const RENEW_NOTE =
  "FOLDER is the one the job's `files:` line names; leave both files alone until they are back, as the copy replaces a " +
  "program you add meanwhile";

/** Why `write` does not start on the agents' host, inside its focused-run neither; undefined where it runs. */
const writeRefusal = (env) =>
  heavyToolRoute(
    { ...env, FOCUSED_RUN_INSIDE: undefined },
    env.FOCUSED_RUN_COMMAND || undefined,
  ) === undefined
    ? undefined
    : "write compiles the whole set, so on this host it runs only as a queue job, on your worktree with its uncommitted " +
      `changes (${RENEW_NOTE}):\n${RENEW}`;

/** A record's text as its version and its rows by key; `where` names it in an error. */
export function parsedRecord(text, where) {
  const [first, ...lines] = text.split("\n");
  const version = Number(/^generator (\d+)$/u.exec(first)?.[1]);
  if (!Number.isSafeInteger(version) || lines.at(-1) !== "")
    throw new CannotRun(
      `${where}: not a record (its first line is not "generator N", N a safe integer, or it ends without a line break)`,
    );
  const rows = new Map();
  for (const line of lines.slice(0, -1)) {
    const [key, plan, release, debug, ...rest] = line.split(" ");
    const none = plan === "none" && release === "none" && debug === "none";
    if (
      !DIGEST.test(key ?? "") ||
      rest.length > 0 ||
      !(none || (DIGEST.test(plan) && FORM.test(release) && FORM.test(debug)))
    )
      throw new CannotRun(`${where}: not a row: ${line}`);
    if (rows.has(key)) throw new CannotRun(`${where}: key ${key} twice`);
    rows.set(key, { plan, release, debug });
  }
  return { version, rows };
}

/** Whether a form's digest `now` moved from `old`: a form the base refused moves nothing, whatever it gives now (#4485). */
const formMoved = (old, now) => !old.startsWith("error:") && old !== now;

/**
 * The reasons the record `head` fails against `base`'s, both parsed: none when it passes. `sameRelease`: as
 * `--same-release`.
 */
export function versionFailures(base, head, { sameRelease = false } = {}) {
  const moved = [...head.rows].filter(([key, row]) => {
    const old = base.rows.get(key);
    return (
      old !== undefined &&
      old.plan === row.plan &&
      (formMoved(old.release, row.release) || formMoved(old.debug, row.debug))
    );
  });
  const gone = [...base.rows]
    .filter(([key, { plan }]) => plan !== "none" && !head.rows.has(key))
    .map(([key]) => key);
  const otherRelease = sameRelease
    ? [...base.rows].filter(
        ([key, old]) => head.rows.has(key) && head.rows.get(key).release !== old.release,
      )
    : [];
  const failures = [];
  if (gone.length > 0)
    failures.push(
      `${gone.length} programs with a plan in the base's record have no row here, as ${gone.slice(0, 3).join(", ")}: only ` +
        `a program without a plan there may leave the set, so any other line of ${PROGRAMS} is neither removed nor changed`,
    );
  if (head.version < base.version)
    failures.push(`GENERATOR_VERSION ${head.version} is below the base's ${base.version}`);
  else if (moved.length > 0 && head.version === base.version)
    failures.push(
      `${moved.length} programs of the set give other output for the same plan under the base's GENERATOR_VERSION ` +
        `${base.version}, as ${moved
          .slice(0, 3)
          .map(([key]) => key)
          .join(", ")}: move it, then renew the record (${RENEW_NOTE}):\n${RENEW}`,
    );
  if (otherRelease.length > 0)
    failures.push(
      `${otherRelease.length} programs of the base's set give other release output here, as ${otherRelease
        .slice(0, 3)
        .map(([key]) => key)
        .join(", ")}, where --same-release holds it to the base's`,
    );
  return failures;
}

function baseRecord(rev) {
  const git = (...args) =>
    execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: "pipe" });
  let commit;
  try {
    commit = git("rev-parse", "--verify", "--quiet", "--end-of-options", `${rev}^{commit}`).trim();
  } catch {
    throw new CannotRun(`--base '${rev}' names no commit`);
  }
  let text;
  try {
    if (git("ls-tree", commit, "--", OUTPUTS) === "") return null;
    text = git("show", `${commit}:${OUTPUTS}`);
  } catch (error) {
    throw new CannotRun(
      `${rev}:${OUTPUTS} cannot be read: ${String(error.stderr ?? error.message).trim()}`,
    );
  }
  return parsedRecord(text, `${rev}:${OUTPUTS}`);
}

async function write() {
  const refusal = writeRefusal(process.env);
  if (refusal !== undefined) throw new CannotRun(refusal);
  const load = (file) => import(pathToFileURL(path.resolve("dist", file)).href);
  const { GENERATOR_VERSION } = await load("src/compiler/javascript/model.js");
  const { outputsText } = await load("tests/helpers/generated-play/generator-outputs.js");
  const programKey = (line) => createHash("sha256").update(line).digest("hex").slice(0, 16);
  const lines = new Map();
  for (const line of readFileSync(PROGRAMS, "utf8")
    .split("\n")
    .filter((each) => each !== "")) {
    try {
      JSON.parse(line);
    } catch {
      throw new CannotRun(`${PROGRAMS}: not a JSON line: ${line.slice(0, 200)}`);
    }
    lines.set(programKey(line), line);
  }
  const programs = `${[...lines]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, line]) => line)
    .join("\n")}\n`;
  writeFileSync(PROGRAMS, programs);
  // The record this write replaces, for which programs are new; none there, or not a record, makes each one new.
  const replaced = (() => {
    try {
      return parsedRecord(readFileSync(OUTPUTS, "utf8"), OUTPUTS).rows;
    } catch {
      return new Map();
    }
  })();
  const text = outputsText(GENERATOR_VERSION, programs);
  writeFileSync(OUTPUTS, text);
  process.stdout.write(`version: wrote ${OUTPUTS} under generator ${GENERATOR_VERSION}\n`);
  const unplanned = [...parsedRecord(text, OUTPUTS).rows].flatMap(([key, { plan }], index) =>
    plan === "none" ? [{ key, line: index + 1 }] : [],
  );
  process.stdout.write(`version: ${unplanned.length} rows have no plan\n`);
  for (const { key, line } of unplanned.filter(({ key }) => !replaced.has(key)))
    process.stdout.write(`version: new program ${key} (${PROGRAMS} line ${line}) has no plan\n`);
}

async function main(args) {
  if (args.length === 1 && args[0] === "write") return write().then(() => 0);
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: { base: { type: "string" }, "same-release": { type: "boolean" } },
    }));
  } catch {
    throw new CannotRun(USAGE);
  }
  if (values.base === undefined) throw new CannotRun(USAGE);
  let text;
  try {
    text = readFileSync(OUTPUTS, "utf8");
  } catch (error) {
    throw new CannotRun(`${OUTPUTS} cannot be read here: ${error.message}`);
  }
  const head = parsedRecord(text, OUTPUTS);
  const base = baseRecord(values.base);
  if (base === null) {
    process.stdout.write(`version: no ${OUTPUTS} at ${values.base}: nothing to compare\n`);
    return 0;
  }
  const failures = versionFailures(base, head, { sameRelease: values["same-release"] === true });
  for (const failure of failures) process.stdout.write(`version: ${failure}\n`);
  if (failures.length === 0) process.stdout.write("version: passed\n");
  return failures.length === 0 ? 0 : 1;
}

if (import.meta.main)
  process.exitCode = await main(process.argv.slice(2)).catch((error) => {
    if (!(error instanceof CannotRun)) throw error;
    process.stderr.write(`version: ${error.message}\n`);
    return 2;
  });
