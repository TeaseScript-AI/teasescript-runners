/*
 * The names of a published Tease's files, as the server writes and recognises them (docs/runtime/FORMATS.md
 * "A published Tease"). A reader takes each name from the manifest and nothing from its form.
 */

export const MANIFEST_NAME = { release: "manifest.json", debug: "debug-manifest.json" } as const;

const ENDINGS = ["table.json", "mjs", "source.json", "debug.table.json", "debug.mjs"] as const;
/** What a file is, by how its name ends; the source file is one for both forms. */
export type FileEnding = (typeof ENDINGS)[number];

/** The first digits of a file's SHA-256 in its name, which help to find it: only the whole hash says what its bytes are. */
const DIGITS = 12;
const NAME = new RegExp(
  `-[0-9a-f]{${DIGITS}}\\.(${ENDINGS.join("|").replaceAll(".", "\\.")})$`,
  "u",
);

/** The UTF-8 bytes of a Tease's name in a file's: with the rest and a release's `.gz` below a file system's 255. */
const TEASE_BYTES = 200;

export function fileName(tease: string, sha256: string, ending: FileEnding): string {
  const encoder = new TextEncoder();
  let start = "";
  let bytes = 0;
  for (const character of tease) {
    bytes += encoder.encode(character).length;
    if (bytes > TEASE_BYTES) break;
    start += character;
  }
  return `${start}-${sha256.slice(0, DIGITS)}.${ending}`;
}

/** What the file called `name` is, by its digits and ending alone; `null` for a name without them. */
export function fileEnding(name: string): FileEnding | null {
  const found = NAME.exec(name)?.[1];
  return ENDINGS.find((ending) => ending === found) ?? null;
}
