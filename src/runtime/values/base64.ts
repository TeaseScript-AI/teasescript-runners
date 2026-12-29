/**
 * The bytes of Base64 `text`, or `undefined` when it is not Base64. Spaces and line breaks are ignored, the URL
 * alphabet (`-` and `_`) is read like the standard one, and padding may be missing, as for `fromBase64`.
 */
export function binaryFromBase64(text: string): string | undefined {
  try {
    return atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  } catch {
    return undefined;
  }
}
