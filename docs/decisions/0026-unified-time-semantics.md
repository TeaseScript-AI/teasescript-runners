# ADR 0026: Time values (ISO weeks, absolute moments, exact days, and calendar durations)

**Status:** Accepted
**Decision source:** Owner decisions on #512, 2026-10-09

## Context

V30 §35 has five temporal types. Its `duration` holds calendar months, calendar days, and exact milliseconds in one
value, and `1 day` is a calendar day: the same clock time on the next date, which is 23 or 25 hours across a
daylight-saving change. `datetime ± exact duration` and `datetime - datetime` measure through the player's current zone,
so an operator on a local value reads a zone that the source does not show. Authors use a day as 24 hours: converted
scripts add `86400` or `604800` seconds to Unix time, while `timestamp + 1 week` is an error. In SQL, `timestamp` names a
local value. Scripts cannot group by week.

## Decision

### 1. Six temporal types

| Type | Meaning |
| --- | --- |
| `date` | A Gregorian date without clock or zone |
| `time` | A clock time without date or zone |
| `datetime` | A local date and clock time without a zone |
| `absoluteDateTime` | One moment in whole milliseconds, without a zone |
| `duration` | Exact elapsed time: signed finite milliseconds |
| `calendarDuration` | Whole calendar months, whole calendar days, and an exact offset, each signed |

`date`, `time`, and `datetime` keep their construction, fields, comparison, and presentation. All six are immutable
values. Equality, type tests, sets, and typed storage keep them apart.

### 2. ISO weeks

`date` and `datetime` gain `.weekNumber` (1–53) and `.weekYear`, the ISO 8601 week and the year it belongs to. A week
starts on Monday, and week 1 holds the year's first Thursday: 2024-12-30 is week 1 of 2025, and 2021-01-01 is week 53 of
2020. Neither depends on the player's locale. The week year of 0000-01-01 is -1; it is a label, not a year a date can
have. `.day`, `.weekday`, and `.weekdayNumber` are unchanged.

An `absoluteDateTime` has no date or clock fields. Convert it first: `moment.toDateTime().weekNumber`.

### 3. `absoluteDateTime` replaces `timestamp`

| Before | Now |
| --- | --- |
| type `timestamp` | type `absoluteDateTime` |
| `getTimestamp()` | `getAbsoluteDateTime()` |
| `toTimestamp(value)` | `toAbsoluteDateTime(value)` |
| `datetime.toTimestamp()` | `datetime.toAbsoluteDateTime()` |
| `<timestamp 2026-10-04T12:30:00Z>` in a collection | `<absoluteDateTime 2026-10-04T12:30:00Z>` |

`.toSeconds()`, `.toMilliseconds()`, `.toISO()`, `.toDateTime()`, and the format methods stay. Each old name is a
compile error that names its replacement.

### 4. Exact durations and calendar units

A `duration` is exact. `d`/`day`/`days` is 24 hours and `w`/`week`/`weeks` is 168 hours, next to `ms`, `s`, `min`, and
`h` with their long forms. `1 week == 7 days` and `1 day == 24 h` are true.

A calendar step puts `calendar` before its unit: `1 calendar day`, `2 calendar weeks`, `1 calendar month`,
`1 calendar year`. `calendar` takes the short forms `d`, `w`, `mo`, and `y` and every long form. Its value is a
`calendarDuration`. `month` and `year`, also `mo` and `y`, without `calendar` are compile errors that suggest it. `m`
remains invalid. `calendar` is a unit word only where a unit can stand; elsewhere it is an ordinary name, as in
`p.calendar.month`.

