// `probe.mjs --play --saves-from` (`play.mjs`' header): a case's saves of one built tree gone on with by another's engine,
// and what each gave, as text.
import { partsAt } from "./play-session.mjs";

const maxSaves = 20;
// The saves of one build after the first are made while this lasts, so that a slow case still ends within its own limit.
const savingMs = 4_000;

/**
 * `(prepared, one, builtins)` => per form what the case gave: its whole play, `waits` (how many it had) and `saves`, one
 * per run of neighbouring waits with one answer. `prepared` gives a form's build for the engine `first` and `later()`,
 * the build `second` loads of the same generated code; `play` is the player of `first`.
 */
export function keptPlays(play, first, second) {
  return function kept(prepared, one, builtins) {
    const builds = [];
    for (const form of ["release", "debug"]) {
      const { build, later } = prepared[form];
      let waits = 0;
      const whole = play(build, one, builtins, () => {
        waits += 1;
        return false;
      });
      const saves = [];
      if (whole.limited === undefined && waits > 0) {
        const loaded = attempt(later);
        // (a save is made all the same where the second engine does not load the code, and its restore says why)
        const refusing = () => {
          throw loaded.error;
        };
        const goingOn =
          loaded.error === undefined ? second : { ...second, restoreGeneratedSession: refusing };
        const until = performance.now() + savingMs;
        for (let wait = 1; wait <= Math.min(waits, maxSaves); wait += 1) {
          if (wait > 1 && performance.now() > until) break;
          const goOn = (engine, itsBuild) =>
            goneOn(whole, wait, engine, (restores, restored) =>
              play(build, one, builtins, restores, { engine: restored, build: itsBuild }),
            );
          const answer = goOn(goingOn, loaded.value);
          if (answer.answer === "parts") {
            const own = goOn(first, build);
            answer.own = JSON.stringify(own) === JSON.stringify(answer);
          }
          addSave(saves, wait, answer);
        }
      }
      builds.push({ form, ...whole, waits, saves });
    }
    return builds;
  };
}

/** What the save at `wait` gave beside the `whole` play where `engine` went on with it, `playOn` playing the case so. */
function goneOn(whole, wait, engine, playOn) {
  let met = 0;
  let reached = "unsaved";
  const restoreGeneratedSession = (...given) => {
    reached = "refused";
    const session = engine.restoreGeneratedSession(...given);
    reached = "restored";
    return session;
  };
  const { value: went, error } = attempt(() =>
    playOn(() => (met += 1) === wait, { ...engine, restoreGeneratedSession }),
  );
  const why = error && `${error.name}: ${error.message}`;
  if (reached !== "restored") return { answer: reached, why: why ?? notSaved(went) };
  if (why !== undefined) return { answer: "threw", why };
  if (went.limited !== undefined) return { answer: "limited", why: went.limited };
  const line = partsAt(whole, went);
  if (line === null) return { answer: "same" };
  return { answer: "parts", line, first: rest(whole, line), second: rest(went, line) };
}

const notSaved = ({ lines }) => lines.find((line) => line.startsWith("not saved"));

/** What a play gave from its line `line` on, counted from 1. */
const rest = ({ lines, end, stored }, line) => ({ lines: lines.slice(line - 1), end, stored });

function attempt(give) {
  try {
    return { value: give() };
  } catch (error) {
    return { error };
  }
}

function addSave(saves, wait, answer) {
  const save = { from: wait, to: wait, ...answer };
  const last = saves.at(-1);
  if (last && JSON.stringify({ ...last, from: wait, to: wait }) === JSON.stringify(save))
    last.to = wait;
  else saves.push(save);
}

/** The lines of a case's `builds` (`keptPlays`), `told` giving a play's own; a debug build like the release is one. */
export function keptLines(builds, told) {
  const lines = [];
  const seen = new Map();
  for (const { form, ...build } of builds) {
    const key = JSON.stringify(build);
    if (seen.has(key)) {
      lines.push(`${form}: as ${seen.get(key)}`);
      continue;
    }
    seen.set(key, form);
    const { waits, saves } = build;
    lines.push(`${form}, whole on the first engine:`, ...indented(told(build)));
    if (waits === 0) lines.push(`${form}: no wait to save at`);
    for (const save of saves) {
      const at = save.from === save.to ? `wait ${save.from}` : `waits ${save.from} to ${save.to}`;
      lines.push(`${form}, saved at ${at} of ${waits}: ${ANSWERS[save.answer](save)}`);
      if (save.answer === "parts")
        lines.push(
          "  first engine from there:",
          ...indented(indented(told(save.first))),
          "  second engine from there:",
          ...indented(indented(told(save.second))),
        );
    }
    const made = saves.at(-1)?.to ?? 0;
    if (made < waits)
      lines.push(
        `${form}: no save made at waits ${made + 1} to ${waits}, past ${build.limited === undefined ? "the limit of saves" : "the limit of a play"}`,
      );
  }
  return lines;
}

const ANSWERS = {
  same: () => "goes on the same",
  parts: ({ line, own, first, second }) => {
    const place = first.lines.length + second.lines.length === 0 ? "its end" : `line ${line}`;
    return `goes on, and parts at ${place}, ${own ? "as the first engine's own restore does" : "which the first engine's own restore does not"}`;
  },
  refused: ({ why }) => `DOES NOT GO ON: ${why}`,
  threw: ({ why }) => `goes on, then THREW: ${why}`,
  unsaved: ({ why }) => `the first engine makes no save there: ${why}`,
  limited: ({ why }) => `goes on, NOT PLAYED WHOLE: ${why}`,
};
const COUNTED = {
  same: "go on the same",
  parts: "part",
  refused: "do not go on",
  threw: "throw",
  unsaved: "are not made",
  limited: "are not played whole",
};

/** The count over the `builds` of every case, the first three answers always named. */
export function keptCount(builds) {
  const saves = builds.flatMap((build) => build.saves);
  const counts = Object.entries(COUNTED).flatMap(([answer, words], index) => {
    const those = saves.filter((save) => save.answer === answer);
    const count = those.reduce((sum, { from, to }) => sum + to - from + 1, 0);
    return count > 0 || index < 3 ? [`${count} ${words}`] : [];
  });
  return `saves: ${counts.join(", ")}`;
}

const indented = (lines) => lines.map((line) => `  ${line}`);
