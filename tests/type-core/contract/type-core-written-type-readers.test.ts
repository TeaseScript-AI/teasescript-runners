// The three readers of a written type read each generated form alike (#7219): the cached static types
// (`typeFromAnnotation`), the collector's terms (`typeTerm`) and the ordered tags (`annotationTags`).

import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import type { TypeAnnotation, TypeName } from "../../../src/ast.js";
import { parse } from "../../../src/parser.js";
import { isAssignable, type StaticType } from "../../../src/static-types.js";
import { typeFromAnnotation } from "../../../src/static-types/annotations.js";
import type { TypeTerm } from "../../../src/type-inference/graph.js";
import { typeTerm } from "../../../src/type-inference/collector.js";
import { writtenTermType } from "../../../src/type-inference/core/check-result/store-contracts.js";
import { annotationTags, typeTags } from "../../../src/type-inference/core/contract/terms.js";
import { VALUE_KIND_NAMES, VALUE_KINDS } from "../../../src/values/value-kinds.js";

const writeUnion = (types: readonly string[]): string => types.join(" | ");

/** How the grammar (`src/parser/types.ts`) writes each form of a type, by how many types it holds. */
const FORMS: {
  readonly [K in TypeAnnotation["kind"]]:
    | { readonly holds: "name" }
    | { readonly holds: "one"; readonly write: (type: string) => string }
    | { readonly holds: "two or more"; readonly write: (types: readonly string[]) => string };
} = {
  namedType: { holds: "name" },
  listType: { holds: "one", write: (type) => `list[${type}]` },
  setType: { holds: "one", write: (type) => `set[${type}]` },
  dictType: { holds: "one", write: (type) => `dict[string, ${type}]` },
  optionalType: { holds: "one", write: (type) => `${type}?` },
  unionType: { holds: "two or more", write: writeUnion },
};
// EVIDENCE: invariant: `FORMS` is keyed by every `TypeAnnotation` kind and by nothing else (its mapped type).
const KINDS = Object.keys(FORMS) as readonly TypeAnnotation["kind"][];

/** The names the grammar takes as types: the kinds its table writes by name. */
const NAMES = VALUE_KIND_NAMES.filter((kind): kind is TypeName => VALUE_KINDS[kind].written);

/** A written type and whether it is a union, which a form around it groups in parentheses. */
interface Written {
  readonly text: string;
  readonly union: boolean;
}

/**
 * The forms the test reads, each text once: every name; each form of one type around every name; a union of one
 * representative of each form with one of each form, in both positions; a union of three names; each form of one type
 * around each of those; every union of two names; and each collection a union repeats, beside `null` and another type too.
 */
function writtenTypes(): string[] {
  let next = 0;
  const name = (): string => NAMES[next++ % NAMES.length]!;
  const grouped = (type: Written): string => (type.union ? `(${type.text})` : type.text);
  const representative = (kind: TypeAnnotation["kind"]): Written => {
    const form = FORMS[kind];
    if (form.holds === "name") return { text: name(), union: false };
    if (form.holds === "one") return { text: form.write(name()), union: false };
    return { text: form.write([name(), name()]), union: true };
  };
  const around = (types: readonly Written[]): Written[] =>
    KINDS.flatMap((kind) => {
      const form = FORMS[kind];
      return form.holds === "one"
        ? types.map((type) => ({ text: form.write(grouped(type)), union: false }))
        : [];
    });
  const names = NAMES.map((text) => ({ text, union: false }));
  const unions = KINDS.flatMap((left) =>
    KINDS.map((right) => ({
      text: writeUnion([grouped(representative(left)), grouped(representative(right))]),
      union: true,
    })),
  );
  const three = NAMES.map((_, at) => ({
    text: writeUnion([0, 1, 2].map((step) => NAMES[(at + step) % NAMES.length]!)),
    union: true,
  }));
  const trees = [...names, ...around(names), ...unions, ...three];
  const pairs = NAMES.flatMap((left) => NAMES.map((right) => writeUnion([left, right])));
  const repeated = [
    "list[integer]",
    "set[integer]",
    "dict[string, integer]",
    "list",
    "set",
    "dict",
  ].flatMap((type) => [
    `${type} | ${type}`,
    `${type} | ${type}?`,
    `${type}? | ${type}`,
    `${type} | (${type} | ${type})?`,
    `${type} | string | ${type}`,
  ]);
  return [...new Set([...trees, ...around(trees)].map(({ text }) => text).concat(pairs, repeated))];
}

