import type { Expression } from "../../../ast.js";
import type { TypePlan } from "../../../plan/model.js";
import type { Constraint, FunctionId, PlaceId, RegionRef } from "../../graph.js";
import { fits, SCALAR } from "../admission/kinds.js";
import type { Answers } from "../answers.js";
import { joinOperands, propertyName, siteKey } from "../program.js";
import type { AddCall } from "../slice-syntax/operand-rules.js";
import { sameRegion } from "./insertions.js";
import { type SliceIndex, unwrap } from "./slice-index.js";

type Store = Extract<Constraint, { kind: "store" }>;
interface Input {
  id: PlaceId;
  type: TypePlan;
  call?: { formal: PlaceId; actual: PlaceId };
}

/**
 * Whether every initial and inserted item fits the published element, with one member at each union per call of
 * one parameter (V30 §§11–13, ADR 0021 rules 1.2 and 1.5). A call environment can miss a store to a local copied
 * or computed from a parameter (#2768, #6164 comment 93139), so follow the writers themselves.
 */
export class CallItems {
  readonly #stores = new Map<PlaceId, Store[]>();
  readonly #changes = new Map<PlaceId, (Store | undefined)[]>();
  readonly #proved = new Map<PlaceId, Map<TypePlan, boolean>>();
  /** What the calls give each parameter asked, once found (`#inputs`). */
  readonly #given = new Map<PlaceId, ReadonlySet<PlaceId>>();

  constructor(
    private readonly answers: Answers,
    private readonly index: SliceIndex,
  ) {
    const program = answers.program();
    const adds = new Map<string, Store>();
    for (const add of program.addStores) {
      answers.messageWork(1);
      const site = program.place(add.into).site;
      if (site) adds.set(siteKey(site), add);
    }
    for (const c of program.constraints) {
      answers.messageWork(1);
      if (c.kind === "store") append(this.#stores, c.into, c);
      if (c.kind === "mutate") {
        const add = adds.get(siteKey(c.point.site));
        const owner = add && program.projOf.get(add.into)?.owner;
        append(
          this.#changes,
          c.binding,
          owner !== undefined && program.occurrenceOf.get(owner) === c.binding ? add : undefined,
        );
      }
    }
  }

  public proves(add: AddCall, element: TypePlan): boolean {
    if (add.callee.property.name === "addAll" && this.#literalBatch(add.arguments[0].value))
      return false;
    const program = this.answers.program();
    const occurrence = program.placeBySite.get(siteKey(this.index.site(unwrap(add.callee.object))));
    const id = occurrence === undefined ? undefined : program.occurrenceOf.get(occurrence);
    if (id === undefined) return false;
    const known = this.#proved.get(id) ?? new Map<TypePlan, boolean>();
    this.#proved.set(id, known);
    if (known.has(element)) return known.get(element)!;
    const start = this.#stores.get(id)?.[0];
    if (!start || (start.region.kind !== "function" && start.region.kind !== "file")) return false;
    const literal = program.place(start.value).kind;
    const kind = literal.kind === "value" && literal.node === "setLiteral" ? "set" : "list";
    const result = this.#follow(
      { id, type: { kind, element } },
      start.region.kind === "function" ? start.region.fn : null,
    );
    known.set(element, result);
    return result;
  }

  // The comparison also accounts for literal cells in a batch. A typed add alone can leave a cell without a
  // complete receiving type and refuse a batch that already runs (#5758, #6475 decision 102233).
  #literalBatch(value: Expression): boolean {
    const pending = [value];
    while (pending.length) {
      this.answers.messageWork(1);
      const part = unwrap(pending.pop()!);
      if (part.kind === "listLiteral") return true;
      if (part.kind === "binaryExpression" && part.operator === "+")
        pending.push(part.left, part.right);
    }
    return false;
  }

