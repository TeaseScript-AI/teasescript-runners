import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { isolateGit } from "../fixture-git.mjs";
import { run } from "./reviewed-change.mjs";

isolateGit();
const MINUTE = 60_000;
const at = (minute) => new Date(Date.UTC(2026, 0, 1) + minute * MINUTE).toISOString();
const round = (number, sha, minute, outcome = "approve") => ({
  body: `Review round ${number} (Astra, ${sha.slice(0, 10)}): ${outcome}\nIts report.`,
  created_at: at(minute),
});
const push = (minute, shas, forced = false) => ({
  type: "pull_push",
  created_at: at(minute),
  body: JSON.stringify({ is_force_push: forced, commit_ids: shas }),
});
const retarget = (minute, from) => ({
  type: "change_target_branch",
  old_ref: from,
  created_at: at(minute),
});

/** A repository with an `origin`, and the tool's run over the `pulls` a test gives. */
function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), "reviewed-change-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const cwd = join(folder, "work");
  execFileSync("git", ["init", "-q", "--bare", join(folder, "origin")]);
  execFileSync("git", ["init", "-q", "-b", "main", cwd]);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("remote", "add", "origin", join(folder, "origin"));
  /** A commit of `files` on `from`, made at `minute`. */
  const commit = (from, files, minute = -9) => {
    if (from !== undefined) git("checkout", "-q", "--detach", from);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), text);
    }
    git("add", "-A");
    execFileSync("git", ["commit", "-q", "-m", "step"], {
      cwd,
      env: { ...process.env, GIT_COMMITTER_DATE: at(minute) },
    });
    return git("rev-parse", "HEAD");
  };
  const branch = (name, sha) => git("push", "-q", "--force", "origin", `${sha}:refs/heads/${name}`);
  const main = (sha) => branch("main", sha);
  // `pulls`: by number `{ base, branch, head, comments, reviews, timeline, created, closed }`; an open one's branch is
  // pushed
  const tell = async (numbers, pulls) => {
    // (each one's head as the forge keeps it, and an open one's branch)
    const refs = Object.entries(pulls).flatMap(([number, { branch: name, head, closed }]) => [
      `${head}:refs/pull/${number}/head`,
      ...(closed === undefined ? [`${head}:refs/heads/${name}`] : []),
    ]);
    if (refs.length > 0) git("push", "-q", "--force", "origin", ...refs);
    const pullOf = (number) => {
      const { base = "main", branch: name, head, created = 0, closed } = pulls[number];
      return {
        number,
        state: closed === undefined ? "open" : "closed",
        base: { ref: base },
        head: { ref: name, sha: head },
        created_at: at(created),
        closed_at: closed === undefined ? null : at(closed),
      };
    };
    const answer = (path) => {
      const [, number, what] = /^\/(?:pulls|issues)\/(\d+)(?:\/(\w+))?/u.exec(path) ?? [];
      const name = /^\/pulls\?state=all&head=([^&]+)/u.exec(path)?.[1];
      if (name !== undefined)
        return Object.keys(pulls)
          .map((each) => pullOf(Number(each)))
          .filter(({ head }) => head.ref === decodeURIComponent(name) && path.endsWith("page=1"));
      if (what === "comments") return pulls[number].comments ?? [];
      if (what === "reviews") return path.endsWith("page=1") ? (pulls[number].reviews ?? []) : [];
      if (what === "timeline")
        return path.endsWith("&page=1") ? (pulls[number].timeline ?? []) : null;
      if (number !== undefined) return pullOf(Number(number));
      const short = /^\/git\/commits\/([0-9a-f]+)\?/u.exec(path)?.[1];
      if (short === undefined) return undefined;
      try {
        return { sha: git("rev-parse", "--verify", "-q", `${short}^{commit}`) };
      } catch {
        return undefined;
      }
    };
    const fetch = (url) => {
      const body = answer(String(url).split("/repos/o/r")[1]);
      return new Response(JSON.stringify(body ?? null), { status: body === undefined ? 404 : 200 });
    };
    let said = "";
    const out = { write: (text) => (said += text) };
    const env = {
      ...process.env,
      FORGEJO_SERVER_URL: "http://forge",
      FORGEJO_REPOSITORY: "o/r",
      FORGEJO_TOKEN: "t",
    };
    const status = await run(numbers, { env, fetch, cwd, stdout: out, stderr: out });
    return { status, lines: said.trimEnd().split("\n") };
  };
  return { branch, commit, git, main, tell };
}