/** The annotation the parser reads from `let x: TEXT = null`, or the parser's first diagnostic. */
function annotationOf(text: string): TypeAnnotation | string {
  const { program, diagnostics } = parse(`let x: ${text} = null\n`);
  if (diagnostics.length > 0) return diagnostics[0]!.message;
  const statement = program.statements[0];
  if (statement?.kind !== "letStatement" || statement.typeAnnotation === null)
    return "no annotation";
  return statement.typeAnnotation;
}

/**
 * The part of a term no written type gives, which the check's projection (`writtenTermType`) would widen to `unknown`:
 * a kind with parts written as an atom, an object with properties, or a term of an inferred type; else `null`.
 */
function unwritten(term: TypeTerm): string | null {
  switch (term.kind) {
    case "atom":
      return VALUE_KINDS[term.name].type === "parts" ? `an atom ${term.name}` : null;
    case "dynamic":
      return null;
    case "list":
    case "set":
    case "dict":
      return unwritten(term.element);
    case "object":
      return term.properties === null ? null : "an object with properties";
    case "union":
      if (term.members.length === 0) return "an empty union";
      return term.members.map(unwritten).find((part) => part !== null) ?? null;
    case "never":
    case "restricted":
    case "ref":
      return `a ${term.kind} term`;
  }
  term satisfies never;
  return "an unknown term";
}

/** Each reader's reading of `annotation`, or what it threw. */
function readings(annotation: TypeAnnotation): {
  readonly types: StaticType | string;
  readonly terms: TypeTerm | string;
  readonly tags: readonly string[] | string;
} {
  const reading = <T>(read: () => T): T | string => {
    try {
      return read();
    } catch (error) {
      return `threw ${String(error)}`;
    }
  };
  return {
    types: reading(() => typeFromAnnotation(annotation)),
    terms: reading(() => typeTerm(annotation)),
    tags: reading(() => annotationTags(annotation)),
  };
}

/**
 * Where two readers read `text` apart, named as the pair: the static types against the term as a check takes it
 * (`writtenTermType`), and the ordered tags against the term's own tags (`typeTags`), each kind once, as the tags' one
 * reader keeps them (`spelledBy`). The union the static types join is shared by both sides, so each member's own static
 * type must also still fit the whole.
 */
function disagreements(text: string, annotation: TypeAnnotation): string[] {
  const said = (value: unknown): string =>
    typeof value === "string" ? value : JSON.stringify(value);
  const { types, terms, tags } = readings(annotation);
  if (typeof terms === "string") return [`${text}: the collector's terms ${terms}`];
  const odd = unwritten(terms);
  if (odd !== null) return [`${text}: the collector's term holds ${odd}`];
  const found: string[] = [];
  const asType = writtenTermType(terms);
  if (!isDeepStrictEqual(types, asType))
    found.push(
      `${text}: the cached static types and the collector's terms read it apart: ${said(types)}, ${said(asType)}`,
    );
  const termTags = [...new Set(typeTags(terms))];
  if (!isDeepStrictEqual(typeof tags === "string" ? tags : [...new Set(tags)], termTags))
    found.push(
      `${text}: the ordered tags and the collector's terms read it apart: ${said(tags)}, ${said(termTags)}`,
    );
  if (annotation.kind === "unionType" && typeof types !== "string")
    for (const member of annotation.members) {
      const own = typeFromAnnotation(member);
      if (!isAssignable(types, own))
        found.push(`${text}: the cached static types' union ${said(types)} drops ${said(own)}`);
    }
  return found;
}

/** The pairs of forms the generated unions put side by side, and whether one union holds three members. */
function unionShapes(annotations: readonly TypeAnnotation[]): {
  readonly pairs: ReadonlySet<string>;
  readonly three: boolean;
} {
  const pairs = new Set<string>();
  let three = false;
  for (const annotation of annotations)
    if (annotation.kind === "unionType") {
      if (annotation.members.length >= 3) three = true;
      else pairs.add(`${annotation.members[0]!.kind} | ${annotation.members[1]!.kind}`);
    }
  return { pairs, three };
}

test("the three readers of a written type read each generated form alike", () => {
  const annotations: TypeAnnotation[] = [];
  const found: string[] = [];
  for (const text of writtenTypes()) {
    const annotation = annotationOf(text);
    if (typeof annotation === "string") {
      found.push(`${text}: the grammar refuses it (${annotation})`);
      continue;
    }
    annotations.push(annotation);
    found.push(...disagreements(text, annotation));
  }
  const { pairs, three } = unionShapes(annotations);
  assert.deepEqual(
    KINDS.flatMap((left) => KINDS.map((right) => `${left} | ${right}`)).filter(
      (pair) => !pairs.has(pair),
    ),
    [],
  );
  assert.ok(three);
  assert.deepEqual(found, []);
});
