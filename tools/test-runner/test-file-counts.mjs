import { trackInFlight } from "./test-in-flight.mjs";

// A node:test reporter (`--test-reporter`) that counts each test file's results. A test counts for the file whose
// process ran it (`entryFile`); a suite (`describe`) is no test. The file itself is no test: node:test reports its own
// result only when it ran no test or failed outside its tests (it threw while loading, or its process ended non-zero),
// and adds that to its totals. Its failure is `fileFailed: true` beside the counts; its pass is not kept.
const CANCELLED = new Set(["cancelledByParent", "testTimeoutFailure"]);

export default async function* testFileCounts(source) {
  const listeners = new Map();
  trackInFlight((type, listener) => listeners.set(type, listener));
  const counts = {};
  const of = (file) =>
    (counts[file] ??= { passed: 0, failed: 0, cancelled: 0, skipped: 0, todo: 0 });
  for await (const { type, data } of source) {
    listeners.get(type)?.(data);
    if (type !== "test:pass" && type !== "test:fail") continue;
    // a file's own entry: the file, with no entry file of its own
    if (data.entryFile === undefined) {
      if (data.nesting === 0 && data.file !== undefined) {
        const count = of(data.file);
        if (type === "test:fail") count.fileFailed = true;
      }
      continue;
    }
    const count = of(data.entryFile);
    if (data.details.type === "suite") continue;
    if (data.skip !== undefined) count.skipped += 1;
    else if (data.todo !== undefined) count.todo += 1;
    else if (type === "test:pass") count.passed += 1;
    else if (CANCELLED.has(data.details.error?.failureType)) count.cancelled += 1;
    else count.failed += 1;
  }
  yield `${JSON.stringify(counts)}\n`;
}
