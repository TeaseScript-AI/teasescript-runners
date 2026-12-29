#!/usr/bin/env node
import { compare } from "../lib/compare.mjs";
import { readJsonl, writeJson } from "../lib/json.mjs";
try {
  const [base, head, out] = process.argv.slice(2);
  if (!out) throw new Error("Usage: node bin/compare.mjs BASE.jsonl HEAD.jsonl OUT.json");
  const result = compare(readJsonl(base), readJsonl(head));
  writeJson(out, result);
  console.log(
    JSON.stringify({
      fixed: result.fixed.length,
      regressed: result.regressed.length,
      incomparable: result.incomparableCount,
    }),
  );
  if (result.regressed.length) process.exitCode = 1;
} catch (error) {
  console.error(error.stack);
  process.exitCode = 2;
}
