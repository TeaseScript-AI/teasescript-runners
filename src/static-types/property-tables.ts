import type { StaticType } from "../static-types.js";

/**
 * The property names and types of an object type. A `null` properties field on that type means its properties are
 * unknown.
 */
export class PropertyTable extends Map<string, StaticType> {
  /** Whether an object whose properties the compiler cannot know may reach this place, such as a loaded value. */
  open = false;
}
