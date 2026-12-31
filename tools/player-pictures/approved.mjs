// The approved Playroom screens (#7503): per state `pictures.mjs` pictures, one file `approved/<state>.tsv` with a line
// per size, `SIZE<tab>HASH<tab>APPROVAL`: the pixel hash (`png.mjs`) of the picture that holds, and the address of the
// pull request or comment where it was approved. One file per state, so that two changes to different screens touch
// different files. What reads it: `screens.mjs` (its header has the contract) and `tools/issues/integration.mjs`.
import { createHash } from "node:crypto";

/** The folder of the approved set, from the repository's root. */
export const APPROVED = "tools/player-pictures/approved";
const SIZE = /^[1-9]\d*x[1-9]\d*$/u;
const HASH = /^[0-9a-f]{64}$/u;
const STATE = /^[a-z0-9][a-z0-9-]*$/u;

/** The rows of `state`'s file `text`, each `[<state>-<size>, { hash, approval }]`; throws, naming the line, on another form. */
export function parseRows(state, text) {
  if (!STATE.test(state)) throw new Error(`${APPROVED}/${state}.tsv: not a state's name`);
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line, index) => {
      const [size, hash, approval, ...rest] = line.split("\t");
      if (!SIZE.test(size ?? "") || !HASH.test(hash ?? "") || !approval || rest.length > 0)
        throw new Error(
          `${APPROVED}/${state}.tsv line ${index + 1}: not SIZE<tab>HASH<tab>APPROVAL: ${line}`,
        );
      return [`${state}-${size}`, { hash, approval }];
    });
}

/** The text of one state's file, from its rows (`{ size, hash, approval }`), sizes as `order` gives them. */
export function rowsText(rows, order) {
  const rank = (size) => (order.includes(size) ? order.indexOf(size) : order.length);
  return [...rows]
    .sort((a, b) => rank(a.size) - rank(b.size) || a.size.localeCompare(b.size))
    .map(({ size, hash, approval }) => `${size}\t${hash}\t${approval}\n`)
    .join("");
}

/** `<state>-<size>` split at its size. */
export function splitName(name) {
  const at = /-(\d+x\d+)$/u.exec(name);
  if (at === null) throw new Error(`not <state>-<size>: ${name}`);
  return { state: name.slice(0, at.index), size: at[1] };
}

/**
 * The approved set in the commit or tree `rev`: a Map of `<state>-<size>` to `{ hash, approval }`, or null where `rev`
 * has no approved folder. `git(args, input)` runs git in the repository, in any of its folders, and returns its output.
 */
export function listAt(git, rev) {
  const entries = git(["ls-tree", "-r", "-z", "--full-tree", rev, "--", `${APPROVED}/`])
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const [meta, path] = entry.split("\t");
      return { blob: meta.split(" ")[2], path };
    });
  if (entries.length === 0) return null;
  const list = new Map();
  for (const { blob, path } of entries) {
    const name = path.slice(APPROVED.length + 1);
    if (!name.endsWith(".tsv")) throw new Error(`${path}: not a state's .tsv file`);
    for (const [key, row] of parseRows(name.slice(0, -4), git(["cat-file", "blob", blob])))
      list.set(key, row);
  }
  return list;
}

/**
 * The picture names whose approved row differs between the sets `before` and `after` (`listAt`'s): added, removed or
 * of another hash. A changed approval address alone is no change of the screen.
 */
export function changedRows(before, after) {
  const names = new Set([...(before?.keys() ?? []), ...(after?.keys() ?? [])]);
  return [...names].filter((name) => before?.get(name)?.hash !== after?.get(name)?.hash).sort();
}

/**
 * The names of `changed` (`changedRows`' of a commit of a landing) that touch an approved picture: one the commit's
 * parent has, or `main` has, so that a picture an earlier change of the landing removed does not come back as new.
 */
export const touchesApproved = (changed, parent, main) =>
  changed.filter((name) => parent?.has(name) || main?.has(name));

