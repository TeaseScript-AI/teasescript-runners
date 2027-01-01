# Actions

Pending actions: what a script waits for or keeps running, and how each kind behaves.

- `model.ts`: the serializable pending-action and settlement contracts.
- `interrupts.ts`: the action policy: what blocks and the host do about each kind of foreground action.
- `buttons.ts`: the text and colour of a button, whichever command shows it.
- `capture.ts`: what the host vouches for about captured media and stored files.
- `choice-options.ts`: the buttons of a prepared `askChoice` or `askChoices`, and which of them its `prefill:` marks.
- `delay.ts`: the domain of a session time.
- `file-store.ts`: the calls that store, read, or hash files in the Playroom's file store.
- `form/`: `askForm`: its UI, state, updates, submission, and validation, one file per subject.
- `interaction.ts`: completing an interaction, and the button timeout and image request helpers.
- `lock.ts`: the calls that lock and open text and stored files.
- `pacing.ts`: the pacing of a message.
