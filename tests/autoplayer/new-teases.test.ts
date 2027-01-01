import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";

import { playPackage } from "../../autoplayer/both-sets.js";
import {
  changed,
  hashOf,
  idOf,
  KINDS_UNSEEN,
  layOut,
  NAMES_UNSEEN,
  VALUES_UNSEEN,
  listOf,
  packagesIn,
  packagesOf,
  searchedOf,
  unpack,
} from "../../autoplayer/new-teases.js";
import { PackageFolder } from "../../playground/package-folder.js";

const root = mkdtempSync(join(tmpdir(), "new-teases-"));
after(() => rmSync(root, { recursive: true }));

const write = (path: string, text: string | Uint8Array): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

const share = (guard: string): string =>
  `let guests = askInteger("How many guests?")\n${guard}say "\${12 / guests}"\nexit\n`;
const sidesIn = (folder: string): Record<"new" | "old", string> => ({
  new: join(root, folder, "new"),
  old: join(root, folder, "old"),
});

test("takes the packages with other scripts, and none that is set aside", () => {
  for (const [set, texts] of Object.entries({
    now: { "A Walk": "exit", "A Swim": "wait 1 s\nexit", "A Run": "exit", "A Ride": "exit" },
    before: { "A Walk": "exit", "A Swim": "exit", "A Ride": "wait 1 s\nexit" },
  }))
    for (const [name, text] of Object.entries(texts)) write(`${set}/${name}/main.tease`, text);
  // A picture and the converter's own notes are no script.
  write("now/A Walk/room.jpg", "other");
  write("now/A Walk/.report.json", "{}");
  const list = "A list.\n\n- `A Ride`\n";
  const [now, before] = [
    packagesOf(join(root, "now"), list),
    packagesOf(join(root, "before"), list),
  ];
  assert.deepEqual([...now.keys()].sort(), ["A Walk", "A Swim", "A Run"].map(hashOf).sort());
  assert.deepEqual(changed(now, before).sort(), ["A Swim", "A Run"].map(hashOf).sort());
  for (const other of ["A Ride", "- `A Swim`\n- `A Ride` (asked today)\n"])
    assert.throws(() => packagesOf(join(root, "now"), other), /its form changed/u);
});

test("copies a package so that it compiles as the whole one", async () => {
  const packet =
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:subject><rdf:Bag><rdf:li>garden</rdf:li></rdf:Bag></dc:subject></rdf:Description></rdf:RDF></x:xmpmeta>';
  const part = Buffer.from(`http://ns.adobe.com/xap/1.0/\0${packet}`);
  const size = Buffer.alloc(2);
  size.writeUInt16BE(part.length + 2);
  const [start, end] = [Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xd9])];
  write("whole/main.tease", "exit");
  write("whole/plain.jpg", Buffer.concat([start, end]));
  const tagged = Buffer.concat([start, Buffer.from([0xff, 0xe1]), size, part, end]);
  write("whole/tagged.jpg", tagged);
  write("whole/torn.jpg", tagged.subarray(0, -9));
  write("whole/beside.png", "a picture");
  write("whole/beside.png.xmp", packet);
  write("whole/other.bmp", "a picture");
  write("whole/bell.mp3", "a sound");
  const packages = new Map([["hash", join(root, "whole")]]);
  // Both sets have each image as one file.
  const packs = layOut(join(root, "runs"), ["hash"], { now: packages, before: packages });
  assert.deepEqual(packagesIn(packs), ["hash"]);
  unpack(packs, ["hash"], join(root, "job"));
  const [whole, ...copies] = await Promise.all(
    ["whole", "job/now/hash", "job/before/hash"].map((name) =>
      new PackageFolder(join(root, name)).scan(),
    ),
  );
  for (const copy of copies)
    assert.deepEqual([copy.sources, copy.images], [whole!.sources, whole!.images]);
  assert.deepEqual(
    whole!.images.map(({ path, keywords, tagsProblem }) => [
      path,
      keywords,
      tagsProblem === undefined,
    ]),
    [
      ["beside.png", ["garden"], true],
      ["other.bmp", [], false],
      ["plain.jpg", [], true],
      ["tagged.jpg", ["garden"], true],
      ["torn.jpg", [], false],
    ],
  );
  const torn = whole!.images.find(({ path }) => path === "torn.jpg");
  assert.doesNotMatch(torn!.tagsProblem!, /changed a moment ago/u);
});

