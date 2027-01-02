/** What V30 says that a built-in takes and gives: a sentence of it with a right use and a wrong one beside it. */
import type { Row } from "../../../../src/type-inference/checker/forms.js";
import type {
  Kinds,
  KindTable,
  PlainSide,
  Shape,
} from "../../../../src/type-inference/checker/kinds.js";

/** One side of a value: a plain one, or a collection of what stands in it. */
type Side = PlainSide | { readonly shape: Shape; readonly of: readonly Side[] };
export type Sides = readonly Side[];
const collection =
  (shape: Shape) =>
  (...of: Sides): Side => ({ shape, of });
export const list = collection("list");
export const set = collection("set");
export const dict = collection("dict");
// DEPTH: the nesting of a side that a case writes out.
export const kindsOf = (table: KindTable, sides: Sides): Kinds =>
  sides.reduce<Kinds>(
    (all, side) =>
      all.or(typeof side === "string" ? table.of(side) : kindsOf(table, side.of).in(side.shape)),
    table.none,
  );

export interface Case {
  readonly name: string;
  /** The section of V30 and its words. */
  readonly says: string;
  /** What goes in, a method's or a property's own value first. */
  readonly right: readonly Sides[];
  readonly gives: Sides;
  /** The same use with one input that V30 refuses, and which one that is. */
  readonly wrong: { readonly inputs: readonly Sides[]; readonly at: number };
  /** Whether the script waits in it, where V30 says so. */
  readonly waits?: true;
}

export const FUNCTION_CASES: readonly Case[] = [
  {
    name: "randomWeighted",
    says: "V30 §4, Weighted choice: Given a dict, it returns one of its keys, weighted by the values",
    right: [[dict("integer")]],
    gives: ["string"],
    wrong: { inputs: [["string"]], at: 0 },
  },
  {
    name: "randomWeighted",
    says: "V30 §4, Weighted choice: given a list of objects and `weight:`, it returns a copy of one element",
    right: [[list("object")], ["string"]],
    gives: ["object"],
    wrong: { inputs: [[list("object")], ["integer"]], at: 1 },
  },
  {
    name: "hashFile",
    says: "V30 §13, Hashes: They hash only text and files. Reading the file takes a short wait",
    right: [["string"]],
    gives: ["string"],
    wrong: { inputs: [["string", "null"]], at: 0 },
    waits: true,
  },
  {
    name: "fileToBase64",
    says: "V30 §33, Stored files: reads a stored file's bytes and returns them as plain Base64 text",
    right: [["string"]],
    gives: ["string"],
    wrong: { inputs: [["string", "null"]], at: 0 },
    waits: true,
  },
  {
    name: "fileFromBase64",
    says: "V30 §33, Stored files: returns its store-issued file reference, a `string`. `default:` is text or `null`",
    right: [["string"], ["null"]],
    gives: ["string", "null"],
    wrong: { inputs: [["integer"], ["null"]], at: 0 },
    waits: true,
  },
];

export const METHOD_CASES: readonly Case[] = [
  {
    name: "capture",
    says: "V30 §8, Regexes: a `string?[]?`: `null` without a match; a group that did not take part is `null`",
    right: [["string"], ["regex"]],
    gives: [list("string", "null"), "null"],
    wrong: { inputs: [["string"], ["string"]], at: 1 },
  },
  {
    name: "pause",
    says: "V30 §22, Media handles: music.pause(); V30 §27, Handles: t.pause()",
    right: [["media", "timer"]],
    gives: ["null"],
    wrong: { inputs: [["media", "null"]], at: 0 },
  },
  {
    name: "toObject",
    says: "V30 §15, Enums: `Exercise.toObject()` makes a new object with the data of each entry",
    right: [["unknown"]],
    gives: ["object"],
    wrong: { inputs: [["object"]], at: 0 },
  },
];

/** Which inputs hold a side that the row refuses. */
export const refusedBy = ({ needs }: Row, inputs: readonly Kinds[]): readonly number[] =>
  inputs.flatMap((kinds, index) => {
    const need = needs[index];
    return need === undefined || kinds.allowed(need) === kinds ? [] : [index];
  });
