import { watch, type Ref } from "vue";

/**
 * While `open`, keeps the dialog `within` in the usable visual viewport, as a phone's keyboard opens or closes it: the
 * dialog centres on it and takes its height (`--visual-height`, which its size uses), and once that layout settled the
 * focused control inside it comes wholly into view again. A pinch zoom changes neither.
 */
export function useDialogInView(open: Readonly<Ref<boolean>>, within: string) {
  watch(
    open,
    (isOpen, _, onCleanup) => {
      if (!isOpen || typeof window === "undefined" || window.visualViewport == null) return;
      const viewport = window.visualViewport;
      let frame = 0;
      const fit = () => {
        const dialog = document.querySelector<HTMLElement>(within);
        if (dialog === null || viewport.scale !== 1) return;
        dialog.style.setProperty("--visual-height", `${viewport.height}px`);
        dialog.style.top = `${viewport.offsetTop + viewport.height / 2}px`;
      };
      const align = () => {
        fit();
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          fit();
          const active = document.activeElement;
          if (active?.closest(within)) active.scrollIntoView({ block: "nearest" });
        });
      };
      // Fitted as it first shows, too.
      frame = requestAnimationFrame(fit);
      viewport.addEventListener("resize", align);
      onCleanup(() => {
        cancelAnimationFrame(frame);
        viewport.removeEventListener("resize", align);
      });
    },
    { immediate: true },
  );
}
