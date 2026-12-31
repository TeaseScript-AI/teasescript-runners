import type { BinaryExpression, Expression, Identifier, SwitchCase } from "../ast.js";
import { comparesVersions, isLastVersion, staticText, unwrap } from "../expression-children.js";
import { compareReleases, isRelease } from "../release.js";
import type { SemanticValidator } from "../semantic.js";
import { semanticCode } from "./diagnostics.js";
import type { SemanticScope } from "./scope.js";

// Where `lastVersion` stands (V30 §41, ADR 0043 decision 4): in a comparison with a version written in quotes, as the
// subject of a `switch` over such versions, in a `${…}`, and as what a `say` says. The pass admits the read at each of
// these places before it reaches the name, and refuses every read it did not admit. Below a declaration that was refused
// the name, which has the error, a read means that variable and nothing here is reported.

/** Whether `expression` reads the language's `lastVersion`, and no variable that was refused the name. */
export function readsLastVersion(expression: Expression, scope: SemanticScope): boolean {
  return isLastVersion(expression) && !scope.isRefused("lastVersion");
}

/** Lets `expression` be `lastVersion`: it stands at one of the places above. */
export function admitLastVersion(validator: SemanticValidator, expression: Expression): void {
  if (isLastVersion(expression)) validator.admittedVersionReads.add(unwrap(expression));
}

/** A read of `lastVersion`: refused where nothing admitted it, and in a Tease that gives no version. */
export function reportLastVersion(validator: SemanticValidator, read: Identifier): void {
  if (!validator.admittedVersionReads.has(read)) {
    validator.report(
      semanticCode.misplacedLastVersion,
      "'lastVersion' cannot be copied or used in another calculation, since the result would no longer compare as a version. Compare it here with a version in quotes, as in 'lastVersion < \"2.0.0\"', or show it, as in '\"${lastVersion}\"'.",
      read.span,
    );
    return;
  }
  if (validator.project.tellsMissingVersion())
    validator.report(
      semanticCode.missingVersion,
      "'lastVersion' needs the Tease's own version. Write it in the header of main.tease, between two '---' lines at the top of the file, such as version: 2.0.0",
      read.span,
      true,
    );
}

/** Admits `lastVersion` on a side of a comparison, and checks the version on the other side. */
export function validateVersionComparison(
  validator: SemanticValidator,
  expression: BinaryExpression,
  scope: SemanticScope,
): void {
  if (!comparesVersions(expression) || scope.isRefused("lastVersion")) return;
  const [read, compared] = isLastVersion(expression.left)
    ? [expression.left, expression.right]
    : [expression.right, expression.left];
  admitLastVersion(validator, read);
  admitLastVersion(validator, compared);
  writtenVersion(validator, compared);
}

/** Checks the cases of a `switch` over `lastVersion`: each is a version, and no version has two. */
export function validateVersionCases(
  validator: SemanticValidator,
  cases: readonly SwitchCase[],
): void {
  const versions: { readonly text: string; readonly value: Expression }[] = [];
  for (const { typeTest, values } of cases) {
    if (typeTest !== null)
      validator.report(semanticCode.comparedVersion, NOT_WRITTEN, typeTest.span);
    for (const value of values) {
      const text = writtenVersion(validator, value);
      if (text !== null) versions.push({ text, value });
    }
  }
  versions.sort((left, right) => compareReleases(left.text, right.text));
  for (const [index, { text, value }] of versions.entries()) {
    const earlier = versions[index - 1];
    if (earlier !== undefined && compareReleases(earlier.text, text) === 0)
      validator.report(
        semanticCode.overlappingCase,
        `"${text}" is the same version as "${earlier.text}" on line ${earlier.value.span.start.line + 1}. Remove one of them.`,
        value.span,
        true,
      );
  }
}

const NOT_WRITTEN =
  "'lastVersion' compares only with a version that stands here in quotes, such as \"2.0.0\".";

/** The version that `value` writes in quotes, at most the Tease's own; any other value is reported and gives `null`. */
function writtenVersion(validator: SemanticValidator, value: Expression): string | null {
  const text = staticText(value);
  const fault =
    text === undefined ? unwrittenFault(validator, unwrap(value)) : textFault(validator, text);
  if (fault === null) return text!;
  validator.report(semanticCode.comparedVersion, fault, value.span, text !== undefined);
  return null;
}

function unwrittenFault(validator: SemanticValidator, value: Expression): string {
  if (value.kind === "numberLiteral" && isRelease(value.raw)) {
    const fault = textFault(validator, value.raw);
    return fault === null
      ? `Write the version in quotes: "${value.raw}".`
      : `A version stands in quotes, as in "2.0.0". ${fault}`;
  }
  return value.kind === "nullLiteral"
    ? '\'lastVersion\' is never null: it is "0" for a save from before the Tease had a version. Compare it with a version in quotes, such as "2.0.0".'
    : NOT_WRITTEN;
}

function textFault(validator: SemanticValidator, text: string): string | null {
  if (!isRelease(text))
    return `'${text}' is not a version. Write whole numbers with a dot between them, such as "2.0.0".`;
  const { ownVersion } = validator.project;
  return ownVersion != null && compareReleases(text, ownVersion) > 0
    ? `Version ${text} is higher than the Tease's own, ${ownVersion}, and no player's save is of a later version than that. Raise 'version:' in the header of main.tease, or compare with a version up to ${ownVersion}.`
    : null;
}
