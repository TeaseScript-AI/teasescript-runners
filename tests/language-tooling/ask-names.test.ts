import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";

import { ASK_NAMES } from "../../src/language-facts.js";
import { askNamesChosenByKind } from "../helpers/ask-name-places.js";

const KINDS = Object.keys(ASK_NAMES);
const NAMES = [...new Set(Object.values(ASK_NAMES))];

/** The places where what chooses the string is no ask's kind, though it is written as one, and the table itself. */
const OTHERS: Readonly<Record<string, string>> = {
  "src/language-facts.ts ASK_NAMES": "the table",
  "src/language-tooling.ts HELP": "the type of the answer, beside the ask's help",
  "src/type-inference/core/messages/errors.ts iterableFix": "the type of a value",
  "src/type-inference/core/messages/errors.ts joinFix": "the type of a value",
};

test("a name that an ask's kind chooses is read from ASK_NAMES everywhere in src (#9774)", () => {
  const found = globSync("src/**/*.ts").flatMap((file) =>
    askNamesChosenByKind(file, readFileSync(file, "utf8"), NAMES, KINDS).map((place) => ({
      file: `${file} ${place.owner}`,
      place: `${file}:${place.line} ${JSON.stringify(place.text)}, chosen by ${place.chosenBy.join(" and ")}`,
    })),
  );
  assert.deepEqual(
    found.flatMap(({ file, place }) => (Object.hasOwn(OTHERS, file) ? [] : [place])),
    [],
    "Read the name from ASK_NAMES by the kind. Where the kind is not an ask's, name the place in OTHERS.",
  );
  assert.deepEqual(
    [...new Set(found.map(({ file }) => file))]
      .filter((file) => Object.hasOwn(OTHERS, file))
      .sort(),
    Object.keys(OTHERS),
  );
});

test("the search for such names finds each way a kind chooses one, and no other string", () => {
  const places = (code: string) =>
    askNamesChosenByKind("x.ts", code, NAMES, KINDS).map(({ text }) => text);
  for (const code of [
    'if (kind === "form") say("askForm x");',
    'const a = ask.kind !== "form" ? "b" : "askForm x";',
    'const a = kind === "form" && "askForm x";',
    'switch (kind) { case "form": say("askForm x"); }',
    'switch (kind) { case "date": break; default: say("askForm x"); }',
    'function f(kind) { if (kind !== "form") return; while (more) { say("askForm x"); } }',
    'function f(kind) { const form = kind === "form"; const b = form && c; if (b) say("askForm x"); }',
    'if (isChoiceAsk(ask.interactionKind)) say("askForm x");',
    'const a = names.get(kind) ?? "askForm x";',
    'const a = { form: ["askForm x"] };',
    'const a = { kind: "form", name: "askForm x" };',
    'const a = new Map([["form", "askForm x"]]);',
    'const a = named("form", "askForm x");',
  ])
    assert.deepEqual(places(code), ["askForm x"], code);
  assert.deepEqual(places('const a = kind === "form" ? `An askForm ${b} or askText` : "";'), [
    "An askForm ",
    " or askText",
  ]);
  for (const pair of ['askForm: "form"', 'askForm: { value: true, interaction: "form" }'])
    assert.deepEqual(places(`const a = { ${pair} };`), [pair]);
  for (const code of [
    'say("askForm x"); if (kind === "form") stop();',
    'if (kind === "form") stop(); say("askForm x");',
    'if (kind === "form" && name !== "askForms") say("x");',
    'if (typeof value === "number") say("askForm x");',
    'const a = { "askForm.text": "text" }; if (kind === "form") say("askForm.text");',
  ])
    assert.deepEqual(places(code), [], code);
});
