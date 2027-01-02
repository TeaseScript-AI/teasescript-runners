import type { KnipConfig } from "knip";

import { TEST_MODULES } from "./player/vue/vite.test-modules.config.ts";

// The Playroom test bundle's modules are entries: Knip cannot follow the loader that compiled tests read them through
// (`tests/helpers/player-modules.ts`).
export default {
  entry: [
    "src/index.ts",
    "src/playback.ts",
    "playground/browser.ts",
    "playground/launch.ts",
    "playground/server.ts",
    "player/engine-bridge/engine.worker.ts",
    "player/vue/index.html",
    "player/vue/src/parent/main.ts",
    "player/vue/src/lib/utils.ts",
    "tests/**/*.test.ts",
    "tests/property/replay.ts",
    "tests/type-core-production/checker/run-cases.ts",
    "tests/helpers/retained-instrument-preload.ts",
    "tests/helpers/type-core/floor-forms-members.ts",
    "tools/oxlint/{run,test}.mjs",
    "tools/oxlint/comments/check-comment-limits.mjs",
    "tools/oxlint/anti-slop/src/**/*.test.ts",
    "tools/moves/{move-sweep,pure-move-check,reconstruct-move,split-test-compare,split-write,test-reach}.mjs",
    "tools/moves/*.test.mjs",
    ...TEST_MODULES,
  ],
  project: [
    "src/**/*.ts",
    "playground/**/*.ts",
    "player/**/*.ts",
    "player/vue/**/*.{css,vue}",
    "tests/**/*.ts",
    "tools/design-lint/**/*.mjs",
    "tools/oxlint/**/*.mjs",
    "tools/oxlint/**/*.ts",
    "tools/moves/**/*.mjs",
  ],
  ignore: ["tests/fixtures/main-realm-graph/**"],
  ignoreDependencies: ["@vue/compiler-sfc", "@vue/tsconfig", "shadcn-vue"],
  include: ["files", "exports", "dependencies", "unlisted", "unresolved"],
} satisfies KnipConfig;