A calendar amount counts a week as 7 days and a year as 12 months, and must give whole days and months:
`0.5 calendar years` is 6 months, `2 calendar weeks / 2` is 7 calendar days, and `1.5 calendar days` and
`1.5 calendar weeks` are errors. An exact amount is a whole number of milliseconds, made so when its duration is made
([V30 §35](../specifications/accepted-syntaxes-v30.md#durations), #4130).

A `calendarDuration` stays one in every result, also when it cancels to zero: `1 calendar month - 1 calendar month` is a
zero `calendarDuration`, not a `duration`. Its read-only `.months`, `.days`, and `.exactOffset` give its components as an
integer, an integer, and a `duration`; `.days` counts calendar days and is not a length. A `duration` has no components:
divide by a unit, as in `(2 days + 6 h) / 1 h`, which is `54`.

With D for `duration` and C for `calendarDuration`:

| Operation | Result |
| --- | --- |
| D ± D | D |
| C ± C, C ± D, D ± C | C, also when every component is zero |
| D × number, number × D, D / number | D |
| C × number, number × C, C / number | C whose months and days stay whole |
| D / D | number |
| C / C | number, within one family |
| D compared with D | ordered and equal by length |
| C == C | true when months, days, and exact offset are equal |
| C ordered against C | within one family |
| C == D | false, also for zero values |
| C ordered against or divided by D, D divided by C | error |
| duration × duration | error |

The families of a `calendarDuration` are months only, days only, and exact offset only. A zero value belongs to every
family. A value with components of two families is never ordered, also not against zero. Dividing by zero, or by a zero
duration of either type, is an error, and so is a result that is not finite. `min`, `max`, and `sort()` follow the same
rules. `1 calendar month + 1 day` and `1 day + 1 calendar month` are the same value.

### 5. Arithmetic on dates and times

Operators never read a time zone.

| Operation | Result |
| --- | --- |
| `date ± C` with a zero exact offset | `date`: months, then days |
| `datetime ± C` with a zero exact offset | `datetime`: months, then days, with the same clock time |
| `absoluteDateTime ± D` | `absoluteDateTime` |
| `absoluteDateTime - absoluteDateTime` | D |
| `date - date` | C, a whole number of calendar days |

Adding months to a day that the target month lacks gives that month's last day, as before. Every other combination is
an error with a diagnostic that names a route that works:

- `date ± D`, also a whole number of days, and `date ± C` with a nonzero exact offset: use calendar units, as in
  `getDate() + 1 calendar day`;
- `datetime ± D`, `datetime ± C` with a nonzero exact offset, and `datetime - datetime`: convert to `absoluteDateTime` for
  elapsed time, or use calendar units or `toDate(...)` for local dates;
- `absoluteDateTime ± C`: convert to a `datetime` first;
- any arithmetic on `time`.

```tease
let local = getDateTime()
let later = (local.toAbsoluteDateTime() + 2 h).toDateTime()   // 2 elapsed hours later, as local time
let sameClock = local + 1 calendar day                         // the same clock time on the next date
let dinner = toDateTime(getDate() + 1 calendar day, toTime("18:00"))
let week = getAbsoluteDateTime() + 1 week                      // 168 hours from now
```

Comparison is unchanged: local values order by their fields, absolute values by moment, `==` across kinds is false, and
ordering across kinds is an error. Known invalid combinations are compile errors and others are runtime errors.
`toAbsoluteDateTime()` and `toDateTime()` keep converting through the player's current zone. `wait`, timers, and the
other consumers of an exact duration take a `duration` and reject a `calendarDuration`.

### 6. Display

Displayed unit words are written in full, singular only for an amount of exactly 1 or -1. A `duration` displays in
days, hours, minutes, and seconds, without weeks: `2 days + 6 h` shows `2 days 6 hours`, `2 weeks` shows `14 days`,
`90 min` shows `1 hour 30 minutes`, and `1.5 s` shows `1.5 seconds`. Below a second it displays in milliseconds:
`500 ms` shows `500 milliseconds`. A `calendarDuration` is normalized, weeks into days and 12 months into a year, and
every calendar part is marked: `1 calendar month + 16 calendar days` shows `1 calendar month 16 calendar days`,
`1 calendar day - 2 h` shows `1 calendar day -2 hours`, and a zero one shows `0 calendar days`.

### 7. Stored values

Stored values are not converted, with one exception: a duration read from a script's storage that holds a fraction of
a millisecond is made whole as any duration is when it is made (§4), and of two members of a stored set that then are
equal the first is kept. A `save` value written before this change, such as a `timestamp` or a duration with
calendar months or days, fails validation when it is read, and `load` returns its default. Plans, snapshots, and
checkpoints follow the existing format-revision rule: an older revision is refused, and a session kept in an older
format shows Start.

### 8. Explicit units for time quantities

Every time quantity names its unit, and a number never counts as seconds. `wait 5`, `timer 10`, `timeout: 30`,
`say "x", 3`, and `startAt: 30` are compile errors that name the fix, such as `wait 5 s`. A number that reaches a time
at runtime is a runtime error. Counts and switches stay counts and switches, as in `repeat: 3 times`, and `instant`
stays a pacing mode.

A unit follows a numeric primary: a number literal, a name, a member such as `p.delay` or `list[i]`, a call, or
parentheses. It binds tighter than `*` and `+`, so `a + b days` is `a + (b days)`. `calendar` and its unit follow the
same rule.

```tease
let limit = count s
let half = (count / 2) min
let pause = randomInteger(5..=10) s
let alsoValid = count * 1 h
```

The value before a unit must be a number, or a range in a `wait` or timer length (below). A value that can only be of
another kind is a compile error, and one that may be gets a warning and is checked when the script runs.
[ADR 0044](0044-the-rules-of-the-type-checker.md) rule 2 makes it a compile error where a choice of the player brings
such a value, when #7927 builds it.
Repeated
units and adjacent parts are errors: write `1 h + 30 min`, not `1 h 30 min`. `wait` and `timer` have
no unit rule of their own, so `wait 15 + randomInteger(0..35) s` adds a number and a duration. That is a compile error
that suggests `wait (15 + randomInteger(0..35)) s`.

A random length for a `wait` or a timer is a range with an exact unit after it, as `wait` is a hidden blocking timer.
The range is drawn in whole units of that unit, once per wait or round, from the session RNG, so `wait (1..3) min` waits
1 or 2 minutes like `wait randomInteger(1..3) min`. A calendar unit after a range is refused like any calendar duration,
because a calendar day or month has no fixed length. A range is not a numeric primary, so a written range takes
parentheses, `wait (1..3) s`, `timer (1..=4) h`, and `timer(duration: (5..=10) s, ...)`, and a range in a variable takes
the unit after its name, `timer(duration: r min, ...)`. In `timer 5..10 s` the unit belongs to `10` alone, which is a
compile error that suggests the parentheses. The unit belongs to the duration itself: this is the owner's choice over a
separate `unit: "seconds"` parameter.

A `wait` or timer whose length is written in days or weeks, such as `wait 2 days`, compiles with a warning (owner
decision, 2026-10-10): it counts scene time, which stops while the Playroom is closed, while such a length almost always
means real time ([V30 §27](../specifications/accepted-syntaxes-v30.md#time)).

Each consumer takes an exact duration D:

| Consumer | Accepted D |
| --- | --- |
| `wait`, a one-shot timer | D ≥ 0, and zero continues at once |
| a repeating timer's round, `repeatDuration` | D > 0 |
| `say` pacing | D ≥ 0, and zero is immediate like `instant` |
| a `showButton` or `askForm` timeout | D > 0 |
| a media position or cue offset | D ≥ 0 |
| a media repeat budget | D > 0 |
| an assignment to a timer's `remaining` | any D, and zero or less ends the round at once |

D is whole; a written amount is checked for its sign as written, and one that is whole only as zero where the table
refuses zero is an error that says so ([V30 §35](../specifications/accepted-syntaxes-v30.md#durations)).

## Not decided

These parts of the #512 time proposal remain open:

- anchored conversion and explicit time zones, with options for month ends and daylight-saving gaps and overlaps (`zone:`,
  `disambiguation:`, `overflow:`, applying a `calendarDuration` to an `absoluteDateTime`, and measuring one from an
  anchor);
- `askDuration` and `askCalendarDuration`;
- scheduling and `schedule(...)` ([V30 §36](../specifications/accepted-syntaxes-v30.md#36-scheduling));
- `waitUntil`.

## Consequences

- [V30 §35](../specifications/accepted-syntaxes-v30.md#35-date-time-and-durations) describes the implemented
  language and gains each part of this decision in the change that implements it.
- Source with the `timestamp` names or with `month` or `year` without `calendar` stops compiling, and so does `date`
  and `datetime` arithmetic with a `duration`. The SexScript importer emits the new forms.
- A `1 day` that meant a calendar day on a `date` or `datetime` is now a compile error, not a silent one-hour shift.
- A time given as a number without a unit, such as `wait 5`, stops compiling, and so does a unit after a sum or a range,
  such as `wait a + 5 s` or `timer 5..10 s`. The SexScript importer writes `wait (a + 5) s` and `timer (5..10) s`.
- Each part bumps the plan, snapshot, and checkpoint revisions whose contracts it changes.

## Alternatives considered

- Calendar days by default, as before: matches a wall calendar, but a `duration` then has no fixed length, and the
  common "a week from now" on a moment is an error.
- Local arithmetic on `datetime` without a zone (`datetime + 2 h` moves the displayed fields): useful for calendar grids,
  but a `duration` then no longer means time that passed.
- `date ± D` with a whole number of days, as in `getDate() + 1 day`: shorter for the most common date step, but a
  `day` would then mean a calendar day on a date and 24 hours elsewhere.
- A unit after the whole expression of `wait` and `timer`: shorter for computed waits, but a second grammar for the same
  unit, which reads `a + b s` differently there than anywhere else.
- Numbers as seconds wherever a time is expected, in setters too: shorter and closer to older scripts, but a variable
  without a unit, such as an answer to "How many minutes?", silently counts seconds.
- Converting old `save` values when they are read: keeps progress across the change, but adds a conversion path to
  every reader of saved data before any release has saved data to keep.