/**
 * Where the pictures `taken` (a Map of `<state>-<size>` to its hash, `null` for a state not pictured) and the approved
 * set `list` part: `differ` (both, other hashes that `alike` does not call the same screen), `added` (pictured, not
 * approved), `gone` (approved, not among `taken`'s names) and `failed` (not pictured), each a sorted list of names.
 */
export function compareToList(taken, list, alike = (approved, hash) => approved === hash) {
  const result = { differ: [], added: [], gone: [], failed: [] };
  for (const [name, hash] of taken) {
    const approved = list?.get(name);
    if (hash === null) result.failed.push(name);
    else if (approved === undefined) result.added.push(name);
    else if (!alike(approved.hash, hash)) result.differ.push(name);
  }
  for (const name of list?.keys() ?? []) if (!taken.has(name)) result.gone.push(name);
  for (const names of Object.values(result)) names.sort();
  return result;
}

/**
 * The key of what the pictures of the commit or tree `rev` show: the hash of its files that may change a picture
 * (`mayChangePictures`), so that a commit that changes only other files (the approved rows, documents, tests) keeps it.
 */
export function inputKey(git, rev) {
  const inputs = git(["ls-tree", "-r", "-z", "--full-tree", rev])
    .split("\0")
    .filter((entry) => entry !== "" && mayChangePictures(entry.slice(entry.indexOf("\t") + 1)));
  return createHash("sha256").update(inputs.join("\0")).digest("hex");
}

// The paths whose change cannot change a picture: documents, tests but the packages the journeys play, and tools but
// those that build the Playroom, serve it or picture it. Any other path may, so a change to it is pictured.
const NO_PICTURE = [
  /^docs\//u,
  /\.md$/u,
  /^tests\/(?!fixtures\/packages\/)/u,
  /^tools\/(?!player-pictures\/|player-smoke\/|build-typescript\.mjs$)/u,
  /^benchmarks\//u,
  /^skills\//u,
  /^examples\//u,
  /^\.(?:github|forgejo|claude)\//u,
  /^(?:WISHES\.xml|\.gitattributes|\.gitignore|\.prettierignore|\.prettierrc\.json|\.oxlintrc\.json|eslint\.design\.config\.mjs|knip\.ts)$/u,
];

/** Whether a change to `path` (from the repository's root) may change a picture; the approved folder does not. */
export const mayChangePictures = (path) =>
  !path.startsWith(`${APPROVED}/`) && !NO_PICTURE.some((pattern) => pattern.test(path));

/**
 * Which line of `body` lets a change of approved screens land at `head` (its SHA or 8 hex digits or more of it, also in
 * backticks), at a line's start but for Markdown's `*` and `_`: `owner` for "Owner decision: screens approved at <head>",
 * `repair` for "Screens: visibly broken on main, repaired at <head>", and for "Screens: script text only, by <address of
 * the owner's decision>, at <head>" that address, an issue's or a comment's; else undefined.
 */
export function screensLine(body, head) {
  const lines = (body ?? "").split("\n").map((line) => line.replace(/[*_]/gu, "").trim());
  const forms = [
    ["owner", /^Owner decision: screens approved at `?(?<at>[0-9a-f]{8,40})\b/iu],
    ["repair", /^Screens: visibly broken on main, repaired at `?(?<at>[0-9a-f]{8,40})\b/iu],
    [
      undefined,
      /^Screens: script text only, by (?<by>https?:\/\/\S+\/(?:issues\/\d+|(?:issues|pulls)\/\d+#issuecomment-\d+)), at `?(?<at>[0-9a-f]{8,40})\b/iu,
    ],
  ];
  for (const [kind, form] of forms)
    for (const { at, by } of lines.map((line) => form.exec(line)?.groups ?? {}))
      if (head.startsWith(at?.toLowerCase() ?? "-")) return kind ?? by;
  return undefined;
}
