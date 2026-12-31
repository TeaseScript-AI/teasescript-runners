import type {
  DeleteStatement,
  KeyLastingId,
  Expression,
  LoadExpression,
  SaveStatement,
  StringLiteral,
} from "../ast.js";
import { staticText, unwrap } from "../expression-children.js";
import type { StorageKeyPlan } from "../plan/model.js";
import type { SourceSpan } from "../source.js";
import { semanticCode } from "./diagnostics.js";
import { sameLastingId, type TakenLastingIds } from "./lasting-ids.js";
import type { ProjectNames } from "./project-names.js";

export type KeyUse = LoadExpression | SaveStatement | DeleteStatement;

/** A use whose key is written as text: all of it, or a family's part before the first `${`. */
interface TextKeyUse {
  readonly file: number;
  readonly how: KeyUse["kind"];
  readonly name: string;
  readonly family: boolean;
  /** `name` with the lasting IDs that the source has in it. */
  readonly written: string;
  readonly ids: readonly KeyLastingId[];
  readonly span: SourceSpan;
}

function textKeyUse(use: KeyUse, file: number): TextKeyUse | null {
  const key = unwrap(use.key);
  if (key.kind !== "stringLiteral") return null;
  const { span, keyIds: ids = [] } = key;
  return { file, how: use.kind, ...fixedPart(key), ids, span };
}

function fixedPart({ parts }: StringLiteral): Pick<TextKeyUse, "name" | "written" | "family"> {
  let name = "";
  let written = "";
  for (const part of parts) {
    if (part.kind !== "stringText") return { name, written, family: true };
    name += part.value;
    written += part.raw;
  }
  return { name, written, family: false };
}

/** A key written whole as text, in quotes, with what the source has of lasting IDs in it. */
export function writtenKey(expression: Expression): string | undefined {
  const text = staticText(expression);
  if (text === undefined) return undefined;
  const key = unwrap(expression);
  return key.kind === "stringLiteral" && key.keyIds !== undefined
    ? `"${fixedPart(key).written}"`
    : JSON.stringify(text);
}

/** How a message names a key: a family with the `${…}` that its members differ in. */
const shown = ({ name, family }: TextKeyUse) => `key '${name}${family ? "${…}" : ""}'`;

/** A lasting ID in the text of a use of a key. */
interface Copy {
  readonly use: TextKeyUse;
  readonly own: KeyLastingId;
}

/** A key with all its uses in the project that write it as text, in the order of the text. */
interface Key {
  readonly uses: readonly TextKeyUse[];
  /** Where the key has its ID: at its loads, or at its saves where nothing loads it. */
  readonly sites: readonly TextKeyUse[];
  /** The ID that the plan gives the key. */
  readonly held: Copy | undefined;
}

function keyOf(uses: readonly TextKeyUse[]): Key {
  const saves = uses.filter(({ how }) => how === "saveStatement");
  const loads = uses.filter(({ how }) => how === "loadExpression");
  const sites = loads.length > 0 ? loads : saves;
  const use = sites.find(({ ids }) => ids.length === 1 && ids[0]!.place === "own");
  return { uses, sites, held: use && { use, own: use.ids[0]! } };
}

/** What the source has before the lasting ID `id` in the key of `use`, without other IDs: behind that the ID belongs. */
const before = ({ use, own }: Copy) =>
  use.ids.reduce(
    (text, { id }) => text.replace(`~${id}`, ""),
    use.written.slice(0, use.written.indexOf(`~${own.id}`)),
  );

/** What an error says to an ID that its own text has at a wrong place. */
function misplaced({ use: { name }, own: { id, place } }: Copy): string {
  if (place === "noName")
    return `A lasting ID stands behind the name of a key, as in 'points~${id}'. Write the name before '~${id}'.`;
  if (place === "notLast")
    return `Move '~${id}' to the end of this key. The lasting ID of a key without '\${' stands at its end, as in 'points~${id}'.`;
  return name === ""
    ? `A key that starts with '\${' has no lasting ID: one stands behind a name, as in 'dish~${id}.\${…}'.`
    : `The lasting ID of a key stands behind a name before the first '\${', as in 'dish~${id}.\${…}'. Move '~${id}' there.`;
}

/**
 * Reports what is wrong with the lasting IDs in the keys that the project writes as text, and gives each key that has
 * one. `taken` are the IDs of the project's names. What an error advises is chosen from all uses of the key: it says to
 * take an ID out only where the same ID stands at a right place too. It names the signs and where they belong, never the
 * key without them: only the creator's text has all of it.
 */
