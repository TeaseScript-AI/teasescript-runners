import type { HeldRecording } from "./recording-database.js";
import type { RecordingJournal } from "./recording-journal.js";
import type { Activation } from "./recording-reader.js";

/**
 * A cut lent for recovery after a lost Worker: the recording's database, its last committed row, the Start or Continue
 * to recover, and the row of the witness of the publication the page showed last.
 */
export interface LossCut {
  readonly name: string;
  readonly through: number;
  readonly activation: Activation;
  readonly witness: number;
}

/**
 * A read of a lent cut: `returned` settles once that read closed or its Worker is gone, `return` asks it to close now,
 * `end` ends its Worker.
 */
export interface LossLease {
  readonly returned: Promise<unknown>;
  return(): void;
  end(): void;
}

/**
 * One lost Worker's reservation of the page's recording (#3040 design round 11, steps 1 to 3): its cut is the journal's
 * confirmed frontier once the writes admitted before it settled; the page lends that cut to one read. From the cut until
 * its revocation settled, the journal writes nothing (`RecordingJournal.pause`): the one barrier every write passes.
 * Revoked, it lends nothing more, and its read closes before the revocation settles.
 */
export class RecordingLoss {
  #revoked = false;
  #lease: LossLease | null = null;
  #revocation: Promise<void> | null = null;
  #tellRevoked!: () => void;
  #tellSettled!: () => void;
  // Settles once a revocation did.
  readonly #settled = new Promise<void>((resolve) => (this.#tellSettled = resolve));
  /** Settles once revoked. */
  readonly revoked = new Promise<void>((resolve) => (this.#tellRevoked = resolve));
  /**
   * The cut once the journal's writes settled, or `null`: revoked first, the recording not held, or the witness the page
   * showed last not committed.
   */
  readonly cut: Promise<LossCut | null>;

  constructor(
    /** The journal of the recording reserved. */
    readonly journal: RecordingJournal,
    held: Promise<HeldRecording | null>,
    activation: Activation,
    witness: number,
  ) {
    this.cut = Promise.race([journal.settled(), this.revoked]).then(async () => {
      if (this.#revoked) return null;
      journal.pause(this.#settled);
      const recording = await Promise.race([held, this.revoked.then(() => null)]);
      if (this.#revoked || recording === null || journal.frontier < witness) return null;
      return { name: recording.name, through: journal.frontier, activation, witness };
    });
  }

  /** Lends the cut to the read `lease`; once revoked, or lent already, `lease` is ended at once. */
  lend(lease: LossLease): void {
    if (this.#revoked || this.#lease !== null) return lease.end();
    this.#lease = lease;
  }

  /** Revokes the reservation: settles once its read, if lent, closed or its Worker is gone, and then ends that Worker. */
  revoke(): Promise<void> {
    if (this.#revocation !== null) return this.#revocation;
    this.#revoked = true;
    this.#tellRevoked();
    const lease = this.#lease;
    lease?.return();
    this.#revocation = (
      lease === null
        ? Promise.resolve()
        : lease.returned.then(
            () => lease.end(),
            () => lease.end(),
          )
    ).then(() => this.#tellSettled());
    return this.#revocation;
  }
}
