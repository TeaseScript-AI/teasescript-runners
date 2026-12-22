import type { ClassValue } from "clsx";
import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** Sets `name` to `value` without priority unless it already holds that, so nothing that did not change is written. */
export function setStyleProperty(
  style: Pick<CSSStyleDeclaration, "getPropertyValue" | "getPropertyPriority" | "setProperty">,
  name: string,
  value: string,
): void {
  if (style.getPropertyValue(name) !== value || style.getPropertyPriority(name) !== "")
    style.setProperty(name, value);
}

const textInputTypes = new Set(["text", "search", "email", "url", "tel", "password", "number"]);

// Text fields that own typing, including editing shortcuts and caret keys.
export function isTextEditingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && textInputTypes.has(target.type)) ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}
