import { positiveSafeInteger } from "../../src/session-formats.js";
import type { PlayerBuild } from "../engine-bridge/build-data.js";

/**
 * What a kept session of a generated build holds in place of a plan's JSON (`heldBuild`): the code its save names, and
 * its plan's revision, which tells a Playroom update from a changed script (#3875). A keep written before holds no
 * `planVersion` in its text, read as `null`: always the identity's own field, whatever a prototype holds.
 */
export interface KeptBuildIdentity {
  readonly plan: string;
  readonly planVersion: number | null;
  readonly generator: number;
  readonly runtimeAbi: number;
}

const PLAN_HASH = /^sha256:[0-9a-f]{64}$/;

/**
 * The identity's canonical text, which `heldBuild` writes and the reader compares, spelt out so that no `toJSON` the
 * realm holds changes it: a plan hash needs no escape, and each number is a safe integer.
 */
export function keptBuildIdentityText(identity: KeptBuildIdentity): string {
  const { plan, planVersion, generator, runtimeAbi } = identity;
  const revision = planVersion === null ? "" : `"planVersion":${planVersion},`;
  return `{"plan":"${plan}",${revision}"generator":${generator},"runtimeAbi":${runtimeAbi}}`;
}

/** The identity text a kept session of a build holds: its code's identity and its plan's revision. */
export function keptIdentityOf({ code, planVersion }: Pick<PlayerBuild, "code" | "planVersion">) {
  const { plan, generator, runtimeAbi } = code;
  return keptBuildIdentityText({ plan, planVersion, generator, runtimeAbi });
}

/** The longest identity text: a longer one, such as a plan's JSON, is not parsed. */
const LONGEST = keptBuildIdentityText({
  plan: `sha256:${"0".repeat(64)}`,
  planVersion: Number.MAX_SAFE_INTEGER,
  generator: Number.MAX_SAFE_INTEGER,
  runtimeAbi: Number.MAX_SAFE_INTEGER,
}).length;

/**
 * The identity `text` holds, read as outside data: each field its own and well formed, and `text` its canonical text
 * (`keptBuildIdentityText`), so with no other key, order, repeated key or spacing; else `null`.
 */
export function keptBuildIdentity(text: string): KeptBuildIdentity | null {
  if (text.length > LONGEST) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const identity = buildIdentityOf(data);
  return identity !== null && keptBuildIdentityText(identity) === text ? identity : null;
}

/** The identity whose fields `data`, outside data, has as its own and well formed; else `null`. */
export function buildIdentityOf(data: unknown): KeptBuildIdentity | null {
  if (!isFields(data)) return null;
  const own = (key: string) => (Object.hasOwn(data, key) ? data[key] : undefined);
  const [plan, planVersion, generator, runtimeAbi] = [
    own("plan"),
    own("planVersion"),
    own("generator"),
    own("runtimeAbi"),
  ];
  if (typeof plan !== "string" || !PLAN_HASH.test(plan)) return null;
  if (!positiveSafeInteger(generator) || !positiveSafeInteger(runtimeAbi)) return null;
  if (planVersion !== undefined && !positiveSafeInteger(planVersion)) return null;
  return { plan, planVersion: planVersion ?? null, generator, runtimeAbi };
}

const isFields = (data: unknown): data is Readonly<Record<string, unknown>> =>
  typeof data === "object" && data !== null && !Array.isArray(data);

/**
 * Whether `kept`, a kept session's plan text, is `held`, a held plan's text: the same text, or a build identity written
 * before plan revisions were named of the same code. Only such a keep restores.
 */
export function keptOf(held: string, kept: string): boolean {
  if (kept === held) return true;
  const [heldBuild, keptBuild] = [keptBuildIdentity(held), keptBuildIdentity(kept)];
  return (
    heldBuild !== null &&
    keptBuild !== null &&
    keptBuild.planVersion === null &&
    keptBuild.plan === heldBuild.plan &&
    keptBuild.generator === heldBuild.generator &&
    keptBuild.runtimeAbi === heldBuild.runtimeAbi
  );
}

/** Whether `held` and `kept` are build identities of one plan, by its hash. */
export function sameBuildPlan(held: string, kept: string): boolean {
  const [heldBuild, keptBuild] = [keptBuildIdentity(held), keptBuildIdentity(kept)];
  return heldBuild !== null && keptBuild !== null && heldBuild.plan === keptBuild.plan;
}

/**
 * A kept session's identity `kept` and the held build's `held`, when the pair names an update the start page may name
 * (#3875): `kept` is an identity whose plan, generator and engine interface are the code its save `save` names, and
 * which names the held build's plan revision if it names the held plan. A pair that contradicts itself gives `null`, so
 * Start alone.
 */
export function keptBuildPair(
  kept: string,
  save: string,
  held: string,
): { readonly kept: KeptBuildIdentity; readonly held: KeptBuildIdentity } | null {
  const [keptBuild, heldBuild] = [keptBuildIdentity(kept), keptBuildIdentity(held)];
  if (keptBuild === null || heldBuild === null) return null;
  let saved: SavedCode;
  try {
    saved = JSON.parse(save);
  } catch {
    return null;
  }
  const code = own(saved, "code") ? saved.code : null;
  if (
    !own(code, "plan") ||
    !own(code, "generator") ||
    !own(code, "runtimeAbi") ||
    code.plan !== keptBuild.plan ||
    code.generator !== keptBuild.generator ||
    code.runtimeAbi !== keptBuild.runtimeAbi
  )
    return null;
  if (
    keptBuild.plan === heldBuild.plan &&
    keptBuild.planVersion !== null &&
    keptBuild.planVersion !== heldBuild.planVersion
  )
    return null;
  return { kept: keptBuild, held: heldBuild };
}

/** A save's JSON as the pair's check reads it: its `code`'s fields, none of them checked yet. */
type SavedCode = {
  readonly code?: {
    readonly plan?: unknown;
    readonly generator?: unknown;
    readonly runtimeAbi?: unknown;
  } | null;
} | null;

/** Whether `value`, an object or `null`, has its own field `key`. */
function own<T extends object>(value: T | null | undefined, key: keyof T & string): value is T {
  return typeof value === "object" && value !== null && Object.hasOwn(value, key);
}
