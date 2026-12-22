import { members, type StaticType, union } from "../../../static-types.js";
import { VALUE_KINDS } from "../../../values/value-kinds.js";
import { describeValue, isAnnotatable, typeName } from "../../../static-types/type-names.js";
import type { StaticRule, StorageEarlier } from "../result.js";
import { staticTypeOfPlan } from "../storage/plan-types.js";
import type { MessageSource } from "./site.js";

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
    return `default: null needs a declared type, as in 'let value: string? = load(${JSON.stringify(rule.key)}, default: null)'.`;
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
        ? ` To allow it, declare a type that includes it, as in 'let value: ${typeName(both)} = load(...)'.`
        : "";
    return `${on}, so it cannot be saved as ${describeValue(saved)} here.${fix}`;
  }
  if (rule.rule === "storage-declared")
    return `${on}, so it cannot be declared as ${describeValue(staticTypeOfPlan(rule.declared))} here. Declare its type at one load only. The other loads use that type.`;
  const loaded = staticTypeOfPlan(rule.loaded);
  const both = union([earlier, loaded]);
  const fix =
    rule.suggest && suggestable(both)
      ? ` To allow both, declare its type at one load, as in 'let value: ${typeName(both)} = load(...)'.`
      : "";
  return `${on}, so it cannot be loaded as ${describeValue(loaded)} here.${fix}`;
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
