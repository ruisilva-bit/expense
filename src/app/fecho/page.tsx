"use client";

import { useId, useMemo, useRef, useState } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import { ConfirmDialog } from "@/components/AppDialog";
import { AppNav } from "@/components/AppNav";
import { ClosePlanView } from "@/components/ClosePlanView";
import { PrettySelect } from "@/components/PrettySelect";
import { useAppState } from "@/context/AppState";
import { fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";
import { centsToInput, groupIncomeRowsByPerson, parseEuroInput } from "@/lib/close-view";
import { formatEur } from "@/lib/format";
import type { CloseAccountRule, CloseIncomeInput, ClosePlan, MealAllowanceRule } from "@/lib/monthly-close";
import { todayInTimeZone } from "@/lib/recurrence";

type ClosePayload = {
  input: { month: string; accounts: CloseAccountRule[]; previousIncomes: CloseIncomeInput[]; mealAllowanceRules?: MealAllowanceRule[] };
  plan: ClosePlan;
  existingClose: { id: string; status: string } | null;
  closedPlan?: ClosePlan | null;
};
type PreviewResult = ClosePayload & { requestBody: string };
type Member = { id: string; name: string; kind?: string | null };
type Category = { id: string; name: string; type: string };
type IncomeRow = { memberId: string; categoryId: string; label: string; text: string };

/** Igual a MAX_CLOSE_INCOMES na validação do servidor. */
const MAX_INCOME_ROWS = 10;

const jsonHeaders = async () => ({ "content-type": "application/json", ...(await getClientAuthHeaders()) });
const refreshAfterChange = () =>
  globalMutate((key) => typeof key === "string" && (key.startsWith("close:") || key.startsWith("dashboard:")));

export default function ClosePage() {
  const { selectedFamily } = useAppState();
  const monthId = useId();
  const [monthValue, setMonthValue] = useState(() => todayInTimeZone().slice(0, 7));
  const month = /^\d{4}-\d{2}$/.test(monthValue) ? `${monthValue}-01` : null;
  const familyId = selectedFamily?.id ?? null;
  const scope = `${familyId}:${month}`;

  const [draftRows, setDraftRows] = useState<{ scope: string; rows: IncomeRow[] } | null>(null);
  const [draftOverrides, setDraftOverrides] = useState<{ scope: string; text: Record<string, string> } | null>(null);
  const [newCategoryByMember, setNewCategoryByMember] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const inFlight = useRef(false);

  const { data, error } = useSWR(
    familyId && month ? `close:base:${scope}` : null,
    async () =>
      fetchClientJson<ClosePayload>(`/api/monthly-close?familyId=${encodeURIComponent(familyId!)}&month=${month}`, {
        method: "GET",
        headers: await getClientAuthHeaders(),
      }),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const { data: members } = useSWR(familyId ? `family-users:${familyId}` : null, async () =>
    fetchClientJson<{ members: Member[] }>(`/api/family-members?familyId=${encodeURIComponent(familyId!)}`, {
      method: "GET",
      headers: await getClientAuthHeaders(),
    }),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const { data: categories } = useSWR(familyId ? `categories:${familyId}` : null, async () =>
    fetchClientJson<{ categories: Category[] }>(`/api/categories?familyId=${encodeURIComponent(familyId!)}`, {
      method: "GET",
      headers: await getClientAuthHeaders(),
    }),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const baseRows = useMemo<IncomeRow[]>(
    () =>
      (data?.input.previousIncomes ?? []).map((i) => ({
        memberId: i.memberId,
        categoryId: i.categoryId,
        label: i.label,
        text: centsToInput(i.amountCents),
      })),
    [data],
  );
  const rows = draftRows?.scope === scope ? draftRows.rows : baseRows;
  const overrideText = draftOverrides?.scope === scope ? draftOverrides.text : {};

  const parsedRows = rows.map((row) => ({ row, euros: parseEuroInput(row.text) }));
  const incomesValid = parsedRows.every((p) => p.euros !== null);
  const invalidKeys = new Set<string>();
  const overridesPayload: Record<string, number> = {};
  for (const [key, text] of Object.entries(overrideText)) {
    const euros = parseEuroInput(text);
    if (euros === null) invalidKeys.add(key);
    else overridesPayload[key] = euros;
  }
  const bodyBase = incomesValid
    ? {
        familyId,
        month,
        incomes: parsedRows.map(({ row, euros }) => ({ memberId: row.memberId, categoryId: row.categoryId, amount: euros })),
        overrides: overridesPayload,
      }
    : null;

  const previewKey = bodyBase && invalidKeys.size === 0 && familyId && month && data && !data.existingClose
    ? `close:preview:${JSON.stringify(bodyBase)}`
    : null;
  const { data: preview, error: previewError, isValidating: previewLoading } = useSWR(
    previewKey,
    async () => {
      const requestBody = JSON.stringify(bodyBase);
      const result = await fetchClientJson<ClosePayload>("/api/monthly-close?preview=1", {
        method: "POST",
        headers: await jsonHeaders(),
        body: requestBody,
      });
      return { ...result, requestBody } as PreviewResult;
    },
    { revalidateOnFocus: false, shouldRetryOnError: false, keepPreviousData: true },
  );

  const setRows = (next: IncomeRow[]) => setDraftRows({ scope, rows: next });
  const closed = data?.existingClose?.status === "confirmed" ? data.existingClose : null;
  const plan = preview?.plan ?? (rows === baseRows && !closed ? data?.plan : undefined);
  const accounts = data?.input.accounts ?? [];

  const incomeCategories = (categories?.categories ?? []).filter((c) => c.type === "income");
  const blocks = groupIncomeRowsByPerson(rows, accounts, members?.members ?? []);
  const atLimit = rows.length >= MAX_INCOME_ROWS;

  const addIncome = (memberId: string) => {
    const categoryId = newCategoryByMember[memberId] ?? "";
    const category = incomeCategories.find((c) => c.id === categoryId);
    const duplicate = rows.some((r) => r.memberId === memberId && r.categoryId === categoryId);
    if (!category || duplicate || atLimit) return;
    setRows([...rows, { memberId, categoryId, label: category.name, text: "0,00" }]);
    setNewCategoryByMember({ ...newCategoryByMember, [memberId]: "" });
  };

  const previewFresh =
    !!preview && !previewError && !previewLoading && !!bodyBase && preview.requestBody === JSON.stringify(bodyBase);

  const confirm = async () => {
    if (!bodyBase || !previewFresh || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      await fetchClientJson<{ closeId: string }>("/api/monthly-close", {
        method: "POST",
        headers: await jsonHeaders(),
        body: JSON.stringify(bodyBase),
      });
      setDraftRows(null);
      setDraftOverrides(null);
      await refreshAfterChange();
      setMessage("Fecho confirmado. Os movimentos foram criados.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Não foi possível confirmar o fecho.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const voidClose = async () => {
    if (!closed || !familyId || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage(null);
    setVoidOpen(false);
    try {
      await fetchClientJson<unknown>(`/api/monthly-close/${encodeURIComponent(closed.id)}/void`, {
        method: "POST",
        headers: await jsonHeaders(),
        body: JSON.stringify({ familyId }),
      });
      await refreshAfterChange();
      setMessage("Fecho anulado. Os movimentos foram revertidos.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Não foi possível anular o fecho.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const hasDeficit = (plan?.deficitCents ?? 0) > 0;
  const total = parsedRows.reduce((s, p) => s + (p.euros ?? 0), 0);
  const loadError = error ?? previewError;

  return (
    <div className="min-h-screen app-shell">
      <AppNav />
      <main className="app-main max-w-3xl space-y-6">
        <div className="page-header">
          <div>
            <p className="page-kicker">Fecho do mês</p>
            <h1 className="page-title">{selectedFamily ? "Distribua o mês" : "Selecione uma família"}</h1>
            <p className="page-subtitle">Indique os rendimentos e o HomeFund cria todos os movimentos do mês.</p>
          </div>
        </div>

        {!selectedFamily && <div className="card p-4">Selecione primeiro uma família.</div>}

        {loadError && (
          <div role="alert" className="card p-3 text-sm" style={{ background: "var(--danger-soft)", color: "var(--danger-text)" }}>
            {loadError.message}
          </div>
        )}
        {message && (
          <div role="status" className="card p-3 text-sm">
            {message}
          </div>
        )}

        {selectedFamily && (
          <>
            <div className="space-y-1">
              <label className="label" htmlFor={monthId}>Mês</label>
              <input id={monthId} className="input max-w-48" type="month" value={monthValue} onChange={(e) => setMonthValue(e.target.value)} />
            </div>

            {!data && !error && <div className="skeleton-block h-40" />}

            {closed && (
              <div className="card space-y-3 p-4">
                <p className="font-semibold">Este mês já está fechado.</p>
                <p className="text-sm text-[var(--foreground-muted)]">Os movimentos do fecho já foram criados. Pode anular o fecho para os reverter e voltar a fechar o mês.</p>
                {data?.closedPlan && (
                  <ClosePlanView plan={data.closedPlan} accounts={accounts} overrideText={{}} readOnly onOverride={() => undefined} />
                )}
                <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setVoidOpen(true)}>
                  Anular fecho
                </button>
              </div>
            )}

            {data && !closed && (
              <>
                <section className="space-y-3" aria-labelledby={`${monthId}-incomes`}>
                  <h2 id={`${monthId}-incomes`} className="text-base font-semibold">Rendimentos</h2>
                  {blocks.length === 0 && (
                    <p className="card p-4 text-sm text-[var(--foreground-muted)]">
                      Não há contas pessoais. Associe uma conta a cada pessoa em Contas para indicar os rendimentos.
                    </p>
                  )}
                  <div className="grid gap-3 md:grid-cols-2">
                    {blocks.map((block) => {
                      const blockRows = block.rowIndexes.map((index) => ({ index, row: rows[index] }));
                      const used = new Set(blockRows.map(({ row }) => row.categoryId));
                      const options = incomeCategories.filter((c) => !used.has(c.id)).map((c) => ({ value: c.id, label: c.name }));
                      const chosen = newCategoryByMember[block.memberId] ?? "";
                      const blockTotal = blockRows.reduce((sum, { row }) => sum + (parseEuroInput(row.text) ?? 0), 0);
                      const headingId = `${monthId}-person-${block.memberId}`;
                      return (
                        <section key={block.memberId} className="card space-y-3 p-4" aria-labelledby={headingId}>
                          <div className="flex items-baseline justify-between gap-3">
                            <h3 id={headingId} className="text-sm font-semibold">{block.name}</h3>
                            <p className="dash-num text-sm tabular-nums text-[var(--foreground-muted)]">{formatEur(blockTotal)}</p>
                          </div>
                          {blockRows.length === 0 && <p className="text-sm text-[var(--foreground-muted)]">Sem rendimentos neste mês.</p>}
                          {blockRows.map(({ index, row }) => (
                            <IncomeField
                              key={`${row.memberId}:${row.categoryId}`}
                              label={row.label.trim().toLocaleLowerCase("pt-PT") === "subsídio de alimentação"
                                ? `${row.label} — ${data.input.mealAllowanceRules?.find((r) => r.memberId === row.memberId)?.destination === "goal"
                                  ? "cartão por receber no goal" : data.input.mealAllowanceRules?.find((r) => r.memberId === row.memberId)?.destination === "shared"
                                    ? "entrada na conjunta" : "conta pessoal"}` : row.label}
                              context={block.name}
                              value={row.text}
                              invalid={parseEuroInput(row.text) === null}
                              onChange={(text) => setRows(rows.map((r, i) => (i === index ? { ...r, text } : r)))}
                              onRemove={() => setRows(rows.filter((_, i) => i !== index))}
                            />
                          ))}
                          {options.length > 0 && (
                            <div className="flex flex-col gap-2 border-t border-[var(--border)] pt-3 sm:flex-row sm:items-center">
                              <PrettySelect
                                className="min-w-0 flex-1"
                                aria-label={`Categoria de outro rendimento de ${block.name}`}
                                value={chosen}
                                onChange={(value) => setNewCategoryByMember({ ...newCategoryByMember, [block.memberId]: value })}
                                placeholder="Outro rendimento"
                                options={options}
                              />
                              <button
                                type="button"
                                className="btn btn-ghost h-11 border border-[var(--border)]"
                                disabled={chosen === "" || atLimit}
                                aria-label={`Adicionar outro rendimento a ${block.name}`}
                                onClick={() => addIncome(block.memberId)}
                              >
                                + Adicionar
                              </button>
                            </div>
                          )}
                        </section>
                      );
                    })}
                  </div>
                  {atLimit && <p className="text-xs text-[var(--foreground-muted)]">Atingiu o máximo de {MAX_INCOME_ROWS} rendimentos por fecho.</p>}
                  <p className="text-sm text-[var(--foreground-muted)]">Total da família: {formatEur(total)}</p>
                </section>

                {plan && (
                  <ClosePlanView
                    plan={plan}
                    accounts={accounts}
                    overrideText={overrideText}
                    invalidKeys={invalidKeys}
                    onOverride={(key, text) => setDraftOverrides({ scope, text: { ...overrideText, [key]: text } })}
                  />
                )}

                <button
                  type="button"
                  className="btn btn-primary w-full"
                  disabled={busy || !plan || hasDeficit || !bodyBase || invalidKeys.size > 0 || !previewFresh}
                  onClick={() => void confirm()}
                >
                  {busy ? "A confirmar..." : "Confirmar fecho"}
                </button>
                {hasDeficit && <p className="text-sm" style={{ color: "var(--danger-text)" }}>Não é possível confirmar enquanto houver défice.</p>}
              </>
            )}

          </>
        )}
      </main>

      <ConfirmDialog
        open={voidOpen}
        title="Anular fecho"
        description="Os movimentos criados por este fecho serão revertidos. Se algum tiver sido alterado ou eliminado, a anulação é recusada. Pretende continuar?"
        confirmLabel="Anular fecho"
        destructive
        onClose={() => setVoidOpen(false)}
        onConfirm={() => void voidClose()}
      />
    </div>
  );
}

function IncomeField({
  label,
  context,
  value,
  invalid,
  onChange,
  onRemove,
}: {
  label: string;
  context: string;
  value: string;
  invalid: boolean;
  onChange: (text: string) => void;
  onRemove: () => void;
}) {
  const id = useId();
  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1 space-y-1">
        <label className="label !mb-0" htmlFor={id}>
          {label}
          <span className="sr-only"> de {context}</span>
        </label>
        <input
          id={id}
          className="input w-full tabular-nums"
          type="text"
          inputMode="decimal"
          aria-invalid={invalid}
          aria-describedby={invalid ? `${id}-err` : undefined}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        {invalid && <p id={`${id}-err`} className="text-xs" style={{ color: "var(--danger-text)" }}>Indique um valor válido em euros.</p>}
      </div>
      <button type="button" className="btn btn-ghost h-11 min-w-11 border border-[var(--border)]" aria-label={`Remover ${label} de ${context}`} onClick={onRemove}>
        Remover
      </button>
    </div>
  );
}
