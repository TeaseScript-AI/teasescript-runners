import { typeChecks, type TypeChecks, type TypeParts } from "../../values/value-types.js";
import { type NativeView, isListView, isNativeComposite } from "./native-value.js";

/** The runtime type checks of a native value, read through its view by the matcher that checks a canonical one. */
export const VIEW_TYPES: TypeChecks<NativeView> = typeChecks(viewParts);

/** A native value as a type check reads it: a leaf record is the canonical record's shape (`fromCanonical`). */
function viewParts(value: NativeView): TypeParts<NativeView> {
  if (isListView(value)) return { kind: "list", items: value };
  if (!isNativeComposite(value)) return value;
  switch (value.kind) {
    case "set":
      return { kind: "set", items: value };
    case "object": {
      const { properties } = value;
      return { kind: "object", properties: () => properties };
    }
    case "dict":
      return { kind: "dict", entries: value.entries };
  }
}
