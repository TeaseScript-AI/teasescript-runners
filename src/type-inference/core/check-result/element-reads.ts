import type { Expression, PropertyAccessExpression } from "../../../ast.js";
import { emptySelectionMessage, missingLiteralKeyMessage } from "../../../element-read-checks.js";
import { listProperty } from "../../../list-methods.js";
import type { KnownValue } from "../../../static-evaluation.js";
import type { SliceIndex } from "./slice-index.js";

/** A program's element reads its known values decide (`knownElementReads`). */
export interface ElementReads {
  /** The reads that fail, each with the read, its site and today's sentence: the selections, then the index reads. */
  readonly found: readonly {
    readonly read: Expression;
    readonly at: Expression;
    readonly message: string;
  }[];
  /** The selections whose receiver's value the fold stopped at its work limit before settling: decided neither way. */
  readonly undecided: ReadonlySet<PropertyAccessExpression>;
}

/**
 * The slice's element reads that its known values prove fail, by the predicates both checkers use
 * (`element-read-checks.ts`), and the selections whose fold stopped at its work limit. A read that `is` tests never
 * fails for a missing element (`answered`).
 */
export function knownElementReads(
  index: SliceIndex,
  fold: {
    readonly known: (expression: Expression) => KnownValue | undefined;
    readonly stopped: (expression: Expression) => boolean;
  },
  answered: (read: Expression) => boolean,
): ElementReads {
  const found: { readonly read: Expression; readonly at: Expression; readonly message: string }[] =
    [];
  const undecided = new Set<PropertyAccessExpression>();
  for (const read of index.properties) {
    if (answered(read)) continue;
    const message = emptySelectionMessage(read, fold.known);
    if (message !== undefined) found.push({ read, at: read, message });
    else if (listProperty(read.property.name)?.gives === "element" && fold.stopped(read.object))
      undecided.add(read);
  }
  for (const read of index.expressions)
    if (read.kind === "indexExpression" && !answered(read)) {
      const message = missingLiteralKeyMessage(read.object, read.index);
      if (message !== undefined) found.push({ read, at: read.index, message });
    }
  return { found, undecided };
}
