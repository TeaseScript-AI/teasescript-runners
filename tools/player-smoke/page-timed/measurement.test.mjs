import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readMeasurement } from "./measurement.mjs";

const BATTERY =
  "before: AC powered: true; USB powered: false; Wireless powered: false; status: 5; level: 100; temperature: 226\n";

test("a phone run that stopped or ran out of time reads as a failed measurement, a played one with its figures", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "page-timed-"));
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(join(dir, "battery.txt"), BATTERY.replace("level: 100", "level: 24"));
  writeFileSync(join(dir, "phone.txt"), "versionName=158.0.8127.107\n");
  const reasons = [3, 4, 5].map((status) => readMeasurement(dir, status).failure.reason);
  assert.deepEqual(reasons, ["phone-unreachable", "battery-low", "battery-unread"]);
  assert.equal(readMeasurement(dir, 4).failure.detail, "24 % before the run, under 25 %");
  assert.throws(() => readMeasurement(dir, 1), /without pass\.json/u);
  writeFileSync(join(dir, "battery.txt"), BATTERY);
  writeFileSync(
    join(dir, "pass.json"),
    JSON.stringify({ failure: null, kinds: { button: { count: 12 } } }),
  );
  assert.deepEqual(readMeasurement(dir, 0), {
    failure: null,
    browser: "158.0.8127.107",
    battery: { before: { charging: true, level: 100, temperature: 22.6 }, after: null },
    kinds: { button: { count: 12 } },
  });
  writeFileSync(join(dir, "probe.log"), "probe ended after 10 min (exit SIGTERM)\n");
  assert.equal(readMeasurement(dir, 1).failure.reason, "out-of-time");
  writeFileSync(join(dir, "probe.log"), "probe exit 1\n");
  assert.throws(() => readMeasurement(dir, 1), /says it played/u);
});