const A = "export const a = 1;\n";
const LONG = Array.from({ length: 12 }, (_, line) => `export const l${line} = ${line};\n`).join("");

test("against main, a moved base is no difference, a changed or moved line is one with its command, and a comment is named apart", async (t) => {
  const { commit, main, tell } = fixture(t);
  const base = commit(undefined, { "a.ts": A, "b.ts": LONG });
  const read = commit(base, { "a.ts": "export const a = 2;\n" });
  const moved = commit(base, { "b.ts": `${LONG}export const more = 1;\n` });
  main(moved);
  const head = commit(moved, { "a.ts": "export const a = 2;\n" });
  const comments = [round(1, base, 1, "request changes"), round(2, read, 5)];
  const of = (sha) => ({ 7: { branch: "topic", head: sha, comments } });
  assert.deepEqual(await tell(["#7"], of(read)), {
    status: 0,
    lines: [`#7 same: ${read.slice(0, 10)} is the head it read, on main (round 2, Astra: approve)`],
  });
  const same = await tell(["7"], of(head));
  assert.deepEqual(
    [same.status, same.lines[0].slice(0, 17)],
    [0, `#7 same: read ${read.slice(0, 3)}`],
  );
  const other = commit(moved, { "a.ts": "export const a = 3;\n" });
  const differs = await tell(["#7"], of(other));
  assert.equal(differs.status, 1);
  assert.match(
    differs.lines[0],
    /^#7 DIFFERS: a\.ts; git diff [0-9a-f]{10} [0-9a-f]{10}; read .*, now .*, on main \(round 2, .*\)$/u,
  );
  const noted = await tell(["#7"], of(commit(moved, { "a.ts": "// Two.\nexport const a = 2;\n" })));
  assert.equal(noted.status, 0);
  assert.match(noted.lines[0], /^#7 same: but for spacing or comments in a\.ts; /u);
  // (the same line added in another place)
  const added = (line) => ({ "b.ts": LONG.replace(`l${line} = ${line};\n`, "$&call();\n") });
  const inOne = { 7: { branch: "topic", head: commit(base, added(9)) } };
  inOne[7].comments = [round(1, commit(base, added(2)), 5)];
  assert.match((await tell(["#7"], inOne)).lines[0], /^#7 DIFFERS: b\.ts; /u);
  // (main has since changed the line it changes)
  main(commit(base, { "a.ts": "export const a = 4;\n" }));
  const conflict = await tell(
    ["#7"],
    of(commit("origin/main", { "a.ts": "export const a = 2;\n" })),
  );
  assert.equal(conflict.status, 2);
  assert.match(
    conflict.lines[0],
    /^#7 cannot tell: what it read does not merge into today's base in a\.ts; git diff /u,
  );
});

test("a stacked change is read on the head its parent had at the review, also once rewritten, landed or retargeted (Q-684)", async (t) => {
  const { commit, git, main, tell } = fixture(t);
  const base = commit(undefined, { "a.ts": A, "b.ts": LONG, "c.ts": A });
  main(base);
  const parentRead = commit(base, { "a.ts": "export const a = 2;\n" });
  const childRead = commit(parentRead, { "c.ts": "export const c = 1;\n" });
  // (the parent's repair, with its first commit rewritten, and the child put on it)
  const parentNow = commit(base, { "a.ts": "export const a = 3;\n", "b.ts": `${LONG}//\n` });
  const childNow = commit(parentNow, { "c.ts": "export const c = 1;\n" });
  const parent = {
    branch: "parent",
    head: parentNow,
    comments: [round(1, parentNow, 9)],
    timeline: [push(0, [parentRead]), push(8, [parentRead, parentNow], true)],
  };
  const child = {
    base: "parent",
    branch: "child",
    head: childNow,
    comments: [round(1, childRead, 5)],
  };
  const stacked = await tell(["#8"], { 7: parent, 8: child });
  assert.equal(stacked.status, 0, stacked.lines.join("\n"));
  // (its open parent's line first)
  assert.match(stacked.lines[0], /^#7 same: /u);
  assert.ok(
    stacked.lines[1].startsWith(
      `#8 same: read ${childRead.slice(0, 10)}, now ${childNow.slice(0, 10)}, then on #7 at ${parentRead.slice(0, 10)}, now on #7 at ${parentNow.slice(0, 10)} (round 1, Astra: approve)`,
    ),
    stacked.lines[1],
  );
  // (posted once the parent had moved: still read on the parent's old head)
  const late = { ...child, comments: [round(1, childRead, 9)] };
  assert.match((await tell(["#8"], { 7: parent, 8: late })).lines[1], /^#8 same: /u);
  // (the parent rewritten, the child not yet put on it)
  const behind = await tell(["#8"], { 7: parent, 8: { ...child, head: childRead } });
  assert.match(behind.lines[1], /^#8 cannot tell: .* holds nothing of #7 as that is now/u);
  // (main merged into the child alone)
  const moved = commit(base, { "d.ts": A });
  main(moved);
  git("checkout", "-q", "--detach", childNow);
  git("merge", "-q", "--no-edit", moved);
  const merged = await tell(["#8"], { 7: parent, 8: { ...child, head: git("rev-parse", "HEAD") } });
  assert.match(merged.lines[1], /^#8 same: .* with main \(round 1, /u);
  // (the parent landed as one commit of main's, and the child was retargeted and rebased)
  const landed = commit(moved, { "a.ts": "export const a = 3;\n", "b.ts": `${LONG}//\n` }, 19);
  main(landed);
  const pulls = {
    7: { ...parent, closed: 19 },
    8: {
      ...child,
      base: "main",
      head: commit(landed, { "c.ts": "export const c = 1;\n" }),
      timeline: [retarget(20, "parent")],
    },
  };
  const retargeted = await tell(["#8"], pulls);
  assert.equal(retargeted.lines.length, 1);
  assert.match(retargeted.lines[0], /^#8 same: read .*, then on #7 at .*, now on main \(/u);
  // (retargeted between the reading and the comment)
  pulls[8].comments = [round(1, childRead, 21)];
  assert.match((await tell(["#8"], pulls)).lines[0], /^#8 same: read .*, then on #7 at /u);
  // (a line of the child's own lost on the way is a difference)
  pulls[8].head = commit(landed, { "c.ts": "export const c = 2;\n" });
  assert.match((await tell(["#8"], pulls)).lines[0], /^#8 DIFFERS: c\.ts; /u);
});

test("an unchanged head is not the same change once its parent holds a part of it, or gave one back (Q-684)", async (t) => {
  const { commit, main, tell } = fixture(t);
  const base = commit(undefined, { "a.ts": A });
  main(base);
  const parentRead = commit(base, { "a.ts": "export const a = 2;\n" });
  const part = commit(parentRead, { "b.ts": A });
  const read = commit(part, { "c.ts": A });
  const child = { base: "parent", branch: "child", head: read, comments: [round(1, read, 5)] };
  const line = async (timeline, change = {}) => {
    const head = JSON.parse(timeline.at(-1).body).commit_ids.at(-1);
    const pulls = { 7: { branch: "parent", head, timeline }, 8: { ...child, ...change } };
    return (await tell(["#8"], pulls)).lines[1];
  };
  const opened = push(0, [parentRead]);
  assert.match(await line([opened]), /^#8 same: .* is the head it read, on #7 at /u);
  // (a parent whose opening head only its first later push shows, by the commit under it)
  const grown = commit(parentRead, { "d.ts": A });
  assert.match(await line([push(9, [grown])]), /^#8 same: /u);
  // (the parent took `part`; it had it at the review and gave it back; it gave it back before the comment)
  assert.match(
    await line([opened, push(9, [part])]),
    /^#8 DIFFERS: only less than it read: its base has the rest of b\.ts; git diff /u,
  );
  const back = (minute) => [opened, push(3, [part]), push(minute, [part, parentRead], true)];
  assert.match(await line(back(9)), /^#8 DIFFERS: b\.ts; /u);
  assert.match(
    await line(back(4)),
    /^#8 cannot tell: its base moved before the review was posted/u,
  );
});

test("a change against main that stands on a list not landed is compared from there, found or named by --on, and from what the list held at the review", async (t) => {
  const { branch, commit, git, main, tell } = fixture(t);
  const base = commit(undefined, { "a.ts": A, "c.ts": A });
  main(base);
  const own = { "c.ts": "export const c = 1;\n" };
  const listThen = commit(base, { "a.ts": "export const a = 2;\n" });
  const listNow = commit(base, { "a.ts": "export const a = 3;\n" });
  const list = {
    branch: "last",
    head: listNow,
    comments: [round(1, listNow, 9)],
    timeline: [push(0, [listThen]), push(8, [listThen, listNow], true)],
  };
  const now = commit(listNow, own);
  const line = async (read, { words = [], head = now, above = list, others = {} } = {}) => {
    const change = { branch: "topic", head, comments: [round(1, read, 5)] };
    const told = await tell([...words, "#8"], { 7: above, 8: change, ...others });
    return `${told.status} ${told.lines.join("\n")}`;
  };
  const today = `now on #7 at ${listNow.slice(0, 10)} (round 1, Astra: approve)`;
  // (read on main, on the list as it was then, and on another list, that of a pull request closed since)
  const onMain = commit(base, own);
  const found = "; stands on #7, not landed";
  assert.ok((await line(onMain)).endsWith(`, then on main, ${today}${found}`));
  const older = await line(commit(listThen, own));
  assert.match(older, /^0 #8 same: /u);
  assert.ok(older.endsWith(`, then on #7 at ${listThen.slice(0, 10)}, ${today}${found}`), older);
  const other = commit(base, { "a.ts": "export const a = 9;\n" });
  const gone = { branch: "gone", head: other, closed: 6, timeline: [push(0, [other])] };
  const moved = await line(commit(other, own), { others: { 9: gone } });
  assert.match(moved, /^0 #8 same: /u);
  assert.ok(moved.includes(`, then on #9 at ${other.slice(0, 10)}, ${today}`), moved);
  // (an earlier form of the change, closed by the review, is no base of it)
  const first = commit(base, { "b.ts": A });
  const early = { branch: "early", head: first, closed: 4, timeline: [push(0, [first])] };
  const alone = { above: early, head: commit(base, { "b.ts": A, ...own }) };
  assert.match(await line(commit(first, own), alone), /^0 #8 same: .*, on main \(/u);
  // (the list took a commit of the change after the review: less is left than was read)
  const part = commit(listThen, { "b.ts": A });
  const whole = commit(part, own);
  const grown = { ...list, head: part, timeline: [push(0, [listThen]), push(8, [part])] };
  for (const words of [[], ["--on", "#7"], ["--on", part.slice(0, 12)]])
    assert.match(
      await line(whole, { words, head: whole, above: grown }),
      /^1 #8 DIFFERS: only less than it read: .* b\.ts; /u,
    );
  // (its own head went back to a commit of the one read: that is no base of it)
  const still = { ...list, head: listThen, timeline: [push(0, [listThen])] };
  assert.match(
    await line(whole, { head: part, above: still }),
    /^1 #8 DIFFERS: .*, on #7 at .*; stands on #7, not landed$/u,
  );
  // (two that fit, neither on the other, and a branch without a pull request: `main` counts, and the line asks)
  const second = { branch: "second", head: commit(base, { "d.ts": A }) };
  git("checkout", "-q", "--detach", listNow);
  git("merge", "-q", "--no-edit", second.head);
  const both = commit(git("rev-parse", "HEAD"), own);
  const asked = await line(onMain, { head: both, others: { 9: second } });
  assert.match(
    asked,
    /^1 #8 DIFFERS: .*, on main \(.*; may stand on #\d, #\d, not landed: name which with --on '#\d'$/u,
  );
  branch("loose", other);
  const onLoose = { head: commit(other, own) };
  assert.match(await line(onMain, onLoose), /^1 .*; may stand on loose, .* with --on 'loose'$/u);
  const named = await line(onMain, { ...onLoose, words: ["--on", "loose"] });
  assert.match(named, /^0 #8 same: .*, then on main, now on loose at /u);
  // (a base it does not stand on, and one that is not there)
  assert.match(
    await line(onMain, { words: ["--on", "loose"] }),
    /^2 #8 cannot tell: .* holds nothing of loose as that is now/u,
  );
  await assert.rejects(line(onMain, { words: ["--on", "x"] }), /^Error: x: origin has no such /u);
});

test("where the review names no head, a base is not known or nothing is left to compare, it says that it cannot tell", async (t) => {
  const { commit, main, tell } = fixture(t);
  const base = commit(undefined, { "a.ts": A });
  main(base);
  const parentHead = commit(base, { "a.ts": "export const a = 2;\n" });
  const read = commit(parentHead, { "b.ts": A });
  const parent = { branch: "parent", head: commit(base, { "a.ts": "export const a = 9;\n" }) };
  const child = { base: "parent", branch: "child", head: read, comments: [round(1, read, 5)] };
  const line = async (change, above = parent) => {
    const { status, lines } = await tell(["#8"], { 7: above, 8: { ...child, ...change } });
    assert.equal(status, 2);
    return lines.at(-1);
  };
  assert.equal(await line({ comments: [] }), "#8 cannot tell: no `Review round` comment or review");
  assert.match(
    await line({ comments: [{ body: "Review round 1 (Astra): approve", created_at: at(5) }] }),
    /names no head/u,
  );
  assert.match(await line({ comments: [round(1, "0123456789", 5)] }), /has no commit 0123456789/u);
  // (the parent's head that it was read on is on no record)
  const rebased = commit(parent.head, { "b.ts": A });
  assert.match(
    await line({ head: rebased }),
    /holds no head that its parent is known to have had$/u,
  );
  // (all of it went into its parent)
  const now = commit(read, { "b.ts": "export const b = 2;\n" });
  const known = { ...parent, head: now, timeline: [push(0, [parentHead]), push(9, [now])] };
  assert.match(await line({ head: now }, known), /changes nothing on #7 at /u);
  // (another pull request of the same branch name, opened after the review or closed before this one was)
  assert.match(
    await line({}, { ...known, created: 6 }),
    /^#8 cannot tell: parent, its base, had no /u,
  );
  assert.match(
    await line({ created: 3 }, { ...known, closed: 2 }),
    /^#8 cannot tell: parent, its base, had no /u,
  );
  // (a push the forge's record lacks)
  assert.match(
    await line({ head: rebased }, { ...parent, timeline: [push(0, [parentHead])] }),
    /record of #7's pushes does not end at its head$/u,
  );
});

test("a round posted as a pull request review counts as one in a comment does, the last by its time (Q-880)", async (t) => {
  const { commit, main, tell } = fixture(t);
  const base = commit(undefined, { "a.ts": A });
  main(base);
  const first = commit(base, { "a.ts": "export const a = 2;\n" });
  const head = commit(first, { "a.ts": "export const a = 3;\n" });
  const review = (...given) => {
    const { body, created_at } = round(...given);
    return { id: 1220, state: "COMMENT", body, submitted_at: created_at };
  };
  const line = async (posted) =>
    (await tell(["#7"], { 7: { branch: "topic", head, ...posted } })).lines[0];
  const read = `#7 same: ${head.slice(0, 10)} is the head it read, on main (round 2, Astra: approve)`;
  assert.equal(await line({ reviews: [review(2, head, 5)] }), read);
  assert.equal(await line({ comments: [round(1, first, 1)], reviews: [review(2, head, 5)] }), read);
  assert.equal(await line({ comments: [round(2, head, 5)], reviews: [review(1, first, 1)] }), read);
});

test("without a number, or with another word, it prints its usage", async (t) => {
  const { tell } = fixture(t);
  for (const words of [[], ["topic"], ["#7", "--on"]]) {
    const { status, lines } = await tell(words, {});
    assert.deepEqual([status, lines[0].slice(0, 6)], [2, "usage:"]);
  }
});
