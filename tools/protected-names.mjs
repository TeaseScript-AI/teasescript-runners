#!/usr/bin/env node
// node tools/protected-names.mjs [NAME]
// The names a TeaseScript source may not declare (`TSV001`): `TEASESCRIPT_PROTECTED_NAMES` of src/language-facts.ts,
// read from the source with no build, so a case is checked before a queue job builds its tree. It prints one name a
// line; with NAME one line, `NAME is protected (TSV001)` with exit 0, or `NAME is not protected` with exit 1 (it does
// not say whether NAME is a well-formed name, nor whether a case uses it already: `probe.mjs --syntax` reads a case's
// own names). Exit 2: another usage.
import { registerHooks } from "node:module";

const args = process.argv.slice(2);
if (args.length > 1 || args[0]?.startsWith("-")) {
  process.stderr.write("usage: node tools/protected-names.mjs [NAME]\n");
  process.exit(2);
}
// (the source imports its modules by their built `.js` names: each resolves to its `.ts` source)
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.endsWith(".js")) throw error;
      return next(`${specifier.slice(0, -3)}.ts`, context);
    }
  },
});
const { TEASESCRIPT_PROTECTED_NAMES } = await import(
  new URL("../src/language-facts.ts", import.meta.url).href
);
if (args.length === 0) process.stdout.write(`${TEASESCRIPT_PROTECTED_NAMES.join("\n")}\n`);
else {
  const held = TEASESCRIPT_PROTECTED_NAMES.includes(args[0]);
  process.stdout.write(`${args[0]} is ${held ? "protected (TSV001)" : "not protected"}\n`);
  process.exitCode = held ? 0 : 1;
}
