// The one home of the resume places, the numbers a frame, an action and a settlement save: `beforePlace(i)`, `2i`, is
// "before instruction `i`"; `startedPlace(i)`, `2i + 1`, "instruction `i` has started", where the frame waits on it or
// runs it again. `ResumePlace` is made only here, so a number worked out by hand does not type-check where a place is
// held or passed (#7224). Debug positions and a `PlaceId` are other numbers.

declare const resumePlaceBrand: unique symbol;
declare const debugPlaceBrand: unique symbol;

/**
 * A slot declared as a place takes no sum (`++` and `--` aside), and no caller holding a place hands it on as a number.
 * A place is a plain number only in generated code's entries and a debug table's rows up to their checks, a save's
 * frame under its checksum, a copied activation's entry, and where it is read (#7224).
 */
export type ResumePlace = number & { readonly [resumePlaceBrand]: true };

/**
 * A Debug build's place below 0 that a frame can stand at, a statement stop's mark, an event hold's or a unit row's:
 * made by `debugAddress` alone, and read by a frame's place of either kind (`byFrame`).
 */
export type DebugPlace = number & { readonly [debugPlaceBrand]: true };

export function beforePlace(index: number): ResumePlace {
  // EVIDENCE: definition: the save format's `2i`, made here alone.
  return (2 * index) as ResumePlace;
}

/** The resume place once instruction `index` has started: its await's, or a file store's or lock's re-entry. */
export function startedPlace(index: number): ResumePlace {
  // EVIDENCE: definition: the save format's `2i + 1`, made here alone.
  return (2 * index + 1) as ResumePlace;
}

/**
 * The instruction a resume place belongs to: `i` for `beforePlace(i)` and for `startedPlace(i)`. It takes a plain
 * number, since it makes and holds no place, and the Playroom reads its places as numbers (#7224).
 */
export function instructionOfPlace(place: number): number {
  return Math.floor(place / 2);
}

/** The completed-call place after the call place `call`, where its caller resumes. */
export function completedCallPlace(call: ResumePlace): ResumePlace {
  // EVIDENCE: definition: `2(i + 1)` after the call place `2i`.
  return (call + 2) as ResumePlace;
}

/** The call place before the completed-call place `completed`. */
export function callPlaceBefore(completed: ResumePlace): ResumePlace {
  // EVIDENCE: definition: `2i` before the completed-call place `2(i + 1)`.
  return (completed - 2) as ResumePlace;
}

/**
 * The re-entry, `2i + 1`, of the file store or lock whose boundary is `boundary`, `2(i + 1)`, where `reentries`
 * holds it, else `undefined`.
 */
export function reentryBefore(
  reentries: ReadonlyMap<ResumePlace, unknown>,
  boundary: number,
): ResumePlace | undefined {
  return placeIn(reentries, boundary - 1);
}

/**
 * `place` as a resume place where `places` holds it, else `undefined`: how a plain number from generated code becomes a
 * place, by the membership check its entry makes.
 */
export function placeIn(
  places: ReadonlyMap<ResumePlace, unknown>,
  place: number,
): ResumePlace | undefined {
  // EVIDENCE: membership: `places` holds only resume places, so a number it has is one.
  return places.has(place as ResumePlace) ? (place as ResumePlace) : undefined;
}

/**
 * What `places` holds at `place`, a plain number from generated code or a table, else `undefined`: one lookup, which
 * makes no place; where the value names its place, it gives it (`ResumeRow.place`).
 */
export function heldAt<Value>(
  places: ReadonlyMap<ResumePlace, Value>,
  place: number,
): Value | undefined {
  // EVIDENCE: a read: the number is only a key, and no place leaves.
  return places.get(place as ResumePlace);
}

/**
 * `places`, a table keyed by resume places or by Debug places, as a frame reads it by its place, of either kind: one
 * lookup, which finds nothing at a place of the other kind; where the value names its place, it gives it.
 */
export function byFrame<Value>(
  places: ReadonlyMap<ResumePlace, Value> | ReadonlyMap<DebugPlace, Value>,
): Pick<ReadonlyMap<ResumePlace | DebugPlace, Value>, "get" | "has"> {
  return places;
}

/**
 * A frame's place read back from a save whose checksum matched, taken as the runtime wrote it, without a membership
 * check (ADR 0028 point 5): below 0 a Debug place, else a resume place.
 */
export function savedFramePlace(place: number): ResumePlace | DebugPlace {
  // EVIDENCE: the checksum: the writer's frames, whose places it made with this module's functions.
  return place < 0 ? (place as DebugPlace) : (place as ResumePlace);
}

/** The Debug place `-1 - position`: a mark's or a unit row's at its dispatch position, an event row's past them. */
export function debugAddress(position: number): DebugPlace {
  // EVIDENCE: definition: the save format's negative address of a position, made here alone.
  return (-1 - position) as DebugPlace;
}

// A Debug form's dispatch has a position for each resume place, `2i` at `4i` and `2i + 1` at `4i + 3`, and between them one
// for a mark before an instruction and one for a mark inside the loop that starts there.
export const placePosition = (place: number): number => 2 * place + (place & 1);
export const markPosition = (index: number): number => 4 * index + 1;
export const insidePosition = (index: number): number => 4 * index + 2;

/** The Debug place of event row `row` in a program of `instructions` instructions: they follow every position. */
export function eventAddress(instructions: number, row: number): DebugPlace {
  return debugAddress(placePosition(beforePlace(instructions)) + row);
}
