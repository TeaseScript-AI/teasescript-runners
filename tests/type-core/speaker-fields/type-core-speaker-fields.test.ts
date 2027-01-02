// A speaker's own fields are declared in its block only, so an access through anything that holds a speaker reaches that
// person's field and adds none (V30 §37, §15; ADR 0021 rules 1.2, 1.4 and 1.9, a speaker being an object kept by
// reference). Each row gives the route's one answer in every held mode and, for a plan, what each run says or stops at.

import assert from "node:assert/strict";
import baseTest from "node:test";

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { skipping } from "../../helpers/core-refusals.js";
import { spanIn } from "../../helpers/type-core-answer-pairs.js";
import { firstStop, saidTexts } from "../../helpers/type-core/emitted-build.js";
import { answers, routed, sitedIn } from "../../helpers/type-core/one-answer.js";

const test = skipping(baseTest, import.meta.url);

/** What a run with a host value says, or `code@line` of its stop as the last entry. */
type Run = readonly [SerializableRuntimeValue, ...string[]];

interface Row {
  readonly name: string;
  readonly source: readonly string[];
  /** Its warnings, or its errors where it has no runs, each `severity code site`. */
  readonly diagnostics?: readonly string[];
  readonly runs?: readonly Run[];
  /** The place of the refusal that stands where the analysis cannot tell whose field, or of which type, is meant. */
  readonly refused?: string;
}

const BOTH = ["speaker vera { points: 0 }", "speaker anna { points: 0 }"];
const EITHER = ["let lead = vera", "if hostValue == 1 { lead = anna }"];
const SHOWN = 'say "${vera.points} ${anna.points}", instant';

