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
  readonly ids: readonly KeyLastingId[];
  readonly span: SourceSpan;
}

function textKeyUse(use: KeyUse, file: number): TextKeyUse | null {
  const key = unwrap(use.key);
  if (key.kind !== "stringLiteral") return null;
  const { span, keyIds: ids = [] } = key;
  return { file, how: use.kind, ...fixedPart(key), ids, span };
}

function fixedPart({ parts }: StringLiteral): Pick<TextKeyUse, "name" | "family"> {
  let name = "";
  for (const part of parts) {
    if (part.kind !== "stringText") return { name, family: true };
    name += part.value;
  }
  return { name, family: false };
}

/** A key written whole as text, in quotes; none where it has a lasting ID, which may not be the key's. */
export function writtenKey(expression: Expression): string | undefined {
  const key = unwrap(expression);
  if (key.kind === "stringLiteral" && key.keyIds !== undefined) return undefined;
  const text = staticText(expression);
  return text === undefined ? undefined : JSON.stringify(text);
}

/** A key with its uses that write it as text, in the files that were validated. */
export interface Key {
  readonly thing: string;
  readonly name: string;
  readonly family: boolean;
  /** The uses where its ID belongs, also those without one: its loads, or its saves where nothing loads it. */
  readonly sites: readonly TextKeyUse[];
  /** Every lasting ID in the text of a use, in that order. */
  readonly marks: readonly Mark[];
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
  const marks = uses.flatMap((use) =>
    use.ids.map(({ id, span, right }) => {
      return { id, thing, words, file: use.file, span, right: right && atSite.has(use) };
    }),
  );
  return { thing, name, family, sites, marks };
}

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
 * Reports what is wrong with the lasting IDs of `key`, none of which stands on another thing. No message
 * chooses from today's text what had an ID before, which it cannot tell: an ID on the wrong key loses what a player
 * saved. So each asks. `complete` is whether all supplied scripts passed parsing.
 */
export function reportKey(project: ProjectNames, key: Key, complete: boolean): void {
  const { family, sites, marks } = key;
  const [first] = marks;
  if (first === undefined) return;
  const report = ({ file, span }: Mark, code: "lastingIdPlace" | "keyTwoIds", message: string) =>
    project.report(file, semanticCode[code], message, span, true);
  const other = marks.find(({ id }) => id !== first.id);
  if (other !== undefined)
    return report(
      other,
      "keyTwoIds",
      `Another lasting ID of ${first.words}, '~${first.id}', stands on ${project.where(first, other.file)}, and a key has one. What had each of its IDs in your previous version? First check that the original key or name still has its ID. Then leave only the key's own.`,
    );
  const wrong = marks.filter(({ right }) => !right);
  for (const mark of wrong)
    report(
      mark,
      "lastingIdPlace",
      `A storage key has its lasting ID in its 'load', or in its 'save' if nothing loads it: ${family ? `behind a name before the first '\${', as in 'name~${mark.id}.\${…}'` : `at the end, as in 'name~${mark.id}'`}. What had '~${mark.id}' in your previous version? First check that the original key or name still has its ID. Then take it out here.`,
    );
  if (wrong.length > 0 || !complete || sites[0]!.how !== "loadExpression") return;
  for (const use of sites)
    if (use.ids.length === 0)
      project.warn(
        use.file,
        semanticCode.keyWithoutId,
        `This 'load' has no lasting ID, and another one of ${first.words} has '~${first.id}', on ${project.where(first, use.file)}. Did this key have it in your previous version, or is it a new ID? Add it here only if it is new or belonged to this key. If unsure, check the last release first. Without it, this 'load' goes on with the old name when the key gets a new one. If something else had it, put it back there instead.`,
        use.span,
      );
}
