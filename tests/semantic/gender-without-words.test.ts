import assert from "node:assert/strict";
import baseTest from "node:test";

import { skipping } from "../helpers/core-refusals.js";
import { playValid, type PlayOptions } from "../helpers/runtime/emitted-play.js";

const test = skipping(baseTest, import.meta.url);

function failure(source: string, options: PlayOptions = {}): string | undefined {
  return playValid(source, options).failure?.message;
}

test("a word that a speaker's gender does not give is reported with that gender and both ways on (V30 §37)", () => {
  // The gender that counts is the one the speaker has at the read, here the player profile's.
  assert.equal(
    failure('player.gender = "male"\nplayer.copyFrom(playerProfile)\nsay player.cockClit\nexit', {
      playerProfile: { gender: 'a "Female"' },
    }),
    `Speaker 'player' has no 'cockClit': its gender is "a \\"Female\\"", and only the genders "male" and "female" give 'cockClit' a word. When this line reads 'cockClit', 'player' needs one of these genders or a 'cockClit' of its own. 'player.copyFrom(playerProfile)' overwrites both.`,
  );
});

test("a property that no gender gives, and a word of a speaker without a gender, are reported without one", () => {
  const some = 'if load("some", default: false) {\n';
  // The compiler warns that some way to each read may not give the property.
  const warnings = ["TSV043"];
  assert.equal(
    failure(
      `player.gender = "woman"\n${some}    player.lastName = "Lee"\n}\nsay player.lastName\nexit`,
      { warnings },
    ),
    "Speaker 'player' has no property 'lastName'.",
  );
  assert.equal(
    failure(`${some}    player.gender = "female"\n}\nsay player.heShe\nexit`, { warnings }),
    "Speaker 'player' has no property 'heShe'.",
  );
});
