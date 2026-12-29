import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

// Names where a run has stopped making progress, so that a run a queue's timeout ends has already said where it hung.
// The longest test of the suite took 99 s at 15 files at once on desktop (2026-11-08), so a passing run of today's
// suite prints nothing. A test fails at `TEST_LIMIT_MS`, so this names what that limit does not end: synchronous work,
// a file stalled outside its tests (loading, or between them), or a test given a longer `timeout` of its own.
export const AFTER_MS = 5 * 60_000;

/**
 * The longest a test, and each of its hooks apart, may wait: past it Node fails the test as `test timed out`, and its
 * file's other tests still run. What the test left running can still keep its file's process, and the run, alive until
 * the job's limit. A test's own `timeout` option replaces it for the test, not for its hooks, which take one of their
 * own. 5 minutes is a measurement, to redo as the suite's slowest asynchronous tests change (2026-11-11).
 */
export const TEST_LIMIT_MS = 5 * 60_000;

// A file that goes this long without a test beginning or ending, none of its tests running, is stopped and fails: it
// hangs loading, between its tests or after its last (#3589). Node reports a synchronous stretch, tests in a row
// included, only when it ends, so this is a margin, not a bound: far above the costliest file (`costly-test-files.mjs`)
// on a loaded worker, where 15 minutes stopped files that passed alone in 11 (2026-12-03).
export const STOP_MS = 30 * 60_000;
// The same margin for a run that freezes every file (`RETAINED_SURVEY` or `RETAINED_MEASURE` set, or `RETAINED_FREEZE=all`,
// as `tests/helpers/retained-instrument-preload.ts` reads them), several times slower: on loaded workers the survey's
// files went past 15 minutes without a test boundary, and passed alone in under 9 (2026-12-01). The job's own timeout
// still bounds a real hang.
export const FROZEN_STOP_MS = 45 * 60_000;
/** The stop's margin for a run with environment `env`. */
export const stopMsFor = (env) =>
  env.RETAINED_FREEZE === "all" ||
  env.RETAINED_SURVEY !== undefined ||
  env.RETAINED_MEASURE !== undefined
    ? FROZEN_STOP_MS
    : STOP_MS;
const LOOK_MS = 60_000;

/** `ms` as minutes and seconds: `10m 0s`. */
const duration = (ms) => `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`;

/**
 * Ends with `SIGKILL` each process Node's runner started here for `file` (a child of this process with the runner's
 * `NODE_TEST_CONTEXT=child-v8` and `file` as its last argument) and every process below it; returns how many it ended.
 * It reads Linux's `/proc`, elsewhere finding none, and misses a process that had already left the tree.
 */
function stopFile(file) {
  const children = new Map();
  try {
    for (const name of readdirSync("/proc").filter((entry) => /^\d+$/u.test(entry))) {
      try {
        // (the parent's id is the second field after the command's closing parenthesis, which the command may contain)
        const stat = readFileSync(`/proc/${name}/stat`, "utf8");
        const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
        children.set(parent, [...(children.get(parent) ?? []), Number(name)]);
      } catch {
        // (a process that ended while it was read)
      }
    }
  } catch {
    return 0;
  }
  let ended = 0;
  for (const pid of children.get(process.pid) ?? []) {
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").slice(0, -1);
      if (args.length === 0 || resolve(args.at(-1)) !== file) continue;
      const environment = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
      if (!environment.includes("NODE_TEST_CONTEXT=child-v8")) continue;
    } catch {
      continue;
    }
    // (the whole tree is read before any of it ends: an ended process's children move to another parent)
    const tree = [pid];
    for (let index = 0; index < tree.length; index += 1)
      tree.push(...(children.get(tree[index]) ?? []));
    for (const each of tree) {
      try {
        process.kill(each, "SIGKILL");
        ended += 1;
      } catch {
        // (one that has ended already)
      }
    }
  }
  return ended;
}

/**
 * Follows `on(type, listener)`'s events; each `look` writes a file's innermost test once the file has gone `after`
 * without a test beginning or ending (again each `after`), and past the run's `late` every running file's. A file that
 * goes `stopAfter` so, none of its tests running, goes to `stop` (it returns how many processes it ended); if it ended
 * any and the file still runs at the next look, `end` ends the run, once. Returns the look.
 */