export function reportKeyIds(
  project: ProjectNames,
  taken: TakenLastingIds,
): readonly StorageKeyPlan[] {
  const uses = [...project.keyUses]
    .flatMap(([use, file]) => textKeyUse(use, file) ?? [])
    .sort((a, b) => a.file - b.file || a.span.start.offset - b.span.start.offset);
  if (uses.every(({ ids }) => ids.length === 0)) return [];
  const keys = [
    ...Map.groupBy(uses, ({ name, family }) => `${family ? "f" : "k"}${name}`).values(),
  ].map(keyOf);
  const holders = keys
    .flatMap(({ held }) => held ?? [])
    .sort((a, b) => uses.indexOf(a.use) - uses.indexOf(b.use));
  for (const { use, own } of holders) {
    const words = shown(use);
    const first = taken.get(own.id);
    if (first === undefined) taken.set(own.id, { words, span: use.span, file: use.file });
    else
      report(
        { use, own },
        "lastingIdTwice",
        sameLastingId(project, words, own.id, first, use.file),
      );
  }
  for (const key of keys) reportKey(key);
  return holders
    .map(({ use: { name, family }, own: { id } }) => ({
      name,
      lastingId: id,
      ...(family ? { family: true as const } : {}),
    }))
    .sort((a, b) => (a.name === b.name ? (a.family ? 1 : -1) : a.name < b.name ? -1 : 1));

  function report(
    { use, own }: Copy,
    code: "lastingIdPlace" | "lastingIdTwice" | "keyTwoIds",
    message: string,
  ): void {
    project.report(use.file, semanticCode[code], message, own.span, true);
  }

  function reportKey({ uses, sites, held }: Key): void {
    const copies: Copy[] = [];
    for (const use of uses)
      for (const own of use.ids) {
        const other = own.id === held?.own.id ? undefined : taken.get(own.id);
        if (other === undefined) copies.push({ use, own });
        else
          report(
            { use, own },
            "lastingIdPlace",
            `Take '~${own.id}' out here. It is the lasting ID of the ${other.words} on ${project.where(other, use.file)}.`,
          );
      }
    const first = held ?? copies[0];
    if (first === undefined) return;
    const site = sites[0]?.how === "saveStatement" ? "save" : "load";
    const others = copies.filter(({ own }) => own.id !== first.own.id);
    for (const copy of others)
      report(
        copy,
        "keyTwoIds",
        `The ${shown(copy.use)} has another lasting ID, '~${first.own.id}'${copy.use === first.use ? "" : ` on ${project.where(first.use, copy.use.file)}`}. A key has one lasting ID. Keep the one that it had first at each '${site}', and take the other out.`,
      );
    // (which of two is the key's, only the creator knows, so nothing more is said about either)
    if (others.length > 0) return;
    const right = sites.flatMap(
      (use) =>
        copies.find((copy) => copy.use === use && ["own", "second"].includes(copy.own.place)) ?? [],
    );
    // (an ID at a wrong place in the text of a load comes first: once it is right there, the others are told to go)
    const atSites = copies.filter(({ use }) => sites.includes(use));
    for (const copy of right.length > 0 || atSites.length === 0 ? copies : atSites)
      if (!right.includes(copy)) report(copy, "lastingIdPlace", advice(copy));
    if (held === undefined || site === "save") return;
    for (const use of sites)
      if (use.ids.length === 0)
        project.warn(
          use.file,
          semanticCode.keyWithoutId,
          `Put '~${held.own.id}' behind '${before(held)}' here too, as on ${project.where(held.use, use.file)}. Without its lasting ID this 'load' goes on with the old name when the key gets a new one.`,
          use.span,
        );

    function advice(copy: Copy): string {
      const { use, own } = copy;
      const rule =
        site === "load"
          ? "A key has its lasting ID where it is loaded."
          : "A key that nothing loads has its lasting ID where it is saved.";
      const inText = own.place === "own" || own.place === "second";
      if (sites.includes(use) && !right.some((other) => other.use === use)) return misplaced(copy);
      if (right.length > 0) return `Take '~${own.id}' out here. ${rule}`;
      if (!inText) return misplaced(copy);
      return sites.length > 0
        ? `Move '~${own.id}' to the '${site}' on ${project.where(sites[0]!, use.file)}, behind '${before(copy)}'. ${rule}`
        : `Write a 'load' or 'save' of this key with '~${own.id}' in it, then take '~${own.id}' out here. A key has its lasting ID where it is loaded or saved, and nothing does that here.`;
    }
  }
}
