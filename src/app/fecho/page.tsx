"use client";

import { useId, useMemo, useRef, useState } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import { ConfirmDialog } from "@/components/AppDialog";
import { AppNav } from "@/components/AppNav";
import { ClosePlanView } from "@/components/ClosePlanView";
import { PrettySelect } from "@/components/PrettySelect";
import { useAppState } from "@/context/AppState";
import { fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";
import { centsToInput, parseEuroInput } from "@/lib/close-view";
import { formatEur } from "@/lib/format";
import type { CloseAccountRule, CloseIncomeInput, ClosePlan } from "@/lib/monthly-close";
import { todayInTimeZone } from "@/lib/recurrence";

type ClosePayload = {
  input: { month: string; accounts: CloseAccountRule[]; previousIncomes: CloseIncomeInput[] };
  plan: ClosePlan;
  existingClose: { id: string; status: string } | null;
  closedPlan?: ClosePlan | null;
};
type PreviewResult = ClosePayload & { requestBody: string };
type Member = { id: string; name: string; kind?: string | null };
type Category = { id: string; name: string; type: string };
type IncomeRow = { memberId: string; categoryId: string; label: string; text: string };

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
  const [newMember, setNewMember] = useState("");
  const [newCategory, setNewCategory] = useState("");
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

  const memberName = (id: string) => members?.members.find((m) => m.id === id)?.name ?? "Membro";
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

  const incomeMembers = (members?.members ?? []).filter((m) => m.kind !== "system");
  const incomeCategories = (categories?.categories ?? []).filter((c) => c.type === "income");
  const isDuplicate = rows.some((r) => r.memberId === newMember && r.categoryId === newCategory);
  const canAdd = newMember !== "" && newCategory !== "" && rows.length < 10 && !isDuplicate;

  const addIncome = () => {
    const category = incomeCategories.find((c) => c.id === newCategory);
    if (!canAdd || !category) return;
    setRows([...rows, { memberId: newMember, categoryId: newCategory, label: category.name, text: "0,00" }]);
    setNewCategory("");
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
                <p className="text-sm text-slate-600">Os movimentos do fecho já foram criados. Pode anular o fecho para os reverter e voltar a fechar o mês.</p>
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
                <section className="card space-y-3 p-4" aria-label="Rendimentos">
                  <h2 className="text-base font-semibold">Rendimentos</h2>
                  {rows.length === 0 && <p className="text-sm text-slate-600">Sem rendimentos. Adicione um para calcular o plano.</p>}
                  {rows.map((row, index) => (
                    <IncomeField
                      key={`${row.memberId}:${row.categoryId}:${index}`}
                      label={`${row.label} (${memberName(row.memberId)})`}
                      value={row.text}
                      invalid={parseEuroInput(row.text) === null}
                      onChange={(text) => setRows(rows.map((r, i) => (i === index ? { ...r, text } : r)))}
                      onRemove={() => setRows(rows.filter((_, i) => i !== index))}
                    />
                  ))}
                  <div className="flex flex-col gap-2 border-t border-slate-200 pt-3 sm:flex-row sm:items-end">
                    <PrettySelect
                      aria-label="Membro do novo rendimento"
                      value={newMember}
                      onChange={setNewMember}
                      placeholder="Membro"
                      options={incomeMembers.map((m) => ({ value: m.id, label: m.name }))}
                    />
                    <PrettySelect
                      aria-label="Categoria do novo rendimento"
                      value={newCategory}
                      onChange={setNewCategory}
                      placeholder="Categoria"
                      options={incomeCategories.map((c) => ({ value: c.id, label: c.name }))}
                    />
                    <button type="button" className="btn btn-ghost border border-slate-200" disabled={!canAdd} onClick={addIncome}>
                      Adicionar rendimento
                    </button>
                  </div>
                  {isDuplicate && <p className="text-xs text-slate-600">Esse rendimento já existe para este membro.</p>}
                  <p className="text-sm text-slate-600">Total: {formatEur(total)}</p>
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
  value,
  invalid,
  onChange,
  onRemove,
}: {
  label: string;
  value: string;
  invalid: boolean;
  onChange: (text: string) => void;
  onRemove: () => void;
}) {
  const id = useId();
  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1 space-y-1">
        <label className="label !mb-0" htmlFor={id}>{label}</label>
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
      <button type="button" className="btn btn-ghost h-11 border border-slate-200" aria-label={`Remover ${label}`} onClick={onRemove}>
        Remover
      </button>
    </div>
  );
}
