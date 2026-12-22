// The comparison of two runs of `colour-answers.mjs`, apart from the command so that a test can import it.

/** Each case whose label or answer differs between two runs, in order, and one for a run with more cases; a theme
 * state's properties name lists by index where the run has `lists`, and are compared as those lists. */
export function compareAnswers(base, head) {
  const differences = [];
  const read = (run) => (state) =>
    state && run.lists
      ? { ...state, properties: state.properties.flatMap((index) => run.lists[index]) }
      : state;
  for (const kind of ["themes", "readability"]) {
    const [ours, theirs] = [base, head].map((run) =>
      kind === "themes" ? (run[kind] ?? []).map(read(run)) : (run[kind] ?? []),
    );
    for (let index = 0; index < Math.max(ours.length, theirs.length); index += 1) {
      const [one, other] = [ours[index], theirs[index]];
      if (JSON.stringify(one) !== JSON.stringify(other))
        differences.push({ kind, index, base: one ?? null, head: other ?? null });
    }
  }
  return differences;
}
