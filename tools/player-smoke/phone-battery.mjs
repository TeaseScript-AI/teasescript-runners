// The test phone's battery as `adb shell dumpsys battery` reports it, and what the phone bench's rules
// (`~/opt/phone-bench/README.md`, "The battery") make of it: a run goes on, on battery too (owner, 2026-11-27), and does
// not start under 25 %; under 60 % and on a phone not charging the owner's assistant is told.

/** The level under which a run does not start, in percent, so that the phone does not die (#7371). */
export const FLOOR_LEVEL = 25;
/** The level under which the owner's assistant is told, in percent. */
export const LOW_LEVEL = 60;
// Android's BatteryManager status: 2 charging, 5 full (on power); every other status is not charging.
const ON_POWER = new Set([2, 5]);

/**
 * The battery fields of `text`, the output of `dumpsys battery`: `level` and `status` as numbers, `ac`, `usb` and
 * `wireless` as booleans, `temperature` in tenths of a degree. Throws, naming the field, where `level` or `status` is
 * missing or not a whole number: a run is not started on a battery it cannot read.
 */
export function readBattery(text) {
  const field = (name) => new RegExp(`^\\s*${name}: (.+)$`, "mu").exec(text)?.[1]?.trim() ?? null;
  const whole = (name) => {
    const value = field(name);
    if (value === null || !/^\d+$/u.test(value))
      throw new Error(
        `dumpsys battery gave no whole ${name} (${value === null ? "missing" : JSON.stringify(value)})`,
      );
    return Number(value);
  };
  return {
    level: whole("level"),
    status: whole("status"),
    ac: field("AC powered") === "true",
    usb: field("USB powered") === "true",
    wireless: field("Wireless powered") === "true",
    temperature: field("temperature") === null ? null : Number(field("temperature")),
  };
}

/** Whether the phone takes power: charging, or full on power. */
export const charging = (battery) => ON_POWER.has(battery.status);

/** Whether a run may start on `battery`: at `FLOOR_LEVEL` or above, on power or not. */
export const mayStart = (battery) => battery.level >= FLOOR_LEVEL;

/** One line of `battery.txt`: when it was read, then each field as `dumpsys` names it. */
export const batteryLine = (when, battery) =>
  `${when}: AC powered: ${battery.ac}; USB powered: ${battery.usb}; Wireless powered: ${battery.wireless}; ` +
  `status: ${battery.status}; level: ${battery.level}; temperature: ${battery.temperature}`;

/**
 * The lines the rules add for a reading: `STOP` before a run that may not start, otherwise `LOW` under `LOW_LEVEL`, and
 * `NOT CHARGING` whenever the phone takes no power; the caller tells the owner's assistant each of them.
 */
export function batteryWarnings(when, battery) {
  const lines = [];
  if (when === "before" && !mayStart(battery))
    lines.push(`STOP: battery at ${battery.level} %, under ${FLOOR_LEVEL} %`);
  else if (battery.level < LOW_LEVEL)
    lines.push(`LOW: battery at ${battery.level} %, under ${LOW_LEVEL} %`);
  if (!charging(battery))
    lines.push(`NOT CHARGING: status ${battery.status}, level ${battery.level} %`);
  return lines;
}