  // A direct read follows every writer of its binding, so repeated reads for this parameter share one walk
  // and one union choice. Keep distinct expressions apart even when they read some of the same bindings.
  #inputs(fn: FunctionId, formal: PlaceId): ReadonlySet<PlaceId> {
    const known = this.#given.get(formal);
    if (known !== undefined) return known;
    const program = this.answers.program();
    const calls = this.answers.arrivals().callsOf(fn);
    this.answers.messageWork(calls.length);
    const inputs = new Set<PlaceId>();
    for (const { bound } of calls) {
      const actual = bound?.get(formal)?.value;
      if (actual !== undefined) inputs.add(program.occurrenceOf.get(actual) ?? actual);
    }
    this.#given.set(formal, inputs);
    return inputs;
  }

  #follow(root: Input, fn: number | null): boolean {
    const program = this.answers.program();
    const pending: (Input | PlaceId)[] = [root];
    const active = new Set<PlaceId>();
    const seen = new Map<PlaceId, Map<TypePlan, Set<string>>>();
    const projections = new Set<TypePlan>();
    // At a union all writers must agree on one member, or one per actual argument of one unchanged parameter.
    const choices = new Map<
      TypePlan,
      { formal: PlaceId | undefined; byCall: Map<PlaceId | undefined, TypePlan> }
    >();
    let throughCall = false;
    while (pending.length) {
      const input = pending.pop()!;
      if (typeof input === "number") {
        active.delete(input);
        continue;
      }
      this.answers.messageWork(1);
      const { id, type, call } = input;
      const next = (value: PlaceId, expected: TypePlan = type): void => {
        pending.push({ ...input, id: value, type: expected });
      };
      const binding = program.occurrenceOf.get(id);
      if (binding !== undefined) {
        next(binding);
        continue;
      }
      const kind = program.place(id).kind;
      const stores = this.#stores.get(id) ?? [];
      const changes = this.#changes.get(id) ?? [];
      if (kind.kind === "parameter") {
        if (call || kind.fn !== fn || kind.written || stores.length || changes.length) return false;
        const inputs = this.#inputs(kind.fn, id);
        if (inputs.size === 0) return false;
        throughCall = true;
        this.answers.messageWork(inputs.size);
        for (const actual of inputs)
          pending.push({ id: actual, type, call: { formal: id, actual } });
        continue;
      }
      if (kind.kind === "binding") {
        if (
          (kind.declared !== "let" && kind.declared !== "loop") ||
          !stores.length ||
          (kind.written && (id === root.id || kind.written.kind !== "list" || changes.length !== 0))
        )
          return false;
        if (active.has(id)) return false;
        const visited = seen.get(id) ?? new Map<TypePlan, Set<string>>();
        const calls = visited.get(type) ?? new Set<string>();
        const key = call ? `${call.formal}:${call.actual}` : "";
        if (calls.has(key)) continue;
        calls.add(key);
        visited.set(type, calls);
        seen.set(id, visited);
        active.add(id);
        pending.push(id);
        const region = stores[0]!.region;
        if (region.kind !== "file" && region.kind !== "function") return false;
        // Inside an actual argument no further parameter can contribute, even through a function writing a file local.
        const follows = (writer: RegionRef): boolean =>
          sameRegion(region, writer) ||
          (call !== undefined && region.kind === "file" && writer.kind === "function");
        for (const store of stores) {
          this.answers.messageWork(1);
          if (!follows(store.region)) return false;
          if (store.how === "compound") {
            const op = program.opOf.get(store.value);
            const pair = op && joinOperands(op);
            if (!pair || (type.kind !== "integer" && type.kind !== "list")) return false;
            next(pair[1]);
          } else if (
            store.how === "initializer" ||
            store.how === "assignment" ||
            store.how === "loop variable"
          )
            next(store.value);
          else return false;
        }
        for (const change of changes) {
          this.answers.messageWork(1);
          if (
            !change ||
            !follows(change.region) ||
            (type.kind !== "list" && type.kind !== "set") ||
            !type.element
          )
            return false;
          next(
            change.value,
            change.how === "elements" ? { kind: "list", element: type.element } : type.element,
          );
        }
        continue;
      }
      const projection = program.projOf.get(id);
      if (projection) {
        if (projection.step.op === "iteration")
          next(projection.owner, { kind: "list", element: type });
        else if (projection.step.op === "property") {
          const part: TypePlan = {
            kind: "object",
            properties: [{ name: propertyName(projection.step.stored), type }],
          };
          projections.add(part);
          next(projection.owner, part);
        } else return false;
        continue;
      }
      const operation = program.opOf.get(id);
      if (operation?.kind === "call") {
        const actual = this.#batchInput(id);
        if (actual === undefined || type.kind !== "list" || !type.element) return false;
        const item = type.element;
        if (item.kind === "union") this.answers.messageWork(item.members.length);
        if (
          item.kind === "list" ||
          (item.kind === "union" && item.members.some((m) => m.kind === "list"))
        )
          return false;
        throughCall = true;
        next(actual, item);
        continue;
      }
      if (operation && type.kind === "list") {
        const pair = joinOperands(operation);
        if (!pair || operation.kind !== "operation" || operation.contract.family !== "operator")
          return false;
        next(pair[0]);
        next(pair[1]);
        continue;
      }
      const has = program.hasOf.get(id)?.[0]?.type;
      if (kind.kind !== "value" || !has) return false;
      const tag = has.kind === "atom" ? has.name : has.kind;
      let selected = type;
      if (type.kind === "union") {
        this.answers.messageWork(type.members.length);
        const member =
          type.members.find((m) => m.kind === tag) ??
          (tag === "integer" ? type.members.find((m) => m.kind === "number") : undefined);
        if (!member) return false;
        const choice = choices.get(type) ?? { formal: call?.formal, byCall: new Map() };
        const previous = choice.byCall.get(call?.actual);
        if (choice.formal !== call?.formal || (previous && previous !== member)) return false;
        choice.byCall.set(call?.actual, member);
        choices.set(type, choice);
        selected = member;
      }
      if (has.kind === "atom") {
        if (
          !SCALAR.has(has.name) ||
          selected.kind === "never" ||
          selected.kind === "union" ||
          !fits(has.name, selected.kind, true)
        )
          return false;
      } else if (has.kind === "object" && selected.kind === "object" && has.properties) {
        this.answers.messageWork(has.properties.length + selected.properties.length);
        const fields = new Map(has.properties.map((p) => [p.name, p.type]));
        if (!projections.has(selected)) {
          const names = new Set(selected.properties.map((p) => p.name));
          if (has.properties.some((p) => !names.has(p.name))) return false;
        }
        for (const property of selected.properties) {
          const field = fields.get(property.name);
          if (!field && projections.has(selected)) return false;
          if (field === undefined) continue;
          if (field.kind !== "ref") return false;
          const values = this.#stores.get(field.place);
          if (values?.length !== 1) return false;
          next(values[0]!.value, property.type);
        }
      } else if (
        (has.kind === "list" || has.kind === "set") &&
        selected.kind === has.kind &&
        selected.element &&
        has.element.kind === "ref"
      ) {
        for (const value of this.#stores.get(has.element.place) ?? []) {
          this.answers.messageWork(1);
          next(value.value, selected.element);
        }
      } else return false;
    }
    return throughCall;
  }

  // For a non-list argument, a singleton return, optionally preceded by a list-only identity return.
  #batchInput(id: PlaceId): PlaceId | undefined {
    const program = this.answers.program();
    const site = program.callSites.get(id);
    const signature = site?.signature;
    if (!site || !signature || signature.parameters.length !== 1) return undefined;
    const fn = program.functionRegion(signature.id)?.declaration;
    if (!fn || fn.returnTypeAnnotation || fn.parameters[0]!.typeAnnotation) return undefined;
    const param = signature.parameters[0]!;
    const reads = (value: Expression | null): boolean => {
      if (!value) return false;
      const place = program.placeBySite.get(siteKey(this.index.site(unwrap(value))));
      return place !== undefined && program.occurrenceOf.get(place) === param;
    };
    const body = fn.body.statements;
    if (body.length === 2) {
      const first = body[0]!;
      if (
        first.kind !== "ifStatement" ||
        first.elseBlock ||
        first.thenBlock.statements.length !== 1
      )
        return undefined;
      const guard = unwrap(first.condition);
      const identity = first.thenBlock.statements[0]!;
      if (
        guard.kind !== "typeTestExpression" ||
        guard.negated ||
        guard.type.kind !== "namedType" ||
        guard.type.name !== "list" ||
        !reads(guard.value) ||
        identity.kind !== "returnStatement" ||
        !reads(identity.value)
      )
        return undefined;
    } else if (body.length !== 1) return undefined;
    const last = body.at(-1)!;
    const batch = last.kind === "returnStatement" && last.value && unwrap(last.value);
    return batch &&
      batch.kind === "listLiteral" &&
      batch.elements.length === 1 &&
      reads(batch.elements[0]!)
      ? site.actuals().get(param)
      : undefined;
  }
}

function append<T>(map: Map<number, T[]>, id: number, value: T): void {
  const list = map.get(id);
  if (list) list.push(value);
  else map.set(id, [value]);
}
