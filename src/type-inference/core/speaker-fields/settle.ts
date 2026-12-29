import type { PlaceId, ReachedFields } from "../../graph.js";
import { SPEAKER_FIELD_DOMAINS, SPEAKER_FIELD_TAKES } from "../../../speaker-terms.js";
import type { CorePass } from "../answers.js";
import type { CoreProgram } from "../program.js";
import { receiverOf, type Receiver } from "./receiver.js";
import { siteKey } from "../program.js";
import { FieldBinder, readKey, type Access, type StartValue, type Unresolved } from "./bind.js";
import { NarrowingIndex } from "../narrowing/narrowings.js";
import { sameType, shapeOf, type Shape } from "./shape.js";

/**
 * The program with its speakers' fields bound (`FieldBinder`). Where the source reads a speaker as a value, a pass over
 * the program as collected says which speakers each receiver holds, and one over the program so bound whether it holds
 * fewer and whether the fields an access reaches have one type: repeated until neither changes the binding.
 */
export function withSpeakerFields(
  collected: CoreProgram,
  passOver: (program: CoreProgram) => CorePass,
  index: (program: CoreProgram) => void,
): CoreProgram {
  const receivers = new Map<Access, Receiver>();
  const asked = ({ solver, values }: CorePass, { owner, into, step }: Access): Receiver =>
    receiverOf(
      solver.run(values.valueItems(owner, collected.projOf.get(into)?.node ?? null, [])),
      typeof step !== "string" && SPEAKER_FIELD_DOMAINS.has(step.property),
    );
  let first: CorePass | null = null;
  if (collected.speakerValues) {
    collected.index();
    first = passOver(collected);
  }
  const receiver = (access: Access): Receiver => {
    let known = receivers.get(access);
    if (known === undefined)
      receivers.set(access, (known = first === null ? receiverOf([]) : asked(first, access)));
    return known;
  };
  let unresolved = newUnresolved();
  for (;;) {
    let reading: readonly StartValue[] = [];
    let builtIn: FieldBinder["builtIn"] = [];
    let joins = false;
    const program = collected.resolved((graph) => {
      const binder = new FieldBinder(graph, receiver, unresolved, collected.scope);
      const bound = binder.bound(collected.speakerValues);
      reading = binder.reading;
      builtIn = binder.builtIn;
      joins = binder.joins;
      return bound;
    });
    if (
      program === collected ||
      (!collected.speakerValues && reading.length === 0 && builtIn.length === 0 && !joins)
    )
      return program;
    index(program);
    const pass = passOver(program);
    if (narrows(pass, receivers, asked)) unresolved = newUnresolved();
    else if (!leavesMore(pass, reading, builtIn, unresolved)) return program;
    collected.work.charge("rejectPasses");
  }
}

function newUnresolved(): Unresolved {
  return { written: new Set(), read: new Set(), checked: new Set() };
}

/**
 * Whether the bound program names fewer speakers for a receiver, which `receivers` then keeps: as collected, a store
 * through a variable counts as a change of the variable, and bound it is one of the person's field.
 */
function narrows(
  pass: CorePass,
  receivers: Map<Access, Receiver>,
  asked: (pass: CorePass, access: Access) => Receiver,
): boolean {
  let narrowed = false;
  for (const [access, known] of receivers) {
    pass.program.work.charge("indexSteps");
    if (known.kind !== "speakers" || known.speakers.names.length < 2) continue;
    const now = asked(pass, access);
    if (now.kind !== "speakers" || now.speakers.names.length >= known.speakers.names.length)
      continue;
    receivers.set(access, now);
    narrowed = true;
  }
  return narrowed;
}

/**
 * Adds to `unresolved` what a pass over the resolved program shows: a field that may hold a speaker, read as any; a
 * store into several speakers' own fields, whose value may bring one's type into another's; a read of several that
 * differ in type or that a test names; an own field whose start value holds outside data, whose fit no plan checks; and
 * a store of outside data into a built-in field. Whether it added any.
 */
function leavesMore(
  pass: CorePass,
  reading: readonly StartValue[],
  builtIn: FieldBinder["builtIn"],
  unresolved: Unresolved,
): boolean {
  const { program } = pass;
  const before = unresolved.written.size + unresolved.read.size + unresolved.checked.size;
  for (const { site, property, value } of builtIn) {
    if (unresolved.checked.has(siteKey(site))) continue;
    const { outside, unknown } = shapeOf(pass, { value });
    if (outside) unresolved.checked.add(siteKey(site));
    // (the setter does not check what is in an object)
    if ((outside || unknown) && SPEAKER_FIELD_TAKES.get(property)?.includes("object"))
      unresolved.written.add(property);
  }
  for (const { property, value } of reading)
    if (!unresolved.written.has(property) && shapeOf(pass, { value }).outside)
      unresolved.written.add(property);
  const shapes = new Map<PlaceId, Shape>();
  const fieldShape = (field: PlaceId): Shape => {
    let shape = shapes.get(field);
    if (shape === undefined) shapes.set(field, (shape = shapeOf(pass, { field })));
    return shape;
  };
  // (the accesses of one set of speakers to one property share their fields, `ReachedFields`, judged once; the reads and
  // the stores of a built-in field have one each)
  const judged = new Set<ReachedFields>();
  for (const c of program.constraints) {
    program.work.charge("indexSteps");
    if (c.kind !== "speakerRead" && c.kind !== "speakerStore") continue;
    const { reached, property } = c;
    if (reached === undefined) continue;
    const ownSetter = SPEAKER_FIELD_DOMAINS.has(property);
    const several = reached.fields.length > 1;
    if (c.kind === "speakerStore" && (ownSetter || several)) {
      if (!ownSetter) unresolved.written.add(property);
      continue;
    }
    if (judged.has(reached)) continue;
    judged.add(reached);
    const tested = several && NarrowingIndex.of(program).unfollowed.has(reached.fields);
    if (tested) unresolved.read.add(readKey(program.scope.speakers.of(reached.speakers), property));
    if (ownSetter) continue;
    program.work.charge("indexSteps", reached.fields.length);
    const fields = reached.fields.map(fieldShape);
    if (fields.some((shape) => shape.speaker)) unresolved.written.add(property);
    if (several && !sameType(fields))
      unresolved.read.add(readKey(program.scope.speakers.of(reached.speakers), property));
  }
  return unresolved.written.size + unresolved.read.size + unresolved.checked.size > before;
}
