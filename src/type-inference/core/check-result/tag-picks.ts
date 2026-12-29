import { mayMatchTags } from "../../../tag-query.js";
import type { TypeCheckOptions } from "../../backend.js";
import { staticCode } from "../messages.js";
import type { StaticDiagnostic, StaticErrorRule } from "../result.js";
import type { SliceIndex } from "./slice-index.js";

/**
 * V30 §41 "Tagged selection": each `showImage tagged` that no package image can match by its tag tests and literal tag
 * lists, a compile error (TST002), where the compilation was given the images and no file takes a photo with tags,
 * which may join the catalog when the script runs; a comparison and a computed list count as possibly true, and an
 * image whose tags are unknown as one that may match.
 */
export function emptyPicks(
  index: SliceIndex,
  { imageCatalog, capturesTaggedPhotos }: TypeCheckOptions,
): StaticDiagnostic[] {
  if (imageCatalog === undefined || capturesTaggedPhotos === true) return [];
  if (imageCatalog.some((image) => image.tagsUnknown)) return [];
  // (each image's tags, read at the first pick)
  let images: ReadonlyMap<string, number | null>[] | undefined;
  // (picks with the same tag tests and literal lists share one answer)
  const empty = new Map<string, boolean>();
  const found: StaticDiagnostic[] = [];
  for (const query of index.tagQueries) {
    if (query.catalog !== "images" || query.select !== "random") continue;
    const { key, mayMatch } = mayMatchTags(query.steps);
    let matchesNone = empty.get(key);
    if (matchesNone === undefined) {
      images ??= imageCatalog.map(
        (image) => new Map(image.tags.map((tag) => [tag.name, tag.value])),
      );
      matchesNone = !images.some(mayMatch);
      empty.set(key, matchesNone);
    }
    if (!matchesNone) continue;
    const rule: StaticErrorRule = { rule: "empty-pick", none: imageCatalog.length === 0 };
    found.push({
      class: "compile-error",
      kind: "static",
      code: staticCode(rule),
      site: index.site(query),
      at: query,
      rule,
    });
  }
  return found;
}
