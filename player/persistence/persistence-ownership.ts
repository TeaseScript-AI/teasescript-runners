import type { CapturedMediaRepository } from "../media/captured-media.js";
import type { KeptRoomStore, KeptSessionStore, SessionImports } from "./kept-sessions.js";
import type { ScriptStorageProvider } from "./script-storage.js";

/*
 * Persistence ownership, store admission and page effects:
 * docs/runtime/HOST-INTEGRATION.md#playroom-execution-adapter.
 */

export interface PersistenceOwnership {
  /** Whether the operation still owns the room, store, plan tenure and preparation it began in. */
  current(): boolean;
  /** Ends the operation without effect (`StaleOperation`) once it no longer owns them. */
  check(): void;
  /**
   * Ends the operation for good if, and only if, it no longer owns them; a current one stays current. The host calls it
   * where it retires operations, so a state that changes back cannot make a stale operation current again.
   */
  retireIfStale(): void;
  /**
   * Checks once, before a synchronous `apply`, then runs it; no rollback. A stale operation ends like `check`, and
   * `apply` does not run. `apply` must not await: what it did after its first await would escape the check. Its type
   * refuses a result that is or may be a thenable (a union with one included), and a thenable also throws at run time.
   */
  commit<T>(
    apply: () => T & ([Extract<T, PromiseLike<unknown>>] extends [never] ? unknown : never),
  ): T;
  /** Makes `call` while the operation owns them, such as a request to the host; else ends it like `check`. */
  admit<T>(call: () => T): T;
  values(provider: ScriptStorageProvider): ScriptStorageProvider;
  photos(repository: CapturedMediaRepository): CapturedMediaRepository;
  /** The kept sessions of `store`, with their photos, each call admitted. */
  kept(store: KeptSessionStore): KeptSessionStore;
  /** The debug rooms of `store`, with their sessions, saved values and photos, each call admitted. */
  rooms(store: KeptRoomStore): KeptRoomStore;
  /** The session imports of `imports`, each call admitted; a commit's `check` runs at its switch. */
  imports(imports: SessionImports): SessionImports;
}

/** A stale persistence operation's end: whoever ran it catches it and does nothing more. */
export class StaleOperation extends Error {
  override readonly name = "StaleOperation";
  constructor() {
    super("The operation's room, plan or preparation moved on.");
  }
}

/** Whether `error` is the browser's refusal of a write for its storage quota. */
export function quotaRefusal(error: unknown): boolean {
  return error instanceof Error && error.name === "QuotaExceededError";
}

/**
 * The ownership whose rule is `owns`, until it first fails. A call whose promise the browser refuses for quota is made
 * once more, while the ownership still holds, where `relieve` reports that it deleted Debug's recording for that
 * refusal (#3040 comments 69145, 69479 and 69571).
 */
export function persistenceOwnership(
  owns: () => boolean,
  relieve: () => Promise<boolean> = () => Promise.resolve(false),
): PersistenceOwnership {
  let revoked = false;
  const current = () => {
    if (!revoked && !owns()) revoked = true;
    return !revoked;
  };
  const check = () => {
    if (!current()) throw new StaleOperation();
  };
  const admit = <T>(call: () => T): T => {
    check();
    const made = call();
    if (!(made instanceof Promise)) return made;
    // EVIDENCE: `made` is a promise, so `T` is the promise type `call` returns, again on a relief.
    return made.catch(async (error: unknown) => {
      if (!quotaRefusal(error) || !(await relieve())) throw error;
      check();
      return call();
    }) as T;
  };
  const values = (provider: ScriptStorageProvider): ScriptStorageProvider => ({
    scope: provider.scope,
    load: () => admit(() => provider.load()),
    write: (key, value, others) => admit(() => provider.write(key, value, others)),
    move: (moves) => admit(() => provider.move(moves)),
    replace: (entries) => admit(() => provider.replace(entries)),
    clear: () => admit(() => provider.clear()),
  });
  const photos = (repository: CapturedMediaRepository): CapturedMediaRepository => ({
    get: (namespace, reference) => admit(() => repository.get(namespace, reference)),
    add: (record) => admit(() => repository.add(record)),
    delete: (namespace, reference) => admit(() => repository.delete(namespace, reference)),
    listReferences: (namespace) => admit(() => repository.listReferences(namespace)),
  });
  const kept = (store: KeptSessionStore): KeptSessionStore => ({
    session: (scope) => admit(() => store.session(scope)),
    publish: (scope, session, base) => admit(() => store.publish(scope, session, base)),
    discard: (scope) => admit(() => store.discard(scope)),
    media: photos(store.media),
  });
  return {
    current,
    check,
    retireIfStale: () => void current(),
    commit(apply) {
      check();
      const applied = apply();
      if (thenable(applied))
        throw new TypeError("A persistence operation's commit takes a synchronous apply.");
      return applied;
    },
    admit,
    values,
    photos,
    kept,
    rooms: (store) => ({
      ...kept(store),
      read: (scope) => admit(() => store.read(scope)),
      create: (scope, entries, records) => admit(() => store.create(scope, entries, records)),
      values: (scope) => values(admit(() => store.values(scope))),
      discardSession: (scope) => admit(() => store.discardSession(scope)),
    }),
    imports: (imports) => ({
      durable: imports.durable,
      reserve: () => imports.reserve(),
      observe: (scope, needs) => admit(() => imports.observe(scope, needs)),
      retire: (seen) => admit(() => imports.retire(seen)),
      stage: (scope, update, records) => admit(() => imports.stage(scope, update, records)),
      stageDiscard: (scope, generation) => admit(() => imports.stageDiscard(scope, generation)),
      // The switch rechecks ownership itself, synchronously with the head's write.
      commit: (scope, generation, entries, checked) =>
        admit(() =>
          imports.commit(scope, generation, entries, () => {
            check();
            checked();
          }),
        ),
      finish: (scope, generation, finished) =>
        admit(() => imports.finish(scope, generation, finished)),
      drop: (scope, generation) => admit(() => imports.drop(scope, generation)),
      settle: (scope) => admit(() => imports.settle(scope)),
      discardTarget: (scope, generation) => admit(() => imports.discardTarget(scope, generation)),
      discard: (scope) => admit(() => imports.discard(scope)),
      replaceValues: (scope, entries) => admit(() => imports.replaceValues(scope, entries)),
    }),
  };
}

const thenable = (value: unknown): boolean =>
  (typeof value === "object" || typeof value === "function") &&
  value !== null &&
  "then" in value &&
  typeof value.then === "function";
