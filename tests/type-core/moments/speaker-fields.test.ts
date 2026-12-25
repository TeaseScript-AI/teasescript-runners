import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { firstStop, saidTexts } from "../../helpers/type-core/emitted-build.js";

/** A script, what the compiler tells at which line, and how each play ends: the last text said, or the stop's code and line. */
interface Row {
  readonly claim: string;
  readonly script: string;
  readonly told: readonly string[];
  /** By the host value `h`; none where the script has no plan. */
  readonly plays: readonly (readonly [h: SerializableRuntimeValue, ends: string])[];
}

function answers({ script, plays }: Row): Pick<Row, "told" | "plays"> {
  const { diagnostics, plan } = compileSource(`${script}\nexit`, { globals: ["h"] });
  const told = diagnostics.map(
    ({ severity, code, span }) => `${severity} ${code} at ${span.start.line + 1}`,
  );
  if (plan === null) return { told, plays: [] };
  return {
    told,
    plays: plays.map(([h]) => {
      const { status, events, session } = firstStop(plan, { globals: { h } });
      const { failure } = session.view();
      if (failure !== null) return [h, `${failure.code} at ${failure.span.start.line + 1}`];
      return [h, status === "halted" ? (saidTexts(events).at(-1) ?? "") : status];
    }),
  };
}

function hold(name: string, rows: readonly Row[]): void {
  for (const row of rows)
    test(`${name}: ${row.claim}`, () => {
      assert.deepEqual(answers(row), { told: row.told, plays: row.plays });
    });
}

const VERA = `global speaker vera {
  points: 0
  mood: null
}
`;
const BOTH = `${VERA}global speaker mia {
  shy: true
}
`;

hold("a store into a speaker's own property (V30 §37)", [
  {
    claim: "through another name is an error where the kind is known",
    script: `${VERA}let who = vera
who.points = "four"`,
    told: ["error TSV041 at 6"],
    plays: [],
  },
  {
    claim: "is an error where no speaker it may reach declares the property",
    script: `${BOTH}for who in [mia] { who.points = 5 }`,
    told: ["error TSV043 at 8"],
    plays: [],
  },
  {
    claim: "of a speaker that a field got through another name is an error where the kind is known",
    script: `${VERA}let me = player
me.partner = vera
let who = player.partner
who.points = "four"`,
    told: ["error TSV041 at 8"],
    plays: [],
  },
]);

hold("a read of a speaker's field (V30 §37)", [
  {
    claim: "shows a title whatever kind it holds",
    script: `global speaker vera {
  title: "Dr"
}
if h != null { vera.title = h }
say "\${vera.title}"`,
    told: ["warning TSV043 at 4"],
    plays: [
      [null, "Dr"],
      [4, "4"],
    ],
  },
  {
    claim: "has the kinds its stores leave in it",
    script: `global speaker vera {
  title: "Dr"
}
let title: string = vera.title
let all = [vera]
say title + all[0].title.length`,
    told: ["error TSV043 at 6"],
    plays: [],
  },
  {
    claim: "through a list's element joins text with no warning",
    script: `global speaker vera {
  title: "Dr"
  tags: ["a"]
}
let all = [vera]
say all[0].title + vera.tags[0]`,
    told: [],
    plays: [[null, "Dra"]],
  },
  {
    claim: "warns where the value may be of a kind the operator does not take (§13)",
    script: `global speaker vera {
  title: h
}
say "Hi " + vera.title`,
    told: ["warning TSV043 at 2", "warning TSV043 at 4"],
    plays: [
      ["Dr", "Hi Dr"],
      [4, "TSR009 at 4"],
    ],
  },
  {
    claim: "is of text where a store checks what comes from outside",
    script: `player.heShe = h
say "\${player.heShe}"`,
    told: ["warning TSV043 at 1"],
    plays: [
      ["she", "she"],
      [3, "TSR058 at 1"],
    ],
  },
]);

