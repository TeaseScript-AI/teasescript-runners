import assert from "node:assert/strict";
import test from "node:test";
import { oneSpaced, warningSentence } from "./refusal-count-modes.mjs";

test("a warning's sentence holds no text of its package: quoted source text is masked, and where quotes in that text make it unclear what is quoted, no words are shown", () => {
  const HIDDEN = "(its words hold package text)";
  // (each message as the compiler writes one, its quoted part the source text of an operand)
  const may = (text) => `'${text}' may be null here. If it is, the script stops. Check '${text}'.`;
  for (const [text, shown] of [
    ["secret", "(name) may be null here"],
    ['say("a. secret")', "(name) may be null here"],
    // (quotes in the text: a word's, a string cut in two, and single-quoted strings that read as words between two parts)
    ["\"the girls' secret and the boys' bed\"", HIDDEN],
    ["\"rock ' secret ' roll\"", HIDDEN],
    ["f('secret')", HIDDEN],
    ["f(' secret ')", HIDDEN],
    ["x + 'secret' + y", HIDDEN],
    // (one apostrophe in a comment, before a period)
    ["x /* ' secret. */ + 1", HIDDEN],
    ["x /* '\n secret. ' */ + 1", HIDDEN],
  ])
    assert.equal(warningSentence(may(text), [oneSpaced(`let v = ${text}\n`)]), shown, text);
  assert.equal(
    warningSentence("The speaker's '+' takes 12 texts, but 'secret' may be a number here.", [""]),
    "The speaker's (name) takes N texts, but (name) may be a number here",
  );
  assert.equal(
    warningSentence("It has the type of line 3 of my secret/scene.tease, but may not.", [""]),
    HIDDEN,
  );
});
