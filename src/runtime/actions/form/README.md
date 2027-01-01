# Forms

The runtime of `askForm`, and of `askChoices`, whose buttons are a form's toggles: the form UI an instruction makes,
editing its fields, submitting it, and the restore checks of its UI, state, and result.

- `materialize.ts`: the form UI an instruction's fields, button, and timeout make, or an `askChoices`' buttons, and
  whether an answer or a shape fits a prepared form.
- `editing.ts`: an update to a field or its editor, and parsing an editor's text.
- `submission.ts`: a submitted or timed-out form's result and answer, the summary a transcript shows, and the result's
  restore check.
- `ui-state.ts`: copying a form's UI and state, comparing states, the UI's request value and texts, and their restore
  checks.
- `shared-helpers.ts`: a refused update, a field's bounds, and a cycle field's value kind.
