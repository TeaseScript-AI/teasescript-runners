import { argumentCountMessage } from "../argument-rules.js";
import type {
  CallExpression,
  EnumDeclaration,
  Expression,
  PropertyAccessExpression,
} from "../ast.js";
import { unwrap } from "../expression-children.js";
import { PROTECTED_NAME_CODE } from "../language-facts.js";
import { isListMethod, listProperty } from "../list-methods.js";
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
        "The data of an enum is fixed, so it cannot use a variable, a call, a question or a text with '${...}'. Write the value itself, such as 1 or \"Squats\".",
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
      part.kind === "loadExpression" ||
      (part.kind === "stringLiteral" && inner.length > 0)
    )
      changing.push(part);
    else for (const child of [...inner].reverse()) work.push(child);
  }
  return changing;
}

/** What a use that is not built yet says to write instead: what the data of the enum's entries gives, where it has any. */
function notBuilt({ name, entries }: EnumDeclaration): string {
  const [entry] = entries.filter(({ data }) => data !== null && data.properties.length > 0);
  return `This use of an enum is planned for TeaseScript and does not work yet. For now, ${
    entry === undefined
      ? `keep the choice as a text, as in 'let choice = "calm"'`
      : `read its data, as in '${name.name}.${entry.name.name}.${entry.data!.properties[0]!.name.name}', or change your own copy of it, from '${name.name}.toObject()'`
  }.`;
}

/** What `name`, which a list has, is there: only the spelling is known here, not whether the script calls or sets it. */
function onList(name: string): string {
  return `For now, use a list of names, for example 'let moods = ["calm", "angry"]'. On a list, ${
    isListMethod(name)
      ? `call '${name}' with parentheses and the values it takes between them.`
      : `read '${name}' without parentheses. You cannot assign to it.`
  }`;
}

/**
 * Reports `access` to a member of an enum, which `call` calls, where that is no use of its data: no entry of it, a form
 * that is not built yet (#9514), or a wrong `toObject`.
 */
export function reportEnumMember(
  validator: SemanticValidator,
  declaration: EnumDeclaration,
  { property: member, span }: PropertyAccessExpression,
  call: CallExpression | null,
): void {
  const { name } = declaration.name;
  const names = declaration.entries.map((entry) => entry.name.name);
  if (member.name === "toObject") {
    reportToObject(validator, declaration, span, call);
    return;
  }
  if (ENUM_METHODS.has(member.name) || names.includes(member.name)) {
    validator.report(
      semanticCode.functionValue,
      `'${name}' is an enum. ${notBuilt(declaration)}`,
      span,
    );
    return;
  }
  const nearest = nearestName(member.name, names) ?? null;
  const help =
    member.name === "entries"
      ? `A list of them, '${name}.toList()', is planned. ${notBuilt(declaration)}`
      : isListMethod(member.name) || listProperty(member.name) !== undefined
        ? `A list of its entries, '${name}.toList()', is planned and does not work yet. ${onList(member.name)}`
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

/** Reports a `toObject` without its `()`, with a value in them, or of an enum whose entries have no data to copy. */
function reportToObject(
  validator: SemanticValidator,
  declaration: EnumDeclaration,
  span: SourceSpan,
  call: CallExpression | null,
): void {
  const { name, entries } = declaration;
  const written = `${name.name}.toObject()`;
  if (call === null)
    validator.report(
      semanticCode.functionValue,
      `'toObject' makes a new object, so it needs parentheses, as in '${written}'.`,
      span,
    );
  else if (call.arguments.length > 0)
    validator.report(
      semanticCode.argumentCount,
      argumentCountMessage("toObject", "no arguments", call.arguments.length),
      call.span,
    );
  else if (entries.every(({ data }) => data === null))
    validator.report(
      semanticCode.unknownEntry,
      `The entries of '${name.name}' have no data, so '${written}' has nothing to hold. Give each entry its data in the enum, as in '${entries[0]?.name.name ?? "squats"} { level: 1 }'.`,
      call.span,
    );
}

/** Reports a write into the data of an enum, `place` being what it changes, or that the enum has no such entry. */
export function reportEnumWrite(
  validator: SemanticValidator,
  declaration: EnumDeclaration,
  place: Expression,
): void {
  const { name } = declaration.name;
  const path: string[] = [];
  let indexed = false;
  let entry: PropertyAccessExpression | null = null;
  for (let part = place; ;) {
    if (part.kind === "propertyAccessExpression") {
      path.unshift(part.property.name);
      entry = part;
      part = part.object;
    } else if (part.kind === "indexExpression") {
      indexed = true;
      part = part.object;
    } else if (part.kind === "parenthesizedExpression") part = part.expression;
    else break;
  }
  const written = declaration.entries.find((each) => each.name.name === path[0]);
  if (entry !== null && written === undefined) {
    reportEnumMember(validator, declaration, entry, null);
    return;
  }
  const copied = `Change your own copy of it: make one, as in 'let mine = ${name}.toObject()'`;
  validator.report(
    semanticCode.invalidAssignment,
    declaration.entries.every(({ data }) => data === null)
      ? `The enum '${name}' never changes. To let a script change the choice, keep it as a text, as in 'let choice = "calm"'.`
      : `The data of the enum '${name}' never changes. ${copied}${
          !indexed && written?.data?.properties.some((each) => each.name.name === path[1]) === true
            ? `, and then change 'mine.${path.join(".")}'`
            : ""
        }.`,
    place.span,
  );
}

/** Reports a use of an enum's name alone, as in `for exercise in Exercise`. */
export function reportEnumUse(
  validator: SemanticValidator,
  declaration: EnumDeclaration,
  span: SourceSpan,
): void {
  const {
    name: { name },
    entries,
  } = declaration;
  const [first] = entries;
  validator.report(
    semanticCode.functionValue,
    `'${name}' is an enum, not a value. Planned are a list of its entries, '${name}.toList()'${first === undefined ? "" : `, and an entry by its name, '${name}.${first.name.name}'`}. ${notBuilt(declaration)}`,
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
    : ` '${name}' is an entry of the enum '${owner.name.name}', whose planned spelling is '${owner.name.name}.${name}'. ${notBuilt(owner)}`;
}

/** Reports a `case` value that is an enum or an entry of one, and returns whether it is. */
export function reportEnumCase(
  validator: SemanticValidator,
  value: Expression,
  scope: SemanticScope,
): boolean {
  const named = unwrap(value);
  if (named.kind === "propertyAccessExpression")
    return validator.reportEnumMember(named, scope, null);
  if (named.kind !== "identifier") return false;
  const binding = scope.lookup(named.name);
  if (binding?.enum !== undefined) reportEnumUse(validator, binding.enum, value.span);
  const help = binding === undefined ? entryHelp(validator, named.name, scope) : "";
  if (help !== "") validator.report(semanticCode.unknownEntry, help.trimStart(), value.span);
  return help !== "" || binding?.enum !== undefined;
}
