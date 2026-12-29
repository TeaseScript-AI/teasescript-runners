<script setup lang="ts">
import { Button } from "@/components/ui/button";
import { PHOTO_FAMILIES, type PhotoFamily } from "../../../theme/photo-theme.js";
import type { PhotoFadeTime } from "../stage/usePhotoColour";
import type { ControlsTintOption } from "./usePlayerTheme";

// The A/B tests panel (docs/ui/playroom-ui/OPEN-TOOLS-AND-CHANGE-SETTINGS.md "Playroom Settings"): presentation
// variants the owner approved, or is asked about where that document says so, to flip while watching the Playroom. A
// radio button takes any option in one click; a dropdown test's Next option steps to the following option, wrapping
// around, without opening the dropdown and keeping focus, so Enter or Space steps again. Choices are browser-local.
const titlebar = defineModel<"left" | "overlap">("titlebar", { required: true });
const photoAccent = defineModel<"photo" | "theme">("photoAccent", { required: true });
const photoFamily = defineModel<PhotoFamily>("photoFamily", { required: true });
/** The least share of the photo, in percent, that makes a Vibrant swatch large enough. */
const photoFamilyShare = defineModel<number>("photoFamilyShare", { required: true });
const photoFadeTime = defineModel<PhotoFadeTime>("photoFadeTime", { required: true });
const controlsTint = defineModel<ControlsTintOption>("controlsTint", { required: true });

const familyLabels: Readonly<Record<PhotoFamily, string>> = {
  vibrant: "A · Vibrant",
  muted: "B · Muted",
  "large-vibrant": "C · Vibrant if large enough, else Muted",
};
function next<T>(options: readonly T[], current: T): T {
  return options[(options.indexOf(current) + 1) % options.length]!;
}
// A share outside 0-100 % or no number at all leaves the stored one.
function setShare(event: Event) {
  // EVIDENCE: invariant: only the share `<input>` below binds this `change` handler; an input has no child to target.
  const input = event.target as HTMLInputElement;
  const value = input.valueAsNumber;
  if (value >= 0 && value <= 100) photoFamilyShare.value = value;
  else input.value = String(photoFamilyShare.value);
}
</script>

<template>
  <div class="grid gap-4 p-4 text-sm" data-ab-tests-panel>
    <p class="text-muted-foreground">
      Variants of the Playroom's look that are being compared. A choice applies at once and stays in
      this browser.
    </p>
    <fieldset class="grid gap-2 border-t pt-4" data-ab-test="titlebar">
      <legend class="font-medium">Title bar on short screens</legend>
      <label class="flex items-start gap-2">
        <input v-model="titlebar" type="radio" name="titlebar-option" value="left" />
        A · Always visible, controls left
      </label>
      <label class="flex items-start gap-2">
        <input v-model="titlebar" type="radio" name="titlebar-option" value="overlap" />
        B · Auto-hide, controls right
      </label>
    </fieldset>
    <fieldset class="grid gap-2 border-t pt-4" data-ab-test="photo-accent">
      <legend class="font-medium">Photo accent</legend>
      <label class="flex items-start gap-2">
        <input v-model="photoAccent" type="radio" name="photo-accent-option" value="photo" />
        A · Accent follows the photo
      </label>
      <label class="flex items-start gap-2">
        <input v-model="photoAccent" type="radio" name="photo-accent-option" value="theme" />
        B · Theme accent
      </label>
    </fieldset>
    <fieldset class="grid gap-2 border-t pt-4" data-ab-test="photo-family">
      <legend class="font-medium">Photo colour family</legend>
      <!-- A select is as wide as its longest option; min-w-0 keeps a long one within the panel. -->
      <select
        v-model="photoFamily"
        aria-label="Photo colour family"
        class="min-h-11 min-w-0 rounded-md border border-input bg-transparent px-3"
      >
        <option v-for="family in PHOTO_FAMILIES" :key="family" :value="family">
          {{ familyLabels[family] }}
        </option>
      </select>
      <label class="flex flex-wrap items-center gap-2">
        C counts as large enough from
        <input
          type="number"
          min="0"
          max="100"
          step="0.5"
          inputmode="decimal"
          :value="photoFamilyShare"
          class="min-h-11 w-20 rounded-md border border-input bg-transparent px-3"
          data-ab-test-share
          @change="setShare"
        />
        % of the photo
      </label>
      <p class="text-muted-foreground">Near-white and transparent pixels do not count.</p>
      <div>
        <Button
          variant="outline"
          size="sm"
          aria-label="Next option: Photo colour family"
          @click="photoFamily = next(PHOTO_FAMILIES, photoFamily)"
        >
          Next option
        </Button>
      </div>
    </fieldset>
    <fieldset class="grid gap-2 border-t pt-4" data-ab-test="photo-fade-time">
      <legend class="font-medium">Photo colour fade time</legend>
      <label class="flex items-start gap-2">
        <input v-model="photoFadeTime" type="radio" name="photo-fade-time-option" value="0.6s" />
        A · 0.6 s
      </label>
      <label class="flex items-start gap-2">
        <input v-model="photoFadeTime" type="radio" name="photo-fade-time-option" value="0.3s" />
        B · 0.3 s, like Milovana
      </label>
      <label class="flex items-start gap-2">
        <input v-model="photoFadeTime" type="radio" name="photo-fade-time-option" value="off" />
        C · Off
      </label>
    </fieldset>
    <fieldset class="grid gap-2 border-t pt-4" data-ab-test="controls-tint">
      <legend class="font-medium">Controls tint</legend>
      <label class="flex items-start gap-2">
        <input v-model="controlsTint" type="radio" name="controls-tint-option" value="off" />
        A · Off, the theme's own colours
      </label>
      <label class="flex items-start gap-2">
        <input v-model="controlsTint" type="radio" name="controls-tint-option" value="subtle" />
        B · A fixed subtle tint from the theme's accent
      </label>
      <label class="flex items-start gap-2">
        <input v-model="controlsTint" type="radio" name="controls-tint-option" value="faint" />
        C · Fainter
      </label>
      <label class="flex items-start gap-2">
        <input v-model="controlsTint" type="radio" name="controls-tint-option" value="fainter" />
        D · Fainter still
      </label>
    </fieldset>
  </div>
</template>
