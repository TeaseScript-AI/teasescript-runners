import type { Expression, Statement } from "../../../ast.js";
import { unwrap } from "../../../expression-children.js";
import { syntaxNodes } from "../../../parser/syntax-nodes.js";
import { SPEAKER_TEXT_PROPERTIES } from "../../../speaker-terms.js";
import type { PlaceId } from "../../graph.js";
import { type Steps, stepsArray } from "../contract/key-ids.js";
import type { DefinitionIndex } from "../definitions.js";
import { type Item, makeItem } from "../items.js";
import { testedBy } from "../narrowing/mentions.js";
import type { CoreProgram } from "../program.js";
import { Retained } from "../retained/retained.js";
import { momentsOf } from "./moments.js";

/**
 * What a read of a speaker's field gives, for every reader of a value: the constraint graph binds such a read to no
 * place, so only the walk, which follows the speaker, knows the stores it reads (V30 §37).
 */
export class FieldReads {
  #tested: ReadonlySet<string> | undefined;

  public constructor(
    private readonly program: CoreProgram,
    private readonly definitions: DefinitionIndex,
  ) {}

  /** Whether `value` reads a field of speakers that the walk knows; not in a region, whose program it does not cover. */
  public has(value: PlaceId): boolean {
    const { program } = this;
    if (program.regional || (program.speakerPlaces.size === 0 && program.fieldStores.size === 0))
      return false;
    if (!program.speakerPlaces.has(value) && !program.projOf.has(value)) return false;
    return this.#fields().reads(value);
  }

  /** Whether it reads a name or title of theirs, which `${...}` shows whatever its stores brought (V30 §16). */
  public isName(value: PlaceId): boolean {
    return this.has(value) && SPEAKER_TEXT_PROPERTIES.has(this.#fields().nameOf(value));
  }

  /**
   * The kinds at `rest` below the field; `undefined` where data from outside or an open part may stand. They are those
   * of all its stores, so a kind is certain only of a field that no test names, in whose branch it may not come.
   */
  public itemsAt(value: PlaceId, rest: Steps): readonly Item[] | undefined {
    if (!this.has(value)) return undefined;
    const held = momentsOf(this.program, this.definitions).field(value, stepsArray(rest));
    if (held.answer !== "known" || held.outside || held.kinds.length === 0) return undefined;
    const certain = held.kinds.length === 1 && !this.#isTested(this.#fields().nameOf(value));
    return held.kinds.map((tag) => makeItem(tag, null, { cert: certain ? "def" : "pos" }));
  }

  #fields() {
    return momentsOf(this.program, this.definitions).calls.fields;
  }

  /** Whether a type test, a `null` comparison or a `switch` anywhere names a property `name` on its path. */
  #isTested(name: string): boolean {
    return (this.#tested ??= this.#testedNames()).has(name);
  }

  #testedNames(): ReadonlySet<string> {
    const { identity, work } = this.program;
    const names = Retained.set<string>("FieldReads.tested");
    for (const { program } of identity.source.files)
      for (const node of syntaxNodes(program)) {
        work.charge("indexSteps");
        if (typeof node.kind !== "string") continue;
        // EVIDENCE: invariant: a record with a kind is a statement, an expression, or a part `testedBy` names nothing of.
        let at = testedBy(node as Statement | Expression, work);
        while (at !== null) {
          work.charge("indexSteps");
          const path: Expression = unwrap(at);
          if (path.kind === "propertyAccessExpression") names.add(path.property.name);
          at =
            path.kind === "propertyAccessExpression" || path.kind === "indexExpression"
              ? path.object
              : null;
        }
      }
    return names;
  }
}
