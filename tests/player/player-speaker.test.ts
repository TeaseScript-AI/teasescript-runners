import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource, type RuntimePlayerProfileInput } from "../../src/index.js";
import { DEMO_PLAYER_PROFILE } from "../../player/demo-player-profile.js";
import type { PlayerEvent } from "../../player/runtime/runtime-adapter.js";
import {
  generatedRunner,
  heldBuildOf,
  generatedBuildOf,
} from "../helpers/player/generated-builds.js";
import { servedPlay } from "../helpers/player/served-play.js";
import { skipping } from "../helpers/player-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * The player as a built-in speaker and the player profile (V30 §37, owner-approved plan 2026-10-15): every case runs
 * from source; the player profile is one the host gives at the start.
 */

function mismatches(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

function said(events: readonly PlayerEvent[]): string[] {
  return events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

/** `source`'s generated build after its first run, with immediate reading times: its events and where it stands. */
async function play(source: string, playerProfile?: RuntimePlayerProfileInput) {
  const { runner, events } = await generatedRunner(source, {
    baseDelayMs: 0,
    delayPerWordMs: 0,
    delayPerCharacterMs: 0,
    ...(playerProfile === undefined ? {} : { playerProfile }),
  });
  return { events, state: runner.view() };
}

const VERA = 'speaker vera {\n    displayName: "Vera"\n}';

test("player is a speaker without a declaration, whose own messages show no name", async () => {
  const result = await play(
    [
      'player.firstName = "Sam"',
      "player.score = 3",
      VERA,
      'say as vera "Hi ${player.firstName}, ${player.score}"',
      'say as player "Hello, ${vera.displayName}."',
      "speaker player",
      'say "To myself."',
      "exit",
    ].join("\n"),
  );
  assert.equal(result.state.status, "halted");
  assert.deepEqual(said(result.events), ["Hi Sam, 3", "Hello, Vera.", "To myself."]);
  const speakers = result.events.flatMap((event) => (event.kind === "say" ? [event.speaker] : []));
  const own = { identifier: "player", displayName: "", color: null, font: null, avatar: null };
  assert.deepEqual(speakers, [
    { identifier: "vera", displayName: "Vera", color: null, font: null, avatar: null },
    own,
    own,
  ]);
  // The player's name is never shown, so the identifier needs no warning.
  assert.deepEqual(
    result.events.filter((event) => event.kind === "developerWarning"),
    [],
  );
});

test("the player and the player profile have compile errors that name the form that exists", () => {
  // Names and structure.
  assert.deepEqual(
    mismatches(
      [
        'speaker player {\n    color: "red"\n}',
        VERA,
        "player = vera",
        'playerProfile.firstName = "Sam"',
        'playerProfile.petNames.add("toy")',
        'playerProfile.petNames[0] = "toy"',
        "playerProfile.petNames.sort()",
        "playerProfile.lovingNames.reverse()",
        "playerProfile = 1",
        "let all = playerProfile",
        "exit",
      ].join("\n"),
    ),
    [
      [
        "TSV001",
        "'player' is the built-in speaker for the person playing, so it needs no declaration. Assign its fields instead, as in 'player.color = ...'.",
        "player",
      ],
      ["TSV004", "Cannot replace speaker 'player'.", "player"],
      [
        "TSV004",
        "Cannot assign to 'playerProfile.firstName': the player profile changes only through 'askProfileChange(...)', which the player approves. Copy it into the player with 'player.copyFrom(playerProfile)' and assign 'player.firstName' instead.",
        "playerProfile.firstName",
      ],
      [
        "TSV004",
        "Cannot change 'playerProfile.petNames': the player profile changes only through 'askProfileChange(...)', which the player approves. Copy it into the player with 'player.copyFrom(playerProfile)' and change 'player.petNames' instead.",
        "playerProfile.petNames",
      ],
      [
        "TSV004",
        "Cannot change 'playerProfile.petNames': the player profile changes only through 'askProfileChange(...)', which the player approves. Copy it into the player with 'player.copyFrom(playerProfile)' and change 'player.petNames' instead.",
        "playerProfile.petNames[0]",
      ],
      [
        "TSV004",
        "Cannot change 'playerProfile.petNames': the player profile changes only through 'askProfileChange(...)', which the player approves. Copy it into the player with 'player.copyFrom(playerProfile)' and change 'player.petNames' instead.",
        "playerProfile.petNames",
      ],
      [
        "TSV004",
        "Cannot change 'playerProfile.lovingNames': the player profile changes only through 'askProfileChange(...)', which the player approves. Copy it into the player with 'player.copyFrom(playerProfile)' and change 'player.lovingNames' instead.",
        "playerProfile.lovingNames",
      ],
      [
        "TSV004",
        "Cannot assign to 'playerProfile': the player profile changes only through 'askProfileChange(...)', which the player approves. Copy it into the player with 'player.copyFrom(playerProfile)' and assign the player's fields instead.",
        "playerProfile",
      ],
      [
        "TSV028",
        "'playerProfile' is not a value of its own. Read one of its fields, as in 'playerProfile.firstName', or copy it into the player with 'player.copyFrom(playerProfile)'.",
        "playerProfile",
      ],
    ],
  );
  // Types: other forms of `copyFrom`, unknown player profile fields, and player fields that nothing gives it.
  const form =
    "'copyFrom' only copies the player profile into the player: write 'player.copyFrom(playerProfile)' on a line of its own.";
  assert.deepEqual(
    mismatches(
      [
        VERA,
        "vera.copyFrom(playerProfile)",
        "player.copyFrom(vera)",
        "let copied = player.copyFrom(playerProfile)",
        "say playerProfile.mood",
        "say playerProfile.firstname",
        "say player.lastName",
        "say player.heShe",
        "say player.mood",
        "exit",
      ].join("\n"),
    ),
    [
      ["TSV043", form, "copyFrom"],
      ["TSV043", form, "copyFrom"],
      ["TSV043", form, "copyFrom"],
      [
        "TSV043",
        "'playerProfile' has no field 'mood'. Read a person field, as in 'playerProfile.firstName', 'playerProfile.heShe', or 'playerProfile.petNames'.",
        "mood",
      ],
      [
        "TSV043",
        "'playerProfile' has no field 'firstname'. Did you mean 'firstName'?",
        "firstname",
      ],
      [
        "TSV043",
        "Speaker 'player' has no 'lastName': no assignment or copy of the player profile gives it one. Copy the player profile before this line, as in 'player.copyFrom(playerProfile)' at the start of the script, or assign 'player.lastName' first.",
        "lastName",
      ],
      [
        "TSV043",
        "Speaker 'player' has no 'heShe': no assignment or copy of the player profile gives it 'heShe' or 'gender'. Copy the player profile before this line, as in 'player.copyFrom(playerProfile)' at the start of the script, or assign 'player.gender' or 'player.heShe' first.",
        "heShe",
      ],
      [
        "TSV043",
        "Speaker 'player' has no custom properties, so it has no 'mood'. Assign 'player.mood' before this line.",
        "mood",
      ],
    ],
  );
  // Through an alias, when the project declares no other speaker, a read can only reach the player.
  assert.deepEqual(mismatches("let current = player\nsay current.firstName\nexit"), [
    [
      "TSV043",
      "Speaker 'player' has no 'firstName': no assignment or copy of the player profile gives it one. Copy the player profile before this line, as in 'player.copyFrom(playerProfile)' at the start of the script, or assign 'player.firstName' first.",
      "firstName",
    ],
  ]);
  // A copy that no way runs before the read gives the player nothing there (V30 §37).
  const never =
    "The copy on line 2 never runs. Copy the player profile before this line, as in 'player.copyFrom(playerProfile)' at the start of the script, or assign";
  assert.deepEqual(
    mismatches(
      'function later {\n    player.copyFrom(playerProfile)\n}\nsay "${player.lastName} ${player.heShe}"\nexit',
    ),
    [
      [
        "TSV043",
        `Speaker 'player' has no 'lastName' yet here: nothing copies the player profile or assigns 'lastName' before this line runs. ${never} 'player.lastName' first.`,
        "lastName",
      ],
      [
        "TSV043",
        `Speaker 'player' has no 'heShe' yet here: nothing copies the player profile or assigns 'heShe' or 'gender' before this line runs. ${never} 'player.gender' or 'player.heShe' first.`,
        "heShe",
      ],
    ],
  );
  for (const before of ["", "player.petNames = []\n"])
    assert.deepEqual(
      mismatches(`${before}player.copyFrom(playerProfile)\nplayer.petNames.add(3)\nexit`).map(
        ([code, , text]) => [code, text],
      ),
      [["TSV041", "3"]],
      before,
    );
  // The copy fixes the element type, so the fix keeps values of another type apart.
  assert.deepEqual(
    mismatches("player.copyFrom(playerProfile)\nplayer.petNames.add(3)\nexit").map(
      ([, message]) => message,
    ),
    [
      "'player.petNames' holds string values (list[string]), so it cannot contain a whole number (integer). Use a separate list for values of another type.",
    ],
  );
  // A field the script gives another type conflicts with the copy's text.
  assert.deepEqual(
    mismatches("player.petNames = [1]\nplayer.copyFrom(playerProfile)\nexit").map(
      ([code, , text]) => [code, text],
    ),
    [["TSV041", "1"]],
  );
  // So does a change checked before a copy in a block, a function, or another file. The flow check of the reads
  // follows the plan, so it reports nothing while the script has an error.
  for (const files of [
    [
      "timer async 1 ms {\n    player.copyFrom(playerProfile)\n}\nwait 2 ms\nplayer.petNames.add(3)\nexit",
    ],
    ["function later {\n    player.copyFrom(playerProfile)\n}\nplayer.petNames.add(3)\nexit"],
    [
      "player.petNames.add(3)\nexit",
      "global function copied {\n    player.copyFrom(playerProfile)\n}",
    ],
  ])
    assert.deepEqual(
      compileProject(
        files.map((source, index) => ({ path: index === 0 ? "main.tease" : "copy.tease", source })),
      ).diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.code]),
      [["main.tease", "TSV041"]],
      files[0],
    );
  // A text of the player profile reverses into a new text.
  assert.deepEqual(mismatches("say playerProfile.firstName.reverse()\nexit"), []);
});

