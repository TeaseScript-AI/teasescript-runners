import { assembledKey, leafKey, type KeyShape } from "../../values/serializable-values.js";
import { type NativeView, isListView, isNativeComposite } from "./native-value.js";

/** The key of a native value: the one `valueKey` gives its canonical form, by the same function (`assembledKey`). */
export function nativeValueKey(value: NativeView): string {
  return assembledKey(value, nativeShape);
}

/** A native value's shape, or its leaf key. */
function nativeShape(value: NativeView): KeyShape<NativeView> | string {
  if (isListView(value)) return { kind: "list", items: value };
  // A leaf record has the canonical record's shape (`fromCanonical` freezes a copy).
  if (!isNativeComposite(value)) return leafKey(value)!;
  switch (value.kind) {
    case "set":
      return { kind: "set", items: value };
    case "object":
      return { kind: "object", named: value.properties };
    case "dict":
      return { kind: "dict", named: value.entries };
  }
}
