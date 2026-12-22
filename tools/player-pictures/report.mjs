// The parts of `pictures.mjs` that need no browser: which journeys a run takes, how a journey's states are pictured
// and named when one fails, and the measures text.

/** The journeys `only` names, by journey or state, in their list's order; all where `only` is empty. */
export function select(journeys, only = []) {
  const known = new Map(
    journeys.flatMap((journey) => [journey.name, ...journey.states].map((name) => [name, journey])),
  );
  const unknown = only.filter((name) => !known.has(name));
  if (unknown.length)
    throw new Error(
      `unknown journey or state: ${unknown.join(", ")}; known: ${[...known.keys()].join(", ")}`,
    );
  const chosen = new Set(only.map((name) => known.get(name)));
  return only.length ? journeys.filter((journey) => chosen.has(journey)) : journeys;
}

const firstLine = (error) => String(error?.message ?? error).split("\n")[0];

/**
 * Runs `journey.run` with `context` and a `shot` that pictures each of `journey.states` through `take(page, state,
 * frame)`, in their order. Each state's outcome: `pictured`; `failed`, the state a failed step was going to picture,
 * with its error; or `not pictured`, the states after it.
 */
export async function pictureJourney(journey, context, take) {
  const outcomes = [];
  let next = 0;
  const shot = async (page, state, frame) => {
    if (journey.states[next] !== state)
      throw new Error(
        `pictures "${state}" where its list has "${journey.states[next] ?? "nothing"}"`,
      );
    await take(page, state, frame);
    outcomes.push({ state, outcome: "pictured" });
    next += 1;
  };
  try {
    await journey.run({ ...context, shot });
    if (next < journey.states.length) throw new Error(`the journey ended before it`);
  } catch (error) {
    const failed = journey.states[next] ?? `${journey.name} (after its last state)`;
    outcomes.push({ state: failed, outcome: "failed", error: firstLine(error) });
    for (const state of journey.states.slice(next + 1))
      outcomes.push({ state, outcome: "not pictured", error: `after ${failed} failed` });
  }
  return outcomes;
}

const button = (b) =>
  `${b.text || "?"}@${b.left},${b.top} ${b.width}x${b.height}${b.variant ? ` ${b.variant}` : ""}`;

/**
 * The measures text: per picture (`records`, keyed `<state>-<size>`, each `{ page, room? }` of `geometry()`), each
 * dialog's buttons, width past its box, covered words, texts left no width, cut native fields and lone last words, or
 * the page's buttons where no dialog shows; then each state not pictured (`outcomes`, each with its `size`), each of
 * `unreachable` and each journey played a second time after a timeout (`retried`); then the counts.
 */
export function measuresText(records, outcomes, unreachable = {}, retried = []) {
  const lines = [];
  let alone = 0;
  let wider = 0;
  let over = 0;
  let squeezed = 0;
  let cut = 0;
  for (const [name, record] of Object.entries(records)) {
    const sides = [
      ["page", record.page],
      ["room", record.room],
    ].filter(([, side]) => side);
    const dialogs = sides.flatMap(([where, side]) => side.dialogs.map((dialog) => [where, dialog]));
    for (const [where, dialog] of dialogs) {
      const rows = dialog.rows.length ? ` (${dialog.rows.join(", ")})` : "";
      const wide =
        dialog.wider > 0 ? ` WIDER by ${dialog.wider} (${dialog.widening.join(", ")})` : "";
      lines.push(
        `${name} ${where} dialog "${dialog.title ?? ""}" ${dialog.width}x${dialog.height}${rows}${wide}: ${dialog.buttons.map(button).join(" | ")}`,
      );
      for (const word of dialog.over) lines.push(`    OVER "${word.word}": ${word.by}`);
      for (const word of dialog.squeezed) lines.push(`    SQUEEZED "${word}"`);
      for (const field of dialog.cut) lines.push(`    CUT ${field.field} by ${field.by}`);
      for (const lone of dialog.alone)
        lines.push(`    alone "${lone.word}" (${lone.lines} lines): ${lone.text}`);
      alone += dialog.alone.length;
      wider += dialog.wider > 0 ? 1 : 0;
      over += dialog.over.length;
      squeezed += dialog.squeezed.length;
      cut += dialog.cut.length;
    }
    if (!dialogs.length)
      for (const [where, side] of sides)
        lines.push(`${name} ${where}: ${side.page.buttons.map(button).join(" | ")}`);
  }
  const missed = outcomes.filter(({ outcome }) => outcome !== "pictured");
  for (const { state, size, outcome, error } of missed)
    lines.push(`${outcome.toUpperCase()} ${state}-${size}: ${error}`);
  for (const [state, reason] of Object.entries(unreachable))
    lines.push(`not shown ${state}: ${reason}`);
  for (const { journey, size, state, error } of retried)
    lines.push(`SECOND PLAY ${journey} ${size}: timed out at ${state}: ${error}`);
  lines.push(
    `pictured ${outcomes.length - missed.length} of ${outcomes.length}; lone last words in dialogs: ${alone}; ` +
      `dialogs wider than their box: ${wider}; words a control covers: ${over}; texts left no width: ${squeezed}; ` +
      `fields that cut their text: ${cut}`,
  );
  return `${lines.join("\n")}\n`;
}
