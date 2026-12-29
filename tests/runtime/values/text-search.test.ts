import assert from "node:assert/strict";
import test from "node:test";

import { callStringMethod } from "../../../src/runtime/values/string-operations.js";
import { createSourcePosition, createSourceSpan } from "../../../src/source.js";
import { stringLength } from "../../../src/text-operations.js";

// #9148: the runtime searches with the engine's own search where that gives the same places. The answers here are those
// of the search and the length that read every code unit, kept whole for the comparison.

const SPAN = createSourceSpan(createSourcePosition(0, 0, 0), createSourcePosition(0, 0, 0));

const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

const splitsPair = (text: string, offset: number) =>
  isHigh(text.charCodeAt(offset - 1)) && isLow(text.charCodeAt(offset));

/** The offsets of the matches of `search`, by one Knuth-Morris-Pratt pass that skips a match inside a surrogate pair. */
function matches(text: string, search: string, overlapping: boolean): number[] {
  const fallback = [0];
  for (let index = 1, matched = 0; index < search.length; index += 1) {
    while (matched > 0 && search[index] !== search[matched]) matched = fallback[matched - 1]!;
    if (search[index] === search[matched]) matched += 1;
    fallback.push(matched);
  }
  const found: number[] = [];
  for (let index = 0, matched = 0; index < text.length; index += 1) {
    while (matched > 0 && text[index] !== search[matched]) matched = fallback[matched - 1]!;
    if (text[index] === search[matched]) matched += 1;
    if (matched < search.length) continue;
    const start = index + 1 - search.length;
    const whole = !splitsPair(text, start) && !splitsPair(text, index + 1);
    if (whole) found.push(start);
    matched = whole && !overlapping ? 0 : fallback[matched - 1]!;
  }
  return found;
}

/** The code points of `text` before `end`, one read at a time. */
function length(text: string, end: number): number {
  let count = 0;
  for (let index = 0; index < end; index += splitsPair(text, index + 1) ? 2 : 1) count += 1;
  return count;
}

/** What each method that searches gives for `text` and `search`, from the matches above. */
function expected(text: string, search: string) {
  const found = matches(text, search, false);
  const last = matches(text, search, true).at(-1);
  const starts = [0, ...found.map((at) => at + search.length)];
  const parts = starts.map((start, index) => text.slice(start, found[index] ?? text.length));
  return {
    contains: found.length > 0,
    indexOf: found.length === 0 ? null : length(text, found[0]!),
    lastIndexOf: last === undefined ? null : length(text, last),
    count: found.length,
    split: { kind: "list", items: parts },
    replace: parts.join("<>"),
  };
}

function check(text: string, search: string): void {
  const wanted = expected(text, search);
  const given = Object.fromEntries(
    Object.keys(wanted).map((name) => [
      name,
      callStringMethod(text, name, name === "replace" ? [search, "<>"] : [search], SPAN),
    ]),
  );
  assert.deepEqual(given, wanted, JSON.stringify([text, search]));
}

const HALVES = ["\ud83d", "\ude00"];

/** Every text of at most `most` units of `letters` and the two halves of an emoji. */
function texts(most: number, letters: readonly string[]): string[] {
  const all = [""];
  for (let from = 0, units = 0; units < most; units += 1)
    for (const to = all.length; from < to; from += 1)
      for (const unit of [...letters, ...HALVES]) all.push(all[from]! + unit);
  return all;
}

test("a search gives the places that reading every code unit gives, also with pairs, lone halves and overlaps", () => {
  const letters = ["a", "b"];
  const searches = texts(3, letters).slice(1);
  for (const text of texts(5, letters)) for (const search of searches) check(text, search);
});

test("a long search gives the same places as a short one, on a text that repeats", () => {
  for (const units of [8, 9])
    for (const edge of ["a", "b", ...HALVES]) {
      const search = "a".repeat(units - 1) + edge;
      for (const text of [search.repeat(3), `${"a".repeat(units)}${search}\ude00${search}`])
        check(text, search);
    }
});

test("a length counts each code point before its end once", () => {
  for (const text of texts(6, ["a"]))
    for (let end = 0; end <= text.length; end += 1)
      assert.equal(stringLength(text, end), length(text, end), JSON.stringify([text, end]));
});
