import type { Expression, Program } from "../ast.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../diagnostics.js";
import { unwrap } from "../expression-children.js";
import { isLastingId, TAG_ID_FORM_MESSAGE } from "../lasting-id.js";
import { tagSites } from "../project-globals.js";
import type { ProjectProgram } from "../semantic.js";
import { type NamedTag, tagNameText, writtenTagName, type WrittenTag } from "../tags.js";
import { semanticCode } from "./diagnostics.js";
import type { ProjectNames } from "./project-names.js";

/** The first place of a name or an ID of a tag, in the words of a message in the file of this index. */
interface Use {
  readonly tag: NamedTag;
  readonly where: (file: number) => string;
}

/**
 * The names and lasting IDs of the tags of a Tease, as they stand in its pictures and then in its files: one name has
 * one ID, and one ID has one name unless the tag was renamed (ADR 0040).
 */
export class TagIds {
  readonly #names = new Map<string, Use>();
  readonly #ids = new Map<string, Use>();
  readonly #told = new Set<string>();

  /** The same names and IDs, to go on from while these stay as they are. */
  public copy(): TagIds {
    const copy = new TagIds();
    for (const [name, use] of this.#names) copy.#names.set(name, use);
    for (const [id, use] of this.#ids) copy.#ids.set(id, use);
    for (const text of this.#told) copy.#told.add(text);
    return copy;
  }

  /** What is wrong with `tag` beside those before it, told once for each name with its ID. */
  public add(
    tag: NamedTag,
    where: Use["where"],
    file = -1,
  ): { readonly kind: "twoIds" | "twoNames"; readonly message: string } | null {
    const { name, lastingId } = tag;
    if (lastingId === undefined) return null;
    const use: Use = { tag, where };
    const named = this.#names.get(name) ?? use;
    const own = this.#ids.get(lastingId) ?? use;
    this.#names.set(name, named);
    this.#ids.set(lastingId, own);
    const twoIds = named.tag.lastingId !== lastingId;
    const text = tagNameText(tag);
    if ((!twoIds && own.tag.name === name) || this.#told.has(text)) return null;
    this.#told.add(text);
    const first = twoIds ? named : own;
    const other = `'${tagNameText(first.tag)}' ${first.where(file)}`;
    return twoIds
      ? {
          kind: "twoIds",
          message: `'${text}' and ${other} are two tags with one name. If they are one tag, write the same ID at both. If not, give one of them another name.`,
        }
      : {
          kind: "twoNames",
          message: `'${text}' has the ID of ${other}, so the two count as one tag. Was the tag renamed? Then write one name at both. If '${name}' is another tag, it needs its own ID.`,
        };
  }
}

/** The name of a tag in a text, up to a number that may be worked out, as in `"punishment~a7k2p: ${level}"`. */
function tagInText(element: Expression): NamedTag | null {
  const literal = unwrap(element);
  if (literal.kind !== "stringLiteral") return null;
  const [start] = literal.parts;
  const text = start?.kind === "stringText" ? start.value : "";
  const colon = text.indexOf(":");
  if (colon === -1 && literal.parts.length > 1) return null;
  return writtenTagName(colon === -1 ? text : text.slice(0, colon));
}

/** The elements of a list or set that is written right there; `undefined` for one that comes from elsewhere. */
export function writtenElements(list: Expression): readonly Expression[] | undefined {
  const literal = unwrap(list);
  return literal.kind === "listLiteral" || literal.kind === "setLiteral"
    ? literal.elements
    : undefined;
}

/**
 * The lists of tags that `program` gives to a query's `all:`, `none:` or `any:` and to `takePhoto(tags:)`, with the
 * names of the tags in its queries.
 */
export function writtenTagSites(program: Program): {
  readonly lists: readonly Expression[];
  readonly names: readonly WrittenTag[];
} {
  const lists: Expression[] = [];
  const names: WrittenTag[] = [];
  for (const site of tagSites(program))
    if (site.kind === "callExpression") {
      for (const argument of site.arguments)
        if (argument.kind === "namedArgument" && argument.name.name === "tags")
          lists.push(argument.value);
    } else
      for (const step of site.steps)
        if (step.kind === "tagList") lists.push(step.value);
        else if (step.kind === "tag") names.push(step);
        else if (step.kind === "tagCompare") names.push({ ...step, span: step.nameSpan });
  return { lists, names };
}

/** Every tag that a file writes where nothing but a tag can stand (V30 §41), from its start to its end. */
export function writtenTags(
  program: Program,
  headerTags: readonly WrittenTag[] = [],
): readonly WrittenTag[] {
  const { lists, names } = writtenTagSites(program);
  const listed = lists.flatMap((list) =>
    (writtenElements(list) ?? []).flatMap((element) => {
      const tag = tagInText(element);
      return tag === null ? [] : [{ ...tag, span: unwrap(element).span }];
    }),
  );
  return [
    ...headerTags,
    ...[...names, ...listed].sort(
      (left, right) => left.span.start.offset - right.span.start.offset,
    ),
  ];
}

const hasWrongId = ({ lastingId }: NamedTag) => lastingId !== undefined && !isLastingId(lastingId);

/** The errors of a file's tags whose ID has another form: all that is known of them where it has a syntax error. */
export function tagIdFormErrors(tags: readonly WrittenTag[]): readonly Diagnostic[] {
  return tags
    .filter(hasWrongId)
    .map(({ span }) =>
      createDiagnostic(
        DiagnosticSeverity.Error,
        semanticCode.lastingIdForm,
        TAG_ID_FORM_MESSAGE,
        span,
      ),
    );
}

/**
 * Reports each tag of the project's files whose lasting ID has another form, each with a name that has another ID
 * before it, and each with an ID that has another name before it. `pictures` has the tags of the package's pictures. A
 * file that `validate` leaves out gets no report, but its tags count.
 */
export function reportTagIds(
  project: ProjectNames,
  files: readonly ProjectProgram[],
  validate: (file: number) => boolean,
  pictures: TagIds | undefined,
): void {
  const ids = pictures?.copy() ?? new TagIds();
  for (const [file, { program, headerTags }] of files.entries()) {
    const tags = writtenTags(program, headerTags);
    if (validate(file)) project.diagnostics[file]!.push(...tagIdFormErrors(tags));
    for (const tag of tags) {
      if (hasWrongId(tag)) continue;
      const { span } = tag;
      const fault = ids.add(tag, (from) => `on ${project.where({ file, span }, from)}`, file);
      if (fault === null || !validate(file)) continue;
      if (fault.kind === "twoIds")
        project.report(file, semanticCode.tagWithTwoIds, fault.message, span, true);
      else
        project.diagnostics[file]!.push(
          createDiagnostic(DiagnosticSeverity.Warning, "TST009", fault.message, span),
        );
    }
  }
}
