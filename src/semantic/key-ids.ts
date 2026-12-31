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

/** What the source has before the lasting ID `id` in the key of `use`: behind that the ID belongs. */
const before = (id: string, { written }: TextKeyUse) => written.slice(0, written.indexOf(`~${id}`));

const LOADED = "A key has its lasting ID where it is loaded.";

/**
 * What is wrong with an ID that stands where a key cannot have it, whatever the other uses of the key hold. It says which
 * signs to take out or move, never the key without them: only the creator's text has all of it.
 */
function misplaced({ id, place }: KeyLastingId, use: TextKeyUse): string | null {
  if (use.how === "deleteStatement") return `Take '~${id}' out here. ${LOADED}`;
  switch (place) {
    case "own":
      return null;
    case "noName":
      return `A lasting ID stands behind the name of a key, as in 'points~${id}'. Write a name before '~${id}', or take it out.`;
    case "behindValue":
      return `The lasting ID of a key stands behind a name before the first '\${', as in 'dish~${id}.\${…}'. Move '~${id}' there, or take it out.`;
    case "notLast":
      return `Move '~${id}' to the end of this key, or take it out where it is another key's. The lasting ID of a key without '\${' stands at its end, as in 'points~${id}'.`;
    case "second": {
      const own = use.ids.find((each) => each.place === "own")!;
      return `This key has '~${own.id}' too. A key has one lasting ID. Keep the one that it had first, and take the other out.`;
    }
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
    const problems = use.ids.map((each) => misplaced(each, use) ?? besideLoad(each, use));
    problems.forEach((problem, at) => {
      if (problem !== null) report(use, "lastingIdPlace", problem, use.ids[at]!.span);
    });
    // (a key with a problem says nothing yet about which ID it has)
    if (use.ids.length > 0 && problems.every((problem) => problem === null)) hold(use.ids[0]!, use);
  }
  for (const use of loads.values().flatMap((each) => each)) {
    const first = keys.get(keyOf(use));
    if (first !== undefined && use.ids.length === 0)
      project.warn(
        use.file,
        semanticCode.keyWithoutId,
        `Put '~${first.own.id}' behind '${before(first.own.id, first.use)}' here too, as on ${project.where(first.use, use.file)}. Without its lasting ID this 'load' goes on with the old name when the key gets a new one.`,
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
    return own.some(({ ids }) => ids.length > 0)
      ? `Take '~${id}' out here. ${LOADED}`
      : `Move '~${id}' to the 'load' on ${project.where(own[0]!, use.file)}, behind '${before(id, use)}'. ${LOADED}`;
  }

  function hold(own: KeyLastingId, use: TextKeyUse): void {
    const { id, span } = own;
    const words = shown(use);
    const same = keys.get(keyOf(use));
    if (same !== undefined) {
      if (same.own.id !== id)
        report(
          use,
          "keyTwoIds",
          `The ${words} has another lasting ID, '~${same.own.id}' on ${project.where(same.use, use.file)}. A key has one lasting ID. Write the one that it had first at both.`,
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
