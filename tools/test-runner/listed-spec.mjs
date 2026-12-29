// Node's spec output for a listed run (`TEASESCRIPT_LISTED`, `listed-outcomes.mjs`), but a file that a `test: "*"`
// entry of `tests/helpers/core-refusals.ts` lists and that fails outside its tests by its own exit, not a signal, prints
// `the list expects this file to fail outside its tests (listed #N)` below its result instead of `'test failed'`. The
// queue reads that line below a test file's result as a file that ended without its results (`sx-job-run`, exit 83), so
// an expected whole-file failure no longer reads so, and any other file, or a listed one killed by a signal, still does.
// In `run-test-files.mjs`, and as the spec reporter for named files (`test-output-filter.mjs`).

import { relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { spec } from "node:test/reporters";
import { refusalEntries } from "./test-shards.mjs";

/**
 * A function from a run's event to the event the spec reporter gets: a file-level failure of a whole-file entry of the
 * list in `root`, without a signal, with its cause naming the entry; any other event as it came.
 */
export function expectedWholeFailures(root = process.cwd()) {
  const whole = new Map();
  for (const { file, test, issue } of refusalEntries(resolve(root, "tests")) ?? [])
    if (test === "*") whole.set(file, issue);
  return (event) => {
    const { type, data } = event;
    const error = data?.details?.error;
    if (type !== "test:fail" || data.nesting !== 0 || data.file === undefined) return event;
    if (resolve(data.name) !== data.file || error?.cause !== "test failed" || error.signal != null)
      return event;
    const compiled = /^dist[\\/](tests[\\/].*)\.js$/u.exec(relative(root, data.file))?.[1];
    const issue =
      compiled === undefined ? undefined : whole.get(`${compiled.replaceAll("\\", "/")}.ts`);
    if (issue === undefined) return event;
    const cause = `the list expects this file to fail outside its tests (listed #${issue})`;
    // (a copy with the error's own properties, its message and stack among them, which are not enumerable)
    const expected = Object.create(
      Object.getPrototypeOf(error),
      Object.getOwnPropertyDescriptors(error),
    );
    expected.cause = cause;
    return { type, data: { ...data, details: { ...data.details, error: expected } } };
  };
}

/** As a reporter (`--test-reporter`): the spec reporter's output of the events as `expectedWholeFailures` gives them. */
export default async function* listedSpec(source) {
  const rewrite = expectedWholeFailures();
  yield* Readable.from(source, { objectMode: true }).map(rewrite).pipe(spec());
}
