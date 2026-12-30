"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import { AppDialog, ConfirmDialog } from "@/components/AppDialog";
import { AppNav } from "@/components/AppNav";
import { CsvImportDialog } from "@/components/CsvImportDialog";
import { PrettySelect } from "@/components/PrettySelect";
import { useAppState } from "@/context/AppState";
import { resolveCategoryColor } from "@/lib/category-color";
import { fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";
import { formatEur } from "@/lib/format";
import { canEditCategory, categoriesForTransaction, categoryNeedsLoan } from "@/lib/transaction-edit";

type TxnType = "income" | "expense" | "transfer";
type FlowFilter = "all" | "in" | "out";
type Member = { id: string; name: string };
type Account = { id: string; name: string; is_shared?: boolean; member_ids?: string[] };
type Category = { id: string; name: string; type: TxnType; affects_loan?: boolean; color?: string | null };
type Transaction = {
  id: string;
  bank_account_id: string;
  assigned_to: string | null;
  member_ids?: string[];
  member_label?: string | null;
  amount: number;
  type: TxnType;
  transfer_side?: "source" | "dest" | null;
  category_id: string | null;
  description: string | null;
  date: string | null;
  member?: { id: string; name: string } | null;
  bank_account?: { id: string; name: string } | null;
  category?: { id: string; name: string; type: string; affects_loan?: boolean; color?: string | null } | null;
  loan?: { id: string; name: string } | null;
  goal_move_type?: "allocate" | "release" | "spend" | null;
  /** SQL 31: an ordinary expense paid with savings (outside the monthly fixed amounts). */
  paid_from_savings?: boolean;
};

/** Only a normal expense (not a transfer nor a goal movement) can be marked as paid with savings. */
const canMarkPaidFromSavings = (transaction: Transaction) => transaction.type === "expense" && !transaction.goal_move_type;

type TransactionsPayload = {
  transactions: Transaction[];
  members: Member[];
  accounts: Account[];
  categories: Category[];
  loans: Array<{ id: string; name: string }>;
};

const buildQuery = ({
  familyId,
  accountId,
  memberId,
  categoryId,
  dateFrom,
  dateTo,
}: {
  familyId: string;
  accountId?: string;
  memberId?: string;
  categoryId?: string;
  dateFrom?: string;
  dateTo?: string;
}) => {
  const params = new URLSearchParams();
  params.set("familyId", familyId);
  params.set("page", "1");
  params.set("pageSize", "200");
  if (accountId) params.set("accountId", accountId);
  if (memberId) params.set("memberId", memberId);
  if (categoryId) params.set("categoryId", categoryId);
  if (dateFrom) params.set("dateFrom", dateFrom);
  if (dateTo) params.set("dateTo", dateTo);
  return params.toString();
};

const inferActivityFlow = (transaction: Transaction): FlowFilter | null => {
  if (transaction.type === "income") return "in";
  if (transaction.type === "expense") return "out";
  if (transaction.goal_move_type === "release") return "in";
  if (transaction.goal_move_type === "allocate" || transaction.goal_move_type === "spend") return "out";
  if (transaction.transfer_side === "dest") return "in";
  if (transaction.transfer_side === "source") return "out";
  return null;
};

const exportTransactionsToXls = (transactions: Transaction[]) => {
  const headers = [
    "Data",
    "Tipo",
    "Categoria",
    "Membro",
    "Conta",
    "Montante",
    "Descrição",
    "Empréstimo",
  ];
  const rows = transactions.map((transaction) => [
    transaction.date ?? "",
    transaction.type,
    transaction.category?.name ?? (transaction.type === "transfer" ? "Transferência" : "Sem categoria"),
    transaction.member?.name ?? "Sem atribuição",
    transaction.bank_account?.name ?? "",
    transaction.amount.toFixed(2),
    transaction.description ?? "",
    transaction.loan?.name ?? "",
  ]);

  const escapeCell = (value: string) =>
    value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");

  const html = `
    <table>
      <thead>
        <tr>${headers.map((header) => `<th>${escapeCell(header)}</th>`).join("")}</tr>
      </thead>
      <tbody>
        ${rows
          .map((row) => `<tr>${row.map((cell) => `<td>${escapeCell(cell)}</td>`).join("")}</tr>`)
          .join("")}
      </tbody>
    </table>
  `;

  const blob = new Blob([`\ufeff${html}`], { type: "application/vnd.ms-excel" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `transactions-${new Date().toISOString().slice(0, 10)}.xls`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

const monthBounds = (reference = new Date()) => {
  const year = reference.getFullYear();
  const month = reference.getMonth();
  const pad = (value: number) => String(value).padStart(2, "0");
  const last = new Date(year, month + 1, 0).getDate();
  return { from: `${year}-${pad(month + 1)}-01`, to: `${year}-${pad(month + 1)}-${pad(last)}` };
};

export default function TransactionsPage() {
  const { selectedFamily, selectedAccount } = useAppState();
  const [filterAccountId, setFilterAccountId] = useState("");
  const [filterMemberId, setFilterMemberId] = useState("");
  const [filterCategoryId, setFilterCategoryId] = useState("");
  const [flowFilter, setFlowFilter] = useState<FlowFilter>("all");
  const [filterDateFrom, setFilterDateFrom] = useState("");
  const [filterDateTo, setFilterDateTo] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null);
  const [editingAmount, setEditingAmount] = useState("");
  const [editingDescription, setEditingDescription] = useState("");
  const [editingDate, setEditingDate] = useState(new Date().toISOString().slice(0, 10));
  const [editingAccountId, setEditingAccountId] = useState("");
  const [editingPaidFromSavings, setEditingPaidFromSavings] = useState(false);
  const [editingCategoryId, setEditingCategoryId] = useState("");
  const [editingLoanId, setEditingLoanId] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [deletingTransactionId, setDeletingTransactionId] = useState<string | null>(null);

  useEffect(() => {
    const next = !selectedFamily?.id ? "" : selectedAccount?.id ?? "";
    queueMicrotask(() => {
      setFilterAccountId(next);
    });
  }, [selectedFamily?.id, selectedAccount?.id]);

  const query = useMemo(() => {
    if (!selectedFamily) return null;
    return buildQuery({
      familyId: selectedFamily.id,
      accountId: filterAccountId || undefined,
      memberId: filterMemberId || undefined,
      categoryId: filterCategoryId || undefined,
      dateFrom: filterDateFrom || undefined,
      dateTo: filterDateTo || undefined,
    });
  }, [selectedFamily, filterAccountId, filterMemberId, filterCategoryId, filterDateFrom, filterDateTo]);

  const { data, error, mutate, isLoading } = useSWR(
    query ? `transactions:${query}` : null,
    async () => {
      const headers = await getClientAuthHeaders();
      return fetchClientJson<TransactionsPayload>(`/api/transactions?${query}`, {
        method: "GET",
        headers,
      });
    },
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  // T601: CSV export of the visible transactions of the chosen period (both dates, else the current month).
  const exportCsv = async () => {
    if (!selectedFamily || exportingCsv) return;
    const range = filterDateFrom && filterDateTo ? { from: filterDateFrom, to: filterDateTo } : monthBounds();
    const params = new URLSearchParams({ familyId: selectedFamily.id, from: range.from, to: range.to });
    if (filterAccountId) params.set("account_id", filterAccountId);
    setExportingCsv(true);
    setActionError(null);
    try {
      const headers = await getClientAuthHeaders();
      const response = await fetch(`/api/transactions/export?${params.toString()}`, {
        headers,
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? "Não foi possível exportar o CSV.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `homefund-${range.from}-${range.to}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (exportError) {
      setActionError(exportError instanceof Error ? exportError.message : "Não foi possível exportar o CSV.");
    } finally {
      setExportingCsv(false);
    }
  };

  const accountOptions = useMemo(
    () => [
      { value: "", label: "Todas as contas" },
      ...(data?.accounts ?? []).map((account) => ({ value: account.id, label: account.name })),
    ],
    [data?.accounts]
  );
  const memberOptions = useMemo(
    () => [
      { value: "", label: "Todos os membros" },
      ...(data?.members ?? []).map((member) => ({ value: member.id, label: member.name })),
    ],
    [data?.members]
  );
  const categoryOptions = useMemo(
    () => [
      { value: "", label: "Todas as categorias" },
      ...(data?.categories ?? []).map((category) => ({
        value: category.id,
        label: category.name,
        color: resolveCategoryColor(category.color, category.name),
      })),
    ],
    [data?.categories]
  );
  const editAccountOptions = useMemo(
    () => (data?.accounts ?? []).map((account) => ({ value: account.id, label: account.name })),
    [data?.accounts]
  );
  const editCategoryOptions = useMemo(() => {
    if (!editingTransaction) return [];
    return [
      { value: "", label: "Sem categoria" },
      ...categoriesForTransaction(data?.categories ?? [], editingTransaction).map((category) => ({
        value: category.id,
        label: category.name,
        color: resolveCategoryColor(category.color, category.name),
      })),
    ];
  }, [data?.categories, editingTransaction]);
  const editingCategory = useMemo(
    () => (data?.categories ?? []).find((category) => category.id === editingCategoryId) ?? null,
    [data?.categories, editingCategoryId]
  );
  const editNeedsLoan = Boolean(
    editingTransaction && canEditCategory(editingTransaction) && categoryNeedsLoan(editingCategory, editingTransaction.type)
  );
  const editLoanOptions = useMemo(
    () => (data?.loans ?? []).map((loan) => ({ value: loan.id, label: loan.name })),
    [data?.loans]
  );
  const visibleTransactions = useMemo(() => {
    const transactions = data?.transactions ?? [];
    if (flowFilter === "all") return transactions;
    return transactions.filter((transaction) => inferActivityFlow(transaction) === flowFilter);
  }, [data?.transactions, flowFilter]);

  /** Returns an error message (shown inside the dialog) or null on success. */
  const editTransaction = async (
    transactionId: string,
    nextAmount: number,
    nextDescription: string,
    nextDate: string,
    nextAccountId: string,
    nextPaidFromSavings: boolean | undefined,
    categoryPatch: { category_id?: string | null; loan_id?: string | null }
  ): Promise<string | null> => {
    try {
      const headers = await getClientAuthHeaders();
      await fetchClientJson<{ transaction: Transaction }>("/api/transactions", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify({
          transactionId,
          amount: nextAmount,
          description: nextDescription || null,
          date: nextDate,
          // No member fields: the server keeps the members already on the transaction.
          bank_account_id: nextAccountId,
          ...(nextPaidFromSavings === undefined ? {} : { paid_from_savings: nextPaidFromSavings }),
          ...categoryPatch,
        }),
      });
      await mutate();
      await globalMutate((key) => typeof key === "string" && /^(goals:|loans:|dashboard|close:|accounts:|account-transactions:)/.test(key));
      return null;
    } catch (updateError) {
      return updateError instanceof Error ? updateError.message : "Não foi possível atualizar a transação.";
    }
  };

  const deleteTransaction = async (transactionId: string) => {
    try {
      const headers = await getClientAuthHeaders();
      await fetchClientJson<{ success: true }>("/api/transactions", {
        method: "DELETE",
        headers: {
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify({ transactionId }),
      });
      await mutate();
      await globalMutate((key) => typeof key === "string" && /^(goals:|loans:|dashboard|close:|accounts:|account-transactions:)/.test(key));
    } catch (deleteError) {
      setActionError(deleteError instanceof Error ? deleteError.message : "Não foi possível eliminar a transação.");
    }
  };

  if (!selectedFamily) {
    return (
      <div className="min-h-screen app-shell">
        <AppNav />
        <main className="app-main max-w-5xl">
          <div className="empty-state">Selecione primeiro uma família.</div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen app-shell">
      <AppNav />
      <main className="app-main page-transactions max-w-5xl space-y-8">
        <div className="page-header">
          <div>
            <p className="page-kicker">Movimentos</p>
            <h1 className="page-title">{selectedFamily.name}</h1>
            <p className="page-subtitle">Reveja as transações, filtre rapidamente, importe um CSV e exporte a lista atual.</p>
          </div>
        </div>

        {(error || actionError) && (
          <div className="status-banner status-banner-error">
            {error ? `Não foi possível carregar as transações: ${error.message}` : actionError}
          </div>
        )}

        <section className="card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Lista de movimentos</h2>
            <div className="flex flex-wrap gap-2">
              <Link href="/dashboard" className="btn btn-ghost">
                Adicionar a partir do painel
              </Link>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setImportOpen(true)}
                disabled={!selectedFamily || !(data?.accounts ?? []).length}
              >
                Importar CSV
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => void exportCsv()}
                disabled={!selectedFamily || exportingCsv}
                title="Exporta o período indicado em «De» e «Até» (sem datas, o mês atual)"
              >
                {exportingCsv ? "A exportar…" : "Exportar CSV"}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => exportTransactionsToXls(visibleTransactions)}
                disabled={!visibleTransactions.length}
              >
                Exportar .xls
              </button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Fluxo</span>
              {[
                { id: "all", label: "Todos" },
                { id: "in", label: "Entradas" },
                { id: "out", label: "Saídas" },
              ].map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className={`chip-toggle ${
                    flowFilter === option.id
                      ? "bg-sky-700 text-white border-sky-700"
                      : ""
                  }`}
                  data-active={flowFilter === option.id}
                  onClick={() => setFlowFilter(option.id as FlowFilter)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <PrettySelect aria-label="Filtrar por conta"
              value={filterAccountId}
              onChange={setFilterAccountId}
              options={accountOptions}
              placeholder="Todas as contas"
            />
            <PrettySelect aria-label="Filtrar por membro"
              value={filterMemberId}
              onChange={setFilterMemberId}
              options={memberOptions}
              placeholder="Todos os membros"
            />
            <PrettySelect aria-label="Filtrar por categoria"
              value={filterCategoryId}
              onChange={setFilterCategoryId}
              options={categoryOptions}
              placeholder="Todas as categorias"
            />
            <label className="space-y-1">
              <span className="label !mb-0">De</span>
              <input className="input" type="date" value={filterDateFrom} onChange={(event) => setFilterDateFrom(event.target.value)} />
            </label>
            <label className="space-y-1">
              <span className="label !mb-0">Até</span>
              <input className="input" type="date" value={filterDateTo} onChange={(event) => setFilterDateTo(event.target.value)} />
            </label>
            <button
              type="button"
              className="btn btn-ghost self-end"
              onClick={() => {
                setFilterAccountId("");
                setFilterMemberId("");
                setFilterCategoryId("");
                setFlowFilter("all");
                setFilterDateFrom("");
                setFilterDateTo("");
              }}
            >
              Limpar filtros
            </button>
          </div>
        </section>

        <section className="card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold">Movimentos recentes</h2>
          </div>
          {isLoading && <p className="loading-state">A carregar transações...</p>}
          {!isLoading && !visibleTransactions.length && (
            <p className="empty-state">Sem transações para os filtros selecionados.</p>
          )}
          <ul className="divide-y divide-slate-200">
            {visibleTransactions.map((transaction) => {
              const categoryName =
                transaction.category?.name ?? (transaction.type === "transfer" ? "Transferência" : "Sem categoria");
              const categoryColor = resolveCategoryColor(transaction.category?.color, categoryName);
              const activityFlow = inferActivityFlow(transaction);
              return (
                <li key={transaction.id} className="py-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="font-medium flex items-center gap-2">
                      <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: categoryColor }} />
                      {categoryName}
                    </p>
                    <p className="text-sm text-slate-600">{transaction.description || "Sem descrição"}</p>
                    <p className="text-xs text-slate-500">
                      {transaction.date} · {transaction.bank_account?.name} · {transaction.member?.name ?? "Sem atribuição"}
                    </p>
                    {transaction.loan?.name && (
                      <p className="text-xs text-amber-700">Afeta empréstimo: {transaction.loan.name}</p>
                    )}
                    {(transaction.paid_from_savings || transaction.goal_move_type === "spend") && (
                      <p className="text-xs font-medium text-[var(--foreground-soft)]">
                        Pago com poupanças (não conta nos valores fixos)
                      </p>
                    )}
                  </div>
                  <div className="space-y-2 sm:text-right">
                    <p
                      className={`font-semibold ${
                        activityFlow === "in"
                          ? "text-emerald-700"
                          : activityFlow === "out"
                            ? "text-red-600"
                            : "text-slate-700"
                      }`}
                    >
                      {activityFlow === "in" ? "+" : activityFlow === "out" ? "-" : "↔ "}
                      {formatEur(transaction.amount)}
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className="btn btn-ghost text-xs"
                        onClick={() => {
                          setEditingTransaction(transaction);
                          setEditingAmount(String(transaction.amount));
                          setEditingDescription(transaction.description ?? "");
                          setEditingDate(transaction.date ?? new Date().toISOString().slice(0, 10));
                          setEditingAccountId(transaction.bank_account_id ?? "");
                          setEditingPaidFromSavings(transaction.paid_from_savings === true);
                          setEditingCategoryId(transaction.category_id ?? "");
                          setEditingLoanId(transaction.loan?.id ?? "");
                          setEditError(null);
                        }}
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost text-xs text-red-600"
                        onClick={() => {
                          setDeletingTransactionId(transaction.id);
                        }}
                      >
                        Eliminar
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      </main>

      {importOpen && (
        <CsvImportDialog
          open={importOpen}
          onClose={() => setImportOpen(false)}
          familyId={selectedFamily.id}
          accounts={data?.accounts ?? []}
          categories={data?.categories ?? []}
          defaultAccountId={filterAccountId || selectedAccount?.id || ""}
          onImported={() => void mutate()}
        />
      )}

      <AppDialog
        open={Boolean(editingTransaction)}
        onClose={() => {
          setEditingTransaction(null);
        }}
        title="Editar transação"
        subtitle={editingTransaction?.category?.name ?? editingTransaction?.type ?? "Transação"}
      >
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!editingTransaction || editSaving) return;
            if (!editingAccountId) {
              setEditError("Selecione uma conta.");
              return;
            }
            const categoryPatch: { category_id?: string | null; loan_id?: string | null } = {};
            if (canEditCategory(editingTransaction)) {
              if (editingCategoryId !== (editingTransaction.category_id ?? "")) {
                categoryPatch.category_id = editingCategoryId || null;
              }
              if (!editNeedsLoan && editingTransaction.loan?.id) categoryPatch.loan_id = null;
              if (editNeedsLoan) {
                if (!editingLoanId) {
                  setEditError("Esta categoria afeta o saldo de um empréstimo. Selecione o empréstimo a aplicar.");
                  return;
                }
                if (editingLoanId !== (editingTransaction.loan?.id ?? "")) categoryPatch.loan_id = editingLoanId;
              }
            }
            setEditError(null);
            setEditSaving(true);
            void (async () => {
              const failure = await editTransaction(
                editingTransaction.id,
                Number(editingAmount),
                editingDescription,
                editingDate,
                editingAccountId,
                canMarkPaidFromSavings(editingTransaction) ? editingPaidFromSavings : undefined,
                categoryPatch
              );
              setEditSaving(false);
              if (failure) {
                setEditError(failure);
                return;
              }
              setEditingTransaction(null);
            })();
          }}
        >
          {editingTransaction && canEditCategory(editingTransaction) && (
            <div className="space-y-1">
              <span className="text-xs font-medium text-slate-600">Categoria</span>
              <PrettySelect aria-label="Categoria"
                value={editingCategoryId}
                onChange={setEditingCategoryId}
                options={editCategoryOptions}
                placeholder="Sem categoria"
              />
            </div>
          )}
          {editNeedsLoan && (
            <div className="space-y-1">
              <span className="text-xs font-medium text-slate-600">Empréstimo</span>
              <PrettySelect aria-label="Empréstimo"
                value={editingLoanId}
                onChange={setEditingLoanId}
                options={editLoanOptions}
                placeholder={editLoanOptions.length ? "Selecione o empréstimo" : "Sem empréstimos"}
                disabled={!editLoanOptions.length}
              />
            </div>
          )}
          {editingTransaction?.goal_move_type === "spend" && <p className="rounded-xl border border-[var(--border)] p-3 text-xs text-[var(--foreground-muted)]">
            O montante é ajustado na poupança e na conta. Se existir um empréstimo ligado, o seu saldo também é recalculado.
          </p>}
          {editingTransaction?.goal_move_type && editingTransaction.goal_move_type !== "spend" && (
            <p className="rounded-xl border border-[var(--border)] p-3 text-xs text-[var(--foreground-muted)]">
              A categoria dos movimentos de poupança não pode ser alterada aqui.
            </p>
          )}
          <label className="space-y-1">
            <span className="text-xs font-medium text-slate-600">Conta</span>
            <PrettySelect aria-label="Conta"
              value={editingAccountId}
              onChange={setEditingAccountId}
              options={editAccountOptions}
              disabled={editingTransaction?.goal_move_type === "spend"}
              placeholder="Selecione a conta"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-medium text-slate-600">Montante</span>
            <input
              className="input"
              type="number"
              step="0.01"
              value={editingAmount}
              onChange={(event) => setEditingAmount(event.target.value)}
              required
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-medium text-slate-600">Data</span>
            <input
              className="input"
              type="date"
              value={editingDate}
              onChange={(event) => setEditingDate(event.target.value)}
              required
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-medium text-slate-600">Descrição</span>
            <input
              className="input"
              value={editingDescription}
              onChange={(event) => setEditingDescription(event.target.value)}
              placeholder="Descrição"
            />
          </label>
          {editingTransaction && canMarkPaidFromSavings(editingTransaction) && (
            <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-[var(--border)] p-3">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 flex-none"
                checked={editingPaidFromSavings}
                onChange={(event) => setEditingPaidFromSavings(event.target.checked)}
                aria-describedby="edit-paid-from-savings-hint"
              />
              <span className="space-y-0.5">
                <span className="block text-sm font-medium">Pago com poupanças (não conta nos valores fixos)</span>
                <span id="edit-paid-from-savings-hint" className="block text-xs text-[var(--foreground-muted)]">
                  Aparece no painel em «Pago com poupanças», fora da percentagem das categorias do mês.
                </span>
              </span>
            </label>
          )}
          {editError && (
            <p role="alert" className="status-banner status-banner-error">
              {editError}
            </p>
          )}
          <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-3">
            <button type="button" className="btn btn-ghost border border-slate-200" onClick={() => setEditingTransaction(null)}>
              Cancelar
            </button>
            <button type="submit" className="btn btn-primary" disabled={editSaving}>
              {editSaving ? "A guardar..." : "Guardar alterações"}
            </button>
          </div>
        </form>
      </AppDialog>

      <ConfirmDialog
        open={Boolean(deletingTransactionId)}
        title="Eliminar transação"
        description={data?.transactions.find((t) => t.id === deletingTransactionId)?.goal_move_type === "spend"
          ? "Eliminar esta despesa devolve o montante à poupança e à conta. Se existir um empréstimo ligado, a redução aplicada à dívida também é reposta."
          : "Eliminar esta transação? Esta ação não pode ser anulada."}
        confirmLabel="Eliminar transação"
        destructive
        onClose={() => setDeletingTransactionId(null)}
        onConfirm={() => {
          if (!deletingTransactionId) return;
          void (async () => {
            await deleteTransaction(deletingTransactionId);
            setDeletingTransactionId(null);
          })();
        }}
      />
    </div>
  );
}
