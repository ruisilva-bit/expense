"use client";

import { MONTHS_PT } from "@/lib/cash-flow-trend";
import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { AppDialog, ConfirmDialog } from "@/components/AppDialog";
import { AppNav } from "@/components/AppNav";
import { LoanMemberFigure, LoanPaymentTimeline, LoanPaydownFigure } from "@/components/LoanCharts";
import { PrettySelect } from "@/components/PrettySelect";
import { useAppState } from "@/context/AppState";
import { fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";
import { formatEur } from "@/lib/format";

type Loan = {
  id: string;
  family_id: string | null;
  name: string;
  total_amount: number;
  remaining_amount: number;
  account_id: string | null;
};

type LoansPayload = {
  loans: Loan[];
};

type LoanTxn = {
  id: string;
  amount: number;
  type: "income" | "expense" | "transfer";
  balance_after?: number | null;
  date: string | null;
  assigned_to: string | null;
  description: string | null;
  category?: { id: string; name: string } | null;
  member?: { id: string; name: string } | null;
  loan?: { id: string; name: string } | null;
};

type LoanTransactionsPayload = {
  transactions: LoanTxn[];
};

const monthLabel = (value: string) => {
  const [year, month] = value.split("-");
  return `${MONTHS_PT[Number(month) - 1] ?? month} ${year.slice(-2)}`;
};


// /api/transactions caps pageSize to 100; keep this in sync so pagination
// continues across all pages instead of stopping after the first response.
const TRANSACTIONS_PAGE_SIZE = 100;
const TRANSACTIONS_MAX_PAGES = 60;

const fetchAllLoanTransactions = async (familyId: string) => {
  const headers = await getClientAuthHeaders();
  const allTransactions: LoanTxn[] = [];

  for (let page = 1; page <= TRANSACTIONS_MAX_PAGES; page += 1) {
    const payload = await fetchClientJson<LoanTransactionsPayload>(
      `/api/transactions?familyId=${encodeURIComponent(familyId)}&page=${page}&pageSize=${TRANSACTIONS_PAGE_SIZE}`,
      { method: "GET", headers }
    );
    const chunk = payload.transactions ?? [];
    allTransactions.push(...chunk);
    if (chunk.length < TRANSACTIONS_PAGE_SIZE) break;
  }

  return { transactions: allTransactions };
};

export default function LoansPage() {
  const { selectedFamily, selectedAccount, accounts } = useAppState();
  const [name, setName] = useState("");
  const [totalAmount, setTotalAmount] = useState("");
  const [accountId, setAccountId] = useState("");
  const [activeLoanId, setActiveLoanId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [didInitAccountPreset, setDidInitAccountPreset] = useState(false);
  const [editingLoan, setEditingLoan] = useState<Loan | null>(null);
  const [editingLoanName, setEditingLoanName] = useState("");
  const [editingLoanTotal, setEditingLoanTotal] = useState("");
  const [editingLoanRemaining, setEditingLoanRemaining] = useState("");
  const [deletingLoan, setDeletingLoan] = useState<Loan | null>(null);
  const accountOptions = [
    { value: "", label: "Escolha a conta" },
    ...accounts.map((account) => ({ value: account.id, label: account.name })),
  ];

  useEffect(() => {
    setDidInitAccountPreset(false);
  }, [selectedFamily?.id]);

  useEffect(() => {
    if (didInitAccountPreset) return;
    if (!accounts.length) return;

    const preferred = selectedAccount?.id && accounts.some((account) => account.id === selectedAccount.id)
      ? selectedAccount.id
      : accounts[0].id;

    setAccountId(preferred);
    setDidInitAccountPreset(true);
  }, [didInitAccountPreset, accounts, selectedAccount?.id]);

  const { data, error, mutate, isLoading } = useSWR(
    selectedFamily ? `loans:${selectedFamily.id}` : null,
    async () => {
      const headers = await getClientAuthHeaders();
      return fetchClientJson<LoansPayload>(`/api/loans?familyId=${encodeURIComponent(selectedFamily!.id)}`, {
        method: "GET",
        headers,
      });
    },
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  const { data: txData, error: txError } = useSWR(
    selectedFamily ? `loan-transactions:${selectedFamily.id}` : null,
    async () => fetchAllLoanTransactions(selectedFamily!.id),
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  const loanTransactions = useMemo(
    () => (txData?.transactions ?? []).filter((transaction) => transaction.type === "expense" && transaction.loan?.id),
    [txData?.transactions]
  );

  const activeLoan = useMemo(
    () => (data?.loans ?? []).find((loan) => loan.id === activeLoanId) ?? null,
    [data?.loans, activeLoanId]
  );

  useEffect(() => {
    const loans = data?.loans ?? [];
    if (!loans.length) {
      if (activeLoanId) setActiveLoanId(null);
      return;
    }
    if (!activeLoanId || !loans.some((loan) => loan.id === activeLoanId)) {
      setActiveLoanId(loans[0].id);
    }
  }, [data?.loans, activeLoanId]);

  const activeLoanTransactions = useMemo(() => {
    if (!activeLoan) return [];
    return loanTransactions.filter((transaction) => transaction.loan?.id === activeLoan.id);
  }, [loanTransactions, activeLoan]);


  const activeMonthlyPayments = useMemo(() => {
    const buckets = new Map<string, number>();
    activeLoanTransactions.forEach((transaction) => {
      if (!transaction.date) return;
      const month = transaction.date.slice(0, 7);
      buckets.set(month, (buckets.get(month) ?? 0) + Number(transaction.amount ?? 0));
    });
    return Array.from(buckets.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, amount]) => ({
        month: monthLabel(month),
        amount,
      }));
  }, [activeLoanTransactions]);

  const activePaymentByMember = useMemo(() => {
    const buckets = new Map<string, number>();
    activeLoanTransactions.forEach((transaction) => {
      const key = transaction.member?.name ?? "Sem atribuição";
      buckets.set(key, (buckets.get(key) ?? 0) + Number(transaction.amount ?? 0));
    });
    return Array.from(buckets.entries()).map(([member, amount]) => ({ member, amount }));
  }, [activeLoanTransactions]);

  const loanSummary = useMemo(() => {
    const loans = data?.loans ?? [];
    const total = loans.reduce((sum, loan) => sum + Number(loan.total_amount ?? 0), 0);
    const remaining = loans.reduce((sum, loan) => sum + Number(loan.remaining_amount ?? 0), 0);
    const paid = Math.max(0, total - remaining);
    return { total, paid, remaining };
  }, [data?.loans]);

  const createLoan = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedFamily) return;
    if (!name.trim() || !totalAmount || !accountId) return;

    setIsSaving(true);
    setErrorMessage(null);
    try {
      const headers = await getClientAuthHeaders();
      await fetchClientJson<{ loan: Loan }>("/api/loans", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify({
          familyId: selectedFamily.id,
          name: name.trim(),
          total_amount: Number(totalAmount),
          bank_account_id: accountId,
        }),
      });
      setName("");
      setTotalAmount("");
      setAccountId(accounts[0]?.id ?? "");
      setIsCreateOpen(false);
      await mutate();
    } catch (createError) {
      setErrorMessage(createError instanceof Error ? createError.message : "Não foi possível criar o empréstimo.");
    } finally {
      setIsSaving(false);
    }
  };

  const editLoan = async (loanId: string, nextName: string, nextTotal: string, nextRemaining: string) => {
    if (!nextName.trim()) return;
    try {
      const headers = await getClientAuthHeaders();
      await fetchClientJson<{ loan: Loan }>("/api/loans", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify({
          loanId,
          name: nextName.trim(),
          total_amount: Number(nextTotal),
          remaining_amount: Number(nextRemaining),
        }),
      });
      await mutate();
    } catch (updateError) {
      setErrorMessage(updateError instanceof Error ? updateError.message : "Não foi possível atualizar o empréstimo.");
    }
  };

  const deleteLoan = async (loanId: string) => {
    try {
      const headers = await getClientAuthHeaders();
      await fetchClientJson<{ success: true }>("/api/loans", {
        method: "DELETE",
        headers: {
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify({ loanId }),
      });
      await mutate();
      return true;
    } catch (deleteError) {
      setErrorMessage(deleteError instanceof Error ? deleteError.message : "Não foi possível eliminar o empréstimo.");
      return false;
    }
  };

  return (
    <div className="min-h-screen app-shell">
      <AppNav />
      <main className="app-main page-loans max-w-6xl space-y-8">
        <div className="page-header">
          <div>
            <p className="page-kicker">Empréstimos</p>
            <h1 className="page-title">{selectedFamily ? "A dívida, bem visível" : "Selecione uma família"}</h1>
            <p className="page-subtitle">Acompanhe a evolução da amortização, o ritmo mensal e o contributo de cada membro.</p>
          </div>
        </div>

        {(error || errorMessage || txError) && (
          <div className="card border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {error
              ? `Não foi possível carregar os empréstimos: ${error.message}`
              : txError
                ? `Não foi possível carregar as transações dos empréstimos: ${txError.message}`
                : errorMessage}
          </div>
        )}

        {!selectedFamily && <div className="card p-4">Selecione primeiro uma família.</div>}

        {selectedFamily && (
          <>
            <section className="loan-summary grid gap-4 sm:grid-cols-3">
              <div className="card p-4">
                <p className="text-sm text-slate-500">Montante total dos empréstimos</p>
                <p className="text-2xl font-semibold">{formatEur(loanSummary.total)}</p>
              </div>
              <div className="card p-4">
                <p className="text-sm text-slate-500">Total pago</p>
                <p className="text-2xl font-semibold text-emerald-700">{formatEur(loanSummary.paid)}</p>
              </div>
              <div className="card p-4">
                <p className="text-sm text-slate-500">Montante em falta</p>
                <p className="text-2xl font-semibold text-red-600">{formatEur(loanSummary.remaining)}</p>
              </div>
            </section>

            {!accounts.length && (
              <div className="card p-4">Crie primeiro uma conta bancária.</div>
            )}

            <section className="ledger-selector-list space-y-3">
              {isLoading && <div className="card p-4">A carregar empréstimos...</div>}
              {(data?.loans ?? []).map((loan) => {
                const accountName = accounts.find((account) => account.id === loan.account_id)?.name ?? "Conta não associada";
                const isSelected = loan.id === activeLoanId;
                return (
                  <button
                    key={loan.id}
                    type="button"
                    className={`card flex w-full items-center justify-between px-4 py-3 text-left transition-colors hover:border-emerald-300 ${
                      isSelected ? "border-emerald-500" : ""
                    }`}
                    onClick={() => setActiveLoanId(loan.id)}
                  >
                    <div>
                      <p className="text-sm text-slate-500">Empréstimo · {accountName}</p>
                      <p className="text-lg font-semibold">{loan.name}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm text-slate-500">Em falta</p>
                      <p className="text-xl font-semibold text-red-600">{formatEur(loan.remaining_amount)}</p>
                      {isSelected && <p className="text-xs text-emerald-700">Selected</p>}
                    </div>
                  </button>
                );
              })}
              {!isLoading && !(data?.loans ?? []).length && <div className="card p-4 text-slate-600">Ainda não há empréstimos.</div>}
            </section>

            {activeLoan && (
              <section className="card space-y-4 p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm text-slate-500">Detalhes do empréstimo</p>
                    <h2 className="text-xl font-semibold">{activeLoan.name}</h2>
                    <p className="text-sm text-slate-500">
                      Em falta {formatEur(activeLoan.remaining_amount)} / Total {formatEur(activeLoan.total_amount)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      className="btn btn-ghost border border-slate-200"
                      type="button"
                      onClick={() => {
                        setEditingLoan(activeLoan);
                        setEditingLoanName(activeLoan.name);
                        setEditingLoanTotal(String(activeLoan.total_amount));
                        setEditingLoanRemaining(String(activeLoan.remaining_amount));
                      }}
                    >
                      Editar empréstimo
                    </button>
                    <button
                      className="btn btn-ghost border border-red-200 text-red-600 hover:bg-red-50"
                      type="button"
                      onClick={() => {
                        setDeletingLoan(activeLoan);
                      }}
                    >
                      Eliminar empréstimo
                    </button>
                  </div>
                </div>

                <section className="grid gap-4 lg:grid-cols-2">
                  <LoanPaydownFigure total={activeLoan.total_amount} remaining={activeLoan.remaining_amount} />
                  <LoanPaymentTimeline data={activeMonthlyPayments} />
                </section>

                <LoanMemberFigure data={activePaymentByMember} />

                <section className="space-y-3">
                  <h3 className="text-lg font-semibold">Transações anteriores do empréstimo</h3>
                  {!activeLoanTransactions.length && (
                    <div className="card p-3 text-sm text-slate-500">Ainda não há transações do empréstimo.</div>
                  )}
                  {!!activeLoanTransactions.length && (
                    <ul className="card divide-y divide-slate-200 px-4">
                      {activeLoanTransactions.slice(0, 30).map((transaction) => (
                        <li key={transaction.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                          <div>
                            <p className="font-medium text-slate-900">{transaction.category?.name ?? "Pagamento de empréstimo"}</p>
                            <p className="text-sm text-slate-600">{transaction.description || "Sem descrição"}</p>
                            <p className="text-xs text-slate-500">
                              {transaction.date ?? "Sem data"} · {transaction.member?.name ?? "Sem atribuição"}
                            </p>
                          </div>
                          <div className="sm:text-right">
                            <p className="font-semibold text-red-600">-{formatEur(Number(transaction.amount ?? 0))}</p>
                            <p className="text-xs text-slate-500">
                              Saldo ap&oacute;s: {transaction.balance_after == null ? "-" : formatEur(transaction.balance_after)}
                            </p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </section>
            )}
          </>
        )}
      </main>

      {selectedFamily && accounts.length > 0 && (
        <button
          type="button"
          className="fixed bottom-4 right-4 z-40 h-14 w-14 rounded-full bg-emerald-700 text-3xl leading-none text-white shadow-lg hover:bg-emerald-800 sm:bottom-6 sm:right-6 lg:right-8"
          onClick={() => {
            setErrorMessage(null);
            setIsCreateOpen(true);
          }}
          aria-label="Criar empréstimo"
        >
          +
        </button>
      )}

      <AppDialog
        open={isCreateOpen}
        onClose={() => {
          setIsCreateOpen(false);
          setErrorMessage(null);
        }}
        title="Criar empréstimo"
        subtitle={selectedFamily?.name ?? "Empréstimos"}
      >
        <form onSubmit={createLoan} className="space-y-4">
          {errorMessage && <div className="status-banner status-banner-error">{errorMessage}</div>}
          <label className="space-y-1">
            <span className="label !mb-0">Nome do empréstimo</span>
            <input
              className="input"
              placeholder="ex.: Crédito automóvel"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </label>
          <label className="space-y-1">
            <span className="label !mb-0">Montante total</span>
            <input
              className="input"
              type="number"
              min="0"
              step="0.01"
              placeholder="0.00"
              value={totalAmount}
              onChange={(event) => setTotalAmount(event.target.value)}
              required
            />
          </label>
          <div className="space-y-1">
            <span className="label !mb-0">Conta</span>
            <PrettySelect aria-label="Conta"
              value={accountId}
              onChange={setAccountId}
              options={accountOptions}
              placeholder="Escolha a conta"
            />
          </div>
          <p className="text-xs text-slate-500">
            Os pagamentos são registados através de transações de despesa normais, com categorias marcadas como afetando empréstimos.
          </p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-3">
            <button
              type="button"
              className="btn btn-ghost border border-slate-200"
              onClick={() => {
                setIsCreateOpen(false);
                setErrorMessage(null);
              }}
            >
              Cancelar
            </button>
            <button className="btn btn-primary" type="submit" disabled={isSaving}>
              {isSaving ? "A guardar..." : "Criar empréstimo"}
            </button>
          </div>
        </form>
      </AppDialog>

      <AppDialog
        open={Boolean(editingLoan)}
        onClose={() => setEditingLoan(null)}
        title="Editar empréstimo"
        subtitle={editingLoan?.name ?? "Empréstimo"}
      >
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!editingLoan) return;
            void (async () => {
              await editLoan(editingLoan.id, editingLoanName, editingLoanTotal, editingLoanRemaining);
              setEditingLoan(null);
            })();
          }}
        >
          <label className="space-y-1">
            <span className="text-xs font-medium text-slate-600">Nome</span>
            <input
              className="input"
              value={editingLoanName}
              onChange={(event) => setEditingLoanName(event.target.value)}
              required
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-medium text-slate-600">Montante total</span>
            <input
              className="input"
              type="number"
              step="0.01"
              value={editingLoanTotal}
              onChange={(event) => setEditingLoanTotal(event.target.value)}
              required
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-medium text-slate-600">Montante em falta</span>
            <input
              className="input"
              type="number"
              step="0.01"
              value={editingLoanRemaining}
              onChange={(event) => setEditingLoanRemaining(event.target.value)}
              required
            />
          </label>
          <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-3">
            <button type="button" className="btn btn-ghost border border-slate-200" onClick={() => setEditingLoan(null)}>
              Cancelar
            </button>
            <button type="submit" className="btn btn-primary">
              Guardar alterações
            </button>
          </div>
        </form>
      </AppDialog>

      <ConfirmDialog
        open={Boolean(deletingLoan)}
        title="Eliminar empréstimo"
        description={`Eliminar "${deletingLoan?.name ?? "este empréstimo"}"?`}
        confirmLabel="Eliminar empréstimo"
        destructive
        onClose={() => setDeletingLoan(null)}
        onConfirm={() => {
          if (!deletingLoan) return;
          void (async () => {
            const deleted = await deleteLoan(deletingLoan.id);
            if (deleted && activeLoanId === deletingLoan.id) setActiveLoanId(null);
            setDeletingLoan(null);
          })();
        }}
      />
    </div>
  );
}
