// The page's own figures of the turns it timed (`page-script.mjs`'s `turn` notes), in ms from the release to when the
// frame callback after a change ran, the moment the frame that can first show it starts to be made:
// - `reaction`: the turn's first change, its answer row, next row or new photo;
// - `effect`: the new photo in a `photo` turn, the next row in the others.
// A turn's kind is its button's label's in the fixture (`KINDS`); each kind expects its changes (`EXPECTED`) within
// `WINDOW` of the release, and a turn that lacks one did not play.

/** The fixture's button labels by kind of turn (`tests/fixtures/packages/page-timed`). */
export const KINDS = {
  Left: "choice",
  Right: "choice",
  Near: "photo",
  Far: "photo",
  Next: "button",
};
/** The fixture's steps, each one turn of each kind. */
export const STEPS = 12;
/** How long after its release a turn's change counts, in ms; the page posts the turn 2.5 s after its handler ran. */
export const WINDOW = 2500;
/** The changes each kind's turn must show. */
const EXPECTED = { choice: ["answer", "nextRow"], photo: ["photo"], button: ["nextRow"] };
const tenth = (ms) => Math.round(ms * 10) / 10;

/**
 * A `turn` note's figures: `kind` (null for a label the fixture does not name), `reaction`, `effect`, `visible`
 * (visible from its release to its end) and `missing`, the expected changes that did not come within `WINDOW` or whose
 * frame did not run.
 */
export function turnFigures(note) {
  const kind = KINDS[note.label] ?? null;
  const since = (change) =>
    change?.ran == null || change.at - note.release > WINDOW
      ? null
      : tenth(change.ran - note.release);
  const missing = (EXPECTED[kind] ?? []).filter((field) => since(note[field]) === null);
  const changes = ["answer", "nextRow", "photo"]
    .map((field) => since(note[field]))
    .filter((ms) => ms !== null);
  return {
    label: note.label,
    kind,
    release: note.release,
    reaction: changes.length ? Math.min(...changes) : null,
    effect: since(kind === "photo" ? note.photo : note.nextRow),
    visible: note.visibility.every((state) => state === "visible"),
    missing,
  };
}

/** The median, least and greatest of `values` (none null), rounded to 0.1 ms; null for none. */
export function spread(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { median: tenth(median), min: tenth(sorted[0]), max: tenth(sorted.at(-1)) };
}

/** Each kind's `count` of turns and the `spread` of its `reaction` and `effect`, over `figures` that played. */
export function byKind(figures) {
  const kinds = {};
  for (const kind of new Set(Object.values(KINDS))) {
    const own = figures.filter((figure) => figure.kind === kind);
    kinds[kind] = {
      count: own.length,
      reaction: spread(own.map((figure) => figure.reaction)),
      effect: spread(own.map((figure) => figure.effect)),
    };
  }
  return kinds;
}

/**
 * The outcome of the turns the page posted in `notes`: they played where every one was visible throughout and showed
 * its expected changes, and each kind has `perKind` of them. `failure` is null, or `{ reason, detail }` with
 * `turn-not-played` or `page-not-visible`.
 */
export function turnsOutcome(notes, perKind = STEPS) {
  const turns = notes
    .filter((note) => note.kind === "turn" && note.label in KINDS)
    .map(turnFigures);
  const kinds = byKind(turns.filter((figure) => figure.missing.length === 0 && figure.visible));
  const fail = (reason, detail) => ({ failure: { reason, detail }, kinds, turns });
  const hidden = turns.find((figure) => !figure.visible);
  if (hidden !== undefined)
    return fail(
      "page-not-visible",
      `a ${hidden.label} turn at ${Math.round(hidden.release)} ms was not visible throughout`,
    );
  const short = turns.find((figure) => figure.missing.length > 0);
  if (short !== undefined)
    return fail(
      "turn-not-played",
      `a ${short.label} turn at ${Math.round(short.release)} ms showed no ${short.missing.join(" or ")}`,
    );
  const few = Object.entries(kinds).find(([, kind]) => kind.count !== perKind);
  if (few !== undefined)
    return fail("turn-not-played", `${few[1].count} ${few[0]} turns, not ${perKind}`);
  return { failure: null, kinds, turns };
}

/** `turnsOutcome` of a pass that tapped `taps` (the buttons' labels, in order), each of which the fixture must name. */
export function passOutcome(notes, taps, perKind = STEPS) {
  const outcome = turnsOutcome(notes, perKind);
  const unknown = taps.find((label) => !(label in KINDS));
  if (unknown === undefined) return outcome;
  return {
    ...outcome,
    failure: {
      reason: "turn-not-played",
      detail: `a button the fixture does not name: ${unknown}`,
    },
  };
}
