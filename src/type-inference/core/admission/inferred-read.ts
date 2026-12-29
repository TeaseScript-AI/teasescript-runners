import type { Admission } from "../admission.js";
import { joinParts, keepText, type WorkLedger } from "../budget.js";
import { isKeyId, type CanonicalKey } from "../contract/key-ids.js";
import { keyPath, keyPlace } from "../definitions.js";
import { isRead } from "../inherited/reads.js";
import type { ItemTag } from "../items.js";
import type { Proof, ProofDemand, Proven, Work } from "../solver.js";
import { SCALAR } from "./kinds.js";
import { inputsAt, scanAt, type ScanFound } from "./scan.js";

/** A key's scan as a solver proof (`receivingProof`): its winner, `null` where no test's proof settles one kind. */
export class ReceivingScan implements Proof {
  constructor(
    readonly scan: ScanFound | null,
    readonly work: WorkLedger,
  ) {}

  get tag(): ItemTag | null {
    return this.scan?.tags[0] ?? null;
  }

  signature(): string {
    const scan = this.scan;
    const text =
      scan === null
        ? "-"
        : JSON.stringify([scan.tags, scan.decider.uid, scan.site, scan.nullable, scan.permitsNull]);
    keepText(this.work, text.length);
    return text;
  }
}

/**
 * #4007 (report 53475 clause 3): a root's source-ordered decision as one pass-local demand (`a5`), asked by its admission
 * and, where one kept initializer in live code stores it, by a read (`Values.canReadReceivingDecision`); a proof only
 * where a test's proof settles one scalar kind, so each store bringing outside data owes it a check (`ScanFound.proved`).
 */
export function receivingProof(
  admission: Admission,
  key: CanonicalKey,
): ProofDemand<ReceivingScan> {
  const site = admission.pass.program.ownPlaces[keyPlace(key)]?.site;
  const demand = joinParts("a5", key);
  return {
    key: demand,
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    proves: true,
    make: () => receivingScan(admission, key, demand),
  };
}

function* receivingScan(
  admission: Admission,
  key: CanonicalKey,
  demand: string,
): Work<Proven<ReceivingScan>> {
  const { contract, values } = admission.pass;
  const work = admission.work;
  const no = { items: [], proof: new ReceivingScan(null, work) };
  contract.remember(demand);
  if (isKeyId(key) || !values.canProveReceivingDecision(key) || contract.keyStopped(key)) return no;
  const inputs = inputsAt(admission, { root: keyPlace(key), path: keyPath(key) });
  if (inputs === null) return no;
  const steps = scanAt(admission, inputs.direct, inputs.prefixes, key);
  let step = steps.next();
  while (!step.done) {
    if (!isRead(step.value)) {
      steps.return(null);
      return no;
    }
    step = steps.next(yield* step.value.work());
  }
  const scan = step.value;
  if (
    scan?.proved !== true ||
    scan.stopped ||
    scan.copied !== null ||
    scan.unsettledCopies !== undefined ||
    scan.openCopies !== undefined ||
    scan.open !== undefined ||
    scan.tags.length !== 1 ||
    !SCALAR.has(scan.tags[0]!)
  )
    return no;
  return { items: [], proof: new ReceivingScan(scan, work) };
}
