import type { EnumDeclaration, Expression, PropertyAccessExpression } from "../ast.js";
import { expressionChildren, unwrap } from "../expression-children.js";
import { PROTECTED_NAME_CODE } from "../language-facts.js";
import { isListMethod, listProperty } from "../list-methods.js";
import { nearestName } from "../nearest-name.js";
import { duplicateEntryMessage, nameList } from "../object-properties.js";
import type { SemanticValidator } from "../semantic.js";
import type { SourceSpan } from "../source.js";
import { semanticCode } from "./diagnostics.js";
import type { SemanticScope } from "./scope.js";
import { isFixedKind } from "./unknown-names.js";

/** What every enum gives, so what no entry can be named. */
const ENUM_METHODS: ReadonlySet<string> = new Set(["toObject", "toDict", "toList", "toSet"]);

/** What is fixed too, beside `isFixedKind`. */
const MORE_FIXED: ReadonlySet<string> = new Set([
  "regexLiteral",
  "unitExpression",
  "angleExpression",
] satisfies Expression["kind"][]);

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
    const changing = changingPart(data);
    if (changing === null) validator.validateExpression(data, scope, null);
    else
      validator.report(
        semanticCode.changingEnum,
        "The data of an enum is fixed, so it cannot use a variable, a call, a question or a text with '${...}'. Write the value itself, such as 1 or \"Squats\".",
        changing.span,
      );
  }
}

/** The first part of `data` that can differ from one moment to the next, or `null`. */
function changingPart(data: Expression): Expression | null {
  const work = [data];
  for (let part = work.pop(); part !== undefined; part = work.pop()) {
    // (a list in `${...}` shows one element at random)
    const shows =
      part.kind === "stringLiteral" && part.parts.some(({ kind }) => kind !== "stringText");
    if (shows || !(isFixedKind(part) || MORE_FIXED.has(part.kind))) return part;
    work.push(...[...expressionChildren(part)].reverse());
  }
  return null;
}

const NOT_BUILT =
  "A script can declare an enum, but using one is planned for TeaseScript and does not work yet. For now, keep its data in an object, as in 'let exercises = { squats: { level: 1 } }'.";

/** Reports `access` to a member of an enum: no entry of it, or one that no script can use yet (#9514). */
export function reportEnumMember(
  validator: SemanticValidator,
  declaration: EnumDeclaration,
  { property: member, span }: PropertyAccessExpression,
): void {
  const written = declaration.name.name;
  const names = declaration.entries.map(({ name }) => name.name);
  if (ENUM_METHODS.has(member.name) || names.includes(member.name)) {
    validator.report(semanticCode.functionValue, `'${written}' is an enum. ${NOT_BUILT}`, span);
    return;
  }
  const ofList =
    member.name === "entries"
      ? ""
      : isListMethod(member.name) || member.name === "random"
        ? `.${member.name}()`
        : listProperty(member.name) === undefined
          ? null
          : `.${member.name}`;
  if (ofList !== null) {
    validator.report(
      semanticCode.unknownEntry,
      `The enum '${written}' has no entry '${member.name}'. Its entries as a list are '${written}.toList()'${ofList === "" ? "" : `, so write '${written}.toList()${ofList}'`}. ${NOT_BUILT}`,
      member.span,
    );
    return;
  }
  const nearest = nearestName(member.name, names);
  const has =
    names.length === 0
      ? "It has none."
      : nearest === null || nearest === undefined
        ? `Its ${names.length === 1 ? "only entry is" : "entries are"} ${nameList(names)}.`
        : `Did you mean the entry '${nearest}'?`;
  validator.report(
    semanticCode.unknownEntry,
    `The enum '${written}' has no entry '${member.name}'. ${has}`,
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
    `'${name}' is an enum, not a value. Its entries as a list are '${name}.toList()'${first === undefined ? "" : `, and one of them is '${name}.${first.name.name}'`}. ${NOT_BUILT}`,
    span,
  );
}

/** What a `name` that nothing declares is where an enum in reach has an entry of it, as in `case calm`, or "". */
export function entryHelp(
  validator: SemanticValidator,
  name: string,
  scope: SemanticScope,
): string {
  const owner = validator.project.files[validator.file]!.program.enums?.find(
    (each) =>
      scope.lookup(each.name.name)?.enum === each &&
      each.entries.some((entry) => entry.name.name === name),
  )?.name.name;
  return owner === undefined
    ? ""
    : ` '${name}' is an entry of the enum '${owner}', written '${owner}.${name}'.`;
}

/** Reports a `case` value that names an enum or an entry of one, and returns whether it does. */
export function reportEnumCase(
  validator: SemanticValidator,
  value: Expression,
  scope: SemanticScope,
): boolean {
  const named = unwrap(value);
  const object = named.kind === "propertyAccessExpression" ? unwrap(named.object) : named;
  if (object.kind !== "identifier") return false;
  const declaration = scope.lookup(object.name)?.enum;
  if (declaration === undefined) {
    const help = object === named ? entryHelp(validator, object.name, scope) : "";
    if (help !== "")
      validator.report(semanticCode.unknownEntry, `${help.trimStart()} ${NOT_BUILT}`, value.span);
    return help !== "";
  }
  if (named.kind === "propertyAccessExpression") reportEnumMember(validator, declaration, named);
  else reportEnumUse(validator, declaration, value.span);
  return true;
}
