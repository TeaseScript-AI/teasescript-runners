// The runner's fake clock, its own tests' (#5833): under `FAMILIES_CLOCK=fake`, a child's time passes only as a stand-in
// advances it (`fakeClock.advance(ms)`); each message carries what passed since the last (`run-child.mjs`), which alone
// the net and ready wait count. An ended run's milliseconds are its advances; a run the net cuts keeps no record
// (`run.mjs`); at a unit-limit cut, the tree it stopped counts real milliseconds.

/** The clock: its time, what passed since the child's last message (`unsent`), and `advance`; undefined on the real one. */
export const fakeClock =
  process.env.FAMILIES_CLOCK === "fake"
    ? {
        time: 0,
        unsent: 0,
        advance(ms) {
          this.time += ms;
          this.unsent += ms;
        },
      }
    : undefined;
