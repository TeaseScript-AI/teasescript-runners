// Speaker declarations and `say as` on the candidate route (#2572): a speaker's member read and its value outside the
// route's positions refused (#4436, #4553), a store through it into its own property refused at the store (#2819), the
// built-in fields' declared values refused at the value where the route does not take them.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import baseTest from "node:test";

import {
  compileProject,
  compileProjectWithBackend,
  type ProjectCompilationResult,
} from "../../../src/compiler.js";
import { BUILT_IN_SPEAKER_PROPERTIES } from "../../../src/speaker-terms.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { SPEAKER_FIELD_KINDS } from "../../../src/type-inference/core/slice-answers.js";
import { answer, differences } from "../../helpers/type-core-answer-pairs.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { answers, answersWithRuns, sitedIn } from "../../helpers/type-core/one-answer.js";
import {
  routedAnswer,
  stated,
  type WrittenRefusal,
} from "../../helpers/type-core-speaker-route.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * A speaker's value outside the route's positions (`SPEAKER_POSITIONS`, #4315) is refused at the value, and a read of its
 * member at the read (#4436); a store through its name (`speakerStore`) into its own property at the target, by any
 * operator, unless an enclosing row refuses first (#2819). A built-in field's declared value is refused where it may not
 * fit it.
 */

type Files = readonly { readonly path: string; readonly source: string }[];

const OPTIONS = { globals: ["hostValue"] };

/** The route's refusal of `files`, or `null` where it compiles. */
function refusal(files: Files): CandidateOutsideSlice | null {
  try {
    compileProjectWithBackend(files, OPTIONS, CORE_BACKEND);
    return null;
  } catch (error) {
    if (error instanceof CandidateOutsideSlice) return error;
    throw error;
  }
}

const main = (source: string): Files => [{ path: "main.tease", source: `${source}\nexit\n` }];

const errors = (result: ProjectCompilationResult): string[] =>
  result.diagnostics
    .filter((diagnostic) => diagnostic.severity === "error")
    .map((diagnostic) => `${diagnostic.code} ${diagnostic.span.start.offset}`)
    .sort();

const DECLARED = "speaker boss {\n  mood: 1\n  tags: [3, 1]\n}\n";

// (each row's pair, stated before either compiler runs: today's plan with no diagnostic, and the candidate's refusal
// with its reason and place: a value, a read or the store's target; a declaration's read of the contextual `speaker`'s
// member is refused at the read, as any speaker's member read is, #4436)
test("a speaker's value is refused where the route does not take it, a member read at the read, a store into its own property at the store, or at an enclosing row that refuses first, for a declared speaker and the player", () => {
  const OWN = "a store into a speaker's own property";
  const USE = "this use of a speaker";
  const MEMBER = "this member or element read";
  const rows: readonly (readonly [Files, WrittenRefusal])[] = [
    [main(`${DECLARED}boss.mood = 2`), { refused: OWN, at: "boss.mood" }],
    [main(`${DECLARED}boss.mood += 1`), { refused: OWN, at: "boss.mood" }],
    [main(`${DECLARED}let s = boss\ns.mood = 2`), { refused: USE, at: "«s».mood" }],
    [
      main('speaker boss {\n  mood: 1\n  other: speaker.mood\n}\nsay as boss "a"'),
      { refused: MEMBER, at: "other: «speaker.mood»" },
    ],
    [main("player.mood = 2"), { refused: OWN, at: "player.mood" }],
    [main("let s = player\ns.mood = 2"), { refused: USE, at: "«s».mood" }],
  ];
  for (const [files, refusal] of rows) {
    const expected = { today: stated(files, []), candidate: stated(files, refusal) };
    const actual = {
      today: answer(() => compileProject(files, OPTIONS), files),
      candidate: routedAnswer(files, OPTIONS),
    };
    assert.deepEqual(differences(expected, actual), [], files[0]!.source);
  }
});

// V30 §37: a property declared in the speaker's block is known at compile time; the route warns that the speaker and
// its list may lack it (#6669), and the script runs on.
test("a declared speaker's list property is sorted and stored into, and the script runs on", () => {
  for (const use of ["boss.tags.sort()", "boss.tags[0] = 2"]) {
    const source = `${DECLARED}${use}\nexit\n`;
    const warned = sitedIn(source, "warning TSV043 «boss.tags»", "warning TSV043 «boss.tags»");
    answersWithRuns(source, { plan: true, diagnostics: warned }, [[null, "halted -"]]);
  }
});

// V30 §37: the copy gives the player each person field the profile has, which the host gave as text or a list of text
test("a copy of the player profile plans with no warning", () => {
  answers("player.copyFrom(playerProfile)\nexit\n", { plan: true, diagnostics: [] });
});

test("a store through `speaker` outside a message gets TSV002", () => {
  // (`speaker.mood = 2` does not parse, a statement starting with `speaker` being a declaration or the setter; through a
  // variable, `speaker` is no value outside a message or a declaration: TSV002)
  for (const set of [`${DECLARED}speaker boss`, "speaker player"]) {
    const files = main(`${set}\nlet s = speaker\ns.mood = 2`);
    const today = compileProject(files, OPTIONS);
    assert.equal(today.plan, null, set);
    const start = files[0]!.source.indexOf("speaker\ns.mood");
    assert.deepEqual(errors(today), [`TSV002 ${start}`], set);
  }
});

/** A value of each kind the slice writes as a literal, the host global, and a load. */
const VALUES: readonly string[] = [
  "2",
  "2.5",
  '"text"',
  "true",
  "null",
  "/a/",
  "1..=2",
  "[1]",
  '["a"]',
  "{v: 1}",
  "hostValue",
  'load "k", default: "text"',
];

test("a built-in field's value the route does not take is refused at the value, and a custom property's never", () => {
  const fields = [...BUILT_IN_SPEAKER_PROPERTIES, "mood"];
  const refusedFields = new Set<string>();
  for (const field of fields)
    for (const value of VALUES) {
      const source = `speaker boss {\n  ${field}: ${value}\n}\nsay as boss "a"`;
      const files = main(source);
      const outside = refusal(files);
      if (outside === null) continue;
      // a refusal of the field rule stands at the value, and only at a built-in field
      if (outside.what !== "this speaker property") continue;
      refusedFields.add(field);
      const start = files[0]!.source.indexOf(value, source.indexOf(field));
      assert.deepEqual(outside.site, { file: 0, start, end: start + value.length }, source);
    }
  // (each built-in field refuses some kind but a colour, which falls back, "Authored colours", and a custom property none)
  assert.deepEqual(
    [...refusedFields].sort(),
    [...BUILT_IN_SPEAKER_PROPERTIES].filter((field) => field !== "color").sort(),
  );
});

/** A literal each built-in field takes: the stop family's fitting control. */
const FITTING: Readonly<Record<string, string>> = {
  displayName: '"Vera"',
  title: '"Vera"',
  shortTitle: '"Vera"',
  firstName: '"Vera"',
  lastName: '"Vera"',
  defaultSaySkippable: "true",
  presentation: '"bubble"',
  bubble: '{background: "#334455"}',
  prose: '{align: "left"}',
  font: '"Georgia"',
  avatar: '"a.jpg"',
  color: '"#336699"',
  alias: '"pet"',
  gender: '"female"',
};

/** The analysis without a stop, stopped by the program's allowance, and stopped by a demand's. */
test("a built-in field's computed misfit is refused and its fitting and external values publish as today's, every value of a colour", () => {
  assert.deepEqual(Object.keys(FITTING).sort(), [...BUILT_IN_SPEAKER_PROPERTIES].sort());
  for (const field of BUILT_IN_SPEAKER_PROPERTIES) {
    const cited = SPEAKER_FIELD_KINDS.get(field)?.check !== null;
    // (a colour the runtime cannot read falls back, V30 §37 "Authored colours": no value of it is a misfit)
    const any = SPEAKER_FIELD_KINDS.get(field)?.takes === "any";
    // (the value, whether the route publishes it: a misfit computed by `otherwise`, which no row but a colour's takes;
    // a literal the row takes; the host global, an unknown of an external origin, admitted with a cited check or for a
    // colour)
    const values: readonly (readonly [string, boolean])[] = [
      ["null otherwise [1]", any],
      [FITTING[field]!, true],
      ["hostValue", cited || any],
    ];
    for (const [value, published] of values) {
      const files = main(`speaker boss {\n  ${field}: ${value}\n}\nsay as boss "a"`);
      const today = compileProject(files, OPTIONS);
      for (const mode of HELD_MODES) {
        const at = `${field}: ${value} [${mode.name}]`;
        let plan: boolean;
        try {
          plan = mode.run(
            () => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND).plan !== null,
          );
        } catch (error) {
          if (!(error instanceof CandidateOutsideSlice)) throw error;
          assert.equal(error.what, "this speaker property", at);
          plan = false;
        }
        // (F): never a plan where today's compiler gives none
        if (today.plan === null) assert.equal(plan, false, at);
        else assert.equal(plan, published, at);
      }
    }
  }
});

test("a built-in field's misfit in a transfer's target file is refused there in every mode, and its fitting twin publishes", () => {
  const target = (value: string): Files => [
    { path: "main.tease", source: 'say "a"\ngoto "part.tease"\n' },
    {
      path: "part.tease",
      source: `speaker boss {\n  displayName: ${value}\n}\nsay as boss "b"\nexit\n`,
    },
  ];
  const refused = target("/a/");
  const start = refused[1]!.source.indexOf("/a/");
  for (const mode of HELD_MODES) {
    const outside = mode.run(() => refusal(refused));
    assert.ok(outside !== null, mode.name);
    assert.equal(outside.what, "this speaker property", mode.name);
    assert.deepEqual(outside.site, { file: 1, start, end: start + 3 }, mode.name);
    assert.notEqual(
      mode.run(() => compileProjectWithBackend(target('"Vera"'), OPTIONS, CORE_BACKEND).plan),
      null,
    );
  }
});

test("the field table names exactly today's built-in speaker properties, and each cited check is a function of its file", () => {
  assert.deepEqual([...SPEAKER_FIELD_KINDS.keys()].sort(), [...BUILT_IN_SPEAKER_PROPERTIES].sort());
  for (const [field, { check }] of SPEAKER_FIELD_KINDS) {
    if (check === null) continue;
    const text = readFileSync(check.file, "utf8");
    assert.match(text, new RegExp(`^(export )?function ${check.function}\\b`, "mu"), field);
  }
});

test("a declaration's alias takes text only, as a store's does: null and 3 are refused, a host value plans", () => {
  // (#4299: an alias is always text; the runtime checks the host's value at setup)
  for (const [value, refused] of [
    ["null", true],
    ["3", true],
    ["hostValue", false],
  ] as const) {
    const files = main(`speaker boss {\n  alias: ${value}\n}\nsay as boss "a"`);
    for (const mode of HELD_MODES)
      assert.equal(
        mode.run(() => refusal(files))?.what,
        refused ? "this speaker property" : undefined,
        `${value} [${mode.name}]`,
      );
  }
});
