<script setup lang="ts">
import type { resolveAppearance } from "./transcriptPresentation";
import { h, inject } from "vue";
import type { PlayerMarkupPiece } from "../../../presentation/message-markup.js";
import { readabilityFor } from "./messageContrast";
import { enhancedTranscriptContrast } from "./transcriptContrast";
import TranscriptLink from "./TranscriptLink.vue";

const props = defineProps<{
  pieces: readonly PlayerMarkupPiece[];
  appearance: ReturnType<typeof resolveAppearance>;
}>();
const enhancedContrast = inject(enhancedTranscriptContrast, undefined);
// Inline code lays this share of its text colour under it (`.markup-code` in `TranscriptMarkup.vue`).
const CODE_TINT = 0.08;
function authoredTreatment(piece: PlayerMarkupPiece) {
  const { appearance } = props;
  if (appearance.panel !== null) return null;
  if (piece.style["backgroundColor"] !== undefined) {
    if (
      piece.style["color"] === undefined &&
      piece.href === null &&
      appearance.authoredInk !== null
    )
      return { ink: appearance.authoredInk, cover: null };
    return null;
  }
  const code = piece.classes.includes("markup-code");
  // Inline code shows its fill under the message's authored colour unless the line has a backing, which replaces it.
  const inherited =
    code && appearance.cover === null ? (appearance.authoredInk ?? undefined) : undefined;
  const colour = piece.style["color"] ?? (piece.href === null ? inherited : appearance.link);
  if (colour === undefined)
    return appearance.cover === null ? null : { ink: null, cover: appearance.cover };
  const treatment = readabilityFor(
    colour,
    appearance.backdrop,
    enhancedContrast?.value,
    code ? CODE_TINT : 0,
  );
  return treatment.ink === colour && treatment.cover === null ? null : treatment;
}
// The canonical preparation helper supplies validated text/style/link pieces, never HTML.
function renderLine() {
  return props.pieces.map((piece) => {
    const treatment = authoredTreatment(piece);
    const attributes = {
      class: treatment?.cover == null ? piece.classes : [...piece.classes, "markup-scrim"],
      style:
        treatment === null
          ? piece.style
          : {
              ...piece.style,
              ...(treatment.ink === null ? {} : { color: treatment.ink }),
              ...(treatment.cover === null ? {} : { backgroundColor: treatment.cover }),
            },
    };
    return piece.href === null
      ? h("span", attributes, piece.text)
      : h(TranscriptLink, {
          ...attributes,
          href: piece.href,
          target: "_blank",
          rel: "noopener noreferrer",
          piece,
        });
  });
}
</script>

<template><component :is="renderLine" /></template>
