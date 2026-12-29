import type { RuntimePlayerProfileInput } from "../src/playback.js";

/**
 * The fixed player profile that tests, the Playroom's development scenarios, and packages of the playground server pass
 * until the Playroom has profile settings (V30 §37, "Name lists"); a normal Playroom session passes none.
 */
export const DEMO_PLAYER_PROFILE: RuntimePlayerProfileInput = Object.freeze({
  title: "Mr",
  firstName: "Alex",
  lastName: "Morgan",
  displayName: "Alex",
  alias: "pup",
  gender: "male",
  petNames: Object.freeze(["puppy", "pet"]),
  degradingNames: Object.freeze(["toy", "plaything"]),
  lovingNames: Object.freeze(["darling", "sweetheart"]),
});
