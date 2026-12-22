import type { ResumePlace } from "../../src/plan/instruction-places.js";

/** `place` as a resume place, for a test that states one by its number or hands an entry a wrong one on purpose. */
export function testPlace(place: number): ResumePlace {
  // EVIDENCE: a test's own number: what the runtime does with it is what such a test checks.
  return place as ResumePlace;
}
