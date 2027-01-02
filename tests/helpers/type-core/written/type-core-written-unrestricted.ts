// The unrestricted matrices: contents a written list, set, dict or an object's property takes, which every kind fits,
// so nothing is owed; a copy of such a place is typed as its value (V30 §12, #4262).

import {
  type Collection,
  type Form,
  name,
  optional,
  union,
  collection,
  formText,
  levelsOf,
  valueOf,
  inSlice,
  depthOf,
} from "./type-core-written.js";

/**
 * One source of `UNRESTRICTED_COLLECTION_MATRIX` or `OBJECT_PROPERTY_MATRIX`: contents an unrestricted part takes, which
 * every kind fits, so nothing is owed, or a copy of that part, typed as its value.
 */
export interface UnrestrictedCase {
  readonly name: string;
  /** The content and the arrival the name states, for a sample that reads no name. */
  readonly content: string;
  readonly arrival: string;
  readonly source: string;
  readonly place: string;
  /** The steps from the place down to its unrestricted part: elements, a property. */
  readonly path: readonly string[];
  /** The kinds the place admits at each prefix of `path`, from the place itself, `unknown` (every kind) last. */
  readonly levels: readonly (readonly string[])[];
  /**
   * What the source's last store owes: nothing, or, into a copy's part its value typed `integer`, a compile error for
   * another kind and a check of the host value.
   */
  readonly owes: "nothing" | "an error" | "a check";
  /** Whether the candidate route takes the source by its own axes: always a collection's, an object's by its written form. */
  readonly executable: boolean;
}

/**
 * The unrestricted-collection matrix (S6), rebuilt by axes: `list`, `set` and `dict`, plain, optional or as a list's
 * element × known contents × how they arrive. Nothing is owed: no diagnostic, no check, the run says DONE. A copy's
 * elements are those its store brings (`null` alone decides none). The host-fed controls are `writtenCase`s of the
 * unrestricted names.
 */
export const UNRESTRICTED_COLLECTION_MATRIX: readonly UnrestrictedCase[] = (() => {
  const out: UnrestrictedCase[] = [];
  const shell = (kind: Collection, inner: string): string =>
    kind === "list" ? `[${inner}]` : kind === "set" ? `set[${inner}]` : `dict{a: ${inner}}`;
  const empty = (kind: Collection): string =>
    kind === "list" ? "[]" : kind === "set" ? "set[]" : "dict{}";
  for (const kind of ["list", "set", "dict"] as const)
    for (const shape of ["plain", "optional", "nested"] as const)
      for (const [content, contentName, kindName] of [
        ["1", "an integer", "integer"],
        ['"text"', "text", "string"],
        ["true", "a boolean", "boolean"],
        ["null", "null", "undecided"],
        ["[1]", "a nested list", "list"],
      ] as const)
        for (const arrival of [
          "initial",
          "named",
          "later",
          "copy",
          "copy of a copy",
          "copy of a copy of a copy",
        ] as const) {
          const type =
            shape === "plain" ? kind : shape === "optional" ? `${kind}?` : `list[${kind}]`;
          const known = (inner: string): string =>
            shape === "nested" ? `[${shell(kind, inner)}]` : shell(kind, inner);
          const blank = shape === "nested" ? "[]" : empty(kind);
          const place = arrival.startsWith("copy") ? "copy" : "out";
          const chain =
            arrival === "copy"
              ? ["let copy = out"]
              : arrival === "copy of a copy"
                ? ["let middle = out", "let copy = middle"]
                : ["let first = out", "let second = first", "let copy = second"];
          const lines =
            arrival === "initial"
              ? [`let out: ${type} = ${known(content)}`]
              : arrival === "named"
                ? [`let v = ${content}`, `let out: ${type} = ${known("v")}`]
                : arrival === "later"
                  ? [`let out: ${type} = ${blank}`, `out = ${known(content)}`]
                  : [`let out: ${type} = ${blank}`, ...chain, `copy = ${known(content)}`];
          const elements = place === "copy" ? kindName : "unknown";
          const levels: string[][] =
            shape === "nested"
              ? [["list"], [kind], [elements]]
              : [shape === "optional" ? [kind, "null"].sort() : [kind], [elements]];
          out.push({
            name: `${type} holding ${contentName}, ${arrival}`,
            content: contentName,
            arrival,
            source: `${[...lines, 'say "DONE"', "exit"].join("\n")}\n`,
            place,
            path: Array<string>(levels.length - 1).fill("element"),
            levels,
            owes: "nothing",
            executable: true,
          });
        }
  return out;
})();