test("the earlier names account and askAccountChange name the new ones and are free to declare", async () => {
  assert.deepEqual(
    mismatches(
      [
        "say account.firstName",
        "player.copyFrom(account)",
        "askAccountChange(save: 1)",
        "exit",
      ].join("\n"),
    ),
    [
      ["TSV002", "Unknown variable 'account'. Use 'playerProfile'.", "account"],
      ["TSV002", "Unknown variable 'account'. Use 'playerProfile'.", "account"],
      [
        "TSV018",
        "Unknown function 'askAccountChange'. Use 'askProfileChange'.",
        "askAccountChange",
      ],
    ],
  );
  // Neither is protected (owner decision, 2026-10-23), so a script may use both as its own names.
  const result = await play(
    'let account = { firstName: "Sam" }\nfunction askAccountChange {\n    return "!"\n}\nsay "${account.firstName}${askAccountChange()}"\nexit',
  );
  assert.deepEqual(said(result.events), ["Sam!"]);
});

test("player.copyFrom(playerProfile) replaces the player's person fields and keeps the rest", async () => {
  const playerProfile = {
    firstName: "Alex",
    gender: "female",
    hisHer: "their",
    petNames: ["pet", "doll"],
  };
  const source = [
    'player.firstName = "Old"',
    'player.lastName = "Old"',
    'player.heShe = "xe"',
    'player.color = "#ff0000"',
    "player.score = 3",
    "player.copyFrom(playerProfile)",
    'player.petNames.add("toy")',
    'say "${player.firstName} ${player.heShe} ${player.hisHer} ${player.petNames.length} ${playerProfile.petNames.length} ${player.score} ${player.color}"',
    // A field the player profile lacks is cleared on the player.
    "say player.lastName",
    "exit",
  ].join("\n");
  const equivalent = await servedPlay(source, { playerProfile, ending: "failed" });
  assert.deepEqual(said(equivalent.events), ["Alex she their 3 2 3 #ff0000"]);
  const failure = equivalent.runner.view().failure;
  assert.equal(failure?.code, "TSR017");
  assert.equal(failure?.message, "Speaker 'player' has no property 'lastName'.");
  // The player keeps its other properties in place; the copied ones follow, in the order of the person fields.
  // EVIDENCE: fixture: the save the session wrote where it failed.
  const ended = (JSON.parse(equivalent.save) as { state: SavedSpeakers }).state;
  const player = ended.speakers.find((speaker) => speaker.identifier === "player");
  assert.deepEqual(
    player?.properties.map((property) => property.name),
    ["firstName", "color", "score", "gender", "hisHer", "petNames"],
  );
  // The player profile is unchanged in the state, also after the player's list changed.
  assert.deepEqual(ended.playerProfile, [
    { name: "firstName", value: "Alex" },
    { name: "gender", value: "female" },
    { name: "hisHer", value: "their" },
    { name: "petNames", value: { kind: "list", items: ["pet", "doll"] } },
  ]);
});

