import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { compile } from "tailwindcss";

const styles = fileURLToPath(new URL("../../../player/vue/src/style.css", import.meta.url));

// The Playroom's style sheet as its own Tailwind compiles it. Its other imports (`tw-animate-css`) add animation
// utilities only, so they load empty.
async function utilities(candidates: readonly string[]): Promise<string> {
  const require = createRequire(styles);
  const compiler = await compile(await readFile(styles, "utf8"), {
    base: dirname(styles),
    async loadStylesheet(id, base) {
      if (id !== "tailwindcss") return { path: id, base, content: "" };
      const path = require.resolve("tailwindcss/index.css");
      return { path, base: dirname(path), content: await readFile(path, "utf8") };
    },
  });
  return compiler.build([...candidates]);
}

test("destructive text takes the error colour's text role, and destructive fills and borders the solid accent", async () => {
  const css = await utilities(["text-destructive", "bg-destructive", "border-destructive"]);
  const declaration = (selector: string) =>
    new RegExp(`(?:^|\\n)\\s*${selector.replace(/[.\\]/gu, "\\$&")}\\s*\\{\\s*([^;}]+)`, "u")
      .exec(css)?.[1]
      ?.trim();
  assert.equal(
    declaration(".text-destructive"),
    "color: var(--theme-status-error-text, CanvasText)",
  );
  assert.equal(
    declaration(".bg-destructive"),
    "background-color: var(--theme-accent-solid, var(--package-accent))",
  );
  assert.equal(
    declaration(".border-destructive"),
    "border-color: var(--theme-accent-solid, var(--package-accent))",
  );
});
