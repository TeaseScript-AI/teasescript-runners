import {
  DisplacedRun,
  memoryKeptSessionStore,
  provesEnd,
} from "../../../player/persistence/kept-sessions.js";
import {
  changedKeys,
  storedEntries,
  storedTexts,
  type ScriptStorageProvider,
} from "../../../player/persistence/script-storage.js";
import type {
  RuntimeScriptStorageEntrySnapshot,
  SerializableRuntimeValue,
} from "../../../src/index.js";
import { serializableEquals } from "../../../src/runtime/values/serializable-values.js";

/** Saved values a test holds itself, with the writes `keptBeside`'s store makes of them, which it may hold or fail. */
export interface HeldValues extends ScriptStorageProvider {
  write(key: string, value: SerializableRuntimeValue): Promise<void>;
  replace(entries: readonly RuntimeScriptStorageEntrySnapshot[]): Promise<void>;
  clear(): Promise<void>;
}

/**
 * Kept sessions whose changes of the saved values go to `provider`, as a browser's store makes them: refused there, or
 * without the values, no session is stored either.
 */
export function keptBeside(provider: HeldValues): ReturnType<typeof memoryKeptSessionStore> {
  const kept = memoryKeptSessionStore();
  let edited = false;
  return {
    ...kept,
    async publish(scope, update) {
      if (update.values === null) throw new Error("The session began without the saved values.");
      const { rows, changed, at } = update.values;
      if (at !== kept.placeSeen(scope)) throw new DisplacedRun();
      const outside = edited
        ? (await provider.load()).filter(({ key }) => !changed.includes(key))
        : null;
      const held = storedEntries(rows);
      await provider.replace(
        outside === null ? held : [...outside, ...held.filter(({ key }) => changed.includes(key))],
      );
      const before = storedTexts(await kept.values(scope).load());
      await kept.publish(scope, {
        ...update,
        values: { rows, changed: changedKeys(before, rows), at },
      });
    },
    async editValue(scope, { rows, value, expected }) {
      const session = await kept.session(scope);
      if (session !== null && !provesEnd(JSON.stringify(session.events.at(-1))))
        return "unfinished";
      const stored = new Map((await provider.load()).map((entry) => [entry.key, entry.value]));
      const last = rows.findLast((row) => stored.has(row));
      const held = last === undefined ? null : stored.get(last)!;
      if (!serializableEquals(held, expected)) return "changed";
      await provider.write(rows[0], value);
      for (const row of rows.slice(1)) if (stored.has(row)) await provider.write(row, null);
      edited = true;
      return "stored";
    },
    async clear(scope, endsSession) {
      await provider.clear();
      await kept.clear(scope, endsSession);
    },
  };
}
