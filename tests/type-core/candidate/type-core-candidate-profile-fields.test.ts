// The player profile's fields where a script reads them (V30 §37, #6640): the session checks each as it starts, so a
// read is text, or for a name list a list of texts that is never empty, and adds no check and no warning for an unknown
// type; its uses follow the ordinary rules for text or a list of texts.

import assert from "node:assert/strict";
import test from "node:test";

import { PERSON_FIELDS, SPEAKER_NAME_LISTS } from "../../../src/speaker-terms.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles-publication.js";

/** What a use of the field `@` gives: nothing but a plan (`[]`), or its compile errors' codes. */
type Uses = readonly (readonly [use: string, errors: readonly string[]])[];

const TEXT: Uses = [
  ['say "Hi ${@}"', []],
  ["function shown: string {\n  return @\n}\nexportText(shown())", []],
  ['let answer = askText("q", prefill: @)', []],
  ["let whole: integer = @", ["TSV041"]],
  ["say round(@)", ["TSV043"]],
  ["say @ + 2", ["TSV043"]],
];
const NAMES: Uses = [
  ["say @[0]", []],
  ["exportText(@.random())", []],
  ["let found = findImages(all: @)", []],
  ["global names = @\nfor name in names {\n  say name\n}", []],
  ["let text: string = @", ["TSV041"]],
  ["say round(@[0])", ["TSV043"]],
  // (a copy is a list of its own, which keeps its elements' type past a wait)
  ["let copy = @\nwait 1 s\ncopy[0] = 4", ["TSV041"]],
];

/** `use` of each field gives its answer in every mode, and no plan has a check. */
function gives(uses: Uses, field: string): void {
  for (const [use, errors] of uses)
    for (const mode of HELD_MODES) {
      const source = `${use.replaceAll("@", `playerProfile.${field}`)}\nexit\n`;
      const { plan, diagnostics } = mode.run(() =>
        publishedRoute([{ path: "main.tease", source }], []),
      );
      const where = `${source} [${mode.name}]`;
      assert.notEqual(plan, "outside", where);
      assert.deepEqual(
        diagnostics.map((d) => d.code),
        errors,
        where,
      );
      if (plan !== null && plan !== "outside") assert.deepEqual(planCheckList(plan), [], where);
    }
}

test("each field of the profile is text, or a list of texts for a name list (V30 §37, #6640)", () => {
  for (const field of PERSON_FIELDS)
    gives(
      [[`let value: ${SPEAKER_NAME_LISTS.has(field) ? "list[string]" : "string"} = @`, []]],
      field,
    );
});

test("a text field and a name list are checked against their type at each use, with no warning (#6640)", () => {
  gives(TEXT, "firstName");
  gives(NAMES, "petNames");
});
