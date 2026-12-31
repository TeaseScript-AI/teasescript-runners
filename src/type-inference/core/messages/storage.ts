import { members, type StaticType, union } from "../../../static-types.js";
import { VALUE_KINDS } from "../../../values/value-kinds.js";
import { describeValue, isAnnotatable, typeName } from "../../../static-types/type-names.js";
import type { ReaderDifference, ReaderPart, StaticRule, StorageEarlier } from "../result.js";
import { staticTypeOfPlan } from "../storage/plan-types.js";
import type { MessageSource } from "./site.js";
import { pathPhrase } from "./words.js";

/** A storage rule of ADR 0021 §6 (`StaticRule`). */
export type StorageRule = Extract<
  StaticRule,
  {
    readonly rule:
      | "storage-declared"
      | "storage-null-default"
      | "storage-agreement"
      | "storage-session-default"
      | "storage-save"
      | "storage-session-save";
  }
>;

/** How to declare a key's type at a load, which may stand in another value, where no variable takes it directly. */
const typedAtLoad = (store: string, type: string): string =>
  `${store} directly in a variable, and put the type before '=' in the declaration, as in ': ${type}'.`;

/** The sentence of a storage rule's error, naming the earlier load by its line, and its file where another one. */
export function storageMessage(rule: StorageRule, source: MessageSource): string {
  if (rule.rule === "storage-session-default") {
    const fix =
      rule.kind === "messageHandle"
        ? "Use the message's text instead."
        : "Give a default such as a number, a text, or a list of numbers or texts.";
    return `A load's default must be a value that can be saved, because 'load' gives the default in place of a saved value. This default holds ${VALUE_KINDS[rule.kind].description}. Speakers, camera views, permanent buttons, and timer, media, or message handles cannot be saved. ${fix}`;
  }
  if (rule.rule === "storage-session-save") {
    const fix =
      rule.kind === "messageHandle"
        ? "Save the message's text instead."
        : "Save plain data, such as a number, a text, or a list or object of them.";
    return `This value cannot be saved: it holds ${VALUE_KINDS[rule.kind].description}. Speakers, camera views, permanent buttons, and timer, media, or message handles exist only in this session. ${fix}`;
  }
  if (rule.rule === "storage-null-default")
    return `default: null needs a declared type. ${typedAtLoad("Store the load", "string?")}`;
  const earlier = staticTypeOfPlan(rule.earlier);
  const declared =
    rule.rule === "storage-declared" || (rule.rule === "storage-save" && rule.declared);
  const on = `${keyLabel(rule)} is ${declared ? "declared" : "loaded"} as ${describeValue(earlier)} on ${lineOf(rule, source)}`;
  if (rule.rule === "storage-save") {
    if (rule.saved === null) return `${on}, so it cannot be saved here.`;
    const saved = staticTypeOfPlan(rule.saved);
    const both = union([earlier, saved]);
    const fix =
      rule.suggest && suggestable(both)
        ? ` To allow it, declare a type that includes it at the load. ${typedAtLoad("Store the load", typeName(both))}`
        : "";
    return `${on}, so it cannot be saved as ${describeValue(saved)} here.${fix}`;
  }
  if (rule.rule === "storage-declared")
    return `${on}, so it cannot be declared as ${describeValue(staticTypeOfPlan(rule.declared))} here. Declare its type at one load only. The other loads use that type.`;
  const loaded = staticTypeOfPlan(rule.loaded);
  if (rule.differences.length > 0) {
    const line = lineOf(rule, source);
    const facts = rule.differences.map((each) => differenceText(each, rule.loaded.kind, line));
    const fix = rule.suggest
      ? `To allow both, declare the key's type at one load. ${typedAtLoad("Store that load", typeName(loaded))}`
      : "Give both defaults the same properties, with values of the same types.";
    return `${keyLabel(rule)} is loaded on ${line} and here with defaults that do not agree. In them, ${facts.join(", and ")}. ${fix}`;
  }
  const both = union([earlier, loaded]);
  const fix =
    rule.suggest && suggestable(both)
      ? ` To allow both, declare its type at one load. ${typedAtLoad("Store that load", typeName(both))}`
      : "";
  return `${on}, so it cannot be loaded as ${describeValue(loaded)} here.${fix}`;
}

/** A property two defaults differ in, with what each gives it: `'name' is only in the default here`. */
function differenceText(difference: ReaderDifference, kind: string, line: string): string {
  const { path, earlier, loaded } = difference;
  const whole = { words: `the ${kind === "union" ? "value" : kind}` };
  const root = path[0] === "element" || path[0] === "entry" ? whole : { code: "" };
  const property = pathPhrase(root, path);
  if (loaded === "absent") return `${property} is only in the default on ${line}`;
  if (earlier === "absent") return `${property} is only in the default here`;
  return `${property} ${partText(earlier)} on ${line} but ${partText(loaded)} here`;
}

function partText(part: Exclude<ReaderPart, "absent">): string {
  return part === "any" ? "may be of any type" : `is ${describeValue(staticTypeOfPlan(part))}`;
}

function keyLabel(rule: StorageEarlier): string {
  return `Storage key ${JSON.stringify(rule.key)}`;
}

function lineOf(rule: StorageEarlier, source: MessageSource): string {
  const line = `line ${source.line(rule.at)}`;
  return rule.path === null ? line : `${line} of ${rule.path}`;
}

/**
 * Whether a union can be suggested as a written type: one with no whole list, set or dict, since the screen takes such
 * a union only at some positions (#4795); these types hold no `null`.
 */
function suggestable(type: StaticType): boolean {
  return isAnnotatable(type) && !members(type).some((member) => COLLECTION_KINDS.has(member.kind));
}

/**
 * Whether a union holds a whole list, set or dict beside another type than `null`, which a fix does not suggest: the
 * screen takes such a union only at some positions (#4795).
 */
export function collectionBeside(type: StaticType): boolean {
  const parts = members(type).filter((member) => member.kind !== "null");
  return parts.length > 1 && parts.some((member) => COLLECTION_KINDS.has(member.kind));
}

const COLLECTION_KINDS: ReadonlySet<string> = new Set(["list", "set", "dict"]);
