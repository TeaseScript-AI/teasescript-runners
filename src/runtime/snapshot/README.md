# Snapshot

The runtime state: its model, how a fresh one is built, a save of it, and the removed interpreter's checkpoint as the
Playroom still recognizes one.

- `state.ts`: the snapshot model: limits, the shared snapshot types, and small shared checks.
- `snapshot-format.ts`: the snapshot's and a save's format and revision, and the checks host data shares with their
  readers, such as `positiveSafeInteger`.
- `snapshot-construction.ts`: the fresh state of a session of generated code, from the host's options.
- `record-collection.ts`: dropping records nothing reaches.
- `checkpoint.ts`: the removed interpreter's checkpoint: its type and its envelope check, by which an import is refused.
- `save-envelope.ts`, `save-records.ts`, `save-values.ts`: a save of generated code, as a kept session or session
  transfer of generated code holds one: its envelope, code identity and checksum, its shared records, and its slots.
