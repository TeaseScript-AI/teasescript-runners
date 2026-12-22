# Random

The session's generator and controlled randomness.

- `random.ts`: the serializable deterministic generator.
- `random-draws.ts`: the natural samplers of the random operations.
- `random-control.ts`: controlled randomness: chosen outcomes, paused draws, and replay, with a resume's request
  (`resumeRequest`) and a due timer round's unit (`dueRoundUnit`); the immediate policy, which pauses only inside a
  unit under `mayPause`, each draw's origin check (`checkOrigin`) and `controlledIndex`.
- `statement-units.ts`: for a session of generated code in the Debug form, the one rule of which statement stop or unit
  row starts an author's unit, the instruction it stands before, and which draws that unit may pause (`unitAdmits`).
- `random-alternatives.ts`: the outcomes a draw can take besides its natural one.
