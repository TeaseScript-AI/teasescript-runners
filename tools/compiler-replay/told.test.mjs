import assert from "node:assert/strict";
import { test } from "node:test";
import { apartIn, packagesTold, placesText, toldLines } from "./told.mjs";

const at = (line, code, said) => `warning ${code} main.tease:${line}:1 ${said}`;

test("two lists of messages are compared as whole texts, however many stand at one place; only what is left at one place is a message with other words, of one code before another (Q-833)", () => {
  // (the first comparison of the ninth list called these reworded: two at one place, in another order)
  const both = [at(1, "TSV078", "a"), at(1, "TSV043", "b"), at(1, "TSV078", "c")];
  assert.deepEqual(apartIn(both, both.toReversed()), { new: [], gone: [], reworded: [] });
  assert.deepEqual(
    apartIn(
      [...both, at(2, "TSV001", "x"), at(3, "TSV001", "twice"), at(3, "TSV001", "twice")],
      [
        ...both.slice(0, 2),
        at(1, "TSV041", "d"),
        at(1, "TSV078", "c, now"),
        at(3, "TSV001", "twice"),
        at(4, "TSV001", "x"),
      ],
    ),
    {
      new: [at(1, "TSV041", "d"), at(4, "TSV001", "x")],
      gone: [at(2, "TSV001", "x"), at(3, "TSV001", "twice")],
      reworded: [[at(1, "TSV078", "c"), at(1, "TSV078", "c, now")]],
    },
  );
});

test("the packages' messages are counted by code, once whichever modes say them, in all and at each change; the lines hold no text of a package, the file of places every one (Q-833)", () => {
  const entry = (change, fields = {}) => ({
    change,
    new: [],
    gone: [],
    reworded: [],
    ended: null,
    other: false,
    ...fields,
  });
  const run = (modes, ...entries) => ({ modes, unlike: [], at: entries });
  const added = [at(1, "TSV078", "Secret"), at(1, "TSV078", "Secret"), at(2, "TSV043", "Secret")];
  const words = [[at(5, "TSV078", "Secret"), at(5, "TSV041", "Secret too")]];
  const rows = {
    "package a": {
      runs: [
        run(["forward"], entry(null, { new: added }), entry("#2", { new: added })),
        run(
          ["reversed"],
          entry(null, { new: added.slice(1) }),
          entry("#2", { new: added.slice(1) }),
        ),
      ],
    },
    "package b": {
      runs: [
        run(
          ["forward", "reversed"],
          entry(null, { reworded: words, ended: ["plan", "errors"] }),
          entry("#1", { new: [added[0]] }),
          entry("#2", { gone: [added[0]], reworded: words, ended: ["plan", "errors"] }),
        ),
      ],
    },
    "package c": {
      notByChange: "its job had no time left for it",
      runs: [{ ...run(["forward"], entry(null, { other: true })), unlike: ["head"] }],
    },
    "package d": { failed: "its process ended with SIGKILL" },
  };
  const of = packagesTold({ rows, changes: ["#1", "#2"] }, [...Object.keys(rows), "package e"]);
  assert.deepEqual(
    toldLines({ ...of, ask: { list: 2, left: true, by: "the command" }, file: "/w/places.txt" }),
    [
      "errors and warnings: new 3 in 1 package (warning TSV078 2, warning TSV043 1); gone 0; reworded 1 in 1 package (warning TSV078 → warning TSV041 1); 1 compiled otherwise; 1 with the same messages, another span, fix or order",
      "errors and warnings at #1: new 1 in 1 package (warning TSV078 1); gone 0; reworded 0",
      "errors and warnings at #2: new 3 in 1 package (warning TSV078 2, warning TSV043 1); gone 1 in 1 package (warning TSV078 1); reworded 1 in 1 package (warning TSV078 → warning TSV041 1); 1 compiled otherwise",
      "errors and warnings NOT TOLD BY CHANGE of 1: its job had no time left for it: package c",
      "errors and warnings of package a: new warning TSV078 2, warning TSV043 1 at #2",
      "errors and warnings of package b: new warning TSV078 1 at #1; gone warning TSV078 1; reworded warning TSV078 → warning TSV041 1; compiled plan → errors at #2",
      "errors and warnings of package c: the same messages, another span, fix or order",
      "errors and warnings NOT TOLD of 1: its process ended with SIGKILL: package d",
      "errors and warnings NOT TOLD of 1: no line of it: package e",
      "errors and warnings made again otherwise than the run recorded, of 1: package c",
      "errors and warnings by change, of the list's 2 that touch src/, and of those not told (a background command, which queues jobs and waits for them): the command",
      "errors and warnings with their places and words, the packages' own text, so keep it local: /w/places.txt",
    ],
  );
  assert.doesNotMatch(JSON.stringify(of), /Secret|main\.tease/u);
  const [first, ...others] = toldLines(packagesTold({ rows, changes: ["#7"] }, ["package a"]));
  assert.match(first, /^errors and warnings, all at #7, the list's one change to src\/: new 3 /u);
  assert.deepEqual(others.length, 1);
  assert.deepEqual(toldLines(packagesTold({ rows: {}, changes: [] }, [])), []);
  assert.equal(
    placesText([["package b", rows["package b"]]]),
    [
      "package b",
      "  forward; reversed",
      "    base against head, compiled plan → errors",
      `      was ${words[0][0]}`,
      `      is  ${words[0][1]}`,
      "    at #1",
      `      + ${added[0]}`,
      "    at #2, compiled plan → errors",
      `      - ${added[0]}`,
      `      was ${words[0][0]}`,
      `      is  ${words[0][1]}`,
      "",
    ].join("\n"),
  );
});
