import assert from "node:assert/strict";
import test from "node:test";
import { debugExportFileName } from "../../player/debug/debug-export-file.js";

test("the file name keeps only safe characters", () => {
  assert.equal(
    debugExportFileName("development-package:My Script", true),
    "development-package-My-Script-debug.teasedebug.json.gz",
  );
  assert.equal(debugExportFileName("", false), "script-debug.teasedebug.json");
});