const ROWS: readonly Row[] = [
  {
    name: "a speaker that a call's argument brings",
    source: [...BOTH, "function praise(who) { who.points = 1 }", "praise(anna)", SHOWN],
    runs: [[0, "0 1"]],
  },
  {
    name: "the speaker a variable holds last",
    source: [...BOTH, "let lead = anna", "lead = vera", "lead.points = 1", SHOWN],
    runs: [[0, "1 0"]],
  },
  {
    name: "a store through either of two speakers, whose value brings one's type into the other's",
    source: [
      "speaker vera { items: [] }",
      "speaker anna { items: [1] }",
      ...EITHER,
      'lead.items += ["x"]',
    ],
    refused: "«lead».items",
  },
  {
    name: "a compound store that joins a number and a text",
    source: ["speaker vera { points: 0 }", 'vera.points += "x"'],
    diagnostics: ['error TSV043 «vera.points += "x"»'],
  },
  {
    name: "a variable given another speaker, which its own stores leave at that one",
    source: [
      'speaker anna { firstName: "Anna" }',
      "speaker vera { points: 0 }",
      "let lead = anna",
      "lead = vera",
      "lead.points += 1",
      "lead.points += 1",
      "say vera.points, instant",
    ],
    runs: [[0, "2"]],
  },
  {
    name: "a speaker whose block lacks the field",
    source: [
      "speaker vera { points: 0 }",
      'speaker anna { firstName: "Anna" }',
      "let lead = anna",
      "lead.points = 1",
      'say "${lead.points}"',
    ],
    diagnostics: ["error TSV043 «lead.points» =", "error TSV043 «lead.points»}"],
  },
  {
    name: "a field read where no speaker's block declares any",
    source: ["speaker vera {}", "let lead = vera", "say lead.points, instant"],
    diagnostics: ["error TSV043 «lead.points»"],
  },
  {
    name: "one of two speakers whose block lacks it, where the run stops and adds nothing",
    source: [
      "speaker vera { points: 0 }",
      "speaker anna {}",
      ...EITHER,
      "lead.points = 1",
      "say vera.points, instant",
    ],
    diagnostics: ["warning TSV043 «lead.points»"],
    runs: [
      [0, "1"],
      [1, "TSR017@5"],
    ],
  },
  {
    name: "a store and a read by name of a field no block declares",
    source: ["speaker vera { points: 0 }", "vera.score = 1", "let n = vera.pionts"],
    diagnostics: ["error TSV043 «vera.score»", "error TSV043 «vera.pionts»"],
  },
  {
    name: "a read through either of two speakers, one of whose fields is null",
    source: [
      "speaker vera { note: null }",
      'speaker anna { note: "Hi" }',
      ...EITHER,
      "say lead.note.length, instant",
    ],
    diagnostics: ["warning TSV043 «lead.note».length"],
    runs: [
      [0, "TSR017@5"],
      [1, "2"],
    ],
  },
  {
    name: "a read through either of two speakers, both of whose fields are null",
    source: [
      "speaker vera { note: null }",
      "speaker anna { note: null }",
      ...EITHER,
      "say lead.note.length, instant",
    ],
    diagnostics: ["error TSV043 «lead.note».length"],
  },
  {
    name: "a read of a whole number beside a number",
    source: [
      "speaker vera { level: 1 }",
      "speaker anna { level: 2.5 }",
      ...EITHER,
      "say lead.level + 1, instant",
    ],
    diagnostics: ["warning TSV043 «lead.level» + 1"],
    runs: [
      [0, "2"],
      [1, "3.5"],
    ],
  },
  {
    name: "a role that may hold the player",
    source: [
      "speaker vera { points: 0 }",
      "let lead = vera",
      "if hostValue == 1 { lead = player }",
      "say lead.points + 1, instant",
    ],
    diagnostics: ["warning TSV043 «lead.points» + 1", "warning TSV043 «lead.points» + 1"],
    runs: [
      [0, "1"],
      [1, "TSR017@4"],
    ],
  },
  {
    name: "a role that may hold a value from outside",
    source: [
      "speaker vera { points: 0 }",
      "let lead = vera",
      "if hostValue == 1 { lead = hostValue }",
      "say lead.points + 1, instant",
    ],
    diagnostics: [
      "warning TSV041 lead = «hostValue»",
      "warning TSV043 «lead.points» + 1",
      "warning TSV043 «lead.points» + 1",
      "warning TSV043 «lead.points» + 1",
    ],
    runs: [
      [0, "1"],
      [1, "TSR058@3"],
    ],
  },
  {
    name: "a speaker the script puts into outside data, whose field a store may then have changed",
    source: [
      "speaker vera { points: 1 }",
      "let seats = hostValue",
      "seats[0] = vera",
      'for who in seats { who.points = "x" }',
      "let n: integer = vera.points",
    ],
    diagnostics: [
      "warning TSV043 «seats»[0]",
      "warning TSV012 in «seats»",
      "warning TSV043 «who.points» =",
      "warning TSV041 = «vera.points»",
    ],
    runs: [[{ kind: "list", items: [1] }, "TSR058@5"]],
  },
  {
    name: "a role that may be null",
    source: [
      "speaker vera { points: 0 }",
      "let lead = vera",
      "if hostValue == 1 { lead = null }",
      "lead.points = 1",
    ],
    diagnostics: ["error TSV043 «lead.points»"],
  },
  {
    name: "a speaker that a field holds, whose own field a store may then have changed",
    source: [
      "speaker anna { points: 0 }",
      "speaker vera { friend: anna }",
      "vera.friend.points = 1",
      "say anna.points + 1, instant",
    ],
    diagnostics: ["warning TSV043 «vera.friend.points»", "warning TSV043 «anna.points» + 1"],
    runs: [[0, "2"]],
  },
  {
    name: "a field tested through a role and read by name",
    source: [
      "speaker vera { mood: null }",
      'if hostValue == 1 { vera.mood = "calm" }',
      "let lead = vera",
      "if lead.mood != null { say vera.mood.length, instant }",
    ],
    runs: [[0], [1, "4"]],
  },
  {
    name: "a field tested through a role, and no longer after the role moves",
    source: [
      'speaker vera { mood: "calm" }',
      "speaker anna { mood: null }",
      "let lead = vera",
      "if lead.mood != null {",
      "  say lead.mood.length, instant",
      "  lead = anna",
      "  say lead.mood.length + 1, instant",
      "}",
    ],
    diagnostics: ["error TSV043 «lead.mood.length» + 1"],
  },
  {
    name: "a field tested through either of two speakers, neither of whom has it yet",
    source: [
      "speaker vera { mood: null }",
      "speaker anna { mood: null }",
      ...EITHER,
      "if lead.mood != null { say lead.mood.length, instant }",
    ],
    diagnostics: ["warning TSV043 «lead.mood.length»"],
    runs: [[0]],
  },
  {
    name: "a part of a field through a role",
    source: [
      "speaker vera { items: [1] }",
      "let lead = vera",
      "lead.items.add(2)",
      "lead.items[0] = 5",
      "say vera.items[0] + vera.items.length, instant",
    ],
    runs: [[0, "7"]],
  },
  {
    name: "a part stored through either of two speakers, whose reads keep their check",
    source: [
      "speaker vera { items: [1] }",
      "speaker anna { items: [1] }",
      ...EITHER,
      'lead.items[0] = "x"',
      "say vera.items[0] + 1, instant",
    ],
    diagnostics: [
      "warning TSV043 «lead.items»[0]",
      "warning TSV043 «lead.items[0]»",
      "warning TSV043 «vera.items[0]» + 1",
      "warning TSV043 «vera.items[0]» + 1",
    ],
    runs: [
      [0, "TSR009@6"],
      [1, "2"],
    ],
  },
  {
    name: "a block's read of its own earlier field, and of a later one",
    source: [
      "speaker vera {",
      "  points: 2",
      "  double: speaker.points * 2",
      "}",
      "speaker anna {",
      "  early: speaker.late",
      "  late: 1",
      "}",
    ],
    diagnostics: ["error TSV043 «speaker.late»"],
  },
  {
    name: "a block's read of its own later field through a value, which stops at the start",
    source: ["speaker vera {", "  early: [vera][0].late", "  late: 1", "}"],
    diagnostics: ["warning TSV043 «[vera][0].late»"],
    runs: [[0, "TSR017@2"]],
  },
  {
    name: "a built-in field through a role",
    source: [
      'speaker vera { alias: "V" }',
      'speaker anna { alias: "A" }',
      ...EITHER,
      'lead.alias = "B"',
      "lead.alias = 3",
    ],
    diagnostics: ["error TSV043 lead.alias = «3»"],
  },
  // (a built-in field, V30 §37: its type, and whether each way to the read, some way or none gives it, #6576)
  {
    name: "built-in fields that every way gives, each of its own type",
    source: [
      'speaker vera { firstName: "Vera"\ngender: "female"\npetNames: ["pet"]\ntitle: 3 }',
      "let name: string = vera.firstName",
      "let term: string = vera.heShe",
      "let pet: string = vera.petNames[0]",
      "let title: integer = vera.title",
      "let shown: string = vera.displayName",
      'say "${name} ${term} ${pet} ${title + 1} [${vera.alias}] ${shown}", instant',
    ],
    runs: [[0, "Vera she pet 4 [] 3 Vera"]],
  },
  {
    name: "a built-in field whose store does not fit its use",
    source: ["speaker vera { title: 3 }", "let title: string = vera.title"],
    diagnostics: ["error TSV041 = «vera.title»"],
  },
  {
    name: "a display name that the name's parts give, which is text",
    source: ['speaker vera { firstName: "Vera" }', "let shown: integer = vera.displayName"],
    diagnostics: ["error TSV041 = «vera.displayName»"],
  },
  {
    name: "a display name whose part a store through a speaker the analysis cannot name may give",
    source: [
      "speaker vera {}",
      "speaker anna { friend: vera }",
      'anna.friend.firstName = "Dee"',
      "let shown: integer = vera.displayName",
    ],
    diagnostics: ["warning TSV043 «anna.friend.firstName»", "error TSV041 = «vera.displayName»"],
  },
  {
    name: "a field that outside data is stored into only after the read",
    source: [
      "show()",
      "player.title = hostValue",
      "show()",
      "function show { let title: string = player.title }",
    ],
    diagnostics: [
      "warning TSV043 «hostValue»",
      "warning TSV041 = «player.title»",
      "warning TSV043 = «player.title»",
    ],
    runs: [[0, "TSR017@4"]],
  },
  {
    name: "a field that no way gives before the read, and outside data later",
    source: [
      "show()",
      "player.title = hostValue",
      "function show { let title: string = player.title }",
    ],
    diagnostics: ["warning TSV043 «hostValue»", "error TSV043 = player.«title»"],
  },
  {
    name: "the default speaker, in a script that names no speaker's field",
    source: ["if hostValue == 1 { speaker player }", 'say "${speaker.alias}", instant'],
    diagnostics: ["warning TSV043 ${«speaker».alias"],
    runs: [
      [1, ""],
      [2, "TSR071@2"],
    ],
  },
  {
    name: "a built-in field whose type differs by the speaker a variable may hold",
    source: [
      "speaker vera { title: 3 }",
      'speaker anna { title: "Dr" }',
      ...EITHER,
      "let title: string = lead.title",
      "say title, instant",
    ],
    diagnostics: ["warning TSV041 = «lead.title»"],
    runs: [
      [0, "TSR058@5"],
      [1, "Dr"],
    ],
  },
  {
    name: "a title tested for a number through either of two speakers, whose titles are text",
    source: [
      'speaker vera { title: "Dr" }',
      'speaker anna { title: "Ms" }',
      ...EITHER,
      "if lead.title is integer { let rank: integer = lead.title }",
    ],
    diagnostics: ["warning TSV041 = «lead.title»"],
    runs: [[0]],
  },
  {
    name: "a display name that a part gives, tested for a number",
    source: [
      'speaker vera { firstName: "Vera" }',
      "if vera.displayName is integer { let rank: integer = vera.displayName }",
    ],
    diagnostics: ["warning TSV041 = «vera.displayName»"],
    runs: [[0]],
  },
  {
    name: "a title that a store through a speaker the analysis cannot name may write",
    source: [
      'speaker vera { title: "Dr" }',
      "speaker anna { friend: vera }",
      "anna.friend.title = 3",
      "let title: string = vera.title",
    ],
    diagnostics: [
      "warning TSV043 «anna.friend.title»",
      "warning TSV041 = «vera.title»",
      "warning TSV043 = «vera.title»",
    ],
    runs: [[0, "TSR058@4"]],
  },
  {
    name: "the player's field where the player is the default speaker",
    source: ['player.firstName = "Al"', "speaker player", 'say "${speaker.firstName}", instant'],
    runs: [[0, "Al"]],
  },
  {
    name: "a built-in field that one way gives",
    source: ['if hostValue == 1 { player.firstName = "Al" }', 'say "${player.firstName}", instant'],
    diagnostics: ["warning TSV043 «player.firstName»}"],
    runs: [
      [1, "Al"],
      [0, "TSR017@2"],
    ],
  },
  {
    name: "a built-in field that no way gives",
    source: ['say "${player.firstName}", instant'],
    diagnostics: ["error TSV043 player.«firstName»"],
  },
  {
    name: "a built-in field that one of the speakers a variable may hold lacks",
    source: [
      'speaker vera { firstName: "Vera"\ntitle: "Dr" }',
      'speaker anna { firstName: "Anna" }',
      ...EITHER,
      'say "${lead.firstName}", instant',
      'say "${lead.title}", instant',
    ],
    diagnostics: ["warning TSV043 «lead.title»"],
    runs: [
      [0, "Vera", "Dr"],
      [1, "Anna", "TSR017@7"],
    ],
  },
  {
    name: "outside data in a title, whose read keeps the check, and in a term, whose store makes it",
    source: [
      "speaker vera {}",
      "vera.title = hostValue",
      "let title: string = vera.title",
      "vera.heShe = hostValue",
      "let term: string = vera.heShe",
      'say "${title} ${vera.title} ${term}", instant',
    ],
    diagnostics: [
      "warning TSV043 vera.title = «hostValue»",
      "warning TSV041 = «vera.title»",
      "warning TSV043 vera.heShe = «hostValue»",
    ],
    runs: [
      ["x", "x x x"],
      [3, "TSR058@3"],
    ],
  },
  {
    name: "outside data in an element of a name list, whose store checks it",
    source: [
      'speaker vera { petNames: ["pet"] }',
      "vera.petNames[0] = hostValue",
      "let pet: string = vera.petNames[0]",
      "say pet, instant",
    ],
    diagnostics: ["warning TSV043 vera.petNames[0] = «hostValue»"],
    runs: [
      ["dear", "dear"],
      [3, "TSR058@2"],
    ],
  },
  {
    name: "a colour from outside in a look, read into a whole number",
    source: [
      "speaker vera {}",
      "vera.bubble = { color: hostValue }",
      "let n: integer = vera.bubble.color",
      "say n, instant",
    ],
    diagnostics: [
      "warning TSV043 = «vera.bubble».color",
      "warning TSV041 = «vera.bubble.color»",
      "warning TSV043 = «vera.bubble.color»",
    ],
    runs: [
      ["blue", "TSR058@3"],
      [3, "3"],
    ],
  },
  {
    name: "a look that a function gives in either of two colours, read into a whole number",
    source: [
      "speaker vera {}",
      "function dress(c) { vera.prose = { color: c } }",
      'dress("red")',
      'dress("blue")',
      "let n: integer = vera.prose.color",
    ],
    diagnostics: [
      "warning TSV043 = «vera.prose».color",
      "warning TSV041 = «vera.prose.color»",
      "warning TSV043 = «vera.prose.color»",
    ],
    runs: [[0, "TSR058@5"]],
  },
  {
    name: "a whole number in an element of a name list",
    source: ['speaker vera { petNames: ["pet"] }', "vera.petNames[0] = 3"],
    diagnostics: ["error TSV043 vera.petNames[0] = «3»"],
  },
  {
    name: "a font that a function changes, which no store makes null",
    source: [
      'speaker vera { font: "Georgia" }',
      'function change { vera.font = "Arial" }',
      "change()",
      "let font: string = vera.font",
      "say font, instant",
    ],
    runs: [[0, "Arial"]],
  },
  {
    name: "a term whose gender comes from outside",
    source: [
      'speaker vera { gender: "male" }',
      "vera.gender = hostValue",
      "say vera.heShe, instant",
    ],
    diagnostics: ["warning TSV043 «hostValue»", "warning TSV043 «vera.heShe»"],
    runs: [
      ["female", "she"],
      ["other", "TSR017@3"],
    ],
  },
  {
    name: "the field of the speaker a message began with",
    source: [
      'speaker vera { title: "Dr" }',
      'speaker anna { firstName: "Anna" }',
      'function change { speaker anna\nreturn "x" }',
      "speaker vera",
      'say "${change()} ${speaker.title}", instant',
    ],
    runs: [[0, "x Dr"]],
  },
  {
    name: "a start value that holds outside data beside a known kind, whose reads keep their check",
    source: ["speaker vera { tags: [7, hostValue] }", "say vera.tags[1] + 1, instant"],
    diagnostics: [
      "warning TSV041 «hostValue»",
      "warning TSV043 «vera.tags»[1]",
      "warning TSV043 «vera.tags[1]» + 1",
    ],
    runs: [
      [1, "2"],
      ["x", "TSR058@1"],
    ],
  },
  {
    name: "a start value that calculates with outside data beside one of the same kind",
    source: ["speaker vera { points: [hostValue + 1, 2] }", "say vera.points[0], instant"],
    diagnostics: [
      "warning TSV043 «hostValue»",
      "warning TSV041 «hostValue + 1»",
      "warning TSV043 «vera.points[0]»",
    ],
    runs: [
      [1, "2"],
      ["x", "TSR009@1"],
    ],
  },
  {
    name: "a start value that calls a function",
    source: ["function one { return 1 }", "speaker vera { points: one() }"],
    diagnostics: ["error TSV055 «one()»"],
  },
  {
    name: "a start value that copies a typed list with outside data, which the global checks, unlike a later store",
    source: [
      "global prices: list[number] = [1, hostValue]",
      "speaker shop { prices: prices }",
      "global copy = prices",
      "shop.prices = prices",
      "say shop.prices[1], instant",
    ],
    diagnostics: [
      "warning TSV041 «hostValue»",
      "warning TSV041 copy = «prices»",
      "warning TSV041 shop.prices = «prices»",
    ],
    runs: [
      [2.5, "2.5"],
      ["x", "TSR058@1"],
    ],
  },
];

for (const { name, source: lines, diagnostics = [], runs, refused } of ROWS)
  test(`an access to a speaker's field: ${name}`, () => {
    const source = `${lines.join("\n")}\nexit\n`;
    if (refused !== undefined) {
      const at = spanIn(source, refused).start;
      assert.deepEqual(routed(source).answer, { refused: `this use of a speaker@${at}` }, source);
      return;
    }
    const stated = { plan: runs !== undefined, diagnostics: sitedIn(source, ...diagnostics) };
    answers(source, stated, (plan) => {
      for (const [hostValue, ...expected] of runs ?? []) {
        const { events } = firstStop(plan, { globals: { hostValue } });
        const stops = events.flatMap((event) =>
          event.kind === "runtimeFailure" ? [`${event.code}@${event.span.start.line + 1}`] : [],
        );
        const shown = [...saidTexts(events), ...stops];
        assert.deepEqual(shown, expected, `${source}with ${JSON.stringify(hostValue)}`);
      }
    });
  });
