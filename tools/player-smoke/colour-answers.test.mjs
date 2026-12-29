import assert from "node:assert/strict";
import { test } from "node:test";
import { compareAnswers } from "./colour-answers-compare.mjs";

const run = () => ({
  themes: [
    {
      label: "forwards light",
      theme: "light",
      properties: ["--theme-surface-canvas: oklch(0.9 0 0) "],
    },
  ],
  readability: [
    { label: "forwards oklch(0.6 0.15 30)", answer: { ink: "rgb(181 2 0)", cover: null } },
  ],
});

test("a head that gives one colour differently, or plays a case more, differs from its base there", () => {
  assert.deepEqual(compareAnswers(run(), run()), []);
  const head = run();
  head.readability[0].answer.ink = "rgb(181 2 1)";
  assert.deepEqual(
    compareAnswers(run(), head).map(({ kind, index }) => [kind, index]),
    [["readability", 0]],
  );
  // A theme state's lists, named by index: the same lists in another order are the same answers, a changed one is not.
  const listed = (lists, properties) => ({
    ...run(),
    themes: [{ ...run().themes[0], properties }],
    lists,
  });
  const root = "--theme-surface-canvas: oklch(0.9 0 0) ";
  const play = (hue) => `play --theme-surface-canvas: oklch(0.8 0.05 ${hue}) `;
  const base = listed([[root], [play(120)]], [0, 1]);
  assert.deepEqual(compareAnswers(base, listed([[play(120)], [root]], [1, 0])), []);
  assert.deepEqual(
    compareAnswers(base, listed([[root], [play(121)]], [0, 1])).map(({ kind, index }) => [
      kind,
      index,
    ]),
    [["themes", 0]],
  );
  const longer = run();
  longer.themes.push(longer.themes[0]);
  assert.deepEqual(compareAnswers(run(), longer), [
    { kind: "themes", index: 1, base: null, head: longer.themes[0] },
  ]);
});
