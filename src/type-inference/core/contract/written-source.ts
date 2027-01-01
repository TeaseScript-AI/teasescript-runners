import type { DictEntry } from "../../../ast.js";
import { staticText, unwrap } from "../../../expression-children.js";
import type { FormFieldSyntax, PlaceId } from "../../graph.js";
import { formFieldSyntax, type LastingEntry, lastingEntries } from "../../syntax-evidence.js";
import type { Contract } from "../contract.js";
import { keptSteps } from "../budget.js";
import { placeAt, propertyStep } from "../program.js";
import { Retained, retainedModule } from "../retained/retained.js";
import type { Work } from "../solver.js";

// What a value surely is as the source writes it, where no store since may have changed it or a part of it.

/** A value the source writes, and the steps from it to what was asked. */
export interface WrittenSource {
  readonly place: PlaceId;
  readonly path: readonly string[];
}

/**
 * The written value that `value` still is at `below`: itself, or what the variable or property it reads was given, through
 * its copies; `null` where a store may have come between, or where nothing written gives it.
 */
export function* writtenSource(
  contract: Contract,
  value: PlaceId,
  below: readonly string[],
): Work<WrittenSource | null> {
  const { program } = contract.pass;
  const seen = new Set<PlaceId>();
  let path = below;
  for (let at = yield* copiedFrom(contract, value); !seen.has(at);) {
    seen.add(at);
    if (program.hasOf.has(at)) return { place: at, path };
    const given = yield* givenTo(contract, at);
    if (given === null) return null;
    path = keptSteps(program.work, given.path, path);
    at = yield* copiedFrom(contract, given.place);
  }
  return null;
}

/** The ends that `copiedFrom` found in each pass, by every read on the way to one. */
const COPIED = retainedModule<Contract, Map<PlaceId, PlaceId>>("written-source.COPIED", "weakMap");

/**
 * Where a value read whole from a variable comes from, through its copies: the first value that is no such read, or one
 * that a store may have changed. The proof of a whole read waits on no demand, so each is followed once per pass.
 */
function* copiedFrom(contract: Contract, value: PlaceId): Work<PlaceId> {
  const { program } = contract.pass;
  let ends = COPIED().get(contract);
  if (ends === undefined)
    COPIED().set(contract, (ends = Retained.map<PlaceId, PlaceId>("written-source.COPIED[]")));
  const passed = new Set<PlaceId>();
  let at = value;
  while (!passed.has(at)) {
    program.work.charge("invSteps");
    const end = ends.get(at);
    if (end !== undefined) {
      at = end;
      break;
    }
    if (program.hasOf.has(at) || program.projOf.has(at)) break;
    const given = yield* givenTo(contract, at);
    if (given === null) break;
    passed.add(at);
    at = given.place;
  }
  contract.keep(passed.size);
  for (const read of passed) ends.set(read, at);
  return at;
}

/** The value that the variable or property `value` reads was last given, and the steps below it to what is read. */
function* givenTo(contract: Contract, value: PlaceId): Work<WrittenSource | null> {
  const { program, definitions, guards } = contract.pass;
  const read = program.nameNode(value);
  const target = read === null ? null : guards.narrowing.pathAt(read);
  if (read === null || target === null) return null;
  const steps: string[] = [];
  for (const step of target.steps) {
    if (step.kind !== "property" || step.selects) return null;
    steps.push(propertyStep(step.name));
  }
  const only = definitions.declOf.get(target.root);
  if (
    only?.how === "initializer" &&
    only.value !== undefined &&
    definitions.byKey.get(only.key)?.length === 1 &&
    definitions.keysBelow(only.key).length === 0
  )
    return { place: only.value, path: steps };
  const { events } = guards.narrowings(contract.pass);
  const store = yield* events.reachingStore(target, read, true);
  if (store === null || store.word !== null || store.def.value === undefined) return null;
  return { place: store.def.value, path: steps.slice(steps.length - store.rest) };
}

/** An entry of a dict that is a form's `fields:`. */
export interface DictField extends LastingEntry {
  readonly value: PlaceId;
  /** The field as the ask itself writes it; `null` in a dict that a variable holds. */
  readonly written: FormFieldSyntax | null;
}

/**
 * The entries that a form's `fields:` still has of the dict literal it was written as (`lastingEntries`); `null` for any
 * other dict. The form's answer and the errors of its fields take the same ones.
 */
export function* survivingFields(
  contract: Contract,
  fields: PlaceId,
): Work<readonly DictField[] | null> {
  const { program } = contract.pass;
  const written = yield* writtenSource(contract, fields, []);
  const site = written === null ? null : (program.ownPlaces[written.place]?.site ?? null);
  const literal = site === null ? null : program.syntaxAt(site);
  if (written === null || written.path.length > 0 || site === null || literal === null) return null;
  const dict = unwrap(literal);
  if (dict.kind !== "dictLiteral") return null;
  const texts: (string | null)[] = [];
  const values: PlaceId[] = [];
  for (const { key, value } of dict.entries) {
    const place = placeAt(program, site.file, value.span);
    if (place === undefined) return null;
    values.push(place);
    texts.push(staticText(key) ?? (yield* writtenText(contract, site.file, key)));
  }
  const held = written.place !== fields;
  return lastingEntries(dict, texts).map((lasting) => ({
    ...lasting,
    value: values[lasting.at]!,
    written: held ? null : formFieldSyntax("", lasting.entry.value),
  }));
}

/** The text that an expression surely holds as the source writes it, else `null`. */
function* writtenText(
  contract: Contract,
  file: number,
  expression: DictEntry["key"],
): Work<string | null> {
  const { program } = contract.pass;
  const place = placeAt(program, file, expression.span);
  const written = place === undefined ? null : yield* writtenSource(contract, place, []);
  if (written === null || written.path.length > 0) return null;
  const site = program.ownPlaces[written.place]?.site ?? null;
  const source = site === null ? null : program.syntaxAt(site);
  return source === null ? null : (staticText(source) ?? null);
}