/**
 * #1049: an `object`'s properties admit every kind (V30 §13) in each form that holds one. Nothing is owed: no
 * diagnostic, no check, no boundary. A copy or a projection of the written `{p: 1}` has its `p` typed `integer`
 * (V30 §12): `null` makes it optional, another kind is a compile error, the host value is checked.
 */
export const OBJECT_PROPERTY_MATRIX: readonly UnrestrictedCase[] = (() => {
  const out: UnrestrictedCase[] = [];
  const object = name("object");
  const forms = [
    object,
    optional(object),
    union(object, name("string")),
    collection("list", object),
    collection("list", optional(object)),
    collection("list", union(object, name("string"))),
    optional(collection("list", object)),
    collection("list", collection("list", object)),
    collection("list", collection("list", optional(object))),
  ];
  for (const form of forms) {
    const type = formText(form);
    const index = "[0]".repeat(depthOf(form));
    const property = [...Array<string>(depthOf(form)).fill("element"), "p"];
    for (const [content, contentName] of [
      ["1", "an integer"],
      ['"text"', "text"],
      ["true", "a boolean"],
      ["null", "null"],
      ["[1]", "a list"],
      ["hostValue", "the host value"],
    ] as const)
      for (const arrival of [
        "written",
        "copy",
        "copy of a copy",
        "copy of a copy of a copy",
        "projection",
        "copy of a projection",
        "copy of a null intermediate",
      ] as const) {
        const projected = arrival === "projection" || arrival === "copy of a projection";
        const place = arrival === "written" ? "typed" : "copy";
        const part = contentName === "null" ? ["integer", "null"] : ["integer"];
        // (a copy of a union holding an object takes that member, V30 §12)
        const own = (levels: string[][]): string[][] =>
          place === "copy" && form.kind === "union"
            ? [levels[0]!.filter((kind) => kind !== "string"), ...levels.slice(1)]
            : levels;
        const chain: Record<typeof arrival, readonly string[]> = {
          written: [],
          copy: ["let copy = typed"],
          "copy of a copy": ["let middle = typed", "let copy = middle"],
          "copy of a copy of a copy": [
            "let first = typed",
            "let second = first",
            "let copy = second",
          ],
          projection: [`let copy = typed${index}.p`],
          "copy of a projection": [`let middle = typed${index}.p`, "let copy = middle"],
          "copy of a null intermediate": [
            "let middle = null",
            "middle = typed",
            "let copy = middle",
          ],
        };
        const lines = [
          `let typed: ${type} = ${valueOf(form, "{p: 1}")}`,
          ...chain[arrival],
          projected ? `copy = ${content}` : `${place}${index}.p = ${content}`,
        ];
        out.push({
          name: `${type} holding ${contentName}, ${arrival}`,
          content: contentName,
          arrival,
          source: `${[...lines, 'say "DONE"', "exit"].join("\n")}\n`,
          place,
          path: projected ? [] : property,
          // (a `null` start before the written copy keeps its `null` in the copy)
          levels: projected
            ? [part]
            : own([
                ...levelsOf(arrival === "copy of a null intermediate" ? optional(form) : form),
                place === "copy" ? part : ["unknown"],
              ]),
          owes:
            place === "typed" || contentName === "an integer" || contentName === "null"
              ? "nothing"
              : contentName === "the host value"
                ? "a check"
                : "an error",
          // (S7's slice takes object literals, property stores and reads; a union of #3965's names too, but for a copy
          // of it whole into a place without a written type, whose read the route holds, design report 90610 clause 4)
          executable:
            inSlice(form) ||
            (namedUnionIn(form) && (arrival === "written" || arrival.includes("projection"))),
        });
      }
  }
  return out;
})();

/** Whether a form holds a written union, itself or as a list's or set's element, which #3965's names take. */
function namedUnionIn(form: Form): boolean {
  if (form.kind === "union") return true;
  if (form.kind === "optional") return namedUnionIn(form.of);
  return form.kind === "collection" && form.collection !== "dict" && namedUnionIn(form.of);
}
