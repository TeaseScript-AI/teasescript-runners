<script setup lang="ts">
import { computed, inject } from "vue";
import { Check, Square, Undo2, Variable } from "@lucide/vue";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import type {
  PlayerSpeakerPresentation,
  PlayerTranscriptEntryPresentation,
} from "../../../presentation/model.js";
import TranscriptMarkup from "./TranscriptMarkup.vue";
import { nameOf, resolveAppearance } from "./transcriptPresentation";
import { speakerAvatarColors, speakerAvatarFailure, speakerAvatarSource } from "./speakerAvatar";
import { explainValues } from "./explainValues";
import { rewindRows } from "../debug/history/rewindPresentation";
import {
  enhancedTranscriptContrast,
  standaloneColours,
  transcriptColours,
} from "./transcriptContrast";

const props = defineProps<{
  entry: PlayerTranscriptEntryPresentation;
  speakers: Readonly<Record<string, PlayerSpeakerPresentation>>;
  continues: boolean;
  continued: boolean;
  avatarOrdinal: number | undefined;
}>();
const palette = inject(transcriptColours, standaloneColours);
const enhanced = inject(enhancedTranscriptContrast, undefined);
const appearance = computed(() => resolveAppearance(props.entry, palette, enhanced?.value));
const player = props.entry.kind === "message" && props.entry.speakerId === "user";
const speaker = props.entry.kind === "message" ? props.speakers[props.entry.speakerId] : undefined;
const resolveAvatar = inject(speakerAvatarSource, () => null);
const avatarImage = speaker?.avatarImage === undefined ? null : resolveAvatar(speaker.avatarImage);
// An avatar image the browser cannot load is reported, like a Stage image, while the glyph stays.
const reportAvatarFailure = inject(speakerAvatarFailure, () => {});
function avatarLoadingStatus(status: string) {
  if (status === "error" && speaker?.avatarImage !== undefined)
    reportAvatarFailure(speaker.avatarImage);
}
// The first message of a group names its speaker; a removed message before it can start a group or join one (#836).
const name = computed(() =>
  !player && !props.continues ? nameOf(props.speakers, props.entry) : "",
);
// While Debug runs, a script's message offers Explain values beside it, by click, tap or keyboard.
const explain = inject(explainValues, null);
const explainable = computed(
  () => !player && props.entry.kind === "message" && explain?.offers(props.entry.id) === true,
);
// While Debug runs, the player's answer to a rewind point offers Back to here.
const rewind = inject(rewindRows, null);
const backable = computed(() => player && rewind?.offers(props.entry.id) === true);
const avatarColors = computed(() => speakerAvatarColors(props.avatarOrdinal ?? 0));
// Text drawn here rather than through `TranscriptMarkup` (an answer, a form's summary) takes the same backing.
const backing = computed(() =>
  appearance.value.cover === null
    ? {}
    : { class: "markup-scrim", style: { backgroundColor: appearance.value.cover } },
);
const avatarStyle = computed(() => ({
  "--avatar-light-background": avatarColors.value.light.background,
  "--avatar-light-ink": avatarColors.value.light.color,
  "--avatar-dark-background": avatarColors.value.dark.background,
  "--avatar-dark-ink": avatarColors.value.dark.color,
}));
</script>

