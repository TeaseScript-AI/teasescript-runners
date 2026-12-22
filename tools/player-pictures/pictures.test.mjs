import assert from "node:assert/strict";
import { test } from "node:test";
import { JOURNEYS, UNREACHABLE } from "./journeys.mjs";
import { measuresText, pictureJourney, select } from "./report.mjs";

test("a step that fails fails the state it was going to picture, by name, and leaves the later ones unpictured", async () => {
  const taken = [];
  const journey = {
    name: "kept",
    states: ["room-playing", "export-file", "the-end"],
    async run({ shot }) {
      await shot("page", "room-playing");
      throw new Error("locator.click: Timeout 20000ms exceeded.\nCall log: …");
    },
  };
  const outcomes = await pictureJourney(journey, {}, async (page, state) => taken.push(state));
  assert.deepEqual(taken, ["room-playing"]);
  assert.deepEqual(outcomes, [
    { state: "room-playing", outcome: "pictured" },
    { state: "export-file", outcome: "failed", error: "locator.click: Timeout 20000ms exceeded." },
    { state: "the-end", outcome: "not pictured", error: "after export-file failed" },
  ]);
});

test("--only takes a journey or one of its states and refuses an unknown name, listing the known", () => {
  const journeys = [
    { name: "hallway", states: ["hallway-start"] },
    { name: "kept", states: ["room-playing", "the-end"] },
  ];
  assert.deepEqual(
    select(journeys, ["the-end", "hallway"]).map(({ name }) => name),
    ["hallway", "kept"],
  );
  assert.throws(
    () => select(journeys, ["the-ned"]),
    /unknown journey or state: the-ned; known: hallway, hallway-start, kept, room-playing, the-end/u,
  );
});

test("the measures give each dialog's buttons, width past its box, covered words, squeezed texts, cut fields and lone last words, the page's where no dialog shows, and what was not pictured", () => {
  const side = (dialogs, buttons = []) => ({ url: "/", dialogs, page: { buttons, alone: [] } });
  const records = {
    "hallway-start-360x667": {
      page: side(
        [],
        [{ text: "Start", left: 140, top: 300, width: 80, height: 44, variant: null }],
      ),
    },
    "the-end-360x667": {
      page: side([]),
      room: side([
        {
          title: "The end",
          rows: ["stacked"],
          width: 328,
          height: 200,
          buttons: [
            { text: "Close", left: 25, top: 120, width: 278, height: 44, variant: "outline" },
          ],
          wider: 0,
          over: [],
          squeezed: [],
          cut: [],
          alone: [
            {
              word: "website.",
              lines: 2,
              text: "Sending reviews will be possible once TeaseScript has its website.",
            },
          ],
        },
        {
          title: "Edit",
          rows: [],
          width: 296,
          height: 400,
          buttons: [],
          wider: 190,
          widening: ['select "Text Number"'],
          over: [{ word: "Edit", by: "Close" }],
          squeezed: ["Winter"],
          cut: [{ field: 'select "Advanced (stored JSON)"', by: 40 }],
          alone: [],
        },
      ]),
    },
  };
  const outcomes = [
    { state: "hallway-start", size: "360x667", outcome: "pictured" },
    { state: "the-end", size: "360x667", outcome: "pictured" },
    { state: "debug-room", size: "360x667", outcome: "failed", error: "Timeout" },
  ];
  assert.equal(
    measuresText(records, outcomes, { "debug-export": "not offered" }, [
      {
        journey: "draws",
        size: "360x667",
        state: "debug-draw-value",
        error: "Timeout 20000ms exceeded.",
      },
    ]),
    [
      "hallway-start-360x667 page: Start@140,300 80x44",
      'the-end-360x667 room dialog "The end" 328x200 (stacked): Close@25,120 278x44 outline',
      '    alone "website." (2 lines): Sending reviews will be possible once TeaseScript has its website.',
      'the-end-360x667 room dialog "Edit" 296x400 WIDER by 190 (select "Text Number"): ',
      '    OVER "Edit": Close',
      '    SQUEEZED "Winter"',
      '    CUT select "Advanced (stored JSON)" by 40',
      "FAILED debug-room-360x667: Timeout",
      "not shown debug-export: not offered",
      "SECOND PLAY draws 360x667: timed out at debug-draw-value: Timeout 20000ms exceeded.",
      "pictured 2 of 3; lone last words in dialogs: 1; dialogs wider than their box: 1; words a control covers: 1; texts left no width: 1; fields that cut their text: 1",
      "",
    ].join("\n"),
  );
});

test("each state has one name across the journeys and the unreachable ones", () => {
  const names = [...JOURNEYS.flatMap(({ states }) => states), ...Object.keys(UNREACHABLE)];
  assert.deepEqual(
    names.filter((name, at) => names.indexOf(name) !== at),
    [],
  );
});
