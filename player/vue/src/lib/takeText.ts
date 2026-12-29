import { onBeforeUnmount, ref, type Ref } from "vue";

/**
 * Copies a text a dialog shows in `field`. Where the browser refuses the clipboard or has none, as on a page without
 * https, the field's selected text copies the older way; `status` says "failed" where that is refused too, and the text
 * then stays selected, with the focus, for the player.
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
        element.focus();
        element.select();
        copied = document.execCommand("copy");
      }
      if (copied && focused instanceof HTMLElement) focused.focus();
    }
    status.value = copied ? "copied" : "failed";
  }
  return { status, copy };
}

/** Saves a text a dialog shows as a UTF-8 file, made only when the player asks for it. */
export function useTextDownload(text: () => string, fileName: () => string) {
  let url: string | null = null;
  const forget = () => {
    if (url !== null) URL.revokeObjectURL(url);
    url = null;
  };
  onBeforeUnmount(forget);
  return () => {
    forget();
    url = URL.createObjectURL(new Blob([text()], { type: "text/plain;charset=utf-8" }));
    // In the document while it is clicked, as some browsers download only from a link there.
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName();
    document.body.append(link);
    link.click();
    link.remove();
  };
}
