export const SOURCE_ROOTS = ["player", "src", "playground"];
export const HTML_ENTRIES = ["player/vue/index.html", "player/vue/parent.html"];
export const PLAYER_TEXT_TOOL = "tools/player-texts.mjs";
export const PLAYER_TEXT_TABLE = "player/text-slots.json";
// What the check takes from the checkout it runs in, whichever commit it reads: its code and its installed packages.
export const CHECKOUT_INPUTS = [
  PLAYER_TEXT_TOOL,
  "tools/player-texts/",
  "tools/repository-checks/markdown.mjs",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
];
const CONFIGURATION = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.json",
  "tools/check-changed.mjs",
  "tools/check/check-pretest-steps.txt",
  "player/vue/package.json",
  "player/vue/tsconfig.json",
  "player/vue/vite.config.ts",
]);

export function isTextSource(path) {
  return SOURCE_ROOTS.includes(path.split("/")[0]) && /\.(?:[cm]?[jt]sx?|vue|html)$/u.test(path);
}

export function selectsTextCheck(path) {
  return (
    isTextSource(path) ||
    path.startsWith("player/") ||
    path === PLAYER_TEXT_TOOL ||
    path.startsWith("tools/player-texts/") ||
    CONFIGURATION.has(path)
  );
}
