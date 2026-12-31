import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import {
  collect,
  lastRun,
  newest,
  newRun,
  publish,
  questionOf,
  type Run,
  standOf,
} from "../../autoplayer/runs.js";

const root = mkdtempSync(join(tmpdir(), "runs-"));
const { HOME } = process.env;
process.env.HOME = root;
after(() => {
  process.env.HOME = HOME;
  rmSync(root, { recursive: true });
});

const ask = (owner: string, steps = 1) => questionOf(join(root, "sets"), owner, "play", { steps });
const TOOL = "this-commit";
const resultsOf = ({ owner, mark }: Run): string => join(root, "jobs/results", owner, mark);

/** Publishes what a job brought as the queue does, under `name`: the job's id, with ".attempt1" for a try before. */
function arrive(
  run: Run,
  name: string,
  submitted: number,
  items: Readonly<Record<string, string>>,
  { attempt = 1, sums = true }: { readonly attempt?: number; readonly sums?: boolean } = {},
): string {
  const folder = join(resultsOf(run), name);
  mkdirSync(folder, { recursive: true });
  for (const [item, outcome] of Object.entries(items))
    publish(join(folder, "out"), "played", item, outcome);
  const [id] = name.replace(/^\./u, "").split(".");
  writeFileSync(join(folder, "meta.json"), JSON.stringify({ id, attempt, submitted }));
  if (sums) writeFileSync(join(folder, "SHA256SUMS"), "");
  return folder;
}
/** What a run of `a` and `b` has seen: every outcome of each, and the one that counts for a repeated measurement. */
const seenOf = (run: Run | null): string => {
  const came = collect<string>(run, "played", ["a", "b"]);
  const last = newest(came);
  return [...came]
    .map(([item, all]) => `${item} ${all.map(({ outcome }) => outcome).join()}>${last.get(item)}`)
    .join("; ");
};

test("keeps what it saw of a run when the queue removes it, and takes each try in its order", () => {
  const run = newRun(ask("me"), TOOL);
  assert.equal(seenOf(run), "a >undefined; b >undefined");
  const first = arrive(run, "9", 1.5, { a: "bad", b: "good" });
  assert.equal(seenOf(run), "a bad>bad; b good>good");
  // The repeat brings one item only, and then the first job goes.
  arrive(run, "8.attempt2", 10.5, { a: "second" }, { attempt: 2 });
  arrive(run, "8.attempt10", 10.5, { a: "tenth" }, { attempt: 10 });
  assert.equal(seenOf(run), "a bad,second,tenth>tenth; b good>good");
  rmSync(first, { recursive: true });
  assert.equal(seenOf(run), "a bad,second,tenth>tenth; b good>good");
  rmSync(resultsOf(run), { recursive: true });
  assert.equal(seenOf(run), "a bad,second,tenth>tenth; b good>good");
  // Of two jobs that were queued at once neither is the last.
  arrive(run, "7", 10.5, { a: "other" });
  assert.match(seenOf(run), /^a .*>undefined; b good>good$/u);
});

test("reads only what the queue published whole, for what was asked", () => {
  const run = newRun(ask("reads"), TOOL);
  arrive(run, ".5.1.tmp", 1, { a: "staged" });
  arrive(run, "4", 1, { a: "of a failed collection" }, { sums: false });
  const late = arrive(run, "3", 1, { a: "kept after a failed collection" });
  writeFileSync(join(late, "collect-failed.txt"), "");
  renameSync(arrive(run, "2", 1, { a: "of another job" }), join(resultsOf(run), "1"));
  const damaged = arrive(run, "6", 1, { b: "sound" });
  for (const file of ["a.json", "c.json"]) writeFileSync(join(damaged, "out/played", file), "{");
  assert.equal(seenOf(run), "a >undefined; b sound>sound");
  // Another call is writing at this moment.
  writeFileSync(join(run.folder, "seen/6+1+1/a.json.7"), "{");
  assert.equal(seenOf(run), "a >undefined; b sound>sound");

  // A later attempt takes the place of the first as a whole, and one that the queue took back counts no more.
  const replaced = arrive(run, "7", 2, { a: "first", b: "first" });
  assert.equal(seenOf(run), "a first>first; b sound,first>first");
  rmSync(replaced, { recursive: true });
  arrive(run, "7", 2, { a: "next" }, { attempt: 2 });
  assert.equal(seenOf(run), "a next>next; b sound>sound");
  const back = arrive(run, "8", 3, { b: "taken back" });
  assert.equal(seenOf(run), "a next>next; b sound,taken back>taken back");
  renameSync(back, `${back}.superseded1`);
  assert.equal(seenOf(run), "a next>next; b sound>sound");
});

test("begins each run with nothing, apart for each owner and question, and names what lacks", () => {
  const question = ask("one-a");
  assert.equal(lastRun(question, TOOL), null);
  const first = newRun(question, TOOL);
  arrive(first, "1", 1, { a: "good", b: "good" });
  assert.equal(seenOf(lastRun(question, TOOL)), "a good>good; b good>good");
  assert.deepEqual([lastRun(ask("one_a"), TOOL), lastRun(ask("one-a", 2), TOOL)], [null, null]);
  assert.throws(() => ask("../me"), /takes no owner/u);
  // From a checkout at another commit it is the same run, and its first lines say whose command played it.
  const elsewhere = lastRun(question, "another-commit");
  assert.deepEqual(elsewhere, { ...first, by: TOOL });
  assert.match(standOf(elsewhere, "items", 2, [], []).text, /- Played by .* at this-commit, and/u);

  const second = newRun(question, TOOL);
  assert.deepEqual(lastRun(question, TOOL), second);
  assert.equal(seenOf(second), "a >undefined; b >undefined");
  assert.ok(existsSync(first.folder));

  assert.deepEqual(standOf(first, "items", 2, [], []), {
    text: "Complete: each of the 2 items has a sound result.\n",
    isWhole: true,
  });
  assert.match(
    standOf(second, "items", 3, ["`a` (its head)"], ["b"]).text,
    /^\*\*Incomplete\*\*: of 3 items 1 failed and 1 have no result\.\n- Failed: `a` \(its head\)\n- Without a result: `b`\n.* --owner one-a --campaign play-/u,
  );
  const none = standOf(null, "items", 2, [], ["a", "b"]);
  assert.match(none.text, /no result\.\n- Without a result: all\n- There is no saved request/u);
  assert.equal(none.isWhole, false);
});
