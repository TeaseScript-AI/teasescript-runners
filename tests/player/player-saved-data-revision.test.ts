import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { watch, type Ref } from "vue";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import type {
  RuntimeScriptStorageEntrySnapshot,
  SerializableRuntimeValue,
} from "../../src/index.js";
import { coverageGaps, type Coordinates } from "../helpers/family-coverage.js";
import {
  ASKS,
  ASKS_OTHER,
  browser,
  mount,
  page,
  prepareAgain,
  prepareOn,
  SCOPE,
  stubBrowser,
  tasks,
  until,
  type KeepHost,
} from "../helpers/player/keep-host.js";
import {
  chooseAt,
  createHost,
  memoryStorage,
  script,
  settle,
  untilShown,
} from "../helpers/player/rewind-host.js";
import { readForImport } from "../helpers/player/transfer-read.js";
import { importsInto } from "../helpers/player/import-storage.js";
import { type HeldValues, keptBeside } from "../helpers/player/kept-beside.js";
import { loadHostFacade } from "../helpers/player/host-sessions.js";
import { sourceStart } from "../helpers/prepared-plan.js";

/*
 * The saved data's revision (`savedDataRevision`, `player/vue/src/session/persistence/useSavedValues.ts`) through the
 * real composable: it moves once each change this Playroom made to the shown route's values has resolved, whether or not
 * the work that issued it still owns the page, and never for a failed change; an owned import or session transfer moves
 * it again at its commit. Every row asserts that the Storage tab, re-read at each move, shows what is stored.
 */

before(loadHostFacade);

const MEMBERS = {
  "script keep": ["owned", "retired"],
  "saved-data import replace": ["owned", "retired", "retired after its commit"],
  "session import replace": ["owned", "retired"],
} as const;
type Member = keyof typeof MEMBERS;
type Outcome = (typeof MEMBERS)[Member][number];

/** How often the revision moves in each row, from its change's hold on (see the header). */
function expectedMoves(member: Member, outcome: Outcome): number {
  // An import retired before its transaction ran replaces nothing: it rechecks there that it owns the page (#4261, #4468).
  // One retired after it has replaced the values, which moves the revision once.
  if (member !== "script keep" && outcome === "retired") return 0;
  if (outcome !== "owned") return 1;
  return member === "script keep" ? 1 : 2;
}

/** Debug's Storage tab: the saved values as last read, read at mount and again at each move of the revision. */
function storageTab(
  context: TestContext,
  host: {
    readonly savedDataRevision: Readonly<Ref<number>>;
    readSavedData(): Promise<readonly { readonly key: string; readonly value?: unknown }[]>;
  },
) {
  let shown: unknown = null;
  const read = async () => {
    shown = await host
      .readSavedData()
      .then((entries) => Object.fromEntries(entries.map((entry) => [entry.key, entry.value])))
      .catch(() => "unavailable");
  };
  const stop = watch(host.savedDataRevision, read);
  context.after(stop);
  return { read, shown: () => shown };
}

/** `provider` with its operations run in issue order, as the Playroom's provider runs them. */
function ordered(provider: HeldValues): HeldValues {
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = queue.then(operation, operation);
    queue = next.catch(() => {});
    return next;
  };
  return {
    scope: provider.scope,
    load: () => enqueue(() => provider.load()),
    write: (key, value) => enqueue(() => provider.write(key, value)),
    replace: (entries) => enqueue(() => provider.replace(entries)),
    clear: () => enqueue(() => provider.clear()),
  };
}

/** Saved values of `scope` in memory, in issue order, whose next replacement can be held. */
function heldStore(scope: string, seed: Readonly<Record<string, SerializableRuntimeValue>>) {
  const entries = new Map<string, SerializableRuntimeValue>(Object.entries(seed));
  let hold: { gate: Promise<void>; reached: boolean } | null = null;
  const passHold = async () => {
    const held = hold;
    hold = null;
    if (held !== null) {
      held.reached = true;
      await held.gate;
    }
  };
  const replaceNow = (replacement: readonly RuntimeScriptStorageEntrySnapshot[]) => {
    entries.clear();
    for (const entry of replacement) entries.set(entry.key, entry.value);
  };
  const raw: HeldValues = {
    scope,
    load: async () => [...entries].map(([key, value]) => ({ key, value })),
    write: async (key, value) => {
      if (value === null) entries.delete(key);
      else entries.set(key, value);
    },
    replace: async (replacement) => {
      await passHold();
      replaceNow(replacement);
    },
    clear: async () => entries.clear(),
  };
  return {
    provider: ordered(raw),
    replaceNow,
    passHold,
    saved: () => Object.fromEntries(entries),
    set: (key: string, value: SerializableRuntimeValue) => void entries.set(key, value),
    /** Holds the next replacement until `release`; `reached` says whether it arrived. */
    holdNextReplace() {
      let release!: () => void;
      const held = { gate: new Promise<void>((resolve) => (release = resolve)), reached: false };
      hold = held;
      return { release: () => release(), reached: () => held.reached };
    },
  };
}

/** A row's record: what the tab shows against what is stored, and how often the revision moved. */
interface RowRecord {
  readonly tab: unknown;
  readonly stored: unknown;
  readonly moves: number;
}

