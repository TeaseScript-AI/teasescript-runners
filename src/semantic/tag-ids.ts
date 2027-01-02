import type { Expression, Program } from "../ast.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../diagnostics.js";
import { unwrap } from "../expression-children.js";
import { tagIdFormMessage } from "../lasting-id.js";
import { tagSites } from "../project-globals.js";
import type { ProjectProgram } from "../semantic.js";
import { listedNumberRule, tagInElement } from "../tag-query.js";
import { hasWrongId, type NamedTag, tagNameText, twoIdsMessage, type WrittenTag } from "../tags.js";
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
      ? { kind: "twoIds", message: twoIdsMessage(tag, other) }
      : {
          kind: "twoNames",
          message: `'${text}' has the ID of ${other}, so the two count as one tag. Was the tag renamed? Then write one name at both. If '${name}' is another tag, it needs its own ID.`,
        };
  }
}

/** A tag that a script writes, with what it is told of its number where it has one in a list of names alone. */
interface TagInProgram extends WrittenTag {
  readonly numberRule?: string | undefined;
}

/** What stands at the place of a tag or of a list of tags, with what a number is told in a list of names alone. */
interface TagValueInProgram {
  readonly value: Expression;
  readonly numberRule: string | undefined;
}

/**
 * The tags that `program` writes in its queries and in the lists of a query and of `takePhoto(tags:)` (V30 §41), and
 * `others`: what stands at the place of such a list, or of a text in it, and only has tags as its value.
 */
export function tagsInProgram(program: Program): {
  readonly written: readonly TagInProgram[];
  readonly others: readonly TagValueInProgram[];
} {
  const written: TagInProgram[] = [];
  const others: TagValueInProgram[] = [];
  const readList = (list: Expression, numberRule?: string) => {
    const literal = unwrap(list);
    if (literal.kind !== "listLiteral" && literal.kind !== "setLiteral")
      others.push({ value: list, numberRule });
    else
      for (const element of literal.elements) {
        const tag = tagInElement(element);
        if (tag === null) others.push({ value: element, numberRule });
        else written.push(tag.hasNumber ? { ...tag, numberRule } : tag);
      }
  };
  for (const site of tagSites(program))
    if (site.kind === "callExpression") {
      for (const argument of site.arguments)
        if (argument.kind === "namedArgument" && argument.name.name === "tags")
          readList(argument.value);
    } else
      for (const step of site.steps)
        if (step.kind === "tagList") readList(step.value, listedNumberRule(site, step.option));
        else if (step.kind === "tag") written.push(step);
        else if (step.kind === "tagCompare") written.push({ ...step, span: step.nameSpan });
  return { written, others };
}

/** Every tag that a file writes where nothing but a tag can stand (V30 §41), from its start to its end. */
export function writtenTags(
  program: Program,
  headerTags: readonly WrittenTag[] = [],
): readonly TagInProgram[] {
  const { written } = tagsInProgram(program);
  return [
    ...headerTags,
    ...written.toSorted((left, right) => left.span.start.offset - right.span.start.offset),
  ];
}

/** The errors of a file's tags whose ID has another form: all that is known of them where it has a syntax error. */
export function tagIdFormErrors(tags: readonly TagInProgram[]): readonly Diagnostic[] {
  return tags.filter(hasWrongId).map(({ lastingId, span, numberRule }) => {
    const form = tagIdFormMessage([lastingId]);
    const message = numberRule === undefined ? form : `${form} ${numberRule}`;
    return createDiagnostic(DiagnosticSeverity.Error, semanticCode.lastingIdForm, message, span);
  });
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
