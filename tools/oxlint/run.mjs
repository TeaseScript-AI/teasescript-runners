// long-comment -- the runner's contract: its four forms, what each runs and prints, and its exit statuses
// Runs the repository's own lint checks, then oxlint with its type-aware rules (`--type-aware`, through
// `oxlint-tsgolint`), over the same files (`pnpm run lint`):
//
//   node tools/oxlint/run.mjs
//
// The own checks print their findings first; oxlint always runs after them, so one finding does not hide the other's.
// When the own checks found anything, a last line counts their findings, as oxlint's output would bury them.
// Without arguments it lints the whole repository. Any other argument, such as a file, is refused (exit 2), naming the
// command that runs oxlint alone on named files; except:
//
//   node tools/oxlint/run.mjs --files FILE…
//
// a builder's quick look at named files, not the lint: oxlint with the same options and the own checks of comments (the
// evidence, the forecasts with what a comment cites, and the declarations, looked up in every file) on those files only;
// the other own checks do not run. Its last line, in every outcome, says so, and for a named file of the type core
// names the `--type-core` command for its checks, whose charged-iteration check failed first in a merged check (#6862).
// No file, or a file that does not exist or that the lint does not cover (`lintFiles`), exits 2 and names it.
//
//   node tools/oxlint/run.mjs --type-core CHECK…
//
// the type core's own checks named (`TYPE_CORE`'s names) alone, over the repository, their findings printed as the lint
// prints them: `check-changed --quick`'s line for a change those checks read. No name or an unknown one exits 2.
//
//   node tools/oxlint/run.mjs --checks CHECK…
//
// the same for any own cross-file check (`OWN`'s keys): `check-changed --quick`'s line for the comment declarations and
// the waiting lists, and the command it names for the comment forecasts of every file (a minute or two), where a
// file left alone can come to cite the accepted record wrongly.
// On the LXC the lint, --type-core and --checks go to the queue by themselves (`throughFocusedRun`); --files runs there.
// Exit status: 2 for an argument, else oxlint's when it failed, else 1 when the own checks found anything, else 0.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { throughFocusedRun } from "../test-runner/focused-run-route.mjs";
import { lintFiles, OXLINT_OPTIONS, repositoryRoot } from "./files.mjs";

// The checks load after the arguments are read: they take seconds to load, so a refusal that waited for them took over
// 30 s in a loaded CI shard (2026-11-18).

const oxlint = () =>
  fileURLToPath(new URL("./bin/oxlint", import.meta.resolve("oxlint/package.json")));
const print = (diagnostic) =>
  console.error(
    `${diagnostic.fileName}:${diagnostic.line}:${diagnostic.column}: ${diagnostic.message}`,
  );

/** The type core's own checks, which `--type-core` runs. */
const TYPE_CORE = [
  "charged-iteration",
  "message-words",
  "obligation-inventory",
  "recursion",
  "retained-state",
  "site-keys",
  "written-constants",
];

if (process.argv[2] === "--files") {
  const named = process.argv.slice(3);
  const refuse = (message) => {
    process.stderr.write(`oxlint/run.mjs --files: ${message}\n`);
    process.exit(2);
  };
  if (named.length === 0) refuse("names no file: --files FILE…");
  const covered = new Set(lintFiles());
  const files = named.map((file) => {
    const path = relative(repositoryRoot, resolve(file)).split(sep).join("/");
    if (!existsSync(resolve(file))) refuse(`${file} does not exist`);
    if (!covered.has(path)) refuse(`${file} is outside what the lint covers`);
    return path;
  });
  const [{ checkEvidenceComments }, { checkCommentForecasts }, { checkCommentDeclarations }] =
    await Promise.all([
      import("./comments/check-evidence.mjs"),
      import("./comments/check-comment-forecasts.mjs"),
      import("./comments/check-comment-declarations.mjs"),
    ]);
  const found = [
    ...files.flatMap((file) =>
      checkEvidenceComments(file, readFileSync(resolve(repositoryRoot, file), "utf8")),
    ),
    ...checkCommentForecasts(repositoryRoot, new Set(files)),
    ...checkCommentDeclarations(repositoryRoot, files),
  ];
  found.forEach(print);
  // (Node's types beside them: a JavaScript file is in no project and gets the types of the files it is linted with, so
  // alone it passed an async function given to `createServer`, which the whole lint refuses, #8731)
  const types = fileURLToPath(import.meta.resolve("./node-types.ts"));
  const result = spawnSync(process.execPath, [oxlint(), ...OXLINT_OPTIONS, ...files, types], {
    cwd: repositoryRoot,
    stdio: "inherit",
  });
  if (result.error) console.error(`oxlint did not run: ${result.error.message}`);
  const core = files.some((file) => file.startsWith("src/type-inference/core/"))
    ? `; the type core's: node tools/oxlint/run.mjs --type-core ${TYPE_CORE.join(" ")}`
    : "";
  console.log(
    `lint --files: ${files.length} named files, oxlint and the own checks of comments only (evidence, forecasts, declarations); the other own checks did not run (pnpm run lint, check-changed)${core}`,
  );
  if (result.error) process.exit(2);
  if (result.signal) process.kill(process.pid, result.signal);
  process.exit(result.status !== 0 ? (result.status ?? 1) : found.length > 0 ? 1 : 0);
}

