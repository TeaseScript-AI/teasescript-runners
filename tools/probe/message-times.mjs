// The times of messages said within one step of the clock, for `probe.mjs --message-times`. While media plays, the probe
// moves the clock on by up to 1 s, and the runtime then runs every cue in that step, each at its own moment, in one
// operation, whose events carry no time.

/**
 * Puts in `times`, by its event's `sequence`, the script time of each message that `session`, moved on from `from` to
 * `to` with the progress `reports` of the media `playing` at `from`, says before its next input. A fork goes through the
 * step one due moment at a time, so the session itself stays as it is. `run(operate)` gives an operation's result, or
 * `null` where it does not end.
 */
export function timesWithin(session, playing, from, to, reports, run, times) {
  // (the runtime reads progress between two reports as moving evenly, so these are the step's own)
  const move = (moved, at) =>
    moved.observeTime(
      at,
      reports.map((report, index) => {
        const { reportedProgressMs: start } = playing[index];
        const gone = (report.progressMs - start) * ((at - from) / (to - from));
        return { ...report, progressMs: start + gone };
      }),
    );
  const ahead = session.fork();
  for (let at = from; at < to && ahead.view().status === "waiting";) {
    const whole = ahead.fork();
    move(whole, to);
    // (moved on by the whole step, a session stands at the first moment that has something to run, else at its end)
    const first = whole.view().currentSessionTimeMs;
    at = first > at ? first : to;
    move(ahead, at);
    const result = run(() => ahead.runOn());
    if (result === null) return;
    for (const { kind, sequence } of result.events) if (kind === "say") times.set(sequence, first);
  }
}
