import { isNormalizedColor } from "./color.js";

export interface MessagePresentation {
  readonly kind: "bubble" | "prose";
  /** Bubble placement is Playroom-owned; prose nulls select Playroom defaults after inheritance. */
  readonly position: "left" | "center" | "right" | null;
  readonly align: "left" | "center" | "right" | null;
  /** Null selects the Playroom theme role, rather than an authored colour. */
  readonly color: string | null;
  readonly background: string | null;
  readonly font: string | null;
}

/** The options of each mode of a message: `color`, `background`, `font`, and with `prose` also `position` and `align`. */
export const MESSAGE_PRESENTATION_OPTIONS = {
  bubble: ["color", "background", "font"],
  prose: ["color", "background", "font", "position", "align"],
} as const satisfies Readonly<Record<MessagePresentation["kind"], readonly string[]>>;

export function isMessagePresentationOption(
  kind: MessagePresentation["kind"],
  name: string,
): boolean {
  const options: readonly string[] = MESSAGE_PRESENTATION_OPTIONS[kind];
  return options.includes(name);
}

/** The options whose value of a wrong kind stops the run; a wrong colour falls back to the next default (V30 §37). */
const KIND_CHECKED_OPTIONS = ["position", "align", "font"] as const;
export type KindCheckedOption = (typeof KIND_CHECKED_OPTIONS)[number];

export const isKindCheckedOption = (name: string): name is KindCheckedOption =>
  KIND_CHECKED_OPTIONS.some((option) => option === name);

/** The compile error's sentence at such an option's wrong value. */
export function kindCheckedOptionProblem(option: KindCheckedOption): string {
  return option === "font"
    ? "A message's font must be text (string)."
    : `A message's ${option} must be "left", "center", or "right".`;
}

export function isMessagePresentation(value: unknown): value is MessagePresentation {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  // EVIDENCE: invariant: the object is narrowed above; every field is validated below.
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).length === 6 &&
    (record.kind === "bubble" || record.kind === "prose") &&
    (record.kind !== "bubble" || (record.position === null && record.align === null)) &&
    (record.position === null ||
      (typeof record.position === "string" &&
        ["left", "center", "right"].includes(record.position))) &&
    (record.align === null ||
      (typeof record.align === "string" && ["left", "center", "right"].includes(record.align))) &&
    (record.color === null || isNormalizedColor(record.color)) &&
    (record.background === null || isNormalizedColor(record.background)) &&
    (record.font === null || typeof record.font === "string")
  );
}
