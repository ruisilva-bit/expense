"use client";
import { useEffect, useId, useMemo, useState } from "react";
import { ClientFetchError, fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";
import {
  clearGoalMovementOperation,
  getOrCreateGoalMovementOperation,
  goalMovementStorageKey,
  type GoalMovementIdentity,
} from "@/lib/goal-movement-idempotency";
import { todayInTimeZone } from "@/lib/recurrence";
import { formatEur } from "@/lib/format";
import { resolveCategoryColor } from "@/lib/category-color";

export type FamilyMember = { id: string; name: string; user_id?: string | null };
export type BankAccount = { id: string; name: string; is_shared?: boolean; member_ids?: string[] };
export type Loan = { id: string; name: string; remaining_amount?: number | null };
/** A savings goal that can pay an expense of its account (balance in cents). */
export type SavingsGoalOption = { id: string; name: string; cents: number; accountId?: string };
export type Category = {
  id: string;
  name: string;
  type: "income" | "expense" | "transfer";
  affects_loan?: boolean;
  color?: string | null;
};

type Step = "type" | "account" | "amount" | "category" | "review";

type Props = {
  familyId: string;
  accounts: BankAccount[];
  categories: Category[];
  loans: Loan[];
  /** Savings goals: an expense on a goal's account can be paid with it (goal "spend"). */
  goals?: SavingsGoalOption[];
  defaultAccountId?: string | null;
  categoryUsageCount?: Record<string, number>;
  onCreated?: () => void;
};

const todayIso = () => todayInTimeZone();
const resolvePreferredAccountId = (accounts: BankAccount[], preferredId?: string | null) => {
  if (!accounts.length) return "";
  if (preferredId && accounts.some((account) => account.id === preferredId)) return preferredId;
  return accounts[0].id;
};
const resolvePreferredDestinationAccountId = (accounts: BankAccount[], sourceAccountId: string) => {
  const destination = accounts.find((account) => account.id !== sourceAccountId);
  return destination?.id ?? "";
};
const toggleMultiValue = (current: string[], value: string, allValues: string[]) => {
  if (!allValues.length) return [];
  const allMode = current.length === 0;
  const nextSet = new Set(allMode ? allValues : current);
  if (nextSet.has(value)) {
    nextSet.delete(value);
  } else {
    nextSet.add(value);
  }
  if (nextSet.size === 0 || nextSet.size === allValues.length) return [];
  return allValues.filter((id) => nextSet.has(id));
};

export function TransactionWizard({
  familyId,
  accounts,
  categories,
  loans,
  goals = [],
  defaultAccountId,
  categoryUsageCount = {},
  onCreated,
}: Props) {
  const [step, setStep] = useState<Step>("type");
  const [type, setType] = useState<"income" | "expense" | "transfer">("expense");
  const [accountId, setAccountId] = useState<string>(() => resolvePreferredAccountId(accounts, defaultAccountId));
  const [selectedIncomeAccountIds, setSelectedIncomeAccountIds] = useState<string[]>(() => {
    const preferred = resolvePreferredAccountId(accounts, defaultAccountId);
    return preferred ? [preferred] : [];
  });
  const [incomeAccountAmounts, setIncomeAccountAmounts] = useState<Record<string, string>>({});
  const [toAccountId, setToAccountId] = useState<string>(() =>
    resolvePreferredDestinationAccountId(accounts, resolvePreferredAccountId(accounts, defaultAccountId))
  );
  const [amount, setAmount] = useState<string>("");
  const [date, setDate] = useState<string>(todayIso());
  const [categoryId, setCategoryId] = useState<string>(categories[0]?.id || "");
  const [loanId, setLoanId] = useState<string>("");
  const [otherDescription, setOtherDescription] = useState<string>("");
  const [descriptionNote, setDescriptionNote] = useState<string>("");
  const [payFromGoalId, setPayFromGoalId] = useState<string>("");
  // SQL 31: an ordinary expense paid with savings (no goal): outside the monthly fixed amounts.
  const [paidFromSavings, setPaidFromSavings] = useState(false);
  const paidFromSavingsId = useId();
  const [loading, setLoading] = useState(false);
  const amountId = useId();
  const dateId = useId();
  const noteId = useId();
  const [error, setError] = useState<string | null>(null);
  // No member step: the server assigns the account's owner (or the person registering, on the
  // shared account). See src/server/transactions/default-member.ts.
  const flowSteps: Step[] =
    type === "transfer" ? ["type", "account", "amount", "review"] : ["type", "account", "amount", "category", "review"];

  const filteredCategories = useMemo(() => {
    const base = categories.filter((category) => category.type === type);
    if (type !== "expense") {
      return base.sort((a, b) => a.name.localeCompare(b.name, "pt-PT"));
    }
    return base.sort((a, b) => {
      const usageDelta = (categoryUsageCount[b.id] ?? 0) - (categoryUsageCount[a.id] ?? 0);
      if (usageDelta !== 0) return usageDelta;
      return a.name.localeCompare(b.name, "pt-PT");
    });
  }, [categories, type, categoryUsageCount]);
  const selectedCategory = useMemo(
    () => filteredCategories.find((category) => category.id === categoryId) ?? null,
    [filteredCategories, categoryId]
  );
  const hasInvalidTransferPair = type === "transfer" && !!accountId && !!toAccountId && accountId === toAccountId;
  const mustChooseLoan = type === "expense" && Boolean(selectedCategory?.affects_loan);
  const selectedIncomeAccounts = useMemo(
    () =>
      selectedIncomeAccountIds.length === 0
        ? accounts
        : accounts.filter((account) => selectedIncomeAccountIds.includes(account.id)),
    [accounts, selectedIncomeAccountIds]
  );
  const hasIncomeMultiAccountMode = type === "income" && selectedIncomeAccounts.length > 1;
  // Pay an expense with a savings goal of the same account (goal "spend"; outside the fixed budget).
  const eligibleGoals = useMemo(
    () => (type === "expense" ? goals.filter((goal) => goal.accountId === accountId && goal.cents > 0) : []),
    [goals, type, accountId]
  );
  const payingGoal = eligibleGoals.find((goal) => goal.id === payFromGoalId) ?? null;

  useEffect(() => {
    if (!mustChooseLoan) {
      setLoanId("");
      return;
    }

    if (loanId && loans.some((loan) => loan.id === loanId)) return;
    if (loans.length === 1) {
      setLoanId(loans[0].id);
      return;
    }
    setLoanId("");
  }, [mustChooseLoan, loanId, loans]);

  useEffect(() => {
    setAccountId((current) => {
      if (current && accounts.some((account) => account.id === current)) return current;
      return resolvePreferredAccountId(accounts, defaultAccountId);
    });
  }, [accounts, defaultAccountId]);

  useEffect(() => {
    setSelectedIncomeAccountIds((current) => {
      const valid = current.filter((id) => accounts.some((account) => account.id === id));
      if (valid.length) return valid;
      const preferred = resolvePreferredAccountId(accounts, defaultAccountId);
      return preferred ? [preferred] : [];
    });
  }, [accounts, defaultAccountId]);

  useEffect(() => {
    setToAccountId((current) => {
      if (current && current !== accountId && accounts.some((account) => account.id === current)) return current;
      return resolvePreferredDestinationAccountId(accounts, accountId);
    });
  }, [accounts, accountId]);

  const next = () => {
    const idx = flowSteps.indexOf(step);
    if (idx < flowSteps.length - 1) setStep(flowSteps[idx + 1]);
  };
  const prev = () => {
    const idx = flowSteps.indexOf(step);
    if (idx > 0) setStep(flowSteps[idx - 1]);
  };

  const resetAfterCreate = () => {
    onCreated?.();
    setAmount("");
    setIncomeAccountAmounts({});
    setSelectedIncomeAccountIds(() => {
      const preferred = resolvePreferredAccountId(accounts, defaultAccountId);
      return preferred ? [preferred] : [];
    });
    setOtherDescription("");
    setDescriptionNote("");
    setLoanId("");
    setPayFromGoalId("");
    setPaidFromSavings(false);
    setDate(todayIso());
    setStep("type");
  };

  /** Same idempotent flow as the goals page: PATCH /api/goals with movement_type "spend". */
  const submitGoalSpend = async (goal: SavingsGoalOption, description: string | null) => {
    const value = Number(amount);
    if (Math.round(value * 100) > goal.cents) {
      setLoading(false);
      setError(`A poupança "${goal.name}" só tem ${formatEur(goal.cents / 100)} disponíveis.`);
      return;
    }
    const movement: GoalMovementIdentity = {
      goalId: goal.id,
      moveType: "spend",
      amount: value,
      date,
      description,
      categoryId: categoryId && categoryId !== "other" ? categoryId : null,
      loanId: mustChooseLoan ? loanId || null : null,
    };
    const storageKey = goalMovementStorageKey(familyId, goal.id);
    try {
      const operation = getOrCreateGoalMovementOperation({
        storage: window.localStorage,
        storageKey,
        movement,
        createOperationId: () => crypto.randomUUID(),
      });
      try {
        const headers = await getClientAuthHeaders();
        await fetchClientJson<{ goal: { id: string } }>("/api/goals", {
          method: "PATCH",
          headers: { "content-type": "application/json", "idempotency-key": operation.operationId, ...headers },
          body: JSON.stringify({
            goalId: goal.id,
            movement_type: "spend",
            movement_amount: movement.amount,
            movement_date: movement.date,
            movement_description: movement.description,
            movement_category_id: movement.categoryId,
            movement_loan_id: movement.loanId,
          }),
        });
        clearGoalMovementOperation({ storage: window.localStorage, storageKey, operationId: operation.operationId });
      } catch (requestError) {
        // A definitive refusal frees the key; a network failure keeps it for a safe retry.
        if (requestError instanceof ClientFetchError && [400, 403, 404, 409].includes(requestError.status)) {
          clearGoalMovementOperation({ storage: window.localStorage, storageKey, operationId: operation.operationId });
        }
        throw requestError;
      }
      resetAfterCreate();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Não foi possível pagar com a poupança.");
    } finally {
      setLoading(false);
    }
  };

  const submit = async () => {
    setLoading(true);
    setError(null);
    if (!hasIncomeMultiAccountMode) {
      const singleAmount = Number(amount);
      if (!Number.isFinite(singleAmount) || singleAmount <= 0) {
        setLoading(false);
        setError("O montante tem de ser superior a zero.");
        return;
      }
    }
    if (type === "income" && !selectedIncomeAccounts.length) {
      setLoading(false);
      setError("Selecione pelo menos uma conta.");
      return;
    }
    if (mustChooseLoan && !loanId) {
      setLoading(false);
      setError("Selecione o empréstimo que esta despesa deve afetar.");
      return;
    }
    const category = filteredCategories.find((c) => c.id === categoryId);
    const customOtherDescription =
      type !== "transfer" && (categoryId === "other" || category?.name === "Other") ? otherDescription.trim() : "";
    if (type !== "transfer" && (categoryId === "other" || category?.name === "Other") && !customOtherDescription) {
      setLoading(false);
      setError("Indique uma descrição para a categoria 'Outra'.");
      return;
    }
    const descriptionParts = [customOtherDescription, descriptionNote.trim()].filter(Boolean);
    const description = descriptionParts.length ? descriptionParts.join(" - ") : undefined;

    if (payingGoal) {
      await submitGoalSpend(payingGoal, description ?? null);
      return;
    }

    try {
      const headers = await getClientAuthHeaders();
      const baseBody = {
        familyId,
        bank_account_id: type === "income" ? selectedIncomeAccounts[0]?.id ?? accountId : accountId,
        to_bank_account_id: type === "transfer" ? toAccountId : undefined,
        type,
        category_id: type === "transfer" || categoryId === "other" ? null : categoryId,
        loan_id: type === "expense" && mustChooseLoan ? loanId : null,
        description,
        date,
        ...(type === "expense" && paidFromSavings ? { paid_from_savings: true } : {}),
      };

      if (type === "income" && selectedIncomeAccounts.length > 1) {
        const entries = selectedIncomeAccounts.map((account) => ({
          bank_account_id: account.id,
          amount: Number(incomeAccountAmounts[account.id] ?? 0),
        }));
        const invalidEntry = entries.find((entry) => !Number.isFinite(entry.amount) || entry.amount <= 0);
        if (invalidEntry) {
          setLoading(false);
          setError("Indique um montante válido para cada conta selecionada.");
          return;
        }
        for (const entry of entries) {
          await fetchClientJson<{ transaction: { id: string } }>("/api/transactions", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...headers,
            },
            body: JSON.stringify({
              ...baseBody,
              bank_account_id: entry.bank_account_id,
              amount: entry.amount,
            }),
          });
        }
      } else {
        await fetchClientJson<{ transaction: { id: string } }>("/api/transactions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...headers,
          },
          body: JSON.stringify({
            ...baseBody,
            amount: Number(amount || 0),
          }),
        });
      }

      resetAfterCreate();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Não foi possível guardar a transação.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="card space-y-4 p-3 sm:p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="min-w-0 text-lg font-semibold">Adicionar transação</h3>
        <p className="flex-none text-sm text-slate-500">
          Passo {Math.max(1, flowSteps.indexOf(step) + 1)} de {flowSteps.length}
        </p>
      </div>
      {step === "type" && (
        <div className="grid grid-cols-1 gap-2 min-[400px]:grid-cols-3">
          {(["income", "expense", "transfer"] as Array<"income" | "expense" | "transfer">).map((t) => (
            <button
              key={t}
              onClick={() => {
                setType(t);
                setStep("account");
              }}
              className={`btn min-w-0 px-2 ${type === t ? "btn-primary" : "btn-ghost"}`}
            >
              {t === "income" ? "Receita" : t === "expense" ? "Despesa" : "Transferência"}
            </button>
          ))}
        </div>
      )}

      {step === "account" && (
        <div className="space-y-2">
          <p className="text-sm text-slate-500">
            {type === "income" ? "Selecione uma ou mais contas" : "Selecione a conta"}
          </p>
          <div className="flex flex-wrap gap-2">
            {accounts.map((a) => {
              const selected = type === "income" ? selectedIncomeAccounts.some((account) => account.id === a.id) : accountId === a.id;
              return (
                <button
                  key={a.id}
                  onClick={() => {
                    if (type === "income") {
                      setSelectedIncomeAccountIds((current) =>
                        toggleMultiValue(
                          current,
                          a.id,
                          accounts.map((account) => account.id)
                        )
                      );
                      return;
                    }
                    setAccountId(a.id);
                  }}
                  className={`btn ${selected ? "btn-primary" : "btn-ghost"}`}
                >
                  {a.name}
                </button>
              );
            })}
          </div>
          {type === "income" && accounts.length > 1 && (
            <div className="flex items-center gap-3">
              <button
                type="button"
                className="text-xs text-emerald-700 hover:underline"
                onClick={() => setSelectedIncomeAccountIds(accounts.map((account) => account.id))}
              >
                Selecionar todos
              </button>
              <button
                type="button"
                className="text-xs text-slate-500 hover:underline"
                onClick={() => {
                  const preferred = resolvePreferredAccountId(accounts, defaultAccountId);
                  setSelectedIncomeAccountIds(preferred ? [preferred] : []);
                }}
              >
                Limpar
              </button>
            </div>
          )}
          {type === "transfer" && (
            <div className="space-y-2">
              <p className="text-sm text-slate-500">Conta de destino</p>
              <div className="flex flex-wrap gap-2">
                {accounts.map((a) => (
                  <button
                    key={`to-${a.id}`}
                    onClick={() => setToAccountId(a.id)}
                    className={`btn ${toAccountId === a.id ? "btn-primary" : "btn-ghost"}`}
                  >
                    {a.name}
                  </button>
                ))}
              </div>
              {hasInvalidTransferPair && (
                <p className="text-xs text-red-600">A origem e o destino têm de ser contas diferentes.</p>
              )}
            </div>
          )}
          {eligibleGoals.length > 0 && (
            <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3">
              <legend className="px-1 text-sm text-slate-600">Pagar com uma poupança</legend>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-slate-700">
                <input
                  type="checkbox"
                  className="h-5 w-5"
                  checked={Boolean(payingGoal)}
                  onChange={(event) => setPayFromGoalId(event.target.checked ? eligibleGoals[0].id : "")}
                />
                Esta despesa é paga com o dinheiro de uma poupança
              </label>
              {payingGoal && (
                <>
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Poupança que paga a despesa">
                    {eligibleGoals.map((goal) => (
                      <button
                        key={goal.id}
                        type="button"
                        aria-pressed={payingGoal.id === goal.id}
                        onClick={() => setPayFromGoalId(goal.id)}
                        className={`btn ${payingGoal.id === goal.id ? "btn-primary" : "btn-ghost"}`}
                      >
                        {goal.name} · {formatEur(goal.cents / 100)}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-slate-500">
                    Fica registada como despesa, mas não conta para os fixos do mês.
                  </p>
                </>
              )}
            </fieldset>
          )}
        </div>
      )}

      {step === "amount" && (
        <div className="space-y-2">
          {!hasIncomeMultiAccountMode && (
            <>
              <p id={amountId + "-label"} className="text-sm text-slate-500">Montante</p>
              <input
                id={amountId}
                aria-labelledby={amountId + "-label"}
                type="number"
                inputMode="decimal"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="input"
                placeholder="0,00"
              />
              <p className="text-xs text-slate-500">{amount ? formatEur(Number(amount)) : ""}</p>
            </>
          )}
          {hasIncomeMultiAccountMode && (
            <>
              <p className="text-sm text-slate-500">Montantes por conta</p>
              <div className="space-y-2">
                {selectedIncomeAccounts.map((account) => (
                  <label
                    key={account.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2"
                  >
                    <span className="text-sm text-slate-700">{account.name}</span>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      className="input w-36"
                      value={incomeAccountAmounts[account.id] ?? ""}
                      placeholder="0,00"
                      onChange={(event) =>
                        setIncomeAccountAmounts((current) => ({
                          ...current,
                          [account.id]: event.target.value,
                        }))
                      }
                    />
                  </label>
                ))}
              </div>
              <p className="text-xs text-slate-500">
                Total:{" "}
                {formatEur(
                  selectedIncomeAccounts.reduce((sum, account) => {
                    const value = incomeAccountAmounts[account.id] ?? "";
                    const parsed = Number(value);
                    return Number.isFinite(parsed) && parsed > 0 ? sum + parsed : sum;
                  }, 0)
                )}
              </p>
            </>
          )}
          <div className="space-y-1">
            <p id={dateId + "-label"} className="text-sm text-slate-500">Data</p>
            <input
              id={dateId}
              aria-labelledby={dateId + "-label"}
              className="input"
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </div>
        </div>
      )}

      {step === "category" && (
        <div className="space-y-2">
          <p className="text-sm text-slate-500">Categoria</p>
          <div className="flex flex-wrap gap-2">
            {filteredCategories.map((c) => {
              const categoryColor = resolveCategoryColor(c.color, c.name);
              return (
              <button
                key={c.id}
                onClick={() => setCategoryId(c.id)}
                className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                  categoryId === c.id
                    ? "border-emerald-600 bg-emerald-50 text-emerald-700"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: categoryColor }}
                  aria-hidden="true"
                />
                {c.name}
                {c.affects_loan ? " · empréstimo" : ""}
              </button>
              );
            })}
            <button
              onClick={() => {
                setCategoryId("other");
              }}
              className={`btn ${categoryId === "other" ? "btn-primary" : "btn-ghost"}`}
            >
              Outra
            </button>
          </div>
          {categoryId === "other" && (
            <input
              className="input"
              aria-label="Descreva esta categoria"
              placeholder="Descreva esta categoria"
              value={otherDescription}
              onChange={(e) => setOtherDescription(e.target.value)}
            />
          )}
          {mustChooseLoan && (
            <div className="space-y-2">
              <p className="text-sm text-slate-500">Que empréstimo deve esta despesa afetar?</p>
              <div className="flex flex-wrap gap-2">
                {loans.map((loan) => (
                  <button
                    key={loan.id}
                    onClick={() => setLoanId(loan.id)}
                    className={`btn ${loanId === loan.id ? "btn-primary" : "btn-ghost"}`}
                  >
                    {loan.name}
                  </button>
                ))}
              </div>
              {loans.length > 1 && !loanId && (
                <p className="text-xs text-amber-700">Escolha um empréstimo antes de guardar.</p>
              )}
              {!loans.length && <p className="text-xs text-red-600">Não há empréstimos disponíveis nesta família.</p>}
            </div>
          )}
        </div>
      )}

      {step === "review" && (
        <div className="space-y-3">
          <p className="text-sm text-slate-500">Revisão e nota opcional</p>
          <div className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700 space-y-1">
            <p>Tipo: {type === "income" ? "Receita" : type === "expense" ? "Despesa" : "Transferência"}</p>
            {payingGoal && <p>Paga com a poupança: {payingGoal.name}</p>}
            {!payingGoal && type === "expense" && paidFromSavings && <p>Pago com poupanças (fora dos valores fixos)</p>}
            <p>Data: {date || "-"}</p>
            <p>
              Montante:{" "}
              {type === "income" && hasIncomeMultiAccountMode
                ? formatEur(
                    selectedIncomeAccounts.reduce((sum, account) => {
                      const value = incomeAccountAmounts[account.id] ?? "";
                      const parsed = Number(value);
                      return Number.isFinite(parsed) && parsed > 0 ? sum + parsed : sum;
                    }, 0)
                  )
                : formatEur(Number(amount || 0))}
            </p>
          </div>
          <div className="space-y-1">
            <p id={noteId + "-label"} className="text-sm text-slate-500">Descrição (opcional)</p>
            <input
              id={noteId}
              aria-labelledby={noteId + "-label"}
              className="input"
              placeholder="Adicione uma nota a esta transação"
              value={descriptionNote}
              onChange={(event) => setDescriptionNote(event.target.value)}
            />
          </div>
          {type === "expense" && !payingGoal && (
            <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-slate-200 p-3 text-sm text-slate-700">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 flex-none"
                checked={paidFromSavings}
                onChange={(event) => setPaidFromSavings(event.target.checked)}
                aria-describedby={paidFromSavingsId}
              />
              <span>
                <span className="block font-medium">Pago com poupanças (não conta nos valores fixos)</span>
                <span id={paidFromSavingsId} className="block text-xs text-slate-500">
                  Sem mexer em nenhuma poupança: fica no painel em «Pago com poupanças».
                </span>
              </span>
            </label>
          )}
        </div>
      )}

      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}

      <div className="flex justify-between">
        <button onClick={prev} className="btn btn-ghost" disabled={step === flowSteps[0]}>
          Voltar
        </button>
        {step === flowSteps[flowSteps.length - 1] ? (
          <button onClick={submit} disabled={loading} className="btn btn-primary">
            {loading ? "A guardar..." : "Guardar"}
          </button>
        ) : (
          <button
            onClick={next}
            className="btn btn-primary"
            disabled={
              (step === "account" && hasInvalidTransferPair) ||
              (step === "category" &&
                type !== "transfer" &&
                categoryId === "other" &&
                !otherDescription.trim())
            }
          >
            Seguinte
          </button>
        )}
      </div>
    </div>
  );
}
