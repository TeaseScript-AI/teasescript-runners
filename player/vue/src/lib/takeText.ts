import { onBeforeUnmount, ref, type Ref } from "vue";

/**
 * Copies a text a dialog shows in `field`. Where the browser refuses the clipboard or has none, as on a page without
 * https, the field's selected text copies the older way; `status` says "failed" where that is refused too, and the text
 * then stays selected, with the focus, for the player. A copy that succeeds leaves the dialog scrolled where it was.
 */
export function useTextCopy(
  text: () => string,
  field: Readonly<Ref<{ readonly $el: unknown } | null>>,
) {
  const status = ref<"" | "copied" | "failed">("");
  // A copy that settles after the dialog closed says nothing about it.
  let mounted = true;
  onBeforeUnmount(() => (mounted = false));
  async function copy() {
    status.value = "";
    let copied: boolean;
    try {
      await navigator.clipboard.writeText(text());
      copied = true;
    } catch {
      copied = false;
    }
    if (!mounted) return;
    if (!copied) {
      const focused = document.activeElement;
      const element = field.value?.$el;
      if (element instanceof HTMLTextAreaElement) {
        const scrollBack = heldScroll(element);
        element.focus({ preventScroll: true });
        element.select();
        copied = document.execCommand("copy");
        if (copied) scrollBack();
      }
      if (copied && focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    }
    status.value = copied ? "copied" : "failed";
  }
  return { status, copy };
}

/** What puts the boxes around `element` back where they are scrolled now: Firefox and WebKit scroll to a selection. */
function heldScroll(element: HTMLElement): () => void {
  const held: [HTMLElement, number][] = [];
  for (let box = element.parentElement; box !== null; box = box.parentElement)
    held.push([box, box.scrollTop]);
  // Firefox scrolls after the script, before the next frame's callbacks.
  return () => requestAnimationFrame(() => held.forEach(([box, top]) => (box.scrollTop = top)));
}

/** Saves `text` as a UTF-8 file. */
export function saveText(text: string, fileName: string) {
  saveFile(new Blob([text], { type: "text/plain;charset=utf-8" }), fileName);
}

/** Saves `file` by a link for this download alone: none stays on the page to download the file again later. */
export function saveFile(file: Blob, fileName: string) {
  const url = URL.createObjectURL(file);
  // In the document while it is clicked, as some browsers download only from a link there.
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
