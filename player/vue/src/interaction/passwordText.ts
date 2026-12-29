// A password field is a textarea masked by style, not an `<input type="password">`: browsers offer, fill and save
// passwords in a password-type field whatever its `autocomplete`. The composer's and the lock dialog's share these.

/** Keyboard and completion hints for a masked password field; a phone's keyboard may still suggest words. */
export const passwordAttributes = {
  autocomplete: "off",
  autocapitalize: "off",
  autocorrect: "off",
  spellcheck: "false",
} as const;

const refuse = (event: Event): void => event.preventDefault();

/**
 * The listeners of a password field while its text is masked: it gives nothing to copy, cut or drag, as a browser's own
 * password field does. Else Chromium and WebKit give its dots, which pasted become the password, and Firefox its text
 * (#8634).
 */
export const maskedListeners = { copy: refuse, cut: refuse, dragstart: refuse } as const;

/**
 * A password has one line: a line break pasted or dropped into its field goes before the field's text is read, as a
 * text input strips it, with the caret where it was. Listen in the capture phase, before the field's own listeners.
 */
export function keepOneLine(event: Event): void {
  const field = event.target;
  if (!(field instanceof HTMLTextAreaElement) || !/[\r\n]/u.test(field.value)) return;
  const caret = field.value.slice(0, field.selectionEnd).replace(/[\r\n]/gu, "").length;
  field.value = field.value.replace(/[\r\n]/gu, "");
  field.setSelectionRange(caret, caret);
}
