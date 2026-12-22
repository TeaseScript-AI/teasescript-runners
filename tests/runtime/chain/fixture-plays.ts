import type { FixtureEntry } from "../../helpers/expected-play/expected-play.js";
import { WAITING_FIXTURES } from "../../helpers/generated-waiting/waiting-side.js";

/**
 * The fixtures whose default play has one shared row in `expected/fixtures.json`: the waiting fixtures, the three block
 * fixtures `entry-guards.test.ts` plays besides them and the media fixtures listed below, each with the most answers
 * its play gives and its fresh options.
 */
export const FIXTURE_PLAYS: readonly FixtureEntry[] = [
  ...WAITING_FIXTURES,
  // Blocks start at a due boundary, during a wait, one after another's return, two of one deadline in their timers'
  // order.
  ["block-dispatch", 100, { seed: 7 }],
  // A block that waits parks the reading time and the wait below it, which resume with the time they had left; its
  // timer's rounds that end inside it warn and queue behind it.
  ["block-parks", 100, { seed: 7 }],
  ["button-exit", 100, { seed: 7 }],
  // Media cue and finish defaults (#3018). The scripted comparisons in `media-blocks.test.ts` also exercise
  // cancellation and natural completion.
  ["media-cue-failure", 100, { seed: 7 }],
  ["media-cue-pass", 100, { seed: 7 }],
  ["media-cue-compact", 100, { seed: 7 }],
  ["media-cue-own", 100, { seed: 7 }],
  ["media-cue-self-record", 100, { seed: 7 }],
  ["media-cue-exit", 100, { seed: 7 }],
  ["media-video-null", 100, { seed: 7 }],
  ["media-late-stop-audio", 100, { seed: 7 }],
  ["media-cue-failure-running", 100, { seed: 7 }],
  ["media-cue-stops", 100, { seed: 7 }],
  ["media-cue-shared", 100, { seed: 7 }],
  ["media-cue-settled", 100, { seed: 7 }],
  ["media-cue-two-plays", 100, { seed: 7 }],
];
