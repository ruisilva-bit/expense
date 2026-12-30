import { z } from "zod";
import { uuidSchema } from "./common";
import { requiredId } from "./fields";

/** Largest amount accepted by the monthly close (euros). */
export const CLOSE_MAX_EUROS = 1_000_000;
export const MAX_CLOSE_INCOMES = 10;

export const eurosToCents = (euros: number): number => Math.round(euros * 100);

const hasAtMostTwoDecimals = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;

/** Euros, finite, >= 0, at most 2 decimals, up to 1 000 000. */
const euroAmount = z
  .number({ error: "Montante inválido." })
  .finite("Montante inválido.")
  .min(0, "O montante não pode ser negativo.")
  .max(CLOSE_MAX_EUROS, "O montante é demasiado elevado.")
  .refine(hasAtMostTwoDecimals, "O montante pode ter no máximo 2 casas decimais.");

/** Euros → integer cents. */
const centsFromEuros = euroAmount.transform(eurosToCents);

/** `YYYY-MM-01` and a real month. */
export const closeMonthSchema = z
  .string({ error: "Mês inválido." })
  .regex(/^\d{4}-(0[1-9]|1[0-2])-01$/, "Mês inválido (use AAAA-MM-01).");

export const closeQuerySchema = z.object({ familyId: requiredId, month: closeMonthSchema });


const incomeSchema = z.object({
  memberId: requiredId,
  categoryId: requiredId,
  label: z.string().trim().max(120).optional(),
  amount: centsFromEuros,
});

const overridesSchema = z.record(z.string().min(1).max(80), centsFromEuros).default({});

/** `POST /api/monthly-close`. Output has cents: `incomes[].amount` → `amountCents`, overrides in cents. */
export const closeBodySchema = z
  .object({
    familyId: requiredId,
    month: closeMonthSchema,
    incomes: z.array(incomeSchema).max(MAX_CLOSE_INCOMES, `No máximo ${MAX_CLOSE_INCOMES} rendimentos.`),
    overrides: overridesSchema,
  })
  .transform(({ incomes, ...rest }) => ({
    ...rest,
    incomes: incomes.map(({ amount, ...inc }) => ({ ...inc, amountCents: amount })),
  }));
export type CloseBody = z.infer<typeof closeBodySchema>;

export const voidBodySchema = z.object({ familyId: requiredId });

/** `GET /api/monthly-close/rules`: `month` (YYYY-MM-01, optional) picks the fixed amounts in force (default: current month). */
export const rulesQuerySchema = z.object({ familyId: requiredId, month: closeMonthSchema.optional() });

export const ACCOUNT_FIXED_MOVED =
  "Os valores fixos das contas alteram-se por mês em /api/monthly-close/rules/fixed (POST), não no PUT das regras.";

/**
 * `PUT /api/monthly-close/rules`: fixed goals and destinations. The account fixed amounts are versioned by
 * month (SQL 33) and change in `/api/monthly-close/rules/fixed`: a non-empty `accounts` is refused (400).
 */
const normalizedRuleId = requiredId.transform((id) => id.toLowerCase());

export const mealAllowanceRuleSchema = z.discriminatedUnion("destination", [
  z.object({ memberId: normalizedRuleId, destination: z.literal("shared") }),
  z.object({ memberId: normalizedRuleId, destination: z.literal("goal"), goalId: normalizedRuleId }),
]);

export const rulesPutSchema = z.object({
  familyId: requiredId,
  mealAllowanceRules: z.array(mealAllowanceRuleSchema).max(10).optional(),
  accounts: z.array(z.unknown()).max(0, ACCOUNT_FIXED_MOVED).optional(),
  goals: z.array(z.object({ goalId: requiredId, fixedAmount: euroAmount })).max(200),
  remainderGoalId: requiredId,
  eventsGoalId: uuidSchema.nullable(),
})
  .refine((v) => !v.mealAllowanceRules || new Set(v.mealAllowanceRules.map((r) => r.memberId.toLowerCase())).size === v.mealAllowanceRules.length, {
    message: "Só pode existir uma regra de subsídio por membro.", path: ["mealAllowanceRules"],
  })
  .refine((v) => !(v.mealAllowanceRules ?? []).some((r) => r.destination === "goal" &&
    (r.goalId === v.remainderGoalId.toLowerCase() || r.goalId === v.eventsGoalId?.toLowerCase() || v.goals.some((g) => g.goalId.toLowerCase() === r.goalId))), {
    message: "O goal do cartão não pode receber outras regras automáticas.", path: ["mealAllowanceRules"],
  })
  .refine((v) => new Set(v.goals.map((g) => g.goalId.toLowerCase())).size === v.goals.length, {
    message: "Poupança repetida nas regras.",
    path: ["goals"],
  });
export type RulesPutInput = z.infer<typeof rulesPutSchema>;

/**
 * `POST /api/monthly-close/rules/fixed`: the fixed amount of an account from `fromMonth` on, or only in
 * `fromMonth` (`onlyThisMonth`). Output: `amountCents`.
 */
export const accountFixedChangeSchema = z
  .object({
    familyId: requiredId,
    accountId: requiredId,
    amount: centsFromEuros,
    fromMonth: closeMonthSchema,
    onlyThisMonth: z.boolean().default(false),
  })
  .transform(({ amount, ...rest }) => ({ ...rest, amountCents: amount }));

/** `DELETE /api/monthly-close/rules/fixed`: one version of the fixed amount of an account. */
export const accountFixedDeleteSchema = z.object({
  familyId: requiredId,
  accountId: requiredId,
  effectiveFrom: closeMonthSchema,
});

const eventFields = {
  name: z.string({ error: "Nome inválido." }).trim().min(1, "Campo obrigatório.").max(80, "Máximo de 80 caracteres."),
  month: z.number().int("Mês inválido.").min(1, "Mês inválido.").max(12, "Mês inválido."),
  day: z.number().int("Dia inválido.").min(1, "Dia inválido.").max(31, "Dia inválido.").nullable().optional(),
  amount: euroAmount.gt(0, "O montante tem de ser superior a zero."),
};

export const eventsQuerySchema = z.object({ familyId: requiredId });
export const eventCreateSchema = z.object({ familyId: requiredId, ...eventFields });
export const eventUpdateSchema = z.object({ familyId: requiredId, id: requiredId, ...eventFields });
export const eventDeleteSchema = z.object({ familyId: requiredId, id: requiredId });
