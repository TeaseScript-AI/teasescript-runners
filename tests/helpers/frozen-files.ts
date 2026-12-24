// Frozen test files recorded again from the repository (#5395, #5396): the one flag, which the recorder
// (`tools/test-runner/record-frozen.mjs`) sets, and the one gate that lets a record run replace a frozen file. A play
// recorded again is reviewed as the change's difference, never accepted wholesale.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";

import { canonicalText } from "./runtime-state-comparison.js";

/** Whether this run records its frozen files instead of checking against them: the recorder's `TEASESCRIPT_RECORD_FROZEN=1`. */
export const RECORD_FROZEN = process.env["TEASESCRIPT_RECORD_FROZEN"] === "1";

/** The commit the recorder hands a record run as its provenance (`TEASESCRIPT_RECORD_COMMIT`); no helper asks git. */
export const RECORD_COMMIT: string | null = process.env["TEASESCRIPT_RECORD_COMMIT"] || null;

/** What a failed check of a frozen file adds to its message: when to record it again, and `how`, as its header has it. */
export const recordAgainAs = (how: string): string =>
  ". Where the change is meant to move this, and only once you have understood the difference, record it again with " +
  `${how}, and read the file's diff as the change's own`;

/** `recordAgainAs` for a file that this run's test file records, under the variables `under`. */
export const recordAgain = (under = ""): string =>
  recordAgainAs(
    `${under}node tools/test-runner/record-frozen.mjs ${relative(process.cwd(), process.argv[1] ?? "").replaceAll("\\", "/")}, after a build`,
  );

/** A record run's `commit`, refused, before anything is written, when the run was handed none. */
export function recordingCommit(file: string, commit: string | null): string {
  assert.ok(
    commit,
    `${file}: a record run handed no commit; record with tools/test-runner/record-frozen.mjs`,
  );
  return commit;
}

/**
 * As the process exits, `write` replaces `file` only when the exit code is 0 (no test failed) and `missing()` gives
 * `null` (every row the file holds was recorded, or kept as `keepHeld` says, and no other); otherwise the file stays
 * byte-identical and the reason is printed. The recorder runs the whole file. Not claimed: a second writer, an
 * interrupted process, or concurrent runs.
 */
export function writeOnExit(file: string, missing: () => string | null, write: () => void): void {
  process.once("exit", (code) => {
    const why = code === 0 ? missing() : "a test failed";
    if (why === null) write();
    else console.error(`${file}: not written (${why})`);
  });
}

/** A frozen file of keyed entries: each key a case of its test file, each value what the case gave when frozen. */
export interface FrozenEntries<T> {
  readonly file: string;
  /** The keys the file must hold, in the order it writes them. */
  readonly keys: readonly string[];
  readonly record: boolean;
  /** The recorded value of `key`, checked into the file; refused in a record run. */
  value(key: string): T;
  /** Checks `actual` against `key`'s value, or records it as that value in a record run. */
  match(key: string, actual: T, message?: string): void;
  /** The values a record run has recorded, by key. */
  readonly recorded: ReadonlyMap<string, T>;
}

/**
 * `file`'s entries for exactly `keys`, its header naming `how` to record it again. The loader refuses a file whose keys
 * are not the set of `keys`. With `record`, `match` records instead, and the file is written as `writeOnExit` says,
 * with the recorded keys required to be exactly `keys`, and `commit` as its provenance. `record`, `writeAfter` and
 * `commit` are for this helper's own test.
 */
export function frozenEntries<T>(
  file: string,
  keys: readonly string[],
  how: string,
  record = RECORD_FROZEN,
  writeAfter = record,
  commit = RECORD_COMMIT,
): FrozenEntries<T> {
  assert.equal(new Set(keys).size, keys.length, `${file}: a key given twice`);
  const recorded = new Map<string, T>();
  let entries: Readonly<Record<string, T>> = {};
  if (record) {
    const provenance = { how, commit: recordingCommit(file, commit) };
    if (writeAfter)
      writeOnExit(
        file,
        () => missingEntries(keys, recorded),
        () => writeEntries(file, provenance, keys, recorded),
      );
  } else {
    // EVIDENCE: test data: the repository's frozen file, in `writeEntries`' form, its keys checked below.
    const data = JSON.parse(readFileSync(file, "utf8")) as { readonly entries: Record<string, T> };
    entries = data.entries;
    assert.deepEqual(
      new Set(Object.keys(entries)),
      new Set(keys),
      `${file}: not the entries of its cases${recordAgain()}`,
    );
  }
  return {
    file,
    keys,
    record,
    recorded,
    value(key) {
      assert.ok(!record, `${file}: a record run reads no frozen value`);
      assert.ok(Object.hasOwn(entries, key), `${file}: no entry ${key}`);
      return entries[key]!;
    },
    match(key, actual, message) {
      if (record) {
        assert.ok(keys.includes(key), `${file}: ${key} is no case of the file`);
        recorded.set(key, actual);
      } else assert.deepEqual(actual, this.value(key), `${message ?? key}${recordAgain()}`);
    },
  };
}

/** What keeps a recording from its file: a key not recorded (a run filtered by name, or stopped early). */
export function missingEntries<T>(
  keys: readonly string[],
  recorded: ReadonlyMap<string, T>,
): string | null {
  const absent = keys.filter((key) => !recorded.has(key));
  return absent.length > 0 ? `${absent.length} not recorded, as ${absent[0]}` : null;
}

/** Why a record run keeps the file whose held tests `titles` have no frozen rows, and how those rows get there. */
export const heldUnfrozen = (titles: readonly string[]): string =>
  `held, with no frozen rows: ${titles.map((title) => `'${title}'`).join(", ")}; a record run skips a held test, so ` +
  "no run gives its rows: write them into the file by hand, as V30 gives them, then record again, which keeps them";

/**
 * Puts in `recorded`, for each key of `keys` that is `held` (its test the list of #5692, `core-refusals.ts`, holds and
 * the record run skipped), its value as `frozen()` gives it from the checked-in file, whatever the run recorded for it,
 * so that a held test's rows stay as frozen while the file's others are recorded again (#5978). Gives what keeps the
 * file instead: the held keys the checked-in file lacks, each named.
 */
export function keepHeld<T>(
  keys: readonly string[],
  recorded: Map<string, T>,
  held: (key: string) => boolean,
  frozen: () => Readonly<Record<string, T>>,
): string | null {
  const kept = keys.filter(held);
  if (kept.length === 0) return null;
  const values = frozen();
  const absent = kept.filter((key) => !Object.hasOwn(values, key));
  if (absent.length > 0) return heldUnfrozen(absent);
  for (const key of kept) recorded.set(key, values[key]!);
  return null;
}

/**
 * Writes `file` from exactly `keys`' values: its header, then one entry a line, in `keys`' order, so that a diff shows
 * the entries that moved.
 */
export function writeEntries<T>(
  file: string,
  recorded: { readonly how: string; readonly commit: string },
  keys: readonly string[],
  values: ReadonlyMap<string, T>,
): void {
  const missing = missingEntries(keys, values);
  assert.equal(missing, null, `${file}: not written`);
  assert.equal(new Set(keys).size, keys.length, `${file}: not written, a key given twice`);
  assert.equal(values.size, keys.length, `${file}: not written, an entry of no case`);
  const lines = keys.map((key) => `${canonicalText(key)}: ${canonicalText(values.get(key))}`);
  writeFileSync(
    file,
    `{\n"recorded": ${canonicalText(recorded)},\n"entries": {\n${lines.join(",\n")}\n}\n}\n`,
  );
}
