import assert from "node:assert/strict";
import { test } from "node:test";
import { batteryLine, batteryWarnings, mayStart, readBattery } from "./phone-battery.mjs";

// The fields the record uses, as the Pixel prints them (status 5: full on AC power).
const at = ({ level = 100, status = 5 } = {}) => `Current Battery Service state:
  AC powered: true
  USB powered: false
  Wireless powered: false
  status: ${status}
  level: ${level}
  temperature: 236
`;

test("a full phone on power is read whole and runs with no warning", () => {
  const battery = readBattery(at());
  assert.deepEqual(battery, {
    level: 100,
    status: 5,
    ac: true,
    usb: false,
    wireless: false,
    temperature: 236,
  });
  assert.equal(
    batteryLine("before", battery),
    "before: AC powered: true; USB powered: false; Wireless powered: false; status: 5; level: 100; temperature: 236",
  );
  assert.deepEqual(batteryWarnings("before", battery), []);
});

test("from 25 % a run starts, marked low before and after it under 60 %; 60 % is not low", () => {
  const low = readBattery(at({ level: 25, status: 2 }));
  assert.equal(mayStart(low), true);
  for (const when of ["before", "after"])
    assert.deepEqual(batteryWarnings(when, low), ["LOW: battery at 25 %, under 60 %"]);
  assert.deepEqual(batteryWarnings("before", readBattery(at({ level: 60, status: 2 }))), []);
});

test("under 25 % a run does not start, the level named", () => {
  const flat = readBattery(at({ level: 24, status: 2 }));
  assert.equal(mayStart(flat), false);
  assert.deepEqual(batteryWarnings("before", flat), ["STOP: battery at 24 %, under 25 %"]);
});

test("a phone that takes no power is said, whatever its level, and starts all the same", () => {
  assert.deepEqual(batteryWarnings("before", readBattery(at({ status: 3 }))), [
    "NOT CHARGING: status 3, level 100 %",
  ]);
  assert.equal(mayStart(readBattery(at({ level: 40, status: 3 }))), true);
});

test("a reading without a whole level or status is refused", () => {
  assert.throws(
    () => readBattery(at().replace(/^ {2}level: .*\n/mu, "")),
    /no whole level \(missing\)/u,
  );
  assert.throws(() => readBattery(at({ status: "unknown" })), /no whole status \("unknown"\)/u);
});
