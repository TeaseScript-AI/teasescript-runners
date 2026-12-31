import { COPIED_QUOTES } from "../lexer-open-text.js";
import { MAIN_FILE_PATH } from "../project-paths.js";
import { compareReleases, isRelease } from "../release.js";
import { semanticCode, type NamePassCode } from "./diagnostics.js";

const QUOTES = ['"', "`", ...COPIED_QUOTES.keys()].join("");
const QUOTES_AROUND = new RegExp(`^[${QUOTES}]+|[${QUOTES}]+$`, "gu");

/** What is wrong with a header's version of this `text` in the file at `path`, or `null` (V30 §41). */
export function versionFault(
  text: string,
  path: string,
): { readonly code: NamePassCode; readonly message: string } | null {
  if (path !== MAIN_FILE_PATH)
    return {
      code: semanticCode.misplacedVersion,
      message: `A Tease has one version, in the header of ${MAIN_FILE_PATH}. Move this line there, or leave it out if ${MAIN_FILE_PATH} has one.`,
    };
  const message = formFault(text);
  return message === null ? null : { code: semanticCode.invalidVersion, message };
}

function formFault(text: string): string | null {
  if (text === "") return "Write the version behind 'version:', such as version: 2.0.0.";
  const bare = text.replace(QUOTES_AROUND, "").trim();
  if (!isRelease(bare))
    return `'${text}' is not a version. Write whole numbers with a dot between them, such as version: 2.0.0.`;
  if (compareReleases(bare, "0") === 0)
    return "A version is above 0, such as version: 0.1 or version: 1.0.";
  return bare === text ? null : `Write the version without quotes: version: ${bare}`;
}
