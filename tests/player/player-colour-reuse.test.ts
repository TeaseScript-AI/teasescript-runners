import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import Color from "colorjs.io";

import { setStyleProperty } from "../../player/vue/src/lib/utils.js";
import {
  readabilityFor,
  searchReadability,
} from "../../player/vue/src/transcript/messageContrast.js";

// A 1×1 canvas for Node, which `messageContrast.ts` paints on: each fill blends over what is there (source-over).
function canvasContext() {
  let fill = new Color("black");
  let pixel = [0, 0, 0, 0];
  return {
    set fillStyle(value: string) {
      fill = new Color(value);
    },
    clearRect: () => void (pixel = [0, 0, 0, 0]),
    fillRect() {
      const alpha = fill.alpha ?? 1;
      const coverage = alpha + pixel[3]! * (1 - alpha);
      const source = fill.to("srgb").toGamut({ method: "css" }).coords;
      const channel = (at: number) =>
        coverage === 0
          ? 0
          : ((source[at] ?? 0) * alpha + pixel[at]! * pixel[3]! * (1 - alpha)) / coverage;
      pixel = [channel(0), channel(1), channel(2), coverage];
    },
    getImageData: () => ({ data: pixel.map((value) => Math.round(value * 255)) }),
  };
}
before(() => {
  const context = canvasContext();
  // `messageContrast.ts` reads only `createElement("canvas").getContext` from the document.
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: () => ({ getContext: () => context }) },
  });
});
after(() => {
  Reflect.deleteProperty(globalThis, "document");
});

test("a readability answer is the search's for its own inputs, after answers for inputs that differ in any one", () => {
  const white = "rgb(255 255 255)";
  const grey = "rgb(150 150 150)";
  // Each row after the first changes one input of the first row, or, for the swapped pair, the order of the row above.
  const rows: [string, string, string | readonly string[], boolean, number][] = [
    ["first", "oklch(0.75 0.15 60)", white, false, 0],
    ["colour", "oklch(0.75 0.15 200)", white, false, 0],
    ["backdrop", "oklch(0.75 0.15 60)", grey, false, 0],
    ["enhanced", "oklch(0.75 0.15 60)", white, true, 0],
    ["tint", "oklch(0.75 0.15 60)", white, false, 0.08],
    ["pair", "oklch(0.75 0.15 60)", [white, grey], false, 0],
    ["swapped pair", "oklch(0.75 0.15 60)", [grey, white], false, 0],
  ];
  const expected = rows.map(([, colour, backdrop, enhanced, tint]) =>
    searchReadability(colour, typeof backdrop === "string" ? [backdrop] : backdrop, enhanced, tint),
  );
  assert.equal(new Set(expected.map((each) => JSON.stringify(each))).size, rows.length);
  for (const order of [rows.keys(), [...rows.keys()].reverse()])
    for (const index of order) {
      const [name, colour, backdrop, enhanced, tint] = rows[index]!;
      assert.deepEqual(readabilityFor(colour, backdrop, enhanced, tint), expected[index], name);
    }
});

test("a style property is written only where its value or its priority differs", () => {
  const declared = new Map([
    ["--same", ["red", ""]],
    ["--other", ["red", ""]],
    ["--important", ["red", "important"]],
  ]);
  const written: string[] = [];
  const style: Parameters<typeof setStyleProperty>[0] = {
    getPropertyValue: (name: string) => declared.get(name)?.[0] ?? "",
    getPropertyPriority: (name: string) => declared.get(name)?.[1] ?? "",
    setProperty(name: string, value: string | null, priority = "") {
      written.push(name);
      declared.set(name, [value ?? "", priority]);
    },
  };
  for (const name of ["--same", "--other", "--important", "--absent"])
    setStyleProperty(style, name, name === "--same" || name === "--important" ? "red" : "blue");
  assert.deepEqual(written, ["--other", "--important", "--absent"]);
  assert.deepEqual(declared.get("--important"), ["red", ""]);
});