test("tells which finds the older set has too, and lists them without a word of the script", () => {
  const guard = 'if guests == 0 {\n  say "Alone"\n  exit\n}\n';
  const two = (between: string): string =>
    share("").replace(
      "exit\n",
      `${between}let tables = askInteger("How many tables?")\nsay "\${20 / tables}"\nexit\n`,
    );
  const twin = 'say "${20 / tables}"\n';
  const arms = (left: boolean, first: string): string =>
    `let left = ${left}\nlet tables = 0\nif left {\n  ${first}} else {\n  ${twin}}\nexit\n`;
  const sets: Record<string, Partial<Record<"new" | "old", string>>> = {
    both: { new: `say "Hello"\n${share("")}`, old: share("") },
    mended: { new: share(guard), old: share("") },
    broken: { new: share(""), old: share(guard) },
    // The same crash later in both sets is not the new one, on a line that reads the same or not.
    later: { new: two(""), old: two("").replace('say "${12 / guests}"\n', "") },
    twin: {
      new: `let tables = askInteger("How many chairs?")\n${twin}${two("").split("\n").slice(2).join("\n").replace("let tables", "tables")}`,
      old: `let tables = askInteger("How many chairs?")\n${two("").split("\n").slice(2).join("\n").replace("let tables", "tables")}`,
    },
    refused: { new: share("let guests = 3\n"), old: share(guard) },
    // No answer tells the two lines apart, and the other one crashes.
    lookalike: { new: arms(true, twin), old: arms(false, 'say "Okay"\n') },
    lacking: { new: share("") },
  };
  for (const [hash, sides] of Object.entries(sets))
    for (const [side, text] of Object.entries(sides)) write(`set/${side}/${hash}/main.tease`, text);
  const checkouts = { new: process.cwd(), old: process.cwd() };
  const options = ["--steps", "300", "--cache", join(root, "cache")];
  const played = Object.keys(sets).map((hash) =>
    playPackage(hash, sidesIn("set"), join(root, "out", hash), checkouts, options),
  );
  // How many stores and values there are follows from the search; none of the stores may be left out.
  const list = listOf(played)
    .replace(/kinds looked at ([1-9]\d*) of \1 stores/u, "kinds looked at all stores")
    .replace(/values looked at [1-9]\d* values/u, "values looked at values");
  assert.equal(
    list,
    `Without a failure: 7 played, 1 that do not compile, 0 unchanged and not played.
Watches: save looked at 16 of the 16 waits play came to; kinds looked at all stores, into 18 places, 16 of them filled by one line only; values looked at values of 72 expressions, 0 of them the compiler's own and 0 of a kind it does not know; names counted 0 reads that found nothing under their name, and could not keep the name of 0; each seed by itself, JSON needed its default every time at 0 lines.
The watch on kinds does not see: ${KINDS_UNSEEN}.
The watch on values does not see: ${VALUES_UNSEEN}.
The watch on names does not see: ${NAMES_UNSEEN}.
- Compiled in the older set, and no more: \`refused\` TSV001 at line 2

**New, or not known to be old: 6**

- \`broken\` crash TSR036 at line 2; seed 1 and 2, 1 inputs; its way does not lead to it in the older set
- \`later\` crash TSR036 at line 2; seed 1 and 2, 1 inputs; its way does not lead to it in the older set
- \`twin\` crash TSR036 at line 2; seed 1 and 2, 1 inputs; the older set has one like it, on another line or by another way: look
- \`twin\` crash TSR036 at line 4; seed 1 and 2, 2 inputs; the older set has one like it, on another line or by another way: look
- \`lookalike\` crash TSR036 at line 4; seed 1 and 2, 0 inputs; the older set has one like it, on another line or by another way: look
- \`lacking\` crash TSR036 at line 2; seed 1 and 2, 1 inputs; the older set lacks the package

**In the older set too: 2**

- \`both\` crash TSR036 at line 3; seed 1 and 2, 1 inputs; in the older set too
- \`later\` crash TSR036 at line 4; seed 1 and 2, 2 inputs; in the older set too

**Percent of the reachable code reached,** and in the older set: \`both\` 100 (100), \`mended\` 100 (100), \`broken\` 100 (100), \`later\` 100 (100), \`twin\` 100 (100), \`lookalike\` 100 (100), with all 62.5 (71.4), \`lacking\` 100 (none)

Since #9339 a default that no call leaves out does not count as reachable, so a percent can differ from one by an older commit though GOD played the same (#9565 lists the packages). GOD keeps what it cannot rule out: it takes each call of a file to come back, even of one that always crashes or exits (#9579).

The percent leaves out code that stands only behind a crash no session got past, but not in a play by a commit from before #9339. "With all" counts every reachable instruction on both sides. Equal percentages can come from different plays: compare the finds and reports before attributing a difference to the measure alone.
`,
  );
});

