import {
  keptPhotoReferences,
  sessionImports,
  stagedDiscard,
  stagedSession,
  type KeptImportStore,
  type KeptSessionStore,
} from "../../../player/persistence/kept-sessions.js";
import { localScriptStorageGenerations } from "../../../player/persistence/script-storage.js";

/** Tags a caller can add to a session stage's update, which is no cast: none may reach the store's record. */
export const ADDED_KINDS: readonly unknown[] = [17, "discard", "other", null, true, {}];

/** What a store must answer for each of `ADDED_KINDS`: the staged session offered, and installed by its finish. */
export const STAGED_AS_SESSION = {
  offered: '"staged"',
  discard: null,
  finish: "finished",
  session: '"staged"',
};

const marks = { editedWhileDebugging: null, rewoundWhileDebugging: null };

/**
 * One store's answer to a session stage whose update carries each of `ADDED_KINDS`, each in a scope of its own over an
 * earlier session, once the values' head selects it: what the offer reads (`stagedSession`, `stagedDiscard`), what the
 * finish says and which session the scope then keeps. The same steps run on the memory store in Node and on IndexedDB's
 * in Chromium (evidence of #4949), whose `localStorage` holds the head.
 */
export async function stageCallOutcomes(
  store: KeptSessionStore & KeptImportStore,
  storage: Storage,
) {
  const imports = sessionImports(store, localScriptStorageGenerations(storage));
  const outcomes: unknown[] = [];
  for (const [index, kind] of ADDED_KINDS.entries()) {
    const scope = `stage-call-${index}`;
    await store.publish(scope, {
      planJson: "{}",
      snapshotJson: '"earlier"',
      eventsFrom: 0,
      events: [],
      eventsJson: [],
      marks,
    });
    const generation = imports.reserve();
    const update = {
      generation,
      planJson: "{}",
      snapshotJson: '"staged"',
      eventsJson: [],
      marks,
      kind,
    };
    await imports.stage(scope, update, []);
    await imports.commit(scope, generation, [{ key: "imported", value: index }], () => {});
    const seen = await imports.observe(scope, "offer");
    const stage = typeof seen.stage === "object" ? seen.stage : null;
    outcomes.push({
      offered: stage === null ? null : (stagedSession(stage)?.snapshotJson ?? null),
      discard: stage === null ? null : stagedDiscard(stage),
      finish: await imports.finish(scope, generation).catch((error: Error) => error.name),
      session: (await store.session(scope))?.snapshotJson ?? null,
    });
  }
  return outcomes;
}

/** What a store must answer for a discard staged with an invalid generation: damaged data, read and dropped. */
export const INVALID_DISCARD = {
  staged: null,
  observed: { offer: "unread", settle: "unread" },
  references: [],
  finish: "StagedImportPending",
  drop: "dropped",
  after: "none",
};

/**
 * One store's answer to a discard staged with a generation that is none (`stageDiscard(scope, "invalid")`): what
 * `staged()`, an offer's and a settlement's observation and the photo references read of it (its `kind`, or that the
 * stage went unread), then what its finish and drop say, and whether a stage is left.
 */
export async function invalidDiscardOutcome(
  store: KeptSessionStore & KeptImportStore,
  storage: Storage,
) {
  const imports = sessionImports(store, localScriptStorageGenerations(storage));
  const scope = "stage-call-invalid";
  await imports.stageDiscard(scope, "invalid");
  const staged = await store.staged(scope);
  const observed = async (purpose: "offer" | "settle") => {
    const { stage } = await imports.observe(scope, purpose);
    return stage === null ? "none" : typeof stage === "string" ? stage : stage.kind;
  };
  return {
    staged: staged === null ? "none" : staged.kind,
    observed: { offer: await observed("offer"), settle: await observed("settle") },
    references: [...((await keptPhotoReferences(store, imports)?.(scope)) ?? ["unread"])],
    finish: await imports.finish(scope, "invalid").catch((error: Error) => error.name),
    drop: await imports.drop(scope, "invalid").catch((error: Error) => error.name),
    after: (await store.staged(scope)) === null ? "none" : "a stage",
  };
}
