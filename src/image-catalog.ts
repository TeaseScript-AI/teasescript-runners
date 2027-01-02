import type { OwnedDiagnosticCode } from "./diagnostic-codes.js";
import type { ProjectDiagnostic } from "./compiler.js";
import { DiagnosticSeverity, packageFileDiagnostic } from "./diagnostics.js";
import type { PlanImage } from "./plan/model.js";
import { packageAssetPathProblem, type UnreadablePackageFile } from "./project-paths.js";
import {
  addTag,
  CONFLICTING_TAG_CODE,
  conflictingTagMessage,
  readTagText,
  type Tag,
} from "./tags.js";

/** A package image by its path, with the keywords a host read from its XMP metadata (ADR 0023). */
export interface ProjectImageFile {
  readonly path: string;
  readonly keywords: readonly string[];
  /** Why the host could not read the image's keywords, which says what to do, when it could not (#595). */
  readonly tagsProblem?: string;
}

/** A package image as the compiler knows it, which may be less than its file holds. */
export interface CatalogImage extends PlanImage {
  /** Whether the host could not read the image's tags: it may then have any, so no query is proved not to match it. */
  readonly tagsUnknown: boolean;
}

const imageDiagnosticCode = {
  invalidPath: "TSC009",
  ignoredKeywords: "TST003",
  conflictingTagValue: CONFLICTING_TAG_CODE,
  unreadableTags: "TST007",
} as const satisfies Record<string, OwnedDiagnosticCode<"compiler">>;

/**
 * The image catalog of a project: each image once, in path order, with its keywords read as tags in name order. A
 * repeated tag counts once, without a warning, because photo tools often keep `punishment` beside `punishment: 4`; its
 * number wins. `leftOut` has what the plan has not: the images whose path is an error, and each `unreadable` file or
 * folder but a script, which may be or hold images.
 */
export function imageCatalog(
  images: readonly ProjectImageFile[],
  unreadable: readonly UnreadablePackageFile[],
): {
  readonly images: readonly CatalogImage[];
  readonly leftOut: readonly CatalogImage[];
  readonly diagnostics: readonly ProjectDiagnostic[];
} {
  const diagnostics: ProjectDiagnostic[] = [];
  const leftOut: CatalogImage[] = unreadable
    .filter(({ path, folder }) => folder === true || !path.endsWith(".tease"))
    .map(({ path }) => ({ path, tags: [], tagsUnknown: true }));
  const byPath = new Map<string, CatalogImage>();
  for (const image of images) {
    const problem = packageAssetPathProblem(image.path);
    if (problem !== null || byPath.has(image.path)) {
      diagnostics.push(
        packageFileDiagnostic(
          image.path,
          DiagnosticSeverity.Error,
          imageDiagnosticCode.invalidPath,
          problem === null
            ? `The project has more than one image '${image.path}'.`
            : `'${image.path}' is not a package image path: ${problem}.`,
        ),
      );
      const read = new Map<string, Tag>();
      for (const keyword of image.keywords) {
        const tag = readTagText(keyword);
        if (tag !== null) addTag(read, tag);
      }
      leftOut.push(catalogImage(image, read));
      continue;
    }
    const tags = new Map<string, Tag>();
    const ignored: string[] = [];
    for (const keyword of image.keywords) {
      const tag = readTagText(keyword);
      if (tag === null) {
        ignored.push(keyword);
      } else if (addTag(tags, tag) === "conflict") {
        diagnostics.push(
          packageFileDiagnostic(
            image.path,
            DiagnosticSeverity.Error,
            imageDiagnosticCode.conflictingTagValue,
            conflictingTagMessage(tags.get(tag.name)!, tag, image.path),
          ),
        );
      }
    }
    if (image.tagsProblem !== undefined) {
      diagnostics.push(
        packageFileDiagnostic(
          image.path,
          DiagnosticSeverity.Warning,
          imageDiagnosticCode.unreadableTags,
          `The tags of '${image.path}' could not be read, so 'findImages' and 'showImage tagged' do not find '${image.path}' by its tags. ${image.tagsProblem}`,
        ),
      );
    }
    if (ignored.length > 0) {
      diagnostics.push(
        packageFileDiagnostic(
          image.path,
          DiagnosticSeverity.Warning,
          imageDiagnosticCode.ignoredKeywords,
          `Keywords of '${image.path}' that are not tags are ignored: ${ignored.map((keyword) => `'${keyword}'`).join(", ")}. A tag uses lowercase letters a–z, digits, and hyphens, with an optional number, such as 'punishment: 4'.`,
        ),
      );
    }
    byPath.set(image.path, catalogImage(image, tags));
  }
  return {
    images: [...byPath.values()].sort((left, right) => (left.path < right.path ? -1 : 1)),
    leftOut,
    diagnostics,
  };
}

function catalogImage(
  { path, tagsProblem }: ProjectImageFile,
  tags: ReadonlyMap<string, Tag>,
): CatalogImage {
  return {
    path,
    tags: [...tags.values()].sort((left, right) => (left.name < right.name ? -1 : 1)),
    tagsUnknown: tagsProblem !== undefined,
  };
}
