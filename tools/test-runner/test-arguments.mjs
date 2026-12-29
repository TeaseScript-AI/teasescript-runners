// Which of the arguments the test filter passes to `node --test` are test paths, and the files a test path matches. Node
// reads options until the first argument that is not one, or until `--`, and every argument after that as a path, so a
// path the filter does not check could pass a focused run without running its test.
import { globSync } from "node:fs";

/**
 * The files the test path `path` matches. Node matches its path arguments as globs and reports one that matches nothing
 * only when none matches, so a misspelled path beside a valid one would pass without running its test. Its runner globs
 * with the same `exclude`, which leaves out the `node_modules` folder in the working directory and any that a `**`
 * reaches.
 */
export const filesOf = (path) => globSync(path, { exclude: (name) => name === "node_modules" });

/** The Node options a focused run may pass that take no value. */
export const BOOLEAN_OPTIONS = new Set([
  "--test-only",
  "--test-force-exit",
  "--test-update-snapshots",
  "--test-randomize",
  "--experimental-test-coverage",
]);

/** The Node options a focused run may pass that take a value, also as the next argument (`--test-concurrency 1`). */
export const VALUE_OPTIONS = new Set([
  "--test-name-pattern",
  "--test-skip-pattern",
  "--test-concurrency",
  "--test-timeout",
  "--test-reporter",
  "--test-reporter-destination",
  "--test-shard",
  "--test-isolation",
  "--test-random-seed",
  "--import",
  "--require",
  "-r",
]);

/**
 * Before the first path or `--`: `--name=value` is whole; a value option takes the next argument, refused as the last
 * (an appended path would become its value); any other `-` argument is refused. `_` in a long option reads as `-`.
 * Node reads every argument after a path or `--` as a path; after a path, a `-` one is refused as a misplaced option
 * (#5375).
 */
export function testPathArguments(args) {
  const paths = [];
  let options = true;
  let ended = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    const name = argument.startsWith("--") ? argument.replaceAll("_", "-") : argument;
    if (!options && !ended && argument.startsWith("-"))
      throw new Error(
        `'${argument}' comes after a test path, where Node reads it as a path: put options before the first path`,
      );
    if (!options) paths.push(argument);
    else if (argument === "--") options = !(ended = true);
    else if (argument.startsWith("--") && argument.includes("=")) continue;
    else if (BOOLEAN_OPTIONS.has(name)) continue;
    // (Node refuses a value option whose next argument starts with `-`, so that run fails whatever this decides.)
    else if (VALUE_OPTIONS.has(name)) {
      if (index === args.length - 1) throw new Error(`'${argument}' needs a value`);
      index += 1;
    } else if (argument.startsWith("-"))
      throw new Error(
        `'${argument}' is not an option it knows; give a Node option's value with '=', as in '--test-name-pattern=name'`,
      );
    else {
      options = false;
      paths.push(argument);
    }
  }
  return paths;
}
