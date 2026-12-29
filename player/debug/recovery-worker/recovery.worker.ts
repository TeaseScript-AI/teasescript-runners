// The recovery Worker's browser entry (#3040 design round 11): it holds the lock its name names for its life (the page's
// sign that it is gone, `openRecoveryWorker`), then only loads its host, as `engine.worker.ts` does: WebKit evaluates a
// module Worker's entry again when a chunk imports it. A lock or host that fails is rethrown uncaught, which the Worker
// reports, so the page ends the recovery.
const rethrow = (error: unknown) =>
  setTimeout(() => {
    throw error;
  });
const scope: object = globalThis;
// A dedicated Worker's name, which the DOM's types leave out of the global scope.
const name = "name" in scope ? scope.name : undefined;
const { navigator } = globalThis;
if (typeof name !== "string" || navigator?.locks === undefined)
  throw new Error("The recovery Worker runs only as a named dedicated Worker with Web Locks.");
navigator.locks
  .request(name, () => {
    globalThis.postMessage({ kind: "alive" });
    import("./recovery-start.js").catch(rethrow);
    return new Promise<never>(() => {});
  })
  .catch(rethrow);
