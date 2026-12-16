"use client";

import { useMemo, useState } from "react";
import useSWR from "swr";
import { AppDialog, ConfirmDialog } from "@/components/AppDialog";
import { AppNav } from "@/components/AppNav";
import { EntityPopover } from "@/components/EntityPopover";
import { useAppState } from "@/context/AppState";
import { fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";
import { fetchAllPages } from "@/lib/fetch-all-pages";
import {
  calculateTotalReceived,
  sumFinancialTransactions,
} from "@/lib/financial-totals";
import { canDeleteAccount, canRenameAccount } from "@/lib/authz-policy";
import { formatEur } from "@/lib/format";
import { supabaseBrowser } from "@/lib/supabase-browser";

const TRANSACTIONS_PAGE_SIZE = 100;

type FamilyUser = {
  id: string;
  user_id: string | null;
  name: string;
  role: "owner" | "member" | null;
  kind?: "human" | "system" | null;
};

type Account = {
  id: string;
  name: string;
  balance: number;
  visible_user_ids?: string[];
  owner_user_ids?: string[];
};

type Transaction = {
  id: string;
  bank_account_id: string;
  amount: number;
  type: "income" | "expense" | "transfer";
  transfer_side?: "source" | "dest" | null;
  goal_move_type?: "allocate" | "release" | "spend" | null;
  balance_after?: number | null;
  description: string | null;
  date: string | null;
  category?: { id: string; name: string } | null;
  member?: { id: string; name: string } | null;
};

export default function AccountsPage() {
  const { user, selectedFamily, selectedAccount, setSelectedAccount, accounts, refresh, isAccountsLoading } = useAppState();
  const supabase = supabaseBrowser();
  const [createError, setCreateError] = useState<string | null>(null);
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [editingAccountName, setEditingAccountName] = useState("");
  const [deletingAccount, setDeletingAccount] = useState<Account | null>(null);

  const { data: familyUsersData } = useSWR(
    selectedFamily ? `family-users:${selectedFamily.id}` : null,
    async () => {
      const headers = await getClientAuthHeaders();
      return fetchClientJson<{ members: FamilyUser[] }>(
        `/api/family-members?familyId=${encodeURIComponent(selectedFamily!.id)}`,
        { method: "GET", headers }
      );
    },
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  const { data: transactionsData, error: transactionsError, isLoading: isTransactionsLoading } = useSWR(
    selectedFamily ? `account-transactions:${selectedFamily.id}` : null,
    async () => {
      const headers = await getClientAuthHeaders();
      const transactions = await fetchAllPages<Transaction>(async (page) => {
        const response = await fetchClientJson<{ transactions: Transaction[]; pageSize: number }>(
          `/api/transactions?familyId=${encodeURIComponent(selectedFamily!.id)}&page=${page}&pageSize=${TRANSACTIONS_PAGE_SIZE}`,
          { method: "GET", headers }
        );
        return { items: response.transactions, pageSize: response.pageSize };
      });
      return { transactions };
    },
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  const realUsers = useMemo(
    () => (familyUsersData?.members ?? []).filter((member) => Boolean(member.user_id)),
    [familyUsersData?.members]
  );

  const activeAccount = useMemo(
    () => (accounts.find((account) => account.id === activeAccountId) as Account | undefined) ?? null,
    [accounts, activeAccountId]
  );

  const accountTransactions = useMemo(() => {
    if (!activeAccount) return [];
    return (transactionsData?.transactions ?? []).filter((transaction) => transaction.bank_account_id === activeAccount.id);
  }, [transactionsData?.transactions, activeAccount]);

  const accountMovementTotals = useMemo(
    () => sumFinancialTransactions(accountTransactions),
    [accountTransactions]
  );
  const accountTotalReceived = calculateTotalReceived(accountMovementTotals);
  const accountTotalSpent = accountMovementTotals.spent;

  const createAccount = async (formData: FormData) => {
    if (!selectedFamily) return;
    setCreateError(null);
    const name = String(formData.get("name") || "Conta");
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token;

      const response = await fetch("/api/bank-accounts", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ familyId: selectedFamily.id, name }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setCreateError(payload.error ?? "Não foi possível criar a conta.");
        return;
      }

      refresh();
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : "Não foi possível criar a conta.");
    }
  };

  // Balances are not shown in the app (they stay in the data and the API): the dialog only renames.
  const editAccount = async (accountId: string, name: string) => {
    if (!name.trim()) return;
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token;

      const response = await fetch("/api/bank-accounts", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ accountId, name: name.trim() }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setCreateError(payload.error ?? "Não foi possível atualizar a conta.");
        return;
      }
      refresh();
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : "Não foi possível atualizar a conta.");
    }
  };

  const saveVisibility = async (accountId: string, visibleUserIds: string[], ownerUserIds: string[]) => {
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token;

      const response = await fetch("/api/bank-accounts", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ accountId, visible_user_ids: visibleUserIds, owner_user_ids: ownerUserIds }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setCreateError(payload.error ?? "Não foi possível atualizar a visibilidade da conta.");
        return;
      }
      refresh();
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : "Não foi possível atualizar a visibilidade da conta.");
    }
  };

  const deleteAccount = async (accountId: string) => {
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token;

      const response = await fetch("/api/bank-accounts", {
        method: "DELETE",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ accountId }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setCreateError(payload.error ?? "Não foi possível eliminar a conta.");
        return false;
      }
      if (selectedAccount?.id === accountId) {
        setSelectedAccount(null);
      }
      refresh();
      return true;
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : "Não foi possível eliminar a conta.");
      return false;
    }
  };

  return (
    <div className="min-h-screen app-shell">
      <AppNav />
      <main className="app-main page-accounts max-w-5xl space-y-8">
        <div className="page-header">
          <div>
            <p className="page-kicker">Contas</p>
            <h1 className="page-title">{selectedFamily?.name || "Selecione uma família"}</h1>
            <p className="page-subtitle">Contas e acesso de cada membro numa só vista.</p>
          </div>
        </div>

        {!selectedFamily && <div className="card p-4">Escolha primeiro uma família.</div>}

        {selectedFamily && (
          <>
            <form action={createAccount} className="card editorial-form max-w-3xl space-y-3 p-4">
              <p className="text-sm text-slate-600">Criar conta</p>
              <div className="flex flex-col gap-3 md:flex-row md:items-start">
                <input aria-label="Nome da conta" name="name" className="input md:flex-[2]" placeholder="Nome da conta" required />
                <button className="btn btn-primary w-fit flex-none">Criar</button>
              </div>
              {createError && <p className="text-sm text-red-600">{createError}</p>}
              {transactionsError && (
                <p className="text-sm text-red-600">Não foi possível carregar as transações: {transactionsError.message}</p>
              )}
            </form>

            <section className="ledger-selector-list space-y-3">
              {accounts.map((account) => {
                const currentAccount = account as Account;
                return (
                  <button
                    key={currentAccount.id}
                    className={`card flex w-full items-center justify-between px-4 py-3 text-left transition-colors hover:border-emerald-300 ${
                      selectedAccount?.id === currentAccount.id ? "border-emerald-500" : ""
                    }`}
                    onClick={() => {
                      setActiveAccountId(currentAccount.id);
                    }}
                    type="button"
                  >
                    <div>
                      <p className="text-sm text-slate-500">Conta bancária</p>
                      <p className="text-lg font-semibold">{currentAccount.name}</p>
                      {selectedAccount?.id === currentAccount.id && (
                        <p className="mt-0.5 text-xs font-medium text-emerald-700">Conta principal</p>
                      )}
                    </div>
                  </button>
                );
              })}

              {isAccountsLoading && <div className="card p-4">A carregar contas...</div>}
              {!isAccountsLoading && !accounts.length && <div className="card p-4">Ainda não há contas.</div>}
            </section>
          </>
        )}
      </main>

      {activeAccount && (
        <EntityPopover
          title={activeAccount.name}
          subtitle="Conta bancária"
          onClose={() => setActiveAccountId(null)}
        >
          {(() => {
            const visibleUserIds = activeAccount.visible_user_ids?.length
              ? activeAccount.visible_user_ids
              : realUsers
                  .map((member) => member.user_id)
                  .filter((userId): userId is string => Boolean(userId));
            const ownerUserIds = activeAccount.owner_user_ids?.length ? activeAccount.owner_user_ids : visibleUserIds.slice(0, 1);
            const canManageAccess = ownerUserIds.includes(user?.id ?? "");
            const policyInput = {
              familyRole: (realUsers.find((member) => member.user_id === user?.id)?.role ?? "member") as "owner" | "member",
              accountOwnerIds: ownerUserIds,
              accountVisibleIds: visibleUserIds,
              userId: user?.id ?? "",
              kind: realUsers.find((member) => member.user_id === user?.id)?.kind ?? null,
            };
            const canDelete = canDeleteAccount(policyInput);
            const canRename = canRenameAccount(policyInput);

            return (
              <>
                <section className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border border-slate-200 p-3">
                    <p className="text-xs text-slate-500">Total recebido</p>
                    <p className="text-lg font-semibold">{formatEur(accountTotalReceived)}</p>
                    <p className="text-[11px] text-slate-500">receitas - transferências enviadas + transferências recebidas + libertações de poupanças</p>
                  </div>
                  <div className="rounded-xl border border-slate-200 p-3">
                    <p className="text-xs text-slate-500">Total gasto</p>
                    <p className="text-lg font-semibold text-red-600">{formatEur(accountTotalSpent)}</p>
                  </div>
                </section>

                <section className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={selectedAccount?.id === activeAccount.id}
                      onChange={(event) => {
                        if (event.target.checked) setSelectedAccount(activeAccount);
                      }}
                    />
                    Conta principal
                  </label>
                  {canRename && (
                  <button
                    className="btn btn-ghost border border-slate-200"
                    type="button"
                    onClick={() => {
                      setEditingAccount(activeAccount);
                      setEditingAccountName(activeAccount.name);
                    }}
                  >
                    Editar nome
                  </button>
                  )}
                  {canDelete && (
                  <button
                    className="btn btn-ghost border border-red-200 text-red-600 hover:bg-red-50"
                    type="button"
                    onClick={() => {
                      setDeletingAccount(activeAccount);
                    }}
                  >
                    Eliminar conta
                  </button>
                  )}
                </section>

                {realUsers.length > 1 && (
                  <section className="space-y-3 rounded-xl border border-slate-200 p-3">
                    <div>
                      <p className="text-sm font-medium text-slate-700">Visibilidade da conta</p>
                      <p className="text-xs text-slate-500">As contas novas começam visíveis apenas para o proprietário.</p>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {realUsers.map((member) => {
                        const userId = member.user_id as string;
                        const isVisible = visibleUserIds.includes(userId);
                        return (
                          <label key={`${member.id}-visibility`} className="flex items-center gap-2 text-sm text-slate-700">
                            <input
                              type="checkbox"
                              disabled={!canManageAccess}
                              checked={isVisible}
                              onChange={() => {
                                const nextVisible = isVisible
                                  ? visibleUserIds.filter((id) => id !== userId)
                                  : [...visibleUserIds, userId];
                                const nextOwners = isVisible
                                  ? ownerUserIds.filter((id) => id !== userId)
                                  : ownerUserIds;

                                if (!nextVisible.length) {
                                  setCreateError("Pelo menos um utilizador tem de ter acesso à conta.");
                                  return;
                                }
                                if (!nextOwners.length) {
                                  setCreateError("É necessário pelo menos um proprietário da conta.");
                                  return;
                                }

                                void saveVisibility(activeAccount.id, nextVisible, nextOwners);
                              }}
                            />
                            {member.name}
                          </label>
                        );
                      })}
                    </div>

                    <div>
                      <p className="text-sm font-medium text-slate-700">Proprietários da conta</p>
                      <p className="text-xs text-slate-500">Só os proprietários podem alterar a visibilidade e os proprietários.</p>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {realUsers.map((member) => {
                        const userId = member.user_id as string;
                        const isOwner = ownerUserIds.includes(userId);
                        return (
                          <label key={`${member.id}-owner`} className="flex items-center gap-2 text-sm text-slate-700">
                            <input
                              type="checkbox"
                              disabled={!canManageAccess}
                              checked={isOwner}
                              onChange={() => {
                                const nextOwners = isOwner
                                  ? ownerUserIds.filter((id) => id !== userId)
                                  : [...ownerUserIds, userId];
                                const nextVisible = visibleUserIds.includes(userId)
                                  ? visibleUserIds
                                  : [...visibleUserIds, userId];

                                if (!nextOwners.length) {
                                  setCreateError("É necessário pelo menos um proprietário da conta.");
                                  return;
                                }

                                void saveVisibility(activeAccount.id, nextVisible, nextOwners);
                              }}
                            />
                            {member.name}
                          </label>
                        );
                      })}
                    </div>

                    {!canManageAccess && (
                      <p className="text-xs text-slate-500">Não é proprietário desta conta, por isso as definições são só de leitura.</p>
                    )}
                  </section>
                )}

                <section className="space-y-3">
                  <h3 className="text-lg font-semibold">Transações anteriores</h3>
                  {isTransactionsLoading && <div className="card p-3 text-sm text-slate-500">A carregar transações...</div>}
                  {!isTransactionsLoading && !accountTransactions.length && (
                    <div className="card p-3 text-sm text-slate-500">Ainda não há transações nesta conta.</div>
                  )}
                  {!!accountTransactions.length && (
                    <ul className="card divide-y divide-slate-200 px-4">
                      {accountTransactions.slice(0, 25).map((transaction) => (
                        <li key={transaction.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                          <div>
                            <p className="font-medium text-slate-900">
                              {transaction.category?.name ?? (transaction.type === "transfer" ? "Transferência" : "Sem categoria")}
                            </p>
                            <p className="text-sm text-slate-600">{transaction.description || "Sem descrição"}</p>
                            <p className="text-xs text-slate-500">
                              {transaction.date ?? "Sem data"} · {transaction.member?.name ?? "Sem atribuição"}
                            </p>
                          </div>
                          <div className="sm:text-right">
                            <p
                              className={`font-semibold ${
                                transaction.type === "income"
                                  ? "text-emerald-700"
                                  : transaction.type === "expense"
                                    ? "text-red-600"
                                    : "text-slate-700"
                              }`}
                            >
                              {transaction.type === "income" ? "+" : transaction.type === "expense" ? "-" : ""}
                              {formatEur(Number(transaction.amount ?? 0))}
                            </p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </>
            );
          })()}
        </EntityPopover>
      )}

      <AppDialog
        open={Boolean(editingAccount)}
        onClose={() => setEditingAccount(null)}
        title="Editar conta bancária"
        subtitle="Definições da conta"
      >
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!editingAccount) return;
            void (async () => {
              await editAccount(editingAccount.id, editingAccountName);
              setEditingAccount(null);
            })();
          }}
        >
          <label className="space-y-1">
            <span className="text-xs font-medium text-slate-600">Nome da conta</span>
            <input
              className="input"
              value={editingAccountName}
              onChange={(event) => setEditingAccountName(event.target.value)}
              placeholder="Nome da conta"
              required
            />
          </label>
          <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-3">
            <button type="button" className="btn btn-ghost border border-slate-200" onClick={() => setEditingAccount(null)}>
              Cancelar
            </button>
            <button type="submit" className="btn btn-primary">
              Guardar alterações
            </button>
          </div>
        </form>
      </AppDialog>

      <ConfirmDialog
        open={Boolean(deletingAccount)}
        title="Eliminar conta"
        description={`Eliminar "${deletingAccount?.name ?? "esta conta"}"? Esta ação não pode ser anulada.`}
        confirmLabel="Eliminar conta"
        destructive
        onClose={() => setDeletingAccount(null)}
        onConfirm={() => {
          if (!deletingAccount) return;
          void (async () => {
            const deleted = await deleteAccount(deletingAccount.id);
            if (deleted && activeAccountId === deletingAccount.id) setActiveAccountId(null);
            setDeletingAccount(null);
          })();
        }}
      />
    </div>
  );
}