hold("a script that sets a speaker's field (V30 §37)", [
  {
    claim:
      "through a list's element takes the kind the block gave it, and data from outside is checked",
    script: `${VERA}let all = [vera]
all[0].points = h
say "\${vera.points + 1}"`,
    // (a `null` from outside passes, V30 §12, so the sum has a warning of its own)
    told: ["warning TSV041 at 6", "warning TSV043 at 7"],
    plays: [
      [4, "5"],
      ["four", "TSR058 at 6"],
    ],
  },
  {
    claim: "leaves another speaker's property of that name alone",
    script: `${VERA}global speaker mia {
  points: "none"
}
for who in [vera] { who.points = 2 }
mia.points = "few"
say "\${vera.points} \${mia.points}"`,
    told: [],
    plays: [[null, "2 few"]],
  },
  {
    claim: "of data from outside does not make it null: §13 asks for a check where it goes on",
    script: `${VERA}vera.mood = h
let n: integer? = vera.mood
save toJson(n) as "receipt"
say "saved"`,
    told: ["warning TSV041 at 6"],
    plays: [
      [3, "saved"],
      ["glad", "TSR058 at 6"],
    ],
  },
  {
    claim: "of null alone does make it null (§18)",
    script: `global speaker vera {
  mood: "calm"
}
vera.mood = null
say "\${vera.mood.length}"`,
    told: ["error TSV043 at 5"],
    plays: [],
  },
  {
    claim: "is a warning and a check where one of them does not declare it (§15)",
    script: `${BOTH}let all = [vera, mia]
all[h].points = 5
say "\${vera.points}"`,
    told: ["warning TSV043 at 9", "warning TSV043 at 9"],
    plays: [
      [0, "5"],
      [1, "TSR017 at 9"],
    ],
  },
  {
    claim:
      "plays where a test keeps it from the speaker without the property, and its value is still checked",
    script: `${BOTH}function give(who, n) {
  if who == vera { who.points = n }
}
give(mia, "none")
give(vera, h)
say "\${vera.points}"`,
    told: ["warning TSV043 at 9", "warning TSV041 at 9"],
    plays: [
      [5, "5"],
      ["five", "TSR058 at 9"],
    ],
  },
  {
    claim: "that adds to it warns and stops at the speaker without it",
    script: `${BOTH}function give(who) { who.points += 5 }
give(vera)
if h { give(mia) }
say "\${vera.points}"`,
    told: ["warning TSV043 at 8", "warning TSV043 at 10"],
    plays: [
      [false, "5"],
      [true, "TSR017 at 8"],
    ],
  },
  {
    claim: "reaches a speaker that a field got through another name",
    script: `${VERA}function pair(one, other) { one.partner = other }
pair(player, vera)
let who = player.partner
who.points = h
say "\${vera.points + 1}"`,
    told: ["warning TSV043 at 7", "warning TSV041 at 8", "warning TSV043 at 9"],
    plays: [
      [4, "5"],
      ["four", "TSR058 at 8"],
    ],
  },
  {
    claim: "reaches a speaker in an object that a field holds",
    script: `${VERA}global speaker mia {
  home: { lead: null }
}
let who = mia
who.home.lead = vera
mia.home.lead.points = h
say "\${vera.points + 1}"`,
    told: ["warning TSV043 at 10", "warning TSV041 at 10", "warning TSV043 at 11"],
    plays: [
      [4, "5"],
      ["four", "TSR058 at 10"],
    ],
  },
  {
    claim: "gives `player` a property that no block declares",
    script: `${VERA}for who in [vera, player] { who.points = 2 }
say "\${vera.points}"`,
    told: [],
    plays: [[null, "2"]],
  },
  {
    claim: "is an error where only some ways give `player` the property",
    script: `if h == 1 { player.points = 1 }
say "\${player.points}"`,
    told: ["error TSV043 at 2"],
    plays: [],
  },
  {
    claim: "finds a property that every way before a compound store gave `player`",
    script: `player.points = 1
player.points += 1
say "\${player.points}"`,
    told: [],
    plays: [[null, "2"]],
  },
  {
    claim: "each kind of a union that a name shows",
    script: `let name: string | integer = "Ann"
if h { name = 3 }
player.firstName = name
say "\${player.firstName}"`,
    told: ["warning TSV043 at 2"],
    plays: [
      [false, "Ann"],
      [true, "3"],
    ],
  },
  {
    claim:
      "of a union no kind that the script itself put there and the field refuses, as at a typed `let`",
    script: `let word: string | integer = "she"
if h == 1 { word = 3 }
player.heShe = word
say "\${player.heShe}"`,
    told: ["error TSV043 at 3"],
    plays: [],
  },
  {
    claim: "a speaker that no variable holds",
    script: `${VERA}[vera][0].points = h
say "\${vera.points}"`,
    told: ["warning TSV041 at 5"],
    plays: [
      [5, "5"],
      ["five", "TSR058 at 5"],
    ],
  },
]);