export function trackInFlight(
  on,
  {
    after = AFTER_MS,
    look = LOOK_MS,
    late = Infinity,
    stopAfter = stopMsFor(process.env),
    stop = stopFile,
    end = () => process.kill(process.pid, "SIGTERM"),
    write = (line) => process.stderr.write(line),
    now = Date.now,
    every = (callback, ms) => setInterval(callback, ms).unref(),
  } = {},
) {
  // Per file, its running tests from the outermost in; the innermost has when the file last had a test begin or end. In
  // a run of separate processes, a test's events name the file whose process ran it as `entryFile`, and the file's own
  // entry, which shares its top-level tests' nesting 0, alone has none; a test's ancestors have a smaller nesting.
  const running = new Map();
  const ownEntry = ({ entryFile, file, name, nesting }) =>
    entryFile === undefined && file !== undefined && nesting === 0 && resolve(name) === file;
  const fileOf = (data) => data.entryFile ?? data.file;
  let ended = false;
  const started = now();
  // (a test ending, or its sibling beginning, ends whatever ran at its depth or deeper; the file's entry stays)
  const unwind = (stack, nesting) => {
    while (stack.length > 0 && !stack.at(-1).file && stack.at(-1).nesting >= nesting) stack.pop();
  };
  // A monitor never fails the run it watches: an event it cannot place is left out.
  const guarded = (listener) => (data) => {
    try {
      listener(data);
    } catch {
      // (nothing to report about the report)
    }
  };
  on(
    "test:dequeue",
    guarded((data) => {
      const stack = ownEntry(data) ? [] : (running.get(fileOf(data)) ?? []);
      unwind(stack, data.nesting);
      stack.push({ name: data.name, nesting: data.nesting, file: ownEntry(data), since: now() });
      running.set(fileOf(data), stack);
    }),
  );
  on(
    "test:complete",
    guarded((data) => {
      const stack = running.get(fileOf(data));
      if (stack === undefined) return;
      if (ownEntry(data)) return void running.delete(fileOf(data));
      unwind(stack, data.nesting);
      if (stack.length === 0) return void running.delete(fileOf(data));
      Object.assign(stack.at(-1), { since: now(), reported: undefined, stopped: undefined });
    }),
  );
  const report = guarded(() => {
    const lateNow = now() - started >= late;
    if (lateNow && running.size > 0)
      write(
        `test-in-flight: the run has gone ${duration(now() - started)}; each file still running:\n`,
      );
    for (const [file, stack] of running) {
      const innermost = stack.at(-1);
      if (innermost === undefined) continue;
      const path = relative(process.cwd(), file ?? "?");
      if (innermost.file && now() - innermost.since >= stopAfter) {
        if (innermost.stopped === undefined) {
          const idle = `${duration(now() - innermost.since)} without a test beginning or ending, none of its tests running`;
          innermost.stopped = stop(file) > 0;
          write(
            innermost.stopped
              ? `test-in-flight: stopped ${path}: ${idle}\n`
              : `test-in-flight: ${path}: ${idle}; no process of this run's runner runs it, so it is not stopped\n`,
          );
        } else if (innermost.stopped && !ended) {
          ended = true;
          write(`test-in-flight: ${path} still runs after it was stopped; ending the run\n`);
          end();
        }
        continue;
      }
      if (!lateNow && now() - (innermost.reported ?? innermost.since) < after) continue;
      innermost.reported = now();
      const names = stack.filter((test) => !test.file).map((test) => test.name);
      write(
        `test-in-flight: ${duration(now() - innermost.since)} without a test beginning or ending in ` +
          `${[path, ...names].join(" › ")}\n`,
      );
    }
  });
  every(report, look);
  return report;
}

/** As a reporter (`--test-reporter`): it follows the run's events and yields nothing of its own. */
export default async function* inFlightReporter(source) {
  const listeners = new Map();
  trackInFlight((type, listener) => listeners.set(type, listener));
  for await (const event of source) listeners.get(event.type)?.(event.data);
}
