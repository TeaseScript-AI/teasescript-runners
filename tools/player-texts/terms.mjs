// The words a player's text leaves out: the owner's term rule (94397 on #5853, point 5), whose "session" and "saved
// data" stand for what is kept, and prose's everyday "can't" (docs/ui/DESIGN-AND-REVIEW-UI.md "Writing").
// A word is found within one entry; a two-word term with markup between its words is not (97461 on #6321), and what
// stands between double braces is read as an operand and is not checked.
const WORDS = [
  /\bprogress\b/iu,
  /\bplaces?\b/iu,
  /\bresume data\b/iu,
  /\bcheckpoints?\b/iu,
  /\bcannot\b/iu,
];

// Player texts outside #6203's change, each with the issue it stands under.
const EXCEPTIONS = [
  {
    file: "src/interaction-completion.ts",
    text: "This image request cannot be skipped, so it needs an image.",
    issue: 6318,
  },
];

/** A check failure for each player-audience entry whose words, without `{{ … }}` operands, hold one of WORDS. */
export function termProblems(entries) {
  const problems = [];
  for (const entry of entries) {
    if (entry.audience !== "player") continue;
    const words = entry.text.replace(/\{\{.*?\}\}/gu, " ");
    for (const word of WORDS) {
      const found = words.match(word)?.[0];
      if (found === undefined) continue;
      const known = EXCEPTIONS.some(
        (exception) => exception.file === entry.file && exception.text === entry.text,
      );
      if (!known)
        problems.push({
          file: entry.file,
          line: entry.line,
          expression: JSON.stringify(entry.text),
          diagnostic: `player text holds "${found}" (the term rule and Writing: session, saved data, can't)`,
        });
    }
  }
  return problems;
}
