import { computed, type InjectionKey, type Ref } from "vue";
import { MODE_SURFACES } from "../../../theme/palette.js";
import { vignetteEdge } from "./messageContrast";
import type { TranscriptPalette } from "./transcriptPresentation";

export const enhancedTranscriptContrast: InjectionKey<Readonly<Ref<boolean>>> = Symbol(
  "enhanced-transcript-contrast",
);

/** The conversation's colours as its rows read them, lazily: a row that reads none does not depend on them. */
export const transcriptColours: InjectionKey<TranscriptPalette> = Symbol("transcript-colours");
/** Rows rendered without a Playroom theme, as in a component test. */
export const standaloneColours: TranscriptPalette = {
  surface: "#ffffff",
  reply: "#000000",
  canvas: "#ffffff",
  edge: null,
  link: "#0000ee",
};

const surface = "--theme-surface-raised";
const reply = "--theme-accent-solid";
const canvas = "--theme-surface-canvas";

/** The conversation's colour roles as CSS variables on the root; `inkPalette` reads the same roles for its checks. */
export function conversationColours(mode: "light" | "dark") {
  return {
    "--message-surface": `var(${surface})`,
    "--message-reply": `var(${reply})`,
    "--markup-link": mode === "light" ? "oklch(50% 0.17 254)" : "oklch(79% 0.12 240)",
    "--vignette-ink": mode === "light" ? "white" : "black",
  };
}

/** The palette of the theme's colours, each read only when a row asks for it. */
export function inkPalette(
  theme: Readonly<Ref<{ mode: "light" | "dark"; variables: Readonly<Record<string, string>> }>>,
): TranscriptPalette {
  const edge = computed(() => {
    const { mode, variables } = theme.value;
    return vignetteEdge(
      variables[canvas]!,
      conversationColours(mode)["--vignette-ink"],
      MODE_SURFACES[mode].vignette,
    );
  });
  return {
    get surface() {
      return theme.value.variables[surface]!;
    },
    get reply() {
      return theme.value.variables[reply]!;
    },
    get canvas() {
      return theme.value.variables[canvas]!;
    },
    get edge() {
      return edge.value;
    },
    get link() {
      return conversationColours(theme.value.mode)["--markup-link"];
    },
  };
}
