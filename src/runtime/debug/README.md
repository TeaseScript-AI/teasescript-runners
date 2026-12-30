# Debug

What a host sees of a run besides its events.

- `debug-trace.ts`: the debug trace: why values have the values they have.
- `debug-trace-limits.ts`: the debug trace's retention limits.
- `missing-names.ts`: the names a play in Debug asked for that were not there.
- `step-places.ts`: the place of a step in a path that is walked again, for `missing-names.ts`.
- `session-views.ts`: a session's call stack and variable previews, as a debugger reads them.
- `statement-stops.ts`: the types of the debug form's statement stops, which its generated module calls
  (`src/compiler/javascript/README.md`, the debug form).
