export const MAX_INTERACTION_STRING_UTF8_BYTES = 65_536;
export const MAX_INTERACTION_OPTION_ENTRIES = 4_096;
export const MAX_INTERACTION_AGGREGATE_UTF8_BYTES = 65_536;

const encoder = new TextEncoder();

export function interactionUtf8ByteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

export function interactionStringFits(value: string): boolean {
  return boundedInteractionUtf8ByteLength(value) !== null;
}

/** Exact byte length for data that can fit the supplied UTF-8 byte budget. */
export function boundedInteractionUtf8ByteLength(
  value: string,
  maxBytes = MAX_INTERACTION_STRING_UTF8_BYTES,
): number | null {
  // UTF-8 is never shorter than the source UTF-16 code-unit count. This
  // constant-time rejection avoids allocating an oversized encoded copy.
  if (value.length > maxBytes) return null;
  const bytes = interactionUtf8ByteLength(value);
  return bytes <= maxBytes ? bytes : null;
}

export function interactionStringHasNonWhitespace(value: string): boolean {
  return !/^\s*$/u.test(value);
}
