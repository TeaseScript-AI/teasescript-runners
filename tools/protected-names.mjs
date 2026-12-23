#!/usr/bin/env node
// node tools/protected-names.mjs [NAME]
// The names a TeaseScript source may not declare (`TSV001`): `TEASESCRIPT_PROTECTED_NAMES` of src/language-facts.ts,
// read from the source with no build, so a case is checked before a queue job builds its tree. It prints one name a
// line; with NAME it prints nothing and exits 0 where NAME is protected, 1 where it is not. Exit 2: another usage.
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
else process.exitCode = TEASESCRIPT_PROTECTED_NAMES.includes(args[0]) ? 0 : 1;