test("says of the older set what it did with the way that is told, and with no other", () => {
  // The two seeds go on and then choose A and B.
  const ask = 'showButton "Go"\nshowButton "Go"\nlet answer = askChoice "A", "B"\n';
  const crash = 'let guests = 0\nsay "${12 / guests}"\nexit\n';
  const gate = (is: boolean): string => `let gate = ${is}\nif gate { showButton "Go" }\n${crash}`;
  const without = (answer: string): string => `${ask}if answer == "${answer}" { exit }\n${crash}`;
  const sets = {
    "without its question": [gate(true), gate(false)],
    "not after A": [ask + crash, without("A")],
    "not after B": [ask + crash, without("B")],
  };
  const checkouts = { new: process.cwd(), old: process.cwd() };
  const options = ["--steps", "1", "--cache", join(root, "cache")];
  const older = Object.entries(sets).map(([hash, texts]) => {
    for (const [at, side] of ["new", "old"].entries())
      write(`told/${side}/${hash}/main.tease`, texts[at]!);
    const out = join(root, "told-out", hash);
    const { finds } = playPackage(hash, sidesIn("told"), out, checkouts, options);
    return [hash, ...finds.map(({ way, older }) => [way.at(-1), older])];
  });
  assert.deepEqual(older, [
    ["without its question", ['press "Go"', "like"]],
    ["not after A", ['choose "A"', "like"]],
    ["not after B", ['choose "A"', "same"]],
  ]);
});

test("lists a fault of the engine or the compiler apart from the finds about a Tease", () => {
  const find = {
    at: "main.tease:2",
    calledAt: null,
    message: "",
    way: [],
    replayed: true,
    fault: "one",
    seeds: [1],
    older: "none",
    length: null,
    olderLength: null,
  } as const;
  const played: Parameters<typeof listOf>[0] = [
    {
      hash: "tease",
      state: "played",
      failed: [],
      files: ["main.tease"],
      refusal: null,
      older: "none",
      percent: 100,
      olderPercent: null,
      withAll: 100,
      olderWithAll: null,
      unreached: [],
      finds: [
        { ...find, kind: "crash", code: "TSR036" },
        { ...find, kind: "ours", code: "TSR023", fault: "other" },
        { ...find, kind: "broken", code: "RUNTIME", at: null },
        { ...find, kind: "save", code: "SAVE" },
        {
          ...find,
          kind: "value",
          code: "VALUE",
          changed: { at: "main.tease:1", part: ".secret", kind: "string", value: '"red"' },
        },
      ],
      watches: [],
      names: ["a name of the script", "another"].map((name) => ({
        holder: "save",
        name,
        at: ["main.tease:2"],
        near: null,
        seeds: [1],
        older: "none",
      })),
      namesUnsure: 0,
      kinds: (["compiler", "outside"] as const).map((about) => ({
        id: about,
        place: "a name of the script",
        about,
        written: null,
        seen: [{ kind: "number", at: "main.tease:2", visits: 1, plays: 1, way: [], changed: null }],
        seeds: [1],
        older: "none",
      })),
    },
  ];
  const list = listOf(played);
  assert.deepEqual(
    list.split("\n").flatMap((line) => /^\*\*.*: \d+\*\*$|^- `tease` \w+ \w+/u.exec(line) ?? []),
    [
      "**Faults of the engine or the compiler: 4**",
      "- `tease` ours TSR023",
      "- `tease` broken RUNTIME",
      "- `tease` save SAVE",
      "- `tease` value VALUE",
      "**New, or not known to be old: 1**",
      "- `tease` crash TSR036",
      "**In the older set too: 0**",
      "**Places where the compiler let another kind through: 1**",
      "- `tease` number at",
      "**Places that take whatever comes from outside, with the kinds seen there: 1**",
      "- `tease` number at",
      "**Names that the script asked for and that no play ever held: 2**",
      "- `tease` 2 in",
    ],
  );
  assert.doesNotMatch(list, /a name of the script/u);
  assert.match(list, /VALUE at line 2 \(after GOD put "red" into a part of what line 1 reads\)/u);
  assert.doesNotMatch(list, /secret/u);
  const ids = ["other", "lacking", "kinds outside"].map((fault) => idOf("tease", fault));
  const named = listOf(played, false, ids).split("**The finds you named: 3**\n\n")[1]!;
  assert.equal(
    named.split("\n\n")[0],
    `- ${ids[0]}: \`tease\` ours TSR023 at line 2; seed 1, 0 inputs; the older set lacks the package
- ${ids[1]}: this search did not find it, so not known
- ${ids[2]}: \`tease\` number at line 2; seed 1; the older set lacks the package`,
  );
});

