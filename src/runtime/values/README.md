# Values

Runtime values and the operations on them.

- `serializable-values.ts`: the serializable values' capture, validation, copies, and equality, over the shapes of
  `src/values/value-shapes.ts`.
- `plain-data.ts`: JSON-safe engine data, and `isPlainRecord`.
- `value-types.ts`: checking a value against the type of the place that receives it, and the fix a message names for one
  that does not fit, also for an ask's whole number.
- `value-text.ts`: the visible text of a value.
- `text-length.ts`: the longest text, and how messages quote text.
- `collection-size.ts`: the most elements a list, set, or dict can hold.
- `string-operations.ts`: text methods.
- `collection-operations.ts`: sorting and reading lists, sets, and dicts.
- `list-statistics.ts`: list statistics.
- `exact-numbers.ts`: the exact arithmetic of the list statistics.
- `pure-operations.ts`: operations that only read their values, such as `+` and the numeric functions.
- `builtin-calls.ts`: `hashText`, `script`, why a conversion without `default:` fails, a host function's call, and `escapeMarkup`.
- `temporal-operations.ts`: dates, times, and durations.
- `json-base64.ts`: `toJson`, `fromJson`, `toBase64`, and `fromBase64`.
- `base64.ts`: the bytes of Base64 text, which `fromBase64` and the file store read.
- `sha256.ts`: SHA-256 for `hashText`.
