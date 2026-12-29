# Runtime

The runtime that runs code generated from a compiled instruction plan on explicit, serializable state. Start here:

- `chain/session.ts`: the session a host uses: it keeps the state private and offers the host operations.
- `entries/library.ts`: the library generated code calls (`rt.…`).

Also at the top:

- `errors.ts`: runtime faults and failure messages, and the error of a session used out of turn.
- `events.ts`: the events an operation returns.
- `event-validation.ts`: checks an event a host kept.
- `message-presentation.ts`: the presentation of a message or of the player's answer.

Folders:

- `statement-rules/`: the rules and requests of statements, which the entries and host operations call.
- `expression-rules/`: the rules of expressions, which the entries call.
- `actions/`: pending actions: their contracts, the action policy, the action families, and their validation.
- `operations/`: host operations on a session: completing actions, observing time, media reports, and more.
- `snapshot/`: the state model, building, copying and validating snapshots, checkpoints.
- `values/`: runtime values and the operations on them.
- `background/`: timers, media, and permanent buttons.
- `scopes/`: the validation of activations, the variables blocks share, and prepared references.
- `random/`: the generator and controlled randomness.
- `host-data/`: the player profile, the player's clock, script storage, and the file store.
- `debug/`: the debug trace and a session's debugger views.
- `native/`: values for code generated from a Tease, which the Playroom runs on a package's address (#1694, #1695,
  `native/README.md`).
- `chain/`: the frame chain and session that run generated code to a stop and on, which the Playroom runs on a package's
  address (#1695, `chain/README.md`).
- `entries/`: the library generated code calls (`rt.…`), a file per family, which the Playroom runs on a package's
  address (#1695); its
  README is the convention generated code calls it by, each entry's contract beside its code (`entries/README.md`).