test("a receiver on a player field reads the value a copy of the player profile gave it in the receiver's argument", async () => {
  const source = [
    'player.firstName = "Sam"',
    "function copied {",
    "    player.copyFrom(playerProfile)",
    "    wait 1 ms",
    '    return "!"',
    "}",
    'say player.firstName.replace("A", copied())',
    "say player.firstName",
    "exit",
  ].join("\n");
  const equivalent = await servedPlay(source, { playerProfile: DEMO_PLAYER_PROFILE });
  assert.deepEqual(said(equivalent.events), ["!lex", "Alex"]);
});

test("the player profile reads like a speaker, and a field it lacks fails when the script reads it", async () => {
  const playerProfile = { gender: "female", hisHer: "their", title: "Ms", firstName: "Alex" };
  const result = await play(
    'say "${playerProfile.heShe} ${playerProfile.hisHer} ${playerProfile.shortTitle} ${playerProfile.displayName}"\nsay playerProfile.lastName\nexit',
    playerProfile,
  );
  assert.deepEqual(said(result.events), ["she their Ms Ms Alex"]);
  assert.equal(result.state.failure?.code, "TSR017");
  assert.equal(
    result.state.failure?.message,
    "'playerProfile' has no 'lastName': the player's profile does not give one. Give 'player.lastName' a value and read 'player.lastName' instead.",
  );
  // A session without a player profile has none of the fields, and a copy clears the player's.
  const empty = await play(
    'player.lastName = "Lee"\nplayer.copyFrom(playerProfile)\nsay player.lastName\nexit',
  );
  assert.equal(empty.state.failure?.message, "Speaker 'player' has no property 'lastName'.");
});

