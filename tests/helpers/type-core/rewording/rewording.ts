import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { nodeChild } from "../../child-bound.js";

/*
 * long-comment -- invariant: what a reworded compile changes, what it compares, and what it leaves out
 * Whether the compiler decides by the words of its own messages (#8077): scripts compiled by the compiler as built, and
 * by one whose messages variants reworded as its modules load, in a process of its own. A plan, a refusal's place, a
 * diagnostic's code, place, severity and run check must be the same. The words themselves are not compared (advice
 * holds code forms, which a variant rewords too), nor the order of two messages at one place, which is their words'.
 * A decision shows only in a script that publishes the message it reads, so `scripts.ts` says what its scripts cover;
 * the lint `check-message-words.mjs` refuses the reading itself.
 */

/**
 * The reworded compiles, each with its variants: what one changes in every module of the compiler but those
 * `rewrite.ts` names. The first makes all its changes at once; `one-sided` leaves texts that `letters` changes.
 */
export const COMPILES = [
  [
    /** Every sentence marked by the place it is written at, so that two places never give one text. */
    "marks",
    /** Every sentence in other letters, its length kept. */
    "letters",
    /** An owed check's label (`Obligation.target`) in other step words, with a step more at each end. */
    "labels",
    /** Each of the analysis's diagnostics and its rule copied, so that nothing finds them by identity. */
    "copied diagnostics",
    /** The same of each diagnostic's owed check. */
    "copied checks",
  ],
  /** As `letters`, but a text that is only compared with stays, as a builder who rewords one side leaves it. */
  ["one-sided"],
] as const;
export type Variant = (typeof COMPILES)[number][number];

export interface Script {
  readonly files: readonly { readonly path: string; readonly source: string }[];
  readonly globals: readonly string[];
  /** Whether the route's listings of its gates and its screen's census are compared too. */
  readonly listed?: true;
}

export interface Published {
  /** The type analysis's refusal and its place, `null` for none. */
  readonly refused: string | null;
  readonly diagnostics: readonly string[];
  readonly plan: string | null;
  readonly gates?: string;
  readonly census?: string;
}

/** What `child.ts` is asked. */
export interface Order {
  /** Made one after another in each module; none for the compiler as built. */
  readonly variants: readonly Variant[];
  /** The texts that types name (`tags`). */
  readonly tags: readonly string[];
  readonly scripts: readonly Script[];
}

export interface Reply {
  /** How many edits each of the variants made, in their order. */
  readonly edits: readonly number[];
  readonly out: readonly Published[];
}

/** Words that `uses.ts` tells the graph's uses apart by, which have no type yet: step 3c of #8077 gives them one. */
const UNTYPED = ["repeat count", "range bound", "dict key"];

/**
 * The texts with a space in `src/` that are no sentence: one a type names, such as `"name pass"`, a kind whose every use
 * the type check reads; the key of a row of `FOREIGN_FORMS`, such as `for (...)`, which the parser asks it for; and
 * those of `UNTYPED`.
 */
function tags(): string[] {
  const root = fileURLToPath(new URL("../../../../../src/", import.meta.url));
  const found = new Set<string>(UNTYPED);
  const visit = (node: ts.Node): void => {
    if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal))
      found.add(node.literal.text);
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "foreignForm" &&
      ts.isStringLiteral(node.arguments[0]!)
    )
      found.add(node.arguments[0].text);
    ts.forEachChild(node, visit);
  };
  for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    // (the runtime's types name no text that a reworded module writes)
    if (!name.endsWith(".ts") || name.startsWith("runtime/")) continue;
    const text = readFileSync(`${root}${name}`, "utf8");
    // (such a text follows one of these; most files hold none)
    if (/[|:<=]\s*"\w[^"\n]* [^"\n]*"|\bforeignForm\(/.test(text))
      visit(ts.createSourceFile(name, text, ts.ScriptTarget.Latest));
  }
  return [...found].filter((text) => text.includes(" "));
}

let known: readonly string[] | undefined;

/** What the compiler publishes for each of `scripts`, reworded by all of `variants`, by none as it is built. */
export async function published(
  variants: readonly Variant[],
  scripts: readonly Script[],
): Promise<readonly Published[]> {
  const order: Order = { variants, tags: (known ??= tags()), scripts };
  const child = await nodeChild([fileURLToPath(new URL("./child.js", import.meta.url))], {
    input: JSON.stringify(order),
    maxBuffer: 1 << 28,
  });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0, child.stderr);
  // EVIDENCE: fixture: `child.ts` writes one `Reply` on its standard output.
  const { edits, out } = JSON.parse(child.stdout) as Reply;
  variants.forEach((variant, i) => assert.ok(edits[i]! > 0, `${variant} changed nothing`));
  return out;
}

/** `list` without one occurrence of each of `others`: a diagnostic given twice is not one given once. */
function without(list: readonly string[], others: readonly string[]): string[] {
  const left = [...list];
  for (const each of others) {
    const at = left.indexOf(each);
    if (at >= 0) left.splice(at, 1);
  }
  return left;
}

/** How `reworded` decides otherwise than `built`, each difference in words; none where only words differ. */
export function differences(built: Published, reworded: Published): string[] {
  const out: string[] = [];
  if (built.refused !== reworded.refused)
    out.push(`refused: ${built.refused ?? "no"} => ${reworded.refused ?? "no"}`);
  for (const each of without(built.diagnostics, reworded.diagnostics)) out.push(`lost: ${each}`);
  for (const each of without(reworded.diagnostics, built.diagnostics)) out.push(`new: ${each}`);
  if (built.plan === null || reworded.plan === null) {
    if (built.plan !== reworded.plan) out.push(built.plan === null ? "a plan" : "no plan");
  } else if (built.plan !== reworded.plan) out.push("another plan");
  if (built.gates !== reworded.gates) out.push("other gates");
  if (built.census !== reworded.census) out.push("another census");
  return out;
}
