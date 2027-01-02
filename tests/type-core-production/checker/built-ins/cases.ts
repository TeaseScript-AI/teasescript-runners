/**
 * What V30 says that each built-in takes and gives. A line with `#` has its words, and each use below it: the use as a
 * script has it, what goes in, what comes out, and an input that V30 refuses there, by its number. Behind that stands
 * what the row says besides; what a line leaves out, the row does not say.
 */
export const CASES = `
# V30 §13: takes one number and returns an integer
round(a) | fraction | integer | 1: duration
# V30 §13, Numeric functions: sqrt, pow, and round(value, decimals: n) return a number, also when the result is whole
round(a, decimals: b) | fraction, integer | calculated | 2: fraction
# V30 §13, Numeric functions: Every argument is a number
floor(a) | calculated | integer | 1: null
ceil(a) | calculated | integer | 1: string
# V30 §13, Numeric functions: abs, mod, and clamp return an integer when every argument is one, and sign always does
sign(a) | fraction | integer | 1: duration
# V30 §13, Numeric functions: Every argument is a number; an integer when every argument is one
abs(a) | integer | integer | 1: angle
mod(a, b) | integer, integer | integer | 2: string
# V30 §13, Numeric functions: the remainder with the sign of the divisor
mod(a, b) | fraction, fraction | calculated | 1: null
# V30 §13, Numeric functions: Every argument is a number; the value, raised to min or lowered to max
clamp(a, b, c) | fraction, integer, integer | fraction integer | 3: duration
# V30 §13, Numeric functions: Every argument is a number; a number, also when the result is whole
sqrt(a) | integer | calculated | 1: string
pow(a, b) | integer, integer | calculated | 2: null
# V30 §13, Exponentials, logarithms, and angles
exp(a) | integer | calculated | 1: angle
ln(a) | integer | calculated | 1: string
log10(a) | fraction | calculated | 1: null
# V30 §13, Exponentials, logarithms, and angles: A plain number where an angle is needed, as in sin(90), is a compile error
sin(a) | angle | calculated | 1: integer
# V30 §13, Exponentials: sin, cos, and tan take an angle and return a number
cos(a) | angle | calculated | 1: fraction
tan(a) | angle | calculated | 1: duration
# V30 §13, Exponentials, logarithms, and angles: asin, acos, atan, and atan2 return an angle
asin(a) | fraction | angle | 1: angle
acos(a) | integer | angle | 1: string
atan(a) | integer | angle | 1: null
atan2(a, b) | integer, fraction | angle | 2: angle
# V30 §13, Exponentials, logarithms, and angles: toDeg and toRad take only an angle
toDeg(a) | angle | calculated | 1: integer
toRad(a) | angle | calculated | 1: fraction
# V30 §4, Randomness: returns a number from 0 inclusive up to 1 exclusive
random() | - | calculated | -
# V30 §4, Randomness: chance(percent) returns boolean
chance(a) | integer | boolean | 1: string
# V30 §4, Randomness: the existing range syntax as the single argument
randomInteger(a) | range | integer | 1: integer
# V30 §4, Weighted choice: Given a dict, it returns one of its keys, weighted by the values
randomWeighted(a) | dict[integer] | string | 1: dict[string]
# V30 §4, Weighted choice: given a list of objects and weight:, it returns a copy of one element
randomWeighted(a, weight: b) | list[object], string | object | 1: list[integer]
# V30 §4, Random distributions: Each returns a number
randomNormal(a, b) | integer, integer | calculated | 2: duration
randomBeta(a, b) | integer, integer | calculated | 1: null
randomPert(a, b, c) | integer, integer, integer | calculated | 3: string
# V30 §16, Statistics: sum, min, and max of integers are integers; for sum, min, and max also angles
sum(a) | list[integer] | integer | 1: list[string] | alike=items
# V30 §16, Statistics: Durations give durations
sum(a) | list[duration] | duration | 1: list[date] | alike=items
# V30 §16, Statistics: With by:, the values are an explicitly named property of a list of objects
sum(a, by: b) | list[object], string | unknown | 1: list[integer]
# V30 §16, Statistics: average, median, percentile, and stddev of numbers are numbers
average(a) | list[integer] | calculated | 1: list[angle] | alike=items
# V30 §16, Statistics: Durations give durations
median(a) | list[duration] | duration | 1: integer | alike=items
# V30 §16, Statistics: for p from 0 through 100
percentile(a, b) | list[integer], integer | calculated | 2: string | alike=items
# V30 §16, Statistics: average, median, percentile, and stddev of numbers are numbers
stddev(a) | list[fraction] | calculated | 1: list[integer null] | alike=items
# V30 §13: return the smallest or largest of two or more values, or of the values of one list
min(a, b) | integer, integer | integer | 2: string | alike=inputs
# V30 §16, Statistics: Only min and max take calendar durations of one family
min(a) | list[calendarDuration] | calendarDuration | 1: integer | alike=items
# V30 §13: for durations, angles, and date and time values the chosen value itself
max(a, b, c) | date, date, date | date | 3: null | alike=inputs
# V30 §13: compares the explicitly named property of each object in one list
max(a, by: b) | list[object], string | unknown | 2: integer
# V30 §16, Trends: numbers or exact durations; the result is an object
linearRegression(a) | list[duration] | object | 1: list[date] | alike=items
# V30 §16, Trends: With y:, the y values are a property of a list of objects
linearRegression(a, x: b, y: c) | list[object], string, string | object | 1: list[integer]
# V30 §16, Trends: for an x of the start's kind; is a duration when y is
predict(a, b) | object, date | unknown | 2: time
# V30 §13, Type conversion: text, numbers, true and false, null, durations; a list is combined into text with join
toString(a) | null integer regex | string | 1: list[string]
# V30 §13, Type conversion: toNumber(true) and toBoolean(1) are errors
toNumber(a) | string integer | calculated | 1: boolean | mayFail
# V30 §13, Type conversion: an integer may be the default of toNumber
toNumber(a, default: b) | boolean null, integer | calculated | 2: string
# V30 §13, Type conversion: discards the fractional part toward zero
toInteger(a) | fraction | integer | 1: string null | mayFail
# V30 §13, Type conversion: default: null makes the result optional
toInteger(a, default: b) | string null, null | integer null | 2: fraction
# V30 §13, Type conversion: toNumber(true) and toBoolean(1) are errors
toBoolean(a) | boolean string | boolean | 1: integer | mayFail
# V30 §35, Construction and conversion: date text, a date, or the date of a datetime
toDate(a) | string date datetime | date | 1: time | mayFail
# V30 §35, Construction and conversion: time text, a time, or the clock time of a datetime
toTime(a) | string time datetime | time | 1: date | mayFail
# V30 §35, Construction and conversion: datetime text or a datetime
toDateTime(a) | string datetime | datetime | 1: date | mayFail
# V30 §35, Construction and conversion: a date and a time combined
toDateTime(a, b) | date, time | datetime | 2: string
# V30 §35, Construction and conversion: absolute text or an absoluteDateTime
toAbsoluteDateTime(a) | string absoluteDateTime | absoluteDateTime | 1: datetime | mayFail
# V30 §8, Regexes: a regex, or a regex? with default: null
toRegex(a, default: b) | string, null | regex null | 2: string
# V30 §13, JSON and Base64: A calendarDuration, range, script, regex, timer, media, messageHandle, or permanent button cannot be written
toJson(a, files: b) | dict[date null], boolean | string | 1: list[regex] | waits
# V30 §13, JSON and Base64: wait briefly for the Playroom's file store only when files are involved
toJson(a) | object | string | 1: timer | waits
fromJson(a, default: b) | string, integer | integer | 1: integer | isOutside waits
# V30 §13, JSON and Base64: files: false keeps references in toJson and data URLs in fromJson as text
toJson(a, files: false) | object, boolean | string | 2: string
fromJson(a, files: false, default: b) | string, boolean, integer | integer | 2: null | isOutside
# V30 §13, JSON and Base64: default: [] gives a list; ADR 0044, rule 4
fromJson(a, files: b, default: c) | string, boolean, list[integer] | list[integer] | 1: null | isOutside waits
# V30 §13, JSON and Base64: and default: null, or a default of unknown type such as another untyped fromJson's result, leaves the value's type unknown
fromJson(a, default: b) | string, null | outside null | 1: integer | isOutside waits
# V30 §13, JSON and Base64: encodes text
toBase64(a) | string | string | 1: integer
# V30 §13, JSON and Base64: The default of fromBase64 is text or null, or of another type only where a written union holds both
fromBase64(a, default: b) | string, null | string null | 2: integer
# V30 §29: returns a script reference to a file; the path is text
script(a) | string | script | 1: script
# the message markup specification: An author uses escapeMarkup() when interpolated text must remain literal
escapeMarkup(a) | string | string | 1: integer
# V30 §35, Current values
getDate() | - | date | -
getTime() | - | time | -
getDateTime() | - | datetime | -
getAbsoluteDateTime() | - | absoluteDateTime | -
# V30 §13, Hashes: hashText gives its result at once; any other value goes through toJson
hashText(a) | string | string | 1: list[string]
# V30 §13, Hashes: Reading the file takes a short wait
hashFile(a) | string | string | 1: string null | waits
# V30 §33, Stored files: returns them as plain Base64 text; Storing a file and reading one each take a short wait
fileToBase64(a) | string | string | 1: string null | waits
# V30 §33, Stored files: store-issued file reference, a string like a photo reference; default: is required and is text or null
fileFromBase64(a, default: b) | string, null | string null | 1: integer | waits
# V30 §13, Encryption: a moment; a public key or a list of them; Each of these options also takes true or false
encryptText(a, timeLock: b, password: c, publicKey: d) | string, absoluteDateTime boolean, string, list[string] boolean | string | 2: datetime | waits
# V30 §13, Encryption: gives the locked file's reference
encryptFile(a, password: b, publicKey: c, timeLock: d) | string, string, string, boolean | string | 3: list[integer] | waits
# V30 §13, Encryption: which is text or null
decryptText(a, default: b, password: c) | string, null, string | string null | 3: boolean | waits
# V30 §13, Encryption: decryptFile opens a locked file and gives a stored file
decryptFile(a, key: b, default: c) | string, string, string | string | 3: integer | waits
# V30 §33: let photo: string? = takePhoto(); a list or set of tags
takePhoto(tags: a) | set[string] | string null | 1: list[integer] | waits
# V30 §20, Skipping a file input: Without it, or with allowSkip: false, the request waits until the player gives a file, and the result is a string
askImage(a) | string | string | 1: list[string] | waits
# V30 §20, Skipping a file input: allowSkip: false written as a literal keeps the result string
askImage(a, allowSkip: false) | string, boolean | string | 2: string | waits
# V30 §20, Skipping a file input: any other value, such as a variable, may be true, so the result is string?
askImage(message: a, allowSkip: b) | string, boolean | string null | 2: null | waits
# V30 §8, Text operations
a.contains(b) | string, string regex | boolean | 2: integer
a.startsWith(b) | string, string | boolean | 2: regex
a.endsWith(b) | string, string | boolean | 1: list[string]
# V30 §8, Text operations: indexOf and lastIndexOf give an integer?
a.indexOf(b) | string, string | integer null | 2: null
a.lastIndexOf(b) | string, regex | integer null | 2: integer
# V30 §8, Text operations
a.count(b) | string, string | integer | 2: integer
# V30 §8, Text operations: A position is an integer
a.substring(b, c) | string, integer, integer | string | 2: integer null
# V30 §8, Text operations: a string[]
a.split(b) | string, string | list[string] | 2: boolean
# V30 §8, Text operations; V30 §8, Regexes
a.replace(b, c) | string, regex, string | string | 3: regex
# V30 §8, Text operations
a.trim() | string | string | 1: null
a.trimStart() | string | string | 1: integer
a.trimEnd() | string | string | 1: date
# V30 §8, Text operations: a member of a value that has none (count.uppercase() on a number)
a.uppercase() | string | string | 1: integer
# V30 §8, Text operations
a.lowercase() | string | string | 1: boolean
a.uppercaseFirst() | string | string | 1: object
a.reverse() | string | string | 1: integer
# V30 §8, Text operations: A count or padding length is an integer of 0 or more
a.repeat(b) | string, integer | string | 2: fraction
# V30 §8, Text operations
a.padStart(b, c) | string, integer, string | string | 3: integer
a.padEnd(b, c) | string, integer, string | string | 2: string
# V30 §8, Regexes
a.matches(b) | string, regex | boolean | 2: string
# V30 §8, Regexes: the text of the first match, or null
a.find(b) | string, regex | string null | 2: string
# V30 §8, Regexes: a string[] of every match
a.findAll(b) | string, regex | list[string] | 2: regex null
# V30 §8, Regexes: null without a match, otherwise the whole match at index 0; a group that did not take part is null
a.capture(b) | string, regex | list[string null] null | 2: string
# V30 §16: remove(value) leaves the list unchanged when the value is absent
a.remove(b) | list[integer], string | null | 1: string | change=mayTake
# V30 §16: return the removed element
a.removeAt(b) | list[string], integer | string | 2: fraction | change=takes
a.removeFirst() | list[integer null] | integer null | 1: set[integer] | change=takes
a.removeLast() | list[] | unknown | 1: dict[integer] | change=takes
# V30 §16: clear(), sort(), shuffle(), and reverse() return null
a.clear() | set[string] | null | 1: string | change=clears
# V30 §16: Its elements must all be numbers (integers and numbers together), all text
a.sort() | list[string] | null | 1: list[object] | change=orders alike=items
# V30 §16: orders a list of objects by the property it names
a.sort(by: b, descending: c) | list[object], string, boolean | null | 1: list[integer] | change=orders
# V30 §16: Sets keep their insertion order and have no sort(), shuffle(), or reverse()
a.shuffle() | list[object] | null | 1: set[object] | change=orders
# V30 §16: clear(), sort(), shuffle(), and reverse() return null
a.reverse() | list[object] | null | 1: set[object] | change=orders
# V30 §16: use this equality, so they also find objects and nested lists
a.contains(b) | set[string], integer | boolean | 1: range
# V30 §16, Finding a value in a list: an integer?; Sets have none of the three
a.indexOf(b) | list[string], null | integer null | 1: set[string]
# V30 §16, Finding a value in a list: an integer?
a.lastIndexOf(b) | list[string], string | integer null | 1: dict[string]
# V30 §16, Finding a value in a list: 0 when none are
a.count(b) | list[string], string | integer | 1: set[string]
# V30 §16: separated by the text separator; any other element raises an error
a.join(b) | list[string null integer], string | string | 1: list[object]
# V30 §16: return a new collection of the receiver's kind
a.intersection(b) | set[string], list[integer] | set[string] | 2: dict[string]
# V30 §16: union holds the element types of both, as a list literal of both would
a.union(b) | list[integer], set[fraction] | list[integer fraction] | 2: string | alike=items
# V30 §16: intersection and difference keep the receiver's element type
a.difference(b) | list[string], set[string] | list[string] | 2: null
# V30 §16, Parts of a list: The count is a whole number
a.take(b) | list[string], integer | list[string] | 2: fraction
# V30 §16, Parts of a list: return a new list
a.takeLast(b) | list[string], calculated | list[string] | 1: set[string]
# V30 §16: a set keeps the first of members that are equal
a.toSet() | list[string] | set[string] | 1: set[string]
# V30 §16: copy a set into a list with toList() first
a.toList() | set[string] | list[string] | 1: list[string]
# V30 §6: toList() returns the whole numbers of a range as a new list
a.toList() | range | list[integer] | 1: string
# V30 §40: A key that is not text, such as a number, is a compile error
a.contains(b) | dict[integer], string | boolean | 2: integer
# V30 §40: the removed value; a missing key is an error
a.remove(b) | dict[integer], string | integer | 2: integer | change=takes
# V30 §40: toys.clear()
a.clear() | dict[integer] | null | 1: object | change=clears
# V30 §35, Display and technical conversion
a.toISO() | date time datetime absoluteDateTime | string | 1: duration
# V30 §35, Display: the same text for part or all of a value
a.formatDate() | date datetime absoluteDateTime | string | 1: time
a.formatTime() | time datetime absoluteDateTime | string | 1: date
a.formatDateTime() | datetime absoluteDateTime | string | 1: date
# V30 §35, Construction and conversion: A date or time alone cannot become an absoluteDateTime
a.toAbsoluteDateTime() | datetime | absoluteDateTime | 1: date
# V30 §35, Construction and conversion: let local = started.toDateTime()
a.toDateTime() | absoluteDateTime | datetime | 1: datetime
# V30 §35, Display: Unix seconds, rounded down
a.toSeconds() | absoluteDateTime | integer | 1: duration
# V30 §35, Display: Unix milliseconds
a.toMilliseconds() | absoluteDateTime | integer | 1: datetime
# V30 §22, Media handles; V30 §27, Handles
a.pause() | media timer | null | 1: media null
a.resume() | timer | null | 1: camera
a.stop() | media | null | 1: messageHandle
# V30 §28 and V30 §37, Updatable messages: takes no arguments and gives null
a.remove() | permanentButton | null | 1: timer
a.remove() | messageHandle | null | 1: camera
# V30 §15, Enums: makes a new object with the data of each entry
a.toObject() | unknown | object | 1: object
# V30 §37, Reading the player profile: another receiver or argument is a compile error
a.copyFrom(b) | speaker, unknown | unknown | 2: object
# V30 §8, Text operations; V30 §16; V30 §40: the number of entries
a.length | string list[string] set[string] dict[string] | integer | 1: range
# V30 §40: a new list of the keys
a.keys | dict[integer] | list[string] | 1: list[integer]
# V30 §40: a new list of the values
a.values | dict[integer] | list[integer] | 1: set[integer]
# V30 §35, Fields: A datetime has all of these fields, and an absoluteDateTime none
a.year | date datetime | integer | 1: absoluteDateTime
a.month | date datetime | integer | 1: absoluteDateTime
a.day | date datetime | integer | 1: absoluteDateTime
a.weekdayNumber | date datetime | integer | 1: absoluteDateTime
a.weekNumber | date datetime | integer | 1: absoluteDateTime
a.weekYear | date datetime | integer | 1: absoluteDateTime
# V30 §35, Fields: the English weekday name
a.weekday | date datetime | string | 1: time
# V30 §35, Fields: A datetime has all of these fields, and an absoluteDateTime none
a.hour | time datetime | integer | 1: date
a.minute | time datetime | integer | 1: date
a.second | time datetime | integer | 1: date
a.millisecond | time datetime | integer | 1: date
# V30 §35, Durations: the read-only parts; A duration has no parts
a.months | calendarDuration | integer | 1: duration
a.days | calendarDuration | integer | 1: duration
# V30 §35, Durations: .exactOffset (a duration)
a.exactOffset | calendarDuration | duration | 1: duration
# V30 §27, Handles; V30 §22, Media handles: Media that could not be loaded reads null for duration and remaining
a.remaining | timer media | duration null | 1: camera
# V30 §27, Handles; V30 §22, Media handles: the active playback time
a.elapsed | timer media | duration | 1: null
# V30 §27, Handles
a.display | timer | string | 1: media
a.label | timer | string null | 1: media
# V30 §27, Handles; V30 §22, Media handles
a.state | timer media | string | 1: camera
# V30 §27, Handles
a.repeatDuration | timer | duration null | 1: media
# V30 §22, Media handles: the playhead in the source
a.position | media | duration | 1: timer
# V30 §22, Media handles: Media that could not be loaded reads null for duration and remaining
a.duration | media | duration null | 1: timer
# V30 §22, Media handles: the script volume
a.volume | media | calculated | 1: timer
# V30 §22, Camera view: "window" or "stage"
a.placement | camera | string | 1: media
# V30 §20, askChoice questions: button.disabled = true
a.disabled | permanentButton | unknown | 1: timer
# V30 §37, Updatable messages: Its one property, text, reads the message's current text
a.text | messageHandle | string | 1: string
# V30 §37: It is always text
a.alias | speaker | string | 1: string
# TYPE-CHECKER.md, maxim 1: Not known is not fine
a.title | speaker | unknown | 1: string
a.shortTitle | speaker | unknown | 1: string
a.displayName | speaker | unknown | 1: string
a.firstName | speaker | unknown | 1: string
a.lastName | speaker | unknown | 1: string
# V30 §37: A term holds text
a.heShe | speaker | string | 1: string
# V30 §37: a name list is a string[]
a.petNames | speaker | list[string] | 1: dict[string]
# TYPE-CHECKER.md, maxim 1: Not known is not fine
a.contains(b) | unknown, string | boolean | -
# TYPE-CHECKER.md, maxim 1: Not known is not fine
a.reverse() | outside | unknown | - | change=orders
# V30 §15: Object literals use named properties
a.length | outside | unknown | -
a.length | object speaker | unknown | 1: range
`;

