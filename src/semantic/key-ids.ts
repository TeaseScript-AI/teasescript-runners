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
import type { Mark } from "./lasting-ids.js";
import type { ProjectNames } from "./project-names.js";

export type KeyUse = LoadExpression | SaveStatement | DeleteStatement;

/** A use whose key is written as text: all of it, or a family's part before the first `${`. */
interface TextKeyUse {
  readonly file: number;
  readonly how: KeyUse["kind"];
  readonly name: string;
  readonly family: boolean;
  /** `name` as the source has it, with the lasting IDs in it. */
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

/** A key written whole as text, in quotes; none where it has a lasting ID, which may not be the key's. */
export function writtenKey(expression: Expression): string | undefined {
  const key = unwrap(expression);
  if (key.kind === "stringLiteral" && key.keyIds !== undefined) return undefined;
  const text = staticText(expression);
  return text === undefined ? undefined : JSON.stringify(text);
}

/** A lasting ID in the text of a use of a key. */
export interface KeyMark extends Mark {
  readonly use: TextKeyUse;
  readonly place: KeyLastingId["place"];
}

/** A key with all its uses in the project that write it as text, in the order of the text. */
export interface Key {
  readonly thing: string;
  readonly name: string;
  readonly family: boolean;
  readonly words: string;
  /** Where the key has its ID: at its loads, or at its saves where nothing loads it. */
  readonly sites: readonly TextKeyUse[];
  readonly marks: readonly KeyMark[];
}

/** The keys that the project writes as text; none where none of them has a lasting ID. */
export function keysWithIds(project: ProjectNames): readonly Key[] {
  const uses = [...project.keyUses].flatMap(([use, file]) => textKeyUse(use, file) ?? []);
  if (uses.every(({ ids }) => ids.length === 0)) return [];
  uses.sort((a, b) => a.file - b.file || a.span.start.offset - b.span.start.offset);
  const groups = Map.groupBy(uses, ({ name, family }) => `${family ? "f" : "k"}${name}`);
  return [...groups].map(([thing, group]) => keyOf(thing, group));
}

function keyOf(thing: string, uses: readonly TextKeyUse[]): Key {
  const { name, family } = uses[0]!;
  const words = name === "" ? "a key without a name" : `the key '${name}${family ? "${…}" : ""}'`;
  const loads = uses.filter(({ how }) => how === "loadExpression");
  const sites = loads.length > 0 ? loads : uses.filter(({ how }) => how === "saveStatement");
  const atSite = new Set(sites);
  const marks = uses.flatMap((use) => {
    const own = atSite.has(use) ? use.ids.find(({ place }) => place === "own") : undefined;
    return use.ids.map((each) => ({
      id: each.id,
      thing,
      words,
      file: use.file,
      span: each.span,
      right: each === own,
      use,
      place: each.place,
    }));
  });
  return { thing, name, family, words, sites, marks };
}

export const siteWord = ({ sites }: Key) => (sites[0]?.how === "saveStatement" ? "save" : "load");

/** The keys that have a lasting ID, as the plan lists them. */
export function plannedKeys(keys: readonly Key[]): readonly StorageKeyPlan[] {
  return keys
    .flatMap(({ name, family, marks }) => {
      const mark = marks.find(({ right }) => right);
      if (mark === undefined) return [];
      return [{ name, lastingId: mark.id, ...(family ? { family: true as const } : {}) }];
    })
    .sort((a, b) => (a.name === b.name ? (a.family ? 1 : -1) : a.name < b.name ? -1 : 1));
}

/**
 * What stands before the lasting ID where `use`, a use of its key that may have it, is given one: all of a whole key; of
 * a family its fixed part, without the signs that follow its last word where the source spells them as they are.
 */
function before({ name, written, family, ids }: TextKeyUse): string {
  const text = ids.reduce((rest, { id }) => rest.replace(`~${id}`, ""), written);
  return (family && text === name && text.replace(/[^\p{L}\p{N}_]+$/u, "")) || text;
}

/**
 * Reports what is wrong with the lasting IDs of `key`, none of which stands on another thing. The text of today shows
 * where an ID stands, never what had it in the version that players have saved with: so a message that would give the
 * key an ID, or take the last copy of one away, asks for that first.
 */
export function reportKey(project: ProjectNames, key: Key): void {
  const { name, family, words, sites, marks } = key;
  const site = siteWord(key);
  const [first] = marks;
  if (first === undefined) return;
  if (name === "") return marks.forEach((mark) => report(mark, "lastingIdPlace", nameless(mark)));
  const other = marks.find(({ id }) => id !== first.id);
  if (other !== undefined)
    return report(
      other,
      "keyTwoIds",
      `The${words.slice(3)} has two lasting IDs, '~${first.id}' on ${project.where(first, other.file)} and '~${other.id}' here. A key has one. Keep the one that it had in your previous version, at each '${site}' of the key. If something else had the other one, put it back there first. Then take the other one out.`,
    );
  const right = marks.find((mark) => mark.right);
  if (right === undefined) {
    const mark = marks.find(({ use }) => sites.includes(use)) ?? first;
    return report(mark, "lastingIdPlace", asking(mark));
  }
  const have = new Set(marks.flatMap((mark) => (mark.right ? [mark.use] : [])));
  const atSite = new Set(sites);
  for (const mark of marks)
    if (!mark.right)
      report(
        mark,
        "lastingIdPlace",
        have.has(mark.use)
          ? `Take '~${mark.id}' out here. This key has it twice.`
          : atSite.has(mark.use)
            ? `Move '~${mark.id}' behind '${before(mark.use)}' here, as on ${project.where(right, mark.file)}. ${rule()}`
            : `Take '~${mark.id}' out here. The '${site}' on ${project.where(right, mark.file)} has it, and ${words} has its lasting ID only there.`,
      );
  if (site === "load")
    for (const use of sites)
      if (use.ids.length === 0)
        project.warn(
          use.file,
          semanticCode.keyWithoutId,
          `Put '~${right.id}' behind '${before(use)}' here too, as on ${project.where(right, use.file)}. Without its lasting ID this 'load' goes on with the old name when the key gets a new one.`,
          use.span,
        );

  function report(mark: KeyMark, code: "lastingIdPlace" | "keyTwoIds", message: string): void {
    project.report(mark.file, semanticCode[code], message, mark.span, true);
  }

  function rule(): string {
    return family
      ? "The lasting ID of a key with '${' stands behind a name before the first one."
      : "The lasting ID of a key without '${' stands at its end.";
  }

  function asking({ id, use, file }: KeyMark): string {
    const [to] = sites;
    const here = to !== undefined && sites.includes(use);
    const where =
      to === undefined
        ? "A key has its lasting ID where it is loaded or saved, and nothing does that here."
        : here
          ? rule()
          : `A key has its lasting ID where it is ${site === "load" ? "loaded" : "saved"}.`;
    const then =
      to === undefined
        ? `write a 'load' or 'save' of the key with '~${id}' in it`
        : here
          ? `put it behind '${before(use)}'`
          : `put it behind '${before(to)}' in the '${site}' on ${project.where(to, file)}`;
    return `${where} Was '~${id}' of ${words} in your previous version? If so, ${then}. If something else had it, put it back there. Then take it out here.`;
  }
}

/** What an error says to a lasting ID in a key that has no name before the first `${`. */
function nameless({ id, use: { family } }: KeyMark): string {
  const example = family ? `dish~${id}.\${…}` : `points~${id}`;
  return `A lasting ID stands behind the name of a key, as in '${example}', and there is no name here. What had '~${id}' in your previous version? Put it back there, and take it out here.`;
}
