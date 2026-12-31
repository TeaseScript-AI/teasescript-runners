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

/** A key written whole as text, in quotes, with its lasting ID behind it. */
export function writtenKey(expression: Expression): string | undefined {
  const text = staticText(expression);
  if (text === undefined) return undefined;
  const key = unwrap(expression);
  const own = key.kind === "stringLiteral" && key.keyIds?.find(({ place }) => place === "own");
  return JSON.stringify(own ? `${text}~${own.id}` : text);
}

/** How a message shows a key: a family with the `${…}` that its members differ in. */
const shown = (text: string, { family }: TextKeyUse) => (family ? `${text}\${…}` : text);

const LOADED = "A key has its lasting ID where it is loaded.";

/** What is wrong with an ID that stands where a key cannot have it, whatever the other uses of the key hold. */
function misplaced({ id, place }: KeyLastingId, use: TextKeyUse): string | null {
  const without = `Leave '~${id}' out here and write '${shown(use.name, use)}'.`;
  if (use.how === "deleteStatement") return `${without} ${LOADED}`;
  switch (place) {
    case "own":
      return null;
    case "noName":
      return `A lasting ID stands behind the name of a key, as in 'points~${id}'. Write a name before '~${id}', or leave it out.`;
    case "behindValue":
      return `The lasting ID of a key stands behind a name before the first '\${', as in 'dish~${id}.\${…}'. Move '~${id}' there, or leave it out.`;
    case "notLast":
      return `${without} The lasting ID of a key without '\${' stands at its end, as in 'points~${id}'.`;
    case "second":
      return `${without} A key has one lasting ID.`;
  }
}

/**
 * Reports what is wrong with the lasting IDs in the keys that the project writes as text, and gives each key that has
 * one. `taken` are the IDs of the project's names. A key has its ID at each `load`, and at its `save` where nothing
 * loads it.
 */
export function reportKeyIds(
  project: ProjectNames,
  taken: TakenLastingIds,
): readonly StorageKeyPlan[] {
  const texts = [...project.keyUses]
    .flatMap(([use, file]) => textKeyUse(use, file) ?? [])
    .sort((a, b) => a.file - b.file || a.span.start.offset - b.span.start.offset);
  if (texts.every(({ ids }) => ids.length === 0)) return [];
  const keyOf = ({ name, family }: TextKeyUse) => `${family ? "f" : "k"}${name}`;
  const loads = Map.groupBy(
    texts.filter(({ how }) => how === "loadExpression"),
    keyOf,
  );
  const keys = new Map<string, { readonly use: TextKeyUse; readonly own: KeyLastingId }>();
  const report = (
    { file }: TextKeyUse,
    code: "lastingIdPlace" | "lastingIdTwice" | "keyTwoIds",
    message: string,
    span: SourceSpan,
  ) => project.report(file, semanticCode[code], message, span, true);
  for (const use of texts) {
    for (const each of use.ids) {
      const problem = misplaced(each, use) ?? besideLoad(each, use);
      if (problem !== null) report(use, "lastingIdPlace", problem, each.span);
      else hold(each, use);
    }
  }
  for (const use of loads.values().flatMap((each) => each)) {
    const first = keys.get(keyOf(use));
    if (first !== undefined && use.ids.length === 0)
      project.warn(
        use.file,
        semanticCode.keyWithoutId,
        `Write '${shown(first.use.written, use)}' here too, as on ${project.where(first.use, use.file)}. Without its lasting ID this 'load' goes on with the old name when the key gets a new one.`,
        use.span,
      );
  }
  return [...keys.values()]
    .map(({ use: { name, family }, own: { id } }) => ({
      name,
      lastingId: id,
      ...(family ? { family: true as const } : {}),
    }))
    .sort((a, b) => (a.name === b.name ? (a.family ? 1 : -1) : a.name < b.name ? -1 : 1));

  /** What is wrong with the ID of a `save` whose key a `load` has too. */
  function besideLoad({ id }: KeyLastingId, use: TextKeyUse): string | null {
    const own = use.how === "saveStatement" ? loads.get(keyOf(use)) : undefined;
    if (own === undefined) return null;
    const name = shown(use.name, use);
    return own.some(({ ids }) => ids.length > 0)
      ? `Leave '~${id}' out here and write '${name}'. ${LOADED}`
      : `Move '~${id}' to the 'load' on ${project.where(own[0]!, use.file)} and write '${name}' here. ${LOADED}`;
  }

  function hold(own: KeyLastingId, use: TextKeyUse): void {
    const { id, span } = own;
    const words = `key '${shown(use.name, use)}'`;
    const same = keys.get(keyOf(use));
    if (same !== undefined) {
      if (same.own.id !== id)
        report(
          use,
          "keyTwoIds",
          `The ${words} has another lasting ID, '~${same.own.id}' on ${project.where(same.use, use.file)}. A key has one. Write '~${same.own.id}' here too.`,
          span,
        );
      return;
    }
    keys.set(keyOf(use), { use, own });
    const first = taken.get(id);
    if (first === undefined) taken.set(id, { words, span: use.span, file: use.file });
    else report(use, "lastingIdTwice", sameLastingId(project, words, id, first, use.file), span);
  }
}
