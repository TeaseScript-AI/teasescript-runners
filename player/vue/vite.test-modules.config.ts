import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import { testModulesSources } from "./test-modules-sources.ts";

/**
 * The Playroom browser-source modules that compiled Node tests load through `tests/helpers/player-modules.ts`; `knip.ts`
 * makes them Knip's entries, as Knip cannot follow that loader.
 */
export const TEST_MODULES = [
  "player/media/captured-media.ts",
  "player/runtime/compile-project.ts",
  "player/engine-bridge/client.ts",
  "tests/helpers/bridge/in-process.ts",
  "player/runtime/player-bridge.ts",
  "player/runtime/runtime-adapter.ts",
  "player/runtime/runtime-view.ts",
  "player/persistence/saved-data.ts",
  "player/theme/palette.ts",
  "player/theme/material.ts",
  "player/theme/photo-theme.ts",
  "player/vue/src/debug/random/randomDrawPresentation.ts",
  "player/vue/src/session/runtime-input.ts",
  "player/vue/src/hostedScript.ts",
  "player/vue/src/packageHost.ts",
  "player/vue/src/development/scenarioStart.ts",
  "player/vue/src/stage/stagePhotos.ts",
  "player/vue/src/transcript/displayedList.ts",
  "player/vue/src/transcript/conversationKeys.ts",
  "player/vue/src/transcript/conversationFollow.ts",
  "player/vue/src/transcript/conversationWindow.ts",
  "player/vue/src/transcript/scrollThumb.ts",
  "player/vue/src/transcript/transcriptPresentation.ts",
  "player/vue/src/debug/random/useDebugRandom.ts",
  "player/vue/src/debug/random/useRandomDrawPickerState.ts",
  "player/vue/src/session/useRuntimeSceneClock.ts",
  "player/vue/src/debug/history/useDebugRewind.ts",
  "player/vue/src/debug/useDebugView.ts",
  "player/vue/src/session/activation/useLossRecovery.ts",
  "player/vue/src/session/persistence/useSavedValues.ts",
  "player/vue/src/debug/useDevelopmentTime.ts",
  "player/vue/src/stage/useImageCapture.ts",
  "player/vue/src/interaction/useAnswerSubmission.ts",
  "player/vue/src/interaction/useComposerState.ts",
  "player/vue/src/interaction/useFormUpdates.ts",
  "player/vue/src/transcript/useMessageUpdateAnnouncements.ts",
  "player/vue/src/debug/usePlayerDebug.ts",
  "player/vue/src/notifications/usePlayerNotifications.ts",
  "player/vue/src/shell/hostedRoom.ts",
  "player/vue/src/shell/usePlayerPreference.ts",
  "player/vue/src/session/usePlayerSession.ts",
  "player/vue/src/session/usePlayerSessionServices.ts",
  "player/vue/src/session/rewindOwner.ts",
  "player/vue/src/shell/usePlayerTheme.ts",
  "player/vue/src/notifications/usePlayerToasts.ts",
  "player/vue/src/stage/useStagePhoto.ts",
  "player/vue/src/start-and-end/useUnansweredWait.ts",
  "player/vue/src/start-and-end/technical-details.ts",
  "player/vue/src/start-and-end/fault-report.ts",
  "player/vue/src/start-and-end/useLeftFault.ts",
  "player/vue/src/start-and-end/useStopDialog.ts",
  "player/vue/src/start-and-end/useStoppedLine.ts",
];

// One server-side bundle for all test processes, built with the other UI builds, instead of every test file
// transforming the Playroom and the engine sources again. Shared modules become shared chunks, so the entries keep one
// module graph; dependencies such as `vue` stay external, so tests and composables share one Vue instance. MCU is
// bundled: its extensionless internal imports do not load in Node. `sources.json` stamps the bundle with its sources.
export default defineConfig({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  logLevel: "warn",
  publicDir: false,
  plugins: [testModulesSources()],
  ssr: { noExternal: ["@material/material-color-utilities"] },
  build: {
    ssr: true,
    outDir: "dist/player-test-modules",
    emptyOutDir: true,
    sourcemap: process.env.BUILD_SOURCEMAPS !== "0",
    rolldownOptions: {
      input: Object.fromEntries(
        TEST_MODULES.map((source) => [source.replace(/\.ts$/u, ""), source]),
      ),
      output: { entryFileNames: "[name].js", chunkFileNames: "chunks/[name]-[hash].js" },
    },
  },
});
