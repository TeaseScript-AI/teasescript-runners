import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  fixturePlay,
  fixtureTitle,
  fixtureTitles,
  recordsFixtures,
} from "../../helpers/expected-play/expected-play.js";
import { RECORD_FROZEN } from "../../helpers/frozen-files.js";
import { FIXTURE_PLAYS } from "./fixture-plays.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The chain plays each listed fixture's default play as its frozen row in `expected/fixtures.json`: each operation's
// events, outcome, interrupt, call stack and projected state, the root's variables at the end; restored or forked at
// every stop, it continues as the plain one. A record run of this file writes that file.
recordsFixtures(import.meta.url, FIXTURE_PLAYS);

test("each listed fixture's default play gives its frozen row, also restored and forked at every stop", async () => {
  for (const entry of FIXTURE_PLAYS) await fixturePlay(entry, { continued: true });
});

// A record run writes exactly the entries' rows (`fixturesData`).
test(
  "the fixtures' rows are one each of the list's entries",
  { skip: RECORD_FROZEN ? "a record run writes these rows" : false },
  () => {
    assert.deepEqual([...fixtureTitles()].sort(), FIXTURE_PLAYS.map(fixtureTitle).sort());
  },
);
