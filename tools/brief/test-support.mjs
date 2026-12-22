// The brief tests' fields, forge and decision records, shared by brief.test.mjs and gate.test.mjs.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fakeForge, FORGE_ENV } from "../issues/fake-forge.mjs";
import { forgeFromEnvironment } from "../issues/forge.mjs";
import { forgeResolver } from "./addresses.mjs";
import { loadConfig, ROOT } from "./brief.mjs";

export const HOME = "/home/someone";
export const config = loadConfig(ROOT, HOME);
export const COMMENT_ON_7 = "http://forge.test/owner/repo/pulls/7#issuecomment-20000";

export const FIELDS = {
  role: Object.keys(config.roles)[0],
  item: 7,
  branch: "tools/issue-7",
  base: "0123456789abcdef0123456789abcdef01234567",
  task: "Count the refusals by reason.\nKeep the count outside the repository.",
  inScope: ["tools/brief/"],
  outOfScope: [],
  settled: [
    { text: "One review round (light route)", address: COMMENT_ON_7 },
    { text: "One engine", address: "docs/decisions/0002-one-engine.md" },
  ],
  deliver: config.deliverables[0],
  evidence: "/home/someone/work/evidence/7/",
  queueOwner: "t7",
};

/** A temporary folder, removed when the test process exits. */
export function scratch(prefix) {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

// A tree with one accepted and one proposed decision record.
const DECISIONS = scratch("brief-decisions-");
mkdirSync(join(DECISIONS, "docs", "decisions"), { recursive: true });
writeFileSync(
  join(DECISIONS, "docs/decisions/0002-one-engine.md"),
  "# One engine\n\n**Status:** Accepted\n",
);
writeFileSync(
  join(DECISIONS, "docs/decisions/0003-proposed.md"),
  "# Open\n\n**Status:** Proposed\n",
);

export const resolverFor = (forge) =>
  forgeResolver(forgeFromEnvironment(FORGE_ENV), forge.fetch, DECISIONS);
export const newForge = () =>
  fakeForge({
    issues: [{ number: 8, title: "An issue" }],
    pulls: [{ number: 7, title: "A pull" }],
    comments: [{ id: 20000, on: 7 }],
  });
