// A `PlaceId`, an index into the generated table's places, names a span for a fault and is never saved; `tablePlace`
// looks one up.

/** What `place`, a `PlaceId`, names among `places`; one the table lacks is a defect of generated code, thrown here. */
export function tablePlace<T>(places: readonly T[], place: number): T {
  const found = places[place];
  if (found === undefined)
    throw new Error(`Generated code named place ${place}, which its table does not have.`);
  return found;
}
