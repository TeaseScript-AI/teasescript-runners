import type { EnumDeclaration, Expression, PropertyAccessExpression } from "../ast.js";
import { unwrap } from "../expression-children.js";
import { PROTECTED_NAME_CODE } from "../language-facts.js";
import { isCalledProperty, isListMethod, listProperty } from "../list-methods.js";
import { nearestName } from "../nearest-name.js";
import { duplicateEntryMessage, nameList } from "../object-properties.js";
import { rootName } from "../operation-checks.js";
import type { SemanticValidator } from "../semantic.js";
import type { SourceSpan } from "../source.js";
import { semanticCode } from "./diagnostics.js";
import type { SemanticScope } from "./scope.js";
import { startValuePart } from "./start-values.js";

/** What every enum gives, so what no entry can be named. */
const ENUM_METHODS: ReadonlySet<string> = new Set(["toObject", "toDict", "toList", "toSet"]);

/** Validates the entries of an enum: each named once, with data that is the same whenever and wherever it is read. */
export function validateEnum(
  validator: SemanticValidator,
  { entries }: EnumDeclaration,
  scope: SemanticScope,
): void {
  const names = new Set<string>();
  for (const { name, data } of entries) {
    if (ENUM_METHODS.has(name.name))
      validator.report(
        PROTECTED_NAME_CODE,
        `Every enum has '${name.name}()' itself, so an entry needs another name.`,
        name.span,
      );
    else if (names.has(name.name))
      validator.report(
        semanticCode.duplicateProperty,
        duplicateEntryMessage("enum", name.name),
        name.span,
      );
    names.add(name.name);
    if (data === null) continue;
    for (const part of changingParts(data))
      validator.refuse(
        semanticCode.changingEnum,
        "The data of an enum is fixed, so it cannot use a variable, a call other than 'script(...)', a question or a text with '${...}'. Write the value itself, such as 1 or \"Squats\".",
        part,
      );
    validator.validateExpression(data, scope, null);
  }
}

/**
 * The parts of `data` that can differ from one moment to the next: what the start value of a global may not use either,
 * and what that reads or shows of something else.
 */
function changingParts(data: Expression): Expression[] {
  const changing: Expression[] = [];
  const work = [data];
  for (let part = work.pop(); part !== undefined; part = work.pop()) {
    const inner = startValuePart(part);
    if (
      typeof inner === "string" ||
      // (the whole of `player.firstName`, so that its name needs no other error)
      (part.kind !== "parenthesizedExpression" && rootName(part) !== null) ||
      // (a draw, `random()`: for a global's start value the type check tells it)
      (part.kind === "propertyAccessExpression" && isCalledProperty(part.property.name)) ||
      part.kind === "loadExpression" ||
      (part.kind === "stringLiteral" && inner.length > 0)
    )
      changing.push(part);
    else for (const child of [...inner].reverse()) work.push(child);
  }
  return changing;
}

const NOT_BUILT =
  "A script can declare an enum, but using one is planned for TeaseScript and does not work yet. For now, keep its data in an object, as in 'let exercises = { squats: { level: 1 } }'.";

/**
 * What `name` is on a list, or `null` where a list has none: only the spelling is known here, not whether the script
 * calls or sets it.
 */
function onList(name: string): string | null {
  const use = isListMethod(name)
    ? `call '${name}' with parentheses and the values it takes between them.`
    : isCalledProperty(name) || isCalledProperty(`${name}()`)
      ? "write 'random()', with nothing between its parentheses, for one of its items."
      : listProperty(name) === undefined
        ? null
        : `read '${name}' without parentheses. You cannot assign to it.`;
  return use === null
    ? null
    : `For now, use a list of names, for example 'let moods = ["calm", "angry"]'. On a list, ${use}`;
}

/** Reports `access` to a member of an enum: no entry of it, or one that no script can use yet (#9514). */
export function reportEnumMember(
  validator: SemanticValidator,
  { name: { name }, entries }: EnumDeclaration,
  { property: member, span }: PropertyAccessExpression,
): void {
  const names = entries.map((entry) => entry.name.name);
  if (ENUM_METHODS.has(member.name) || names.includes(member.name)) {
    validator.report(semanticCode.functionValue, `'${name}' is an enum. ${NOT_BUILT}`, span);
    return;
  }
  const nearest = nearestName(member.name, names) ?? null;
  const listed = onList(member.name);
  const help =
    member.name === "entries"
      ? `A list of them, '${name}.toList()', is planned. ${NOT_BUILT}`
      : listed !== null
        ? `A list of its entries, '${name}.toList()', is planned and does not work yet. ${listed}`
        : names.length === 0
          ? "It has none."
          : nearest === null
            ? `Its ${names.length === 1 ? "only entry is" : "entries are"} ${nameList(names)}.`
            : `Did you mean the entry '${nearest}'?`;
  validator.report(
    semanticCode.unknownEntry,
    `The enum '${name}' has no entry '${member.name}'. ${help}`,
    member.span,
  );
}

/** Reports a use of an enum's name alone, as in `for exercise in Exercise`. */
export function reportEnumUse(
  validator: SemanticValidator,
  { name: { name }, entries }: EnumDeclaration,
  span: SourceSpan,
): void {
  const [first] = entries;
  validator.report(
    semanticCode.functionValue,
    `'${name}' is an enum, not a value. Planned are a list of its entries, '${name}.toList()'${first === undefined ? "" : `, and an entry by its name, '${name}.${first.name.name}'`}. ${NOT_BUILT}`,
    span,
  );
}

/** What a `name` that nothing declares is where an enum of the file has an entry of it, as in `case calm`, or "". */
export function entryHelp(
  validator: SemanticValidator,
  name: string,
  scope: SemanticScope,
): string {
  const { project, file } = validator;
  const owner = project.files[file]!.program.enums?.find(
    (each) =>
      scope.lookup(each.name.name)?.enum === each &&
      each.entries.some((entry) => entry.name.name === name),
  );
  return owner === undefined || project.declares(file, name)
    ? ""
    : ` '${name}' is an entry of the enum '${owner.name.name}', whose planned spelling is '${owner.name.name}.${name}'. ${NOT_BUILT}`;
}

/** Reports a `case` value that is an enum or an entry of one, and returns whether it is. */
export function reportEnumCase(
  validator: SemanticValidator,
  value: Expression,
  scope: SemanticScope,
): boolean {
  const named = unwrap(value);
  if (named.kind === "propertyAccessExpression") return validator.reportEnumMember(named, scope);
  if (named.kind !== "identifier") return false;
  const binding = scope.lookup(named.name);
  if (binding?.enum !== undefined) reportEnumUse(validator, binding.enum, value.span);
  const help = binding === undefined ? entryHelp(validator, named.name, scope) : "";
  if (help !== "") validator.report(semanticCode.unknownEntry, help.trimStart(), value.span);
  return help !== "" || binding?.enum !== undefined;
}
