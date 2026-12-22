/**
 * Copies an export's text by one rule for every gesture that copies it (the Copy button, the browser's own copy of the
 * text field): the text the gesture captured is the only text any leg writes, and only while the gesture is current. A
 * leg that cannot write exactly that text writes nothing, and the copy did not happen. No leg reads the selection.
 */
import type { Turn } from "../succession.js";

/** What a gesture captured: the text, and the gesture's turn, which a later gesture or a change of the export ends. */
export interface CapturedText {
  readonly text: string;
  readonly gesture: Turn<void>;
}

/** The page's parts a copy uses. */
export interface CopyPage {
  /** Runs `work` where the export may still go out for `gesture`, still current; resolves whether it ran. */
  handOver(gesture: Turn<void>, work: () => void): Promise<boolean>;
  /** The Clipboard API's write; throws or rejects where it is unavailable or refused. */
  writeText(text: string): Promise<void>;
  /**
   * Runs the browser's older copy command with `write` as the first listener of the copy event it fires, given the
   * event's data (`null` where it has none); returns the command's result.
   */
  execCopy(write: (data: Pick<DataTransfer, "setData"> | null) => void): boolean;
}

/** `withheld`: the export changed, another hand-over ran, or a later gesture began, so nothing went out. */
export type CopyResult = "copied" | "failed" | "withheld";

/** Copies `captured` by the Clipboard API, and where that fails by the older copy command, each after the check. */
export async function copyCaptured(page: CopyPage, captured: CapturedText): Promise<CopyResult> {
  const modern: { writing?: Promise<boolean> } = {};
  const handed = await page.handOver(captured.gesture, () => {
    try {
      modern.writing = page.writeText(captured.text).then(
        () => true,
        () => false,
      );
    } catch {
      modern.writing = Promise.resolve(false);
    }
  });
  if (!handed || modern.writing === undefined) return "withheld";
  if (await modern.writing) return "copied";
  const older = { copied: false };
  const fallback = await page.handOver(captured.gesture, () => {
    const event = { written: false };
    const ran = page.execCopy((data) => {
      if (data === null) return;
      data.setData("text/plain", captured.text);
      event.written = true;
    });
    older.copied = ran && event.written;
  });
  if (!fallback) return "withheld";
  return older.copied ? "copied" : "failed";
}