/** The stores into a property, in the same form: what it is of and what goes in, and what V30 refuses. */
export const STORES = `
a.remaining = b | timer, duration | 2: integer | V30 §27
a.position = b | media, duration | 2: calendarDuration | V30 §22
a.volume = b | media, fraction | 2: string | V30 §22
a.text = b | messageHandle, string | 2: integer | V30 §37
a.heShe = b | speaker, string | 2: integer | V30 §37
a.petNames = b | speaker, list[string] | 2: list[integer] | V30 §37
a.mood = b | speaker, integer | - | V30 §37
a.text = b | object, integer | - | V30 §15
`;

/** What V30 has and the file gives no row, with the reason. */
export const WITHOUT_ROW = {
  /** The reader makes their step, or the parser reads them as a form of their own. */
  step: `add addAll get first last random pi debugMode player playerProfile askText askNumber askChoice
    askChoices askInteger askForm askDate askTime askDateTime askPassword showButton showPopup
    exportText importText wait timer showPermanentButton playAudio playVideo stopAudio showImage
    hideImage showCamera hideCamera findImages findScripts`,
  /** V30 has them and no compile takes them yet (#7581). */
  notBuilt: `askTyping askFile askFiles askFolder askVideo askAudio chooseFile chooseFolder notify schedule
    cancelSchedule showBackgroundColor showBackgroundImage showOverlayImage showOverlayVideo
    moveOverlay animateOverlay hideOverlay showBlur hideBlur drawRectangle drawEllipse drawLine
    drawText removeDrawing askProfileChange publishToPlayers loadFromPlayers countPlayers
    claimFromPlayers removeFromPlayers getTeaseMetadata getPlayerHistory format`,
  /** V30 writes them to say that there is no such method, or asks whether there should be. */
  noMethod: "noSuchMember to",
  /** An earlier name, which is a compile error that says the new one. */
  renamed: "choose toTimestamp getTimestamp removePermanentButton",
};