<template>
  <!-- `data-row-anchor` marks where a row's text starts, below its speaker's name: the conversation keeps that line -->
  <!-- in place as the rows around it change (`Transcript.vue`'s `place`). -->
  <p v-if="entry.kind === 'session-event'" class="session-event" data-row-anchor>
    {{ entry.text }}
  </p>
  <div
    v-else-if="appearance.placement"
    class="prose"
    :data-align="appearance.placement.position"
    :data-text="appearance.placement.text"
    :data-panel="appearance.panel !== null || undefined"
    :style="{
      background: appearance.panel ?? undefined,
      color: appearance.ink ?? undefined,
      fontFamily: appearance.typeface ?? undefined,
    }"
  >
    <p v-if="name !== ''" class="prose-attribution">{{ name }}</p>
    <TranscriptMarkup
      v-if="entry.content"
      :content="entry.content"
      :appearance="appearance"
      data-row-anchor
    />
    <span v-else data-row-anchor>{{ entry.text }}</span>
    <div v-if="explainable" class="explain-row">
      <Button
        variant="ghost"
        size="icon"
        class="size-11"
        aria-label="Explain values"
        data-explain-values
        @click="explain!.explain(entry.id)"
      >
        <Variable aria-hidden="true" />
      </Button>
    </div>
  </div>
  <div
    v-else
    data-slot="message"
    :data-align="player ? 'end' : 'start'"
    class="text-sm gap-2 group/message relative flex w-full min-w-0 data-[align=end]:flex-row-reverse"
  >
    <div
      v-if="!player"
      data-slot="message-avatar"
      class="min-w-8 flex w-fit shrink-0 items-center justify-center self-start overflow-hidden rounded-full bg-muted"
      :class="continues ? 'invisible' : ''"
    >
      <!-- The visible speaker name identifies the message; the avatar is decorative. -->
      <Avatar aria-hidden="true">
        <AvatarImage
          v-if="avatarImage"
          :src="avatarImage"
          alt=""
          @loading-status-change="avatarLoadingStatus"
        />
        <AvatarFallback data-speaker-avatar class="text-xs font-semibold" :style="avatarStyle">
          {{ speaker?.avatar }}
        </AvatarFallback>
      </Avatar>
    </div>
    <!-- The player's answer stays at the end of the row, with Back to here before it. -->
    <div
      data-slot="message-content"
      class="gap-2.5 group-data-[align=end]/message:*:data-slot:self-end flex w-full min-w-0 wrap-break-word"
      :class="
        backable
          ? 'flex-row items-end justify-end'
          : explainable
            ? 'flex-row items-end'
            : 'flex-col'
      "
    >
      <Button
        v-if="backable"
        variant="ghost"
        size="sm"
        class="min-h-11 shrink-0"
        :aria-label="`Back to here, before you answered ${entry.text}`"
        data-back-to-here
        @click="rewind!.back(entry.id)"
      >
        <Undo2 aria-hidden="true" />
        Back to here
      </Button>
      <div
        data-slot="bubble"
        :data-variant="player ? 'default' : 'secondary'"
        :data-align="player ? 'end' : 'start'"
        class="gap-1 data-[align=end]:self-end group-data-[align=end]/message:self-end group/bubble relative flex w-fit min-w-0 flex-col max-w-[min(75%,65ch)]"
      >
        <div
          data-slot="bubble-content"
          class="rounded-xl border border-transparent px-3 py-2 group-data-[align=end]/bubble:self-end w-fit max-w-full min-w-0 overflow-hidden wrap-break-word reading-bubble-content"
          :class="[
            continues && (player ? 'rounded-tr-sm' : 'rounded-tl-sm'),
            continued && (player ? 'rounded-br-sm' : 'rounded-bl-sm'),
            player
              ? 'text-primary-foreground message-player'
              : 'text-secondary-foreground message-speaker',
            appearance.panel ? 'message-authored' : '',
          ]"
          :style="{
            '--message-authored-fill': appearance.panel ?? undefined,
            color: appearance.ink ?? undefined,
            fontFamily: appearance.typeface ?? undefined,
          }"
        >
          <div
            v-if="name !== ''"
            data-slot="message-header"
            class="text-xs font-medium text-muted-foreground flex max-w-full min-w-0 items-center px-0 pb-0.5"
          >
            {{ name }}
          </div>
          <TranscriptMarkup
            v-if="entry.content"
            :content="entry.content"
            :appearance="appearance"
            data-row-anchor
          />
          <!-- A submitted form: every field with its state, one per line; screen readers read the plain text. -->
          <template v-else-if="entry.kind === 'message' && entry.formSummary"
            ><span class="sr-only">Submitted form: {{ entry.text }}</span
            ><span aria-hidden="true" class="grid gap-1 text-left" data-form-summary data-row-anchor
              ><span
                v-for="(line, index) in entry.formSummary"
                :key="index"
                class="flex w-fit items-center gap-2"
                v-bind="backing"
                :data-form-summary-line="
                  line.kind === 'toggle' ? (line.on ? 'on' : 'off') : 'value'
                "
                ><template v-if="line.kind === 'toggle'"
                  ><Check v-if="line.on" class="size-4 shrink-0" /><Square
                    v-else
                    class="size-4 shrink-0"
                  /><span>{{ line.label }}</span></template
                ><template v-else>{{ line.label }}: {{ line.value }}</template></span
              ></span
            ></template
          >
          <template v-else
            ><span v-if="entry.kind === 'message' && entry.responseKind" class="sr-only">{{
              entry.responseKind === "form" ? "Submitted form: " : "Selected option: "
            }}</span
            ><span v-bind="backing" data-row-anchor
              ><span
                v-if="entry.kind === 'message' && entry.responseKind"
                class="choice-marker"
                aria-hidden="true"
                >&rsaquo; </span
              >{{ entry.text }}</span
            ></template
          >
        </div>
      </div>
      <Button
        v-if="explainable"
        variant="ghost"
        size="icon"
        class="size-11 shrink-0"
        aria-label="Explain values"
        data-explain-values
        @click="explain!.explain(entry.id)"
      >
        <Variable aria-hidden="true" />
      </Button>
    </div>
  </div>