/** Every own cross-file check, in the order the lint runs them, each by its name for `--checks`: its loader. */
const OWN = {
  "charged-iteration": async () =>
    (await import("./type-core/check-charged-iteration.mjs")).checkChargedIteration,
  "comment-forecasts": async () =>
    (await import("./comments/check-comment-forecasts.mjs")).checkCommentForecasts,
  "comment-declarations": async () =>
    (await import("./comments/check-comment-declarations.mjs")).checkCommentDeclarations,
  "expression-kinds": async () =>
    (await import("./runtime/check-expression-kinds.mjs")).checkExpressionKinds,
  "message-words": async () =>
    (await import("./type-core/check-message-words.mjs")).checkMessageWords,
  "obligation-inventory": async () =>
    (await import("./type-core/check-obligation-inventory.mjs")).checkObligationInventory,
  recursion: async () => (await import("./type-core/check-recursion.mjs")).checkRecursion,
  "retained-state": async () =>
    (await import("./type-core/check-retained-state.mjs")).checkRetainedState,
  "site-keys": async () => (await import("./type-core/check-site-keys.mjs")).checkSiteKeys,
  "waiting-overrides": async () =>
    (await import("./check-waiting-overrides.mjs")).checkWaitingOverrides,
  "written-constants": async () =>
    (await import("./type-core/check-written-constants.mjs")).checkWrittenConstants,
};

/** The diagnostics of the own checks `names`, in that order; the waiting lists read the files `files()` lists. */
async function ownDiagnostics(names, files) {
  const checks = await Promise.all(names.map((name) => OWN[name]()));
  const diagnostics = [];
  for (const [index, name] of names.entries()) {
    const found =
      name === "waiting-overrides"
        ? await checks[index](
            repositoryRoot,
            ".oxlintrc.json",
            readFileSync(resolve(repositoryRoot, ".oxlintrc.json"), "utf8"),
            new Set(files()),
            oxlint(),
          )
        : checks[index](repositoryRoot);
    // (one at a time: a spread of a check's findings into one call can exceed the native stack)
    for (const diagnostic of found) diagnostics.push(diagnostic);
  }
  return diagnostics;
}

if (process.argv[2] === "--type-core" || process.argv[2] === "--checks") {
  const [form, ...named] = process.argv.slice(2);
  const known = form === "--type-core" ? TYPE_CORE : Object.keys(OWN);
  if (named.length === 0 || !named.every((name) => known.includes(name))) {
    process.stderr.write(
      `oxlint/run.mjs ${form}: names ${named.join(" ") || "no check"}: name one or more of ${known.join(", ")}\n`,
    );
    process.exit(2);
  }
  if (await throughFocusedRun(import.meta.filename)) process.exit();
  const diagnostics = await ownDiagnostics(named, lintFiles);
  diagnostics.forEach(print);
  if (diagnostics.length > 0)
    console.error(`lint ${form}: ${diagnostics.length} findings of ${named.join(", ")}`);
  // (an exit cuts what a pipe has not yet taken of stderr: it waits until the queue reaches this write)
  await new Promise((written) => process.stderr.write("", written));
  process.exit(diagnostics.length > 0 ? 1 : 0);
}

if (process.argv.length > 2) {
  process.stderr.write(
    "oxlint/run.mjs takes no arguments: it lints the whole repository, its own checks and then oxlint over every file, " +
      "as `pnpm run lint` does, which takes minutes.\n" +
      `oxlint alone on named files, without the repository's own checks: node node_modules/oxlint/bin/oxlint ${OXLINT_OPTIONS.join(" ")} <files>\n`,
  );
  process.exit(2);
}

if (await throughFocusedRun(import.meta.filename)) process.exit();

const { checkEvidenceComments } = await import("./comments/check-evidence.mjs");
const files = lintFiles();
let ownFindings = 0;
for (const file of files) {
  for (const diagnostic of checkEvidenceComments(
    file,
    readFileSync(resolve(repositoryRoot, file), "utf8"),
  )) {
    print(diagnostic);
    ownFindings += 1;
  }
}
const crossFile = await ownDiagnostics(Object.keys(OWN), () => files);
crossFile.forEach(print);
ownFindings += crossFile.length;

const result = spawnSync(process.execPath, [oxlint(), ...OXLINT_OPTIONS, ...files], {
  cwd: repositoryRoot,
  stdio: "inherit",
});
if (result.error) throw result.error;
if (ownFindings > 0)
  console.error(
    `lint: ${ownFindings} findings of the repository's own checks, above oxlint's output`,
  );
if (result.signal) process.kill(process.pid, result.signal);
else process.exitCode = result.status !== 0 ? (result.status ?? 1) : ownFindings > 0 ? 1 : 0;