test("sees whether a package compiles with the options it was given", () => {
  const checkouts = { new: process.cwd(), old: process.cwd() };
  // With `--seconds 0` a play stops at the first question. Dropping the options lets it answer (#9173).
  const options = ["--cache", join(root, "cache"), "--seconds", "0"];
  for (const [hash, text, state] of [
    ["same", share(""), "unchanged"],
    ["stopped", share("let guests = 3\n"), "refused"],
  ] as const) {
    write(`once/new/${hash}/main.tease`, text);
    write(`once/old/${hash}/main.tease`, share(""));
    const out = join(root, "once/out", hash);
    const played = playPackage(hash, sidesIn("once"), out, checkouts, options);
    const { older, failed, finds } = played;
    assert.deepEqual([played.state, older, failed, finds], [state, "played", [], []]);
    assert.notEqual(played.olderPercent, 100);
  }
});

test("says which side was searched, and with which seeds and seconds", () => {
  const [head, main] = ["1", "2"].map((digit) => ({
    set: "converted-one",
    commit: digit.repeat(40),
  }));
  assert.match(
    searchedOf(head!, main!, "30"),
    /^Searched: .*1{40}.* seeds 1 and 2 .* 30 seconds.*\nReplayed: .*2{40}/u,
  );
});

test("names each play that failed, and keeps what the others found", () => {
  /** This autoplayer, whose plays into one of `outs` fail after they wrote their report. */
  const failing = (...outs: readonly string[]): string => {
    const name = `failing-${outs.join("-")}`;
    write(
      `${name}/dist/autoplayer/play.js`,
      `const { basename } = require("node:path");
      const given = process.argv.slice(2);
      const out = given[given.indexOf("--out") + 1];
      const real = ${JSON.stringify(join(process.cwd(), "dist/autoplayer/play.js"))};
      const { status } = require("node:child_process").spawnSync(process.execPath, [real, ...given], { stdio: "inherit" });
      require("node:fs").writeFileSync(out + ".given", given.join(" "));
      process.exit(${JSON.stringify(outs)}.includes(basename(out)) ? 1 : status);`,
    );
    return join(root, name);
  };
  for (const [side, text] of Object.entries({ new: `say "Hello"\n${share("")}`, old: share("") }))
    write(`failed/${side}/differs/main.tease`, text);
  for (const side of ["new", "old"]) write(`failed/${side}/same/main.tease`, share(""));
  const options = ["--steps", "300", "--cache", join(root, "cache")];
  const play = (hash: string, ...outs: readonly string[]) => {
    const out = mkdtempSync(join(root, "failed-out-"));
    const checkouts = { new: failing(...outs), old: failing(...outs) };
    const { state, failed, finds } = playPackage(hash, sidesIn("failed"), out, checkouts, options);
    const told = finds.map(({ seeds, older }) => `${seeds.join(" ")} ${older}`);
    return { out, result: [state, failed, told] };
  };
  const [one, two] = ["the new set with seed 1", "the new set with seed 2"];
  for (const [out, name] of [
    ["compiles-old", "whether the older set compiles"],
    ["compiles-new", "whether the new set compiles"],
  ] as const)
    assert.deepEqual(play("same", out).result, ["played", [name], ["1 2 same"]]);
  const { out, result } = play("differs", "new-1");
  assert.deepEqual(result, ["played", [one], ["2 same"]]);
  // The older set gets no way of a play that failed.
  const given = readFileSync(join(out, "old.given"), "utf8");
  assert.deepEqual(
    ["new-1", "new-2"].map((name) => given.includes(join(out, name))),
    [false, true],
  );
  assert.deepEqual(play("differs", "new-1", "new-2").result, ["failed", [one, two], []]);
  assert.deepEqual(play("differs", "old").result, ["played", ["the older set"], ["1 2 failed"]]);
});
