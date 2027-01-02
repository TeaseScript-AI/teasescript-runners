import type {
  Expression,
  GlobalStatement,
  LetStatement,
  ObjectLiteral,
  Program,
} from "../../ast.js";
import { unwrap } from "../../expression-children.js";
import type { ExpressionPlan, FixedExpressionPlan, FixedValuePlan } from "../../plan/model.js";
import { planSpan } from "./expression-plans.js";

/** An enum's data as the name pass bound it (`bindEnums`), whole and by entry, and the file that declares it. */
interface EnumData {
  readonly file: number;
  readonly data: ObjectLiteral;
  readonly entries: ReadonlyMap<string, Expression>;
}

/** The plan's fixed values (`InstructionPlan.fixed`): the data of each enum's entry the script uses, at its first use. */
export class FixedValues {
  public readonly values: FixedValuePlan[] = [];
  /** By the name of the constant that a use of the enum names. */
  readonly #enums = new Map<string, EnumData>();
  /** The place in `values` of each entry's data, and of each enum's as a whole. */
  readonly #indexes = new Map<Expression, number>();

  /** `isChecked`: whether a store has a run-time check, which no use would make. */
  public constructor(
    programs: readonly Program[],
    isChecked: (store: LetStatement | GlobalStatement) => boolean = () => false,
  ) {
    programs.forEach(({ statements }, file) => {
      for (const statement of statements) {
        if (statement.kind !== "letStatement" && statement.kind !== "globalStatement") continue;
        if (statement.ofEnum === undefined) continue;
        const data = statement.kind === "letStatement" ? statement.initializer : statement.initial;
        if (data.kind !== "objectLiteral" || isChecked(statement))
          throw new TypeError("An enum's data reached compilation as no object, or with a check.");
        const entries = new Map(data.properties.map(({ name, value }) => [name.name, value]));
        this.#enums.set(statement.name.name, { file, data, entries });
      }
    });
  }

  /**
   * The plan of `expression` where it is an entry of an enum or a copy of the whole enum, else `null`; `compile` gives
   * the plan of an entry's data.
   */
  public read(
    expression: Expression,
    compile: (data: Expression) => ExpressionPlan,
  ): FixedExpressionPlan | null {
    const isEntry = expression.kind === "propertyAccessExpression";
    const name = isEntry ? unwrap(expression.object) : expression;
    if (name.kind !== "identifier" || name.ofEnum === undefined) return null;
    const isCopy = name.ofEnum.method !== undefined;
    // (`E.toObject().squats` reads the copy, which holds the data of every entry)
    if (isEntry && isCopy) return null;
    const { file, data, entries } = this.#enums.get(name.name)!;
    const add = (key: Expression, plan: () => ExpressionPlan): number => {
      let index = this.#indexes.get(key);
      if (index === undefined) {
        const value = plan();
        index = this.values.length;
        this.values.push({ file, value });
        this.#indexes.set(key, index);
      }
      return index;
    };
    const entry = (value: Expression): number => add(value, () => compile(value));
    const span = planSpan(expression.span);
    if (isEntry)
      return { kind: "fixed", index: entry(entries.get(expression.property.name)!), span };
    if (!isCopy) throw new TypeError("An enum reached compilation as a value of its own.");
    const whole = add(data, () => ({
      kind: "object",
      properties: data.properties.map((each) => ({
        name: each.name.name,
        value: { kind: "fixed", index: entry(each.value), span: planSpan(each.value.span) },
        span: planSpan(each.span),
      })),
      span: planSpan(data.span),
    }));
    return { kind: "fixed", index: whole, span };
  }
}