test("a speaker's alias is always text: another value is a compile error whose fix is text, and no alias reads as empty text", async () => {
  // (#4299: a typed text place, whose fix for null is ""; V30 §37)
  const fix = 'Use text, or "" for no alias.';
  assert.deepEqual(
    mismatches(
      [
        "speaker boss {\n    alias: null\n}",
        "boss.alias = 3",
        "player.alias = null",
        "let m = null",
        'if randomInteger(0..2) > 0 { m = "a" }',
        "boss.alias = m",
        "let n: number = boss.alias",
        "exit",
      ].join("\n"),
    ),
    [
      ["TSV041", `'boss.alias' holds text (string), so it cannot be set to null. ${fix}`, "null"],
      [
        "TSV041",
        `'boss.alias' holds text (string), so it cannot be set to a whole number (integer). To show it as text, write "\${3}".`,
        "3",
      ],
      ["TSV041", `'player.alias' holds text (string), so it cannot be set to null. ${fix}`, "null"],
      [
        "TSV041",
        `'boss.alias' holds text (string), so it cannot be set to text (string) or null. Check it first: if m != null { ... }, or give a fallback: m otherwise ""`,
        "m",
      ],
      [
        "TSV041",
        "'n' is declared as number, so it cannot start as text (string). To allow both, put the type before '=' in the declaration, as in ': number | string'.",
        "boss.alias",
      ],
    ],
  );
  // A load's default is judged as the value of any typed place; the loaded value is checked when the script runs.
  const loaded = "speaker boss {\n    alias: load key, default: null\n}\nexit";
  assert.deepEqual(
    compileSource(loaded, { globals: ["key"] }).diagnostics.map((d) => [d.code, d.message]),
    [["TSV041", `'boss.alias' holds text (string), so it cannot be set to null. ${fix}`]],
  );
  // No declaration, assignment or profile copy gives an alias, and each read gives "".
  const reads = await play(
    [
      VERA,
      'say "[${vera.alias}] [${player.alias}] [${playerProfile.alias}]"',
      "player.copyFrom(playerProfile)",
      'say "[${player.alias}] ${player.alias == playerProfile.alias}"',
      "exit",
    ].join("\n"),
    { firstName: "Alex" },
  );
  assert.deepEqual(said(reads.events), ["[] [] []", "[] true"]);
  // A store the compiler cannot judge, through a receiver it cannot know, is checked when the script runs.
  const unknown = await play(
    `${VERA}\nfunction rename(s) {\n    s.alias = null\n}\nrename(vera)\nexit`,
  );
  assert.equal(unknown.state.failure?.code, "TSR058");
  assert.equal(
    unknown.state.failure?.message,
    "Property 'vera.alias' holds text (string), so it cannot take null. Check that the value is not null first.",
  );
  // A receiver that may also be an object keeps an object's own property as it is.
  const mixed = await play(
    `${VERA}\nfunction rename(s: speaker | object) {\n    s.alias = 3\n    say "\${s.alias}"\n}\nrename({alias: 0})\nexit`,
  );
  assert.deepEqual(said(mixed.events), ["3"]);
  const speaker = await play(
    `${VERA}\nfunction rename(s: speaker | object) {\n    s.alias = 3\n}\nrename(vera)\nexit`,
  );
  assert.equal(speaker.state.failure?.code, "TSR058");
});

test("the host's player profile is checked when the session starts", async () => {
  const held = await heldBuildOf(generatedBuildOf("say playerProfile.firstName\nwait 1 s\nexit"));
  for (const [playerProfile, message] of [
    [{ mood: "calm" }, "playerProfile.mood is not a person field."],
    [{ firstName: 3 }, "playerProfile.firstName must be text."],
    [{ petNames: [] }, "playerProfile.petNames must be a list of at least one text."],
    [{ petNames: "pet" }, "playerProfile.petNames must be a list of at least one text."],
    [{ petNames: ["pet", 1] }, "playerProfile.petNames must be a list of at least one text."],
    [["Alex"], "playerProfile must be an object of person fields."],
  ] as const)
    assert.throws(
      // Options arrive as external data.
      () => held.fresh(JSON.parse(JSON.stringify({ playerProfile }))),
      { name: "TypeError", message },
    );
});

/** The speakers and the player profile a save holds. */
type SavedSpeakers = {
  speakers: { identifier: string; properties: { name: string }[] }[];
  playerProfile: unknown;
};
