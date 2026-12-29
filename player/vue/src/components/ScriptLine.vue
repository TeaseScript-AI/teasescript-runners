<script setup lang="ts">
import type { CodeLine, CodeTokenClass } from "../../../debug/draw-code.js";

// One line of a script as the Playroom shows code everywhere, in the theme's `syntax-*` colours; `mark` says what its
// marked segments are: Debug's draw, or the expression a script error stopped at.
defineProps<{ line: CodeLine; mark: "draw" | "error" }>();

// The theme's few code colours: a command looks like the keyword `say`, a type like a name, a regex like text, and
// punctuation like an operator.
const tokenClasses: Record<CodeTokenClass, string> = {
  keyword: "script-keyword",
  command: "script-keyword",
  type: "script-name",
  name: "script-name",
  string: "script-string",
  interpolation: "script-operator",
  regex: "script-string",
  number: "script-number",
  comment: "script-comment",
  operator: "script-operator",
  punctuation: "script-operator",
};
const markClasses = { draw: "script-mark-draw", error: "script-mark-error" } as const;
</script>

<template>
  <!-- prettier-ignore -->
  <span
    v-for="(segment, index) in line.segments"
    :key="index"
    :class="[segment.kind && tokenClasses[segment.kind], segment.mark && markClasses[mark]]"
    :data-code-mark="segment.mark || undefined"
  >{{ segment.text }}</span
  >{{ line.segments.length ? "" : " " }}
</template>

<style scoped>
.script-name {
  color: var(--theme-syntax-name);
}
/* Keywords stand out by weight as well, as their colour is the text colour. */
.script-keyword {
  color: var(--theme-syntax-keyword);
  font-weight: 600;
}
.script-string {
  color: var(--theme-syntax-string);
}
.script-number {
  color: var(--theme-syntax-number);
}
.script-comment {
  color: var(--theme-syntax-comment);
  font-style: italic;
}
.script-operator {
  color: var(--theme-syntax-operator);
}
.script-mark-draw {
  text-decoration: underline 2px var(--theme-accent-mark);
  text-underline-offset: 3px;
}
.script-mark-error {
  text-decoration: underline wavy 1px var(--theme-status-error-text);
  text-decoration-skip-ink: none;
  text-underline-offset: 3px;
}
</style>