</template>

<style scoped>
:deep([data-speaker-avatar]) {
  background: light-dark(var(--avatar-light-background), var(--avatar-dark-background));
  color: light-dark(var(--avatar-light-ink), var(--avatar-dark-ink));
}
.message-speaker {
  background: var(--message-surface, var(--surface-component));
  border-color: var(--message-separator);
}
.message-player {
  background: var(--message-reply, var(--package-accent));
}
/* After the speaker's surface, so an authored fill also replaces it; the player's messages take one too. */
.message-authored {
  background: var(--message-authored-fill);
}
.message-authored,
.prose[data-panel] {
  --markup-link: currentColor;
}
/* A bubble's reading size. */
.reading-bubble-content {
  font-size: var(--player-reading-font-size, 1rem);
  line-height: calc(1em + var(--player-reading-line-gap, 8px));
}
:deep([data-slot="bubble-content"]) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.message-authored :deep([data-slot="message-header"]) {
  color: inherit;
  opacity: 0.72;
}
/* As `TranscriptMarkup`'s, for the text this component draws itself. */
.markup-scrim {
  border-radius: 0.2em;
  padding-inline: 0.12em;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}
.prose {
  width: fit-content;
  max-width: min(65ch, 75%);
  font-size: var(--player-reading-font-size, 1rem);
  line-height: calc(1em + var(--player-reading-line-gap, 8px));
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.prose[data-panel] {
  padding: 0.5rem 0.75rem;
  border-radius: 0.5rem;
}
.prose[data-panel] .prose-attribution {
  color: inherit;
  opacity: 0.72;
}
.prose[data-align="left"] {
  margin-inline: 0 auto;
}
.prose[data-align="center"] {
  margin-inline: auto;
}
.prose[data-align="right"] {
  margin-inline: auto 0;
}
.prose[data-text="left"] {
  text-align: left;
}
.prose[data-text="center"] {
  text-align: center;
}
/* A list in centred text is centred as one block, its items aligned on their markers. */
.prose[data-text="center"] :deep(:is(ul, ol)) {
  align-self: center;
  text-align: start;
}
.prose[data-text="right"] {
  text-align: right;
}
.prose-attribution {
  margin: 0 0 0.5rem;
  font-size: 0.75rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.explain-row {
  display: flex;
  justify-content: flex-end;
  white-space: normal;
}
.session-event {
  margin: 0;
  font-size: 0.8125rem;
  color: var(--text-muted);
}
</style>
