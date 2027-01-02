import type { OwnedDiagnosticCode } from "./diagnostic-codes.js";
import type { ProjectDiagnostic } from "./compiler.js";
import { DiagnosticSeverity, packageFileDiagnostic } from "./diagnostics.js";
import { lastingIdOf, TAG_ID_FORM_MESSAGE } from "./lasting-id.js";
import type { Named, PackageNames } from "./package-names.js";
import type { PlanImage } from "./plan/model.js";
import { packageAssetPathProblem, type ReadPath } from "./project-paths.js";
import { TagIds } from "./semantic/tag-ids.js";
import { CONFLICTING_TAG_CODE, conflictingTagMessage, readTagText, TagSet } from "./tags.js";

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
  twoIds: "TST008",
  twoNames: "TST009",
} as const satisfies Record<string, OwnedDiagnosticCode<"compiler">>;

/**
 * The image catalog of a project: each image once, in path order, with its keywords read as tags in name order. A
 * repeated tag counts once, without a warning, because photo tools often keep `punishment` beside `punishment: 4`; its
 * number wins. `leftOut` has what the plan has not: the images whose path is an error, and each `unreadable` file or
 * folder but a script, which may be or hold images. `tagIds` has the names and IDs of all the tags in the plan's images.
 */
export function imageCatalog(
  images: readonly Named<ProjectImageFile>[],
  { files, unreadable }: PackageNames,
): {
  readonly images: readonly CatalogImage[];
  readonly leftOut: readonly CatalogImage[];
  readonly tagIds: TagIds;
  readonly diagnostics: readonly ProjectDiagnostic[];
} {
  const diagnostics: ProjectDiagnostic[] = [];
  const tagIds = new TagIds();
  const leftOut: CatalogImage[] = unreadable
    .filter(({ path, folder }) => folder === true || !path.endsWith(".tease"))
    .map(({ path }) => ({ path, tags: [], tagsUnknown: true }));
  const byPath = new Map<string, CatalogImage>();
  for (const { path, file: image } of images) {
    const { given, name } = path;
    const problem = packageAssetPathProblem(name);
    if (problem !== null || byPath.has(name)) {
      // (`readPackage` reports two paths of one name)
      if (problem !== null || files.get(name)!.length === 1)
        diagnostics.push(
          packageFileDiagnostic(
            path,
            DiagnosticSeverity.Error,
            imageDiagnosticCode.invalidPath,
            problem === null
              ? `The project has more than one image '${given}'.`
              : `'${given}' is not a package image path: ${problem}.`,
          ),
        );
      const read = new TagSet();
      for (const keyword of image.keywords) {
        const tag = readTagText(keyword);
        if (tag !== null) read.add(tag);
      }
      leftOut.push(catalogImage(path, image, read));
      continue;
    }
    const tags = new TagSet();
    const ignored: string[] = [];
    for (const keyword of image.keywords) {
      const tag = readTagText(keyword);
      if (tag === null) {
        ignored.push(keyword);
        continue;
      }
      const fault = tagIds.add(tag, () => `of the image '${name}'`);
      if (fault !== null)
        diagnostics.push(
          packageFileDiagnostic(
            path,
            fault.kind === "twoIds" ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
            imageDiagnosticCode[fault.kind],
            fault.message,
          ),
        );
      if (tags.add(tag) === "conflict") {
        diagnostics.push(
          packageFileDiagnostic(
            path,
            DiagnosticSeverity.Error,
            imageDiagnosticCode.conflictingTagValue,
            conflictingTagMessage(tags.find(tag)!, tag, name),
          ),
        );
      }
    }
    if (image.tagsProblem !== undefined) {
      diagnostics.push(
        packageFileDiagnostic(
          path,
          DiagnosticSeverity.Warning,
          imageDiagnosticCode.unreadableTags,
          `The tags of '${name}' could not be read, so 'findImages' and 'showImage tagged' do not find '${name}' by its tags. ${image.tagsProblem}`,
        ),
      );
    }
    if (ignored.length > 0) {
      diagnostics.push(
        packageFileDiagnostic(
          path,
          DiagnosticSeverity.Warning,
          imageDiagnosticCode.ignoredKeywords,
          `Keywords of '${name}' that are not tags are ignored: ${ignored.map((keyword) => `'${keyword}'`).join(", ")}. A tag uses lowercase letters a–z, digits, and hyphens, with an optional number, such as 'punishment: 4'.${ignored.some((keyword) => keyword.includes("~")) ? ` ${TAG_ID_FORM_MESSAGE}` : ""}`,
        ),
      );
    }
    byPath.set(name, catalogImage(path, image, tags));
  }
  return {
    images: [...byPath.values()].sort((left, right) => (left.path < right.path ? -1 : 1)),
    leftOut,
    tagIds,
    diagnostics,
  };
}

function catalogImage(
  path: ReadPath,
  { tagsProblem }: ProjectImageFile,
  tags: TagSet,
): CatalogImage {
  return {
    path: path.name,
    ...lastingIdOf(path),
    tags: tags.list().toSorted((left, right) => (left.name < right.name ? -1 : 1)),
    tagsUnknown: tagsProblem !== undefined,
  };
}
