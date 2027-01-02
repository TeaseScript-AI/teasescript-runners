// The transfer mark at a read (#2772; #2806 rounds 7, 8 and 10): the one rule every reader that carries it applies. It
// marks what the core answers from a function's transfers: a parameter without a written type, and the part of a
// written parameter's value its type leaves open (`untypedParameter`, the name it had when it marked only the first).
import type { PlaceKind } from "../graph.js";
import { permittedAt, unrestricted } from "./admission/permitted.js";
import { spellsEveryPart, writtenOf } from "./contract/terms.js";
import type { Item } from "./items.js";

/**
 * The items a read of `place` at `path` (asked only where a mark may stop) gives: marked where they come from a
 * parameter without a written type (V30 §18) or one whose type leaves a part open (`spellsEveryPart`). The mark stops
 * as far as a written type spells the path (`permittedAt`, ADR 0021 1.3), since that place keeps its check:
 * `list[integer]` spells its elements; a bare `object`, `list` or `dict` spells none of what it holds.
 */
export function placeMarked(
  place: PlaceKind | undefined,
  path: () => { readonly length: number; at(index: number): string | undefined },
  items: Item[],
): Item[];
export function placeMarked(
  place: PlaceKind | undefined,
  path: () => { readonly length: number; at(index: number): string | undefined },
  items: readonly Item[],
): readonly Item[];
export function placeMarked(
  place: PlaceKind | undefined,
  path: () => { readonly length: number; at(index: number): string | undefined },
  items: readonly Item[],
): readonly Item[] {
  const written = place === undefined ? null : writtenOf(place);
  if (place?.kind === "parameter") {
    // (what the core reads of a parameter is its calls' and its default's unless its written type spells every part,
    // `spellsEveryPart`: then at any path, its root and a spelled part of it included)
    if (written === null || !spellsEveryPart(written))
      return items.map((item) =>
        item.tag === "empty" ? item : { ...item, untypedParameter: true },
      );
  }
  if (!items.some((item) => item.untypedParameter === true)) return items;
  const spelled = written === null ? null : permittedAt(written, path());
  if (spelled === null || unrestricted(spelled)) return items;
  return items.map((item) => {
    if (item.untypedParameter !== true) return item;
    const { untypedParameter: _mark, ...unmarked } = item;
    return unmarked;
  });
}
