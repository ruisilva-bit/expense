"use client";

import { useState } from "react";
import useSWR from "swr";
import { AppDialog, ConfirmDialog } from "@/components/AppDialog";
import { AppNav } from "@/components/AppNav";
import { BudgetBar } from "@/components/BudgetBar";
import { PrettySelect } from "@/components/PrettySelect";
import { useAppState } from "@/context/AppState";
import { resolveCategoryColor } from "@/lib/category-color";
import { fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";

type BudgetsPayload = {
  month: string;
  can_edit: boolean;
  budgets: Array<{ id: string; category_id: string; monthly_amount: number }>;
  spend: Array<{ category_id: string; spent: number }>;
};

type CategoryType = "income" | "expense" | "transfer";
type Category = {
  id: string;
  family_id: string;
  name: string;
  type: CategoryType;
  affects_loan: boolean;
  color?: string | null;
};

export default function CategoriesPage() {
  const { selectedFamily } = useAppState();
  const [name, setName] = useState("");
  const [type, setType] = useState<CategoryType>("expense");
  const [affectsLoan, setAffectsLoan] = useState(false);
  const [color, setColor] = useState("#0ea5e9");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [editingName, setEditingName] = useState("");
  const [editingType, setEditingType] = useState<CategoryType>("expense");
  const [editingAffectsLoan, setEditingAffectsLoan] = useState(false);
  const [editingColor, setEditingColor] = useState("#0ea5e9");
  const [deletingCategory, setDeletingCategory] = useState<Category | null>(null);

  const { data, error, mutate, isLoading } = useSWR(
    selectedFamily ? `categories:${selectedFamily.id}` : null,
    async () => {
      const headers = await getClientAuthHeaders();
      return fetchClientJson<{ categories: Category[]; color_supported?: boolean }>(
        `/api/categories?familyId=${encodeURIComponent(selectedFamily!.id)}`,
        { method: "GET", headers }
      );
    },
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  // T603: monthly budgets (read by every member, edited by family owners only).
  const { data: budgetData, mutate: mutateBudgets } = useSWR(
    selectedFamily ? `budgets:${selectedFamily.id}` : null,
    async () => {
      const headers = await getClientAuthHeaders();
      return fetchClientJson<BudgetsPayload>(`/api/budgets?familyId=${encodeURIComponent(selectedFamily!.id)}`, {
        method: "GET",
        headers,
      });
    },
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );
  const [budgetDrafts, setBudgetDrafts] = useState<Record<string, string>>({});
  const [savingBudgetId, setSavingBudgetId] = useState<string | null>(null);
  const budgetByCategory = new Map((budgetData?.budgets ?? []).map((budget) => [budget.category_id, budget.monthly_amount]));
  const spentByCategory = new Map((budgetData?.spend ?? []).map((row) => [row.category_id, row.spent]));
  const canEditBudgets = Boolean(budgetData?.can_edit);

  const saveBudget = async (categoryId: string) => {
    if (!selectedFamily) return;
    const current = budgetByCategory.get(categoryId);
    const draft = (budgetDrafts[categoryId] ?? (current != null ? String(current) : "")).trim().replace(",", ".");
    setErrorMessage(null);
    if (draft === "" && current == null) return;
    const amount = Number(draft);
    if (draft !== "" && (!Number.isFinite(amount) || amount <= 0)) {
      setErrorMessage("Indique um orçamento superior a zero (máximo 2 casas decimais) ou deixe vazio para remover.");
      return;
    }
    setSavingBudgetId(categoryId);
    try {
      const headers = await getClientAuthHeaders();
      await fetchClientJson<unknown>("/api/budgets", {
        method: draft === "" ? "DELETE" : "PUT",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(
          draft === ""
            ? { familyId: selectedFamily.id, category_id: categoryId }
            : { familyId: selectedFamily.id, category_id: categoryId, monthly_amount: amount }
        ),
      });
      setBudgetDrafts((drafts) => {
        const next = { ...drafts };
        delete next[categoryId];
        return next;
      });
      await mutateBudgets();
    } catch (budgetError) {
      setErrorMessage(budgetError instanceof Error ? budgetError.message : "Não foi possível guardar o orçamento.");
    } finally {
      setSavingBudgetId(null);
    }
  };

  const createCategory = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedFamily) return;
    if (!name.trim()) return;

    setErrorMessage(null);
    setIsSaving(true);
    try {
      const headers = await getClientAuthHeaders();
      await fetchClientJson<{ category: Category }>("/api/categories", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify({
          familyId: selectedFamily.id,
          name: name.trim(),
          type,
          affects_loan: affectsLoan,
          color,
        }),
      });

      setName("");
      setType("expense");
      setAffectsLoan(false);
      setColor("#0ea5e9");
      await mutate();
      setIsCreateOpen(false);
    } catch (createError) {
      setErrorMessage(createError instanceof Error ? createError.message : "Não foi possível criar a categoria.");
    } finally {
      setIsSaving(false);
    }
  };
  const typeOptions = [
    { value: "expense", label: "Despesa" },
    { value: "income", label: "Receita" },
    { value: "transfer", label: "Transferência" },
  ];

  const editCategory = async (
    categoryId: string,
    nextName: string,
    nextType: CategoryType,
    nextAffectsLoan: boolean,
    nextColor: string
  ) => {
    if (!nextName.trim()) return;
    try {
      const headers = await getClientAuthHeaders();
      await fetchClientJson<{ category: Category }>("/api/categories", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify({
          categoryId,
          name: nextName.trim(),
          type: nextType,
          affects_loan: nextAffectsLoan,
          color: nextColor,
        }),
      });
      await mutate();
    } catch (updateError) {
      setErrorMessage(updateError instanceof Error ? updateError.message : "Não foi possível atualizar a categoria.");
    }
  };

  const deleteCategory = async (categoryId: string) => {
    try {
      const headers = await getClientAuthHeaders();
      await fetchClientJson<{ success: true }>("/api/categories", {
        method: "DELETE",
        headers: {
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify({ categoryId }),
      });
      await mutate();
    } catch (deleteError) {
      setErrorMessage(deleteError instanceof Error ? deleteError.message : "Não foi possível eliminar a categoria.");
    }
  };

  const updateCategoryColor = async (category: Category, nextColor: string) => {
    try {
      const headers = await getClientAuthHeaders();
      await fetchClientJson<{ category: Category }>("/api/categories", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify({
          categoryId: category.id,
          color: nextColor,
        }),
      });
      await mutate();
    } catch (updateError) {
      setErrorMessage(updateError instanceof Error ? updateError.message : "Não foi possível atualizar a cor da categoria.");
    }
  };

  return (
    <div className="min-h-screen app-shell">
      <AppNav />
      <main className="app-main page-categories max-w-5xl space-y-8">
        <div className="page-header">
          <div>
            <p className="page-kicker">Categorias</p>
            <h1 className="page-title">{selectedFamily ? "Organize os seus gastos" : "Selecione uma família"}</h1>
            <p className="page-subtitle">Mantenha as receitas e despesas claras com categorias simples e consistentes.</p>
          </div>
          {selectedFamily && (
            <button
              type="button"
              className="btn btn-primary page-action"
              onClick={() => {
                setErrorMessage(null);
                setIsCreateOpen(true);
              }}
            >
              <span aria-hidden="true">+</span>
              Nova categoria
            </button>
          )}
        </div>

        {(error || errorMessage) && (
          <div className="card p-3 text-sm text-red-700 bg-red-50 border-red-200">
            {error ? `Não foi possível carregar as categorias: ${error.message}` : errorMessage}
          </div>
        )}

        {selectedFamily && data?.color_supported === false && (
          <div className="card p-3 text-sm text-amber-800 bg-amber-50 border-amber-200">
            A persistência da cor das categorias ainda não está ativada na base de dados. Execute{" "}
            <code>supabase/sql/10_categories_color.sql</code> no Editor SQL do Supabase e, em seguida, execute{" "}
            <code>{"notify pgrst, 'reload schema';"}</code>.
          </div>
        )}

        {!selectedFamily && <div className="card p-4">Selecione primeiro uma família.</div>}

        {selectedFamily && (
          <>
            <section className="card p-4 space-y-3">
              <h2 className="text-lg font-semibold">Todas as categorias</h2>
              {isLoading && <p className="text-sm text-slate-500">A carregar categorias...</p>}
              {!isLoading && !(data?.categories ?? []).length && (
                <p className="text-sm text-slate-500">Ainda não há categorias.</p>
              )}
              <ul className="space-y-2">
                {(data?.categories ?? []).map((category) => (
                  <li key={category.id} className="ledger-row flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      {(() => {
                        const categoryColor = resolveCategoryColor(category.color, category.name);
                        return (
                          <p className="flex min-w-0 items-center gap-2 font-medium">
                            <span
                              className="inline-block h-3 w-3 rounded-full"
                              style={{ backgroundColor: categoryColor }}
                            />
                            <span className="truncate">{category.name}</span>
                          </p>
                        );
                      })()}
                      <p className="text-xs text-slate-500">
                        {typeOptions.find((option) => option.value === category.type)?.label ?? category.type}
                        {category.affects_loan ? " · afeta empréstimo" : ""}
                      </p>
                      {category.type === "expense" && budgetData && (
                        <div className="mt-2 w-full space-y-2 sm:min-w-64">
                          {budgetByCategory.has(category.id) && (
                            <BudgetBar
                              label={`Orçamento mensal de ${category.name}`}
                              spent={spentByCategory.get(category.id) ?? 0}
                              budget={budgetByCategory.get(category.id) ?? 0}
                            />
                          )}
                          {canEditBudgets ? (
                            <form
                              className="flex items-end gap-2"
                              onSubmit={(event) => {
                                event.preventDefault();
                                void saveBudget(category.id);
                              }}
                            >
                              <label className="space-y-1" htmlFor={`budget-${category.id}`}>
                                <span className="label !mb-0">Orçamento mensal (€)</span>
                                <input
                                  id={`budget-${category.id}`}
                                  className="input"
                                  type="text"
                                  inputMode="decimal"
                                  placeholder="Sem orçamento"
                                  value={
                                    budgetDrafts[category.id] ??
                                    (budgetByCategory.has(category.id) ? String(budgetByCategory.get(category.id)) : "")
                                  }
                                  onChange={(event) =>
                                    setBudgetDrafts((drafts) => ({ ...drafts, [category.id]: event.target.value }))
                                  }
                                />
                              </label>
                              <button
                                type="submit"
                                className="btn btn-ghost text-xs"
                                disabled={savingBudgetId === category.id || budgetDrafts[category.id] === undefined}
                                aria-label={`Guardar orçamento de ${category.name}`}
                              >
                                {savingBudgetId === category.id ? "A guardar..." : "Guardar"}
                              </button>
                            </form>
                          ) : (
                            !budgetByCategory.has(category.id) && <p className="text-xs text-slate-500">Sem orçamento mensal.</p>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="grid grid-cols-[minmax(96px,auto)_1fr_1fr] gap-2 sm:flex sm:items-center">
                      <label className="btn btn-ghost px-3 text-xs">
                        <span>Color</span>
                        <input
                          className="h-7 w-8"
                          type="color"
                          value={resolveCategoryColor(category.color, category.name)}
                          onChange={(event) => {
                            void updateCategoryColor(category, event.target.value);
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className="btn btn-ghost text-xs"
                        onClick={() => {
                          setEditingCategory(category);
                          setEditingName(category.name);
                          setEditingType(category.type);
                          setEditingAffectsLoan(Boolean(category.affects_loan));
                          setEditingColor(resolveCategoryColor(category.color, category.name));
                        }}
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost text-xs text-red-600"
                        onClick={() => setDeletingCategory(category)}
                      >
                        Eliminar
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
      </main>

      <AppDialog
        open={isCreateOpen}
        onClose={() => {
          setIsCreateOpen(false);
          setErrorMessage(null);
        }}
        title="Nova categoria"
        subtitle={selectedFamily?.name ?? "Categorias"}
      >
        <form onSubmit={createCategory} className="space-y-4">
          {errorMessage && <div className="status-banner status-banner-error">{errorMessage}</div>}
          <label className="space-y-1">
            <span className="label !mb-0">Nome</span>
            <input
              className="input"
              placeholder="e.g. Groceries"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              autoFocus
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="label !mb-0">Tipo</span>
              <PrettySelect aria-label="Tipo"
                value={type}
                onChange={(value) => setType(value as CategoryType)}
                options={typeOptions}
                placeholder="Tipo"
              />
            </label>
            <label className="form-choice">
              <input
                type="checkbox"
                checked={affectsLoan}
                onChange={(event) => setAffectsLoan(event.target.checked)}
              />
              <span>
                <strong>Afeta empréstimo</strong>
                <small>Use esta categoria nos cálculos de empréstimos.</small>
              </span>
            </label>
          </div>
          <label className="color-field">
            <span>
              <strong>Cor da categoria</strong>
              <small>Usada nos gráficos e nas listas de movimentos.</small>
            </span>
            <input type="color" value={color} onChange={(event) => setColor(event.target.value)} />
          </label>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" className="btn btn-ghost" onClick={() => setIsCreateOpen(false)}>
              Cancelar
            </button>
            <button className="btn btn-primary" type="submit" disabled={isSaving}>
              {isSaving ? "A guardar..." : "Criar categoria"}
            </button>
          </div>
        </form>
      </AppDialog>

      <AppDialog
        open={Boolean(editingCategory)}
        onClose={() => setEditingCategory(null)}
        title="Editar categoria"
        subtitle="Definições da categoria"
      >
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!editingCategory) return;
            void (async () => {
              await editCategory(
                editingCategory.id,
                editingName,
                editingType,
                editingAffectsLoan,
                editingColor
              );
              setEditingCategory(null);
            })();
          }}
        >
          <label className="space-y-1">
            <span className="text-xs font-medium text-slate-600">Nome</span>
            <input
              className="input"
              value={editingName}
              onChange={(event) => setEditingName(event.target.value)}
              required
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-medium text-slate-600">Tipo</span>
            <PrettySelect aria-label="Tipo"
              value={editingType}
              onChange={(value) => setEditingType(value as CategoryType)}
              options={typeOptions}
              placeholder="Tipo"
            />
          </label>
          <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
            <input
              type="checkbox"
              checked={editingAffectsLoan}
              onChange={(event) => setEditingAffectsLoan(event.target.checked)}
            />
            Afeta empréstimo
          </label>
          <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
            <span>Color</span>
            <input type="color" value={editingColor} onChange={(event) => setEditingColor(event.target.value)} />
          </label>
          <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-3">
            <button type="button" className="btn btn-ghost border border-slate-200" onClick={() => setEditingCategory(null)}>
              Cancelar
            </button>
            <button type="submit" className="btn btn-primary">
              Guardar alterações
            </button>
          </div>
        </form>
      </AppDialog>

      <ConfirmDialog
        open={Boolean(deletingCategory)}
        title="Eliminar categoria"
        description={`Eliminar "${deletingCategory?.name ?? "esta categoria"}"?`}
        confirmLabel="Eliminar categoria"
        destructive
        onClose={() => setDeletingCategory(null)}
        onConfirm={() => {
          if (!deletingCategory) return;
          void (async () => {
            await deleteCategory(deletingCategory.id);
            setDeletingCategory(null);
          })();
        }}
      />
    </div>
  );
}
