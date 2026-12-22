import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { RuntimePlayerProfileInput } from "../../src/runtime/host-data/player-profile.js";
import { loadPlay, playTrace } from "../helpers/expected-play/trace.js";
import { list, speaker, type Stores } from "../helpers/expected-play/expected-state.js";
import { closing, Compared, type Expected, fault, says, wrongTrace } from "./played.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The player's profile read and copied into `player` (V30 §37, "Reading the player profile"), each program played on
// generated code under a full profile and a sparse one, which lacks some of the fields read. That `copyFrom` clears a
// field `player` held is `tests/runtime/entries/player-profile.test.ts`'s.

const FULL: RuntimePlayerProfileInput = { firstName: "Ana", lastName: "Lee", petNames: ["kit"] };
const SPARSE: RuntimePlayerProfileInput = { firstName: "Bo" };

/**
 * A program, to which the test appends `exit`, with its lines under the full profile and under the sparse one, and the
 * stores each leaves that its profile does not give.
 */
const PROGRAMS: readonly (readonly [
  source: string,
  full: readonly Expected[],
  sparse: readonly Expected[],
  stores: readonly [full: Stores, sparse: Stores],
])[] = [
  [
    "say playerProfile.petNames, instant",
    [...says('["kit"]'), closing()],
    [fault("TSR017", "read", "playerProfile.petNames")],
    [{}, {}],
  ],
  [
    // (an alias the profile lacks reads "", on the profile, also through parentheses, and on `player` after the copy,
    // #4299)
    'say playerProfile.firstName, instant\nplayer.firstName = "Sam"\nplayer.copyFrom(playerProfile)\nsay player.firstName, instant\nsay "[${(playerProfile).alias}] [${player.alias}]", instant\nsay player.lastName, instant',
    [...says("Ana", "Ana", "[] []", "Lee"), closing()],
    [...says("Bo", "Bo", "[] []"), fault("TSR017", "read", "player.lastName")],
    // `copyFrom` gives `player` each field the profile holds; one it lacks stays absent (V30 §37).
    [
      {
        globals: { player: speaker("player") },
        speakers: { player: { firstName: "Ana", lastName: "Lee", petNames: list("kit") } },
      },
      { globals: { player: speaker("player") }, speakers: { player: { firstName: "Bo" } } },
    ],
  ],
  [
    // (each part of the copy in parentheses, which group without making a value, copies as the plain copy does: V30 §5,
    // #6709)
    'player.firstName = "Sam"\n((player).copyFrom)((playerProfile))\nsay player.firstName, instant',
    [...says("Ana"), closing()],
    [...says("Bo"), closing()],
    [
      {
        globals: { player: speaker("player") },
        speakers: { player: { firstName: "Ana", lastName: "Lee", petNames: list("kit") } },
      },
      { globals: { player: speaker("player") }, speakers: { player: { firstName: "Bo" } } },
    ],
  ],
];

test("each profile read and copy gives on generated code what V30 gives it, with a full profile and a sparse one", async () => {
  const wrong: string[] = [];
  // Each program's two plays, by the lines each states.
  const compared = new Compared(
    PROGRAMS.flatMap(([body, full, sparse]) => [
      [full, `${body} (full)`] as const,
      [sparse, `${body} (sparse)`] as const,
    ]),
  );
  for (const [body, full, sparse, stores] of PROGRAMS) {
    const source = `${body}\nexit`;
    const result = compileProject([{ path: "main.tease", source }]);
    const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
    if (result.plan === null || errors.length > 0) {
      wrong.push(`${body}: ${errors.map((error) => error.code).join(", ")}`);
      continue;
    }
    const build = await loadPlay(result.plan, generateJavaScript(result.plan));
    for (const [playerProfile, lines, end] of [
      [FULL, full, stores[0]],
      [SPARSE, sparse, stores[1]],
    ] as const) {
      const trace = playTrace({
        build,
        fresh: { seed: 7, playerProfile },
        operations: [{ kind: "run" }],
      });
      const message = wrongTrace(trace, { "main.tease": source }, lines, { way: "plain", ...end });
      if (message !== null) wrong.push(`${body} (${JSON.stringify(playerProfile)}): ${message}`);
      compared.add(lines);
    }
  }
  assert.deepEqual(wrong, []);
  assert.equal(compared.wrong(), null);
});