/** A keep of a script's save, held while the page prepares another script, which retires the keep, or does not. */
async function scriptKeep(context: TestContext, outcome: Outcome): Promise<RowRecord> {
  const storage = memoryStorage();
  const provider = ordered(storage.provider);
  const { host } = createHost(context, provider, { keptSessions: keptBeside(provider) });
  const settled = async () => {
    for (let round = 0; round < 4; round += 1) {
      await settle(context);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const prepare = async (source: string) => {
    const create = await sourceStart(host.bridge, source, () => host.scriptStorageOptions());
    await host.prepareScript(create.plan, create);
  };
  await host.loadScriptStorage();
  await prepare(script);
  host.activate();
  await untilShown(context, host);
  await settled();
  const tab = storageTab(context, host);
  await tab.read();
  const release = storage.holdReplacements();
  await chooseAt(host, 0);
  await settled();
  const from = host.savedDataRevision.value;
  if (outcome === "retired") await prepare('let x = askChoice "X", "Y"\nexit');
  release();
  await settled();
  return { tab: tab.shown(), stored: storage.saved(), moves: host.savedDataRevision.value - from };
}

/**
 * An import of the shown script's saved data, or of a session, whose replacement is held while the page prepares
 * another script, which retires the import (`retired`, or `retired after its commit` with the hold after its
 * transaction), or does not (`owned`).
 */
async function importing(
  context: TestContext,
  member: "saved-data import replace" | "session import replace",
  outcome: Outcome,
): Promise<RowRecord> {
  stubBrowser(context);
  const store = heldStore(SCOPE, { seed: 1 });
  const base = browser();
  const afterCommit = outcome === "retired after its commit";
  const kept = importsInto(base.kept, store.replaceNow);
  const at = {
    ...base,
    provider: store.provider,
    kept: {
      ...kept,
      replaceScope: async (...args: Parameters<typeof kept.replaceScope>) => {
        if (!afterCommit) await store.passHold();
        await kept.replaceScope(...args);
        if (afterCommit) await store.passHold();
      },
    },
  };
  let begin: () => Promise<void>;
  let host: KeepHost;
  if (member === "saved-data import replace") {
    ({ host } = await mount(context, at));
    await prepareOn(host, ASKS);
    const review = await host.reviewSavedDataImport({
      scripts: [{ scope: SCOPE, name: null, photos: [], entries: [{ key: "score", value: 3 }] }],
      images: [],
    });
    const shown = host;
    begin = () => shown.importSavedData(review, new Set([SCOPE]));
  } else {
    // The session exported from a first page, with the values it read; the second page reads another value since.
    const first = await page(context, at, ASKS);
    await first.host.activate();
    await until(() => first.host.session.value !== null, "the first page's session did not start");
    const { transfer } = await first.host.exportSession();
    first.scope.stop();
    await tasks();
    store.set("later", 2);
    ({ host } = await page(context, at, ASKS));
    const review = await host.reviewSessionImport(await readForImport(host, transfer));
    const shown = host;
    begin = () => shown.importSession(review);
  }
  const tab = storageTab(context, host);
  await tab.read();
  const hold = store.holdNextReplace();
  const from = host.savedDataRevision.value;
  const imported = begin().catch(() => {});
  await until(hold.reached, "the import's replacement is not held");
  const retiring = outcome === "owned" ? Promise.resolve() : prepareAgain(host, ASKS_OTHER);
  // The new preparation's read waits for the held import, which it retires before its transaction, or after it
  // (`retired after its commit`).
  await tasks();
  hold.release();
  await retiring;
  await imported;
  await tasks();
  await tasks();
  return { tab: tab.shown(), stored: store.saved(), moves: host.savedDataRevision.value - from };
}

// Each member with each of its outcomes, from the declaration above.
const FEASIBLE: Coordinates[] = Object.entries(MEMBERS).flatMap(([member, outcomes]) =>
  outcomes.map((outcome) => ({ member, outcome })),
);

const completed: Coordinates[] = [];
for (const coordinates of FEASIBLE) {
  // EVIDENCE: invariant: `FEASIBLE` holds `MEMBERS`' keys and their own outcomes.
  const { member, outcome } = coordinates as { member: Member; outcome: Outcome };
  test(`the saved data's revision: ${member}, ${outcome}`, async (context) => {
    const record =
      member === "script keep"
        ? await scriptKeep(context, outcome)
        : await importing(context, member, outcome);
    assert.deepEqual(record.tab, record.stored, "Debug's Storage tab shows what is stored");
    assert.equal(record.moves, expectedMoves(member, outcome), "the revision's moves");
    completed.push(coordinates);
  });
}

test("the saved data's revision family ran every member's outcomes, and nothing else", () => {
  assert.deepEqual(coverageGaps(FEASIBLE, completed, { tuples: true }), []);
  assert.equal(FEASIBLE.length, 7);
});

// Nothing after the Playroom's unmount moves the revision: a Start whose read of the saved values completes after it.
test("the saved data's revision: a Start read that completes after unmount moves nothing", async (context) => {
  stubBrowser(context);
  const at = browser();
  let holdNext = false;
  let reached = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const provider: ScriptStorageProvider = {
    ...at.provider,
    load: async () => {
      if (holdNext) {
        holdNext = false;
        reached = true;
        await gate;
      }
      return [];
    },
  };
  const { host, scope } = await page(context, { ...at, provider }, ASKS);
  const before = host.savedDataRevision.value;
  holdNext = true;
  const activating = host.activate();
  await until(() => reached, "the Start's read is not held");
  scope.stop();
  release();
  await activating;
  await tasks();
  assert.equal(host.session.value, null, "the unmounted Start began no session");
  assert.equal(host.savedDataRevision.value, before, "the revision did not move");
});
