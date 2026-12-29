import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";

import { playPackage } from "../../autoplayer/both-sets.js";
import {
  changed,
  copyForPlay,
  directionOf,
  hashOf,
  KINDS_UNSEEN,
  listOf,
  packagesOf,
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
  write("whole/tagged.jpg", Buffer.concat([start, Buffer.from([0xff, 0xe1]), size, part, end]));
  write("whole/beside.png", "a picture");
  write("whole/beside.png.xmp", packet);
  write("whole/other.bmp", "a picture");
  write("whole/bell.mp3", "a sound");
  copyForPlay(join(root, "whole"), join(root, "copy"), new Map());
  const [whole, copy] = await Promise.all(
    ["whole", "copy"].map((name) => new PackageFolder(join(root, name)).scan()),
  );
  assert.deepEqual([copy!.sources, copy!.images], [whole!.sources, whole!.images]);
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
    ],
  );
});

test("tells which finds the older set has too, and lists them without a word of the script", () => {
  const guard = 'if guests == 0 {\n  say "Alone"\n  exit\n}\n';
  const two = (between: string): string =>
    share("").replace(
      "exit\n",
      `${between}let tables = askInteger("How many tables?")\nsay "\${20 / tables}"\nexit\n`,
    );
  const twin = 'say "${20 / tables}"\n';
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
    lacking: { new: share("") },
  };
  for (const [hash, sides] of Object.entries(sets))
    for (const [side, text] of Object.entries(sides)) write(`set/${side}/${hash}/main.tease`, text);
  const checkouts = { new: process.cwd(), old: process.cwd() };
  const options = ["--steps", "300", "--cache", join(root, "cache")];
  const played = Object.keys(sets).map((hash) =>
    playPackage(hash, join(root, "set"), join(root, "out", hash), checkouts, options),
  );
  // How many stores there are follows from the search; none of them may be left out.
  const list = listOf(played, [...Object.keys(sets), "awaited"]).replace(
    /kinds looked at ([1-9]\d*) of \1 stores/u,
    "kinds looked at all stores",
  );
  assert.equal(
    list,
    `8 packages: 6 played, 1 do not compile, 0 unchanged and not played, 0 failed, 1 still to come.
Watches: save looked at 16 of the 16 waits play came to; kinds looked at all stores, into 14 places, 12 of them filled by one line only.
The watch on kinds does not see: ${KINDS_UNSEEN}.
- Compiled in the older set, and no more: \`refused\` TSV001 at line 2
- Still to come: \`awaited\`

**New, or not known to be old: 4**

- \`broken\` crash TSR036 at line 2; seed 1 and 2, 1 inputs; not in the older set
- \`later\` crash TSR036 at line 2; seed 1 and 2, 1 inputs; the older set has one like it, on another line or by another way: look
- \`twin\` crash TSR036 at line 2; seed 1 and 2, 1 inputs; the older set has one like it, on another line or by another way: look
- \`lacking\` crash TSR036 at line 2; seed 1 and 2, 1 inputs; the older set lacks the package

**In the older set too: 3**

- \`both\` crash TSR036 at line 3; seed 1 and 2, 1 inputs; in the older set too
- \`later\` crash TSR036 at line 4; seed 1 and 2, 2 inputs; in the older set too
- \`twin\` crash TSR036 at line 4; seed 1 and 2, 2 inputs; in the older set too

**Percent of the reachable code reached,** and in the older set: \`both\` 100 (100), \`mended\` 100 (100), \`broken\` 100 (100), \`later\` 100 (100), \`twin\` 100 (100), \`lacking\` 100 (none)
`,
  );
});

test("lists a fault of the engine or the compiler apart from the finds about a Tease", () => {
  const find = {
    at: "main.tease:2",
    calledAt: null,
    message: "",
    way: [],
    replayed: true,
    seeds: [1],
    older: "none",
    length: null,
    olderLength: null,
  } as const;
  const list = listOf(
    [
      {
        hash: "tease",
        state: "played",
        files: ["main.tease"],
        refusal: null,
        older: "none",
        percent: 100,
        olderPercent: null,
        unreached: [],
        finds: [
          { ...find, kind: "crash", code: "TSR036" },
          { ...find, kind: "ours", code: "TSR023" },
          { ...find, kind: "broken", code: "RUNTIME", at: null },
          { ...find, kind: "save", code: "SAVE" },
        ],
        watches: [],
        kinds: (["compiler", "outside"] as const).map((about) => ({
          id: about,
          place: "a name of the script",
          about,
          written: null,
          seen: [
            { kind: "number", at: "main.tease:2", visits: 1, plays: 1, way: [], changed: null },
          ],
          seeds: [1],
          older: "none",
        })),
      },
    ],
    ["tease"],
  );
  assert.deepEqual(
    list.split("\n").flatMap((line) => /^\*\*.*: \d+\*\*$|^- `tease` \w+ \w+/u.exec(line) ?? []),
    [
      "**Faults of the engine or the compiler: 3**",
      "- `tease` ours TSR023",
      "- `tease` broken RUNTIME",
      "- `tease` save SAVE",
      "**New, or not known to be old: 1**",
      "- `tease` crash TSR036",
      "**In the older set too: 0**",
      "**Places where the compiler let another kind through: 1**",
      "- `tease` number at",
      "**Places that take whatever comes from outside, with the kinds seen there: 1**",
      "- `tease` number at",
    ],
  );
  assert.doesNotMatch(list, /a name of the script/u);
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
    const played = playPackage(hash, join(root, "once"), out, checkouts, options);
    assert.deepEqual([played.state, played.older], [state, "played"]);
    assert.notEqual(played.olderPercent, 100);
  }
});

test("gives the two directions of one pair their own lists, each with the side it searched", () => {
  const [head, main] = ["1", "2"].map((digit) => ({
    set: "converted-one",
    commit: digit.repeat(40),
  }));
  const packages = { hashes: [hashOf("A Walk")], differing: [] };
  const options = { all: false, seconds: "30" };
  const there = directionOf(head!, main!, packages, options);
  const back = directionOf(main!, head!, packages, options);
  assert.notEqual(there.lists, back.lists);
  assert.match(
    there.head,
    /^Searched: .*1{40}.* seeds 1 and 2 .* 30 seconds.*\nReplayed: .*2{40}/u,
  );
  assert.match(back.head, /^Searched: .*2{40}.*\nReplayed: .*1{40}/u);
});
