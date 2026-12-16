"use client";

import { useId, useState } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import { AppDialog } from "@/components/AppDialog";
import { AppNav } from "@/components/AppNav";
import { PrettySelect } from "@/components/PrettySelect";
import { useAppState } from "@/context/AppState";
import { fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";
import { centsToInput, parseEuroInput } from "@/lib/close-view";
import { formatEur } from "@/lib/format";

type Rules = {
  can_edit: boolean;
  accounts: { accountId: string; name: string; ownerMemberId: string | null; fixedAmount: number | null }[];
  goals: { goalId: string; name: string; isAnnual: boolean; deadline: string | null; fixedAmount: number | null }[];
  remainderGoalId: string | null;
  eventsGoalId: string | null;
};
type CloseEvent = { id: string; name: string; month: number; day: number | null; amount: number };

const MONTHS = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const euroText = (v: number | null | undefined) => centsToInput(Math.round((v ?? 0) * 100));
const jsonHeaders = async () => ({ "content-type": "application/json", ...(await getClientAuthHeaders()) });

export default function RulesPage() {
  const { selectedFamily } = useAppState();
  const familyId = selectedFamily?.id ?? null;

  const { data: rules, error, mutate: mutateRules } = useSWR(
    familyId ? `close-rules:${familyId}` : null,
    async () =>
      fetchClientJson<Rules>(`/api/monthly-close/rules?familyId=${encodeURIComponent(familyId!)}`, {
        method: "GET",
        headers: await getClientAuthHeaders(),
      }),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const { data: eventsData, error: eventsError, mutate: mutateEvents } = useSWR(
    familyId ? `close-events:${familyId}` : null,
    async () =>
      fetchClientJson<{ events: CloseEvent[]; can_edit: boolean }>(`/api/monthly-close/events?familyId=${encodeURIComponent(familyId!)}`, {
        method: "GET",
        headers: await getClientAuthHeaders(),
      }),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const [draft, setDraft] = useState<{ scope: string; fixed: Record<string, string>; remainder?: string; events?: string; removedGoals: string[]; addedGoals: string[] } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [addGoalValue, setAddGoalValue] = useState("");
  const [eventForm, setEventForm] = useState<{ id: string | null; name: string; month: string; day: string; amount: string } | null>(null);
  const [deletingEvent, setDeletingEvent] = useState<CloseEvent | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const canEdit = Boolean(rules?.can_edit);
  const scope = `${familyId}`;
  const d = draft?.scope === scope ? draft : { scope, fixed: {}, removedGoals: [], addedGoals: [] };
  const update = (patch: Partial<typeof d>) => setDraft({ ...d, ...patch });

  const fixedText = (id: string, current: number | null | undefined) => d.fixed[id] ?? euroText(current);

  const fixedGoals = (rules?.goals ?? []).filter(
    (g) => !g.deadline && ((g.fixedAmount !== null && !d.removedGoals.includes(g.goalId)) || d.addedGoals.includes(g.goalId)),
  );
  const goalOptions = (rules?.goals ?? []).map((g) => ({ value: g.goalId, label: g.name }));
  const remainderId = d.remainder ?? rules?.remainderGoalId ?? "";
  const eventsId = d.events ?? rules?.eventsGoalId ?? "";
  const addableGoals = (rules?.goals ?? []).filter(
    (g) => !g.deadline && g.goalId !== remainderId && g.goalId !== eventsId && !fixedGoals.some((f) => f.goalId === g.goalId),
  );

  const save = async () => {
    if (!rules || !familyId || !remainderId) {
      setMessage("Escolha a poupança que recebe o resto do mês.");
      return;
    }
    const accounts: { accountId: string; fixedAmount: number }[] = [];
    for (const a of rules.accounts) {
      if (a.fixedAmount === null && d.fixed[a.accountId] === undefined) continue;
      const v = parseEuroInput(fixedText(a.accountId, a.fixedAmount));
      if (v === null) return setMessage(`Valor inválido em "${a.name}".`);
      accounts.push({ accountId: a.accountId, fixedAmount: v });
    }
    const goals: { goalId: string; fixedAmount: number }[] = [];
    for (const g of fixedGoals) {
      const v = parseEuroInput(fixedText(g.goalId, g.fixedAmount));
      if (v === null) return setMessage(`Valor inválido em "${g.name}".`);
      goals.push({ goalId: g.goalId, fixedAmount: v });
    }
    setSaving(true);
    setMessage(null);
    try {
      await fetchClientJson<unknown>("/api/monthly-close/rules", {
        method: "PUT",
        headers: await jsonHeaders(),
        body: JSON.stringify({ familyId, accounts, goals, remainderGoalId: remainderId, eventsGoalId: eventsId || null }),
      });
      setDraft(null);
      await mutateRules();
      await globalMutate((key) => typeof key === "string" && key.startsWith("close:"));
      setMessage("Regras guardadas.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Não foi possível guardar as regras.");
    } finally {
      setSaving(false);
    }
  };

  const saveEvent = async () => {
    if (!eventForm || !familyId) return;
    const amount = parseEuroInput(eventForm.amount);
    const month = Number(eventForm.month);
    const day = eventForm.day.trim() === "" ? null : Number(eventForm.day);
    if (!eventForm.name.trim() || amount === null || amount <= 0 || !(month >= 1 && month <= 12) || (day !== null && !(Number.isInteger(day) && day >= 1 && day <= 31))) {
      setDialogError("Preencha o nome, o mês, um dia válido (opcional) e um montante superior a zero.");
      return;
    }
    setSaving(true);
    setDialogError(null);
    try {
      await fetchClientJson<unknown>("/api/monthly-close/events", {
        method: eventForm.id ? "PATCH" : "POST",
        headers: await jsonHeaders(),
        body: JSON.stringify({ familyId, ...(eventForm.id ? { id: eventForm.id } : {}), name: eventForm.name.trim(), month, day, amount }),
      });
      setEventForm(null);
      await mutateEvents();
      await globalMutate((key) => typeof key === "string" && key.startsWith("close:"));
    } catch (e) {
      setDialogError(e instanceof Error ? e.message : "Não foi possível guardar o evento.");
    } finally {
      setSaving(false);
    }
  };

  const removeEvent = async () => {
    if (!deletingEvent || !familyId) return;
    const target = deletingEvent;
    setDialogError(null);
    try {
      await fetchClientJson<unknown>("/api/monthly-close/events", {
        method: "DELETE",
        headers: await jsonHeaders(),
        body: JSON.stringify({ familyId, id: target.id }),
      });
      setDeletingEvent(null);
      await mutateEvents();
      await globalMutate((key) => typeof key === "string" && key.startsWith("close:"));
    } catch (e) {
      setDialogError(e instanceof Error ? e.message : "Não foi possível eliminar o evento.");
    }
  };

  const loadError = error ?? eventsError;

  return (
    <div className="min-h-screen app-shell">
      <AppNav />
      <main className="app-main max-w-3xl space-y-6">
        <div className="page-header">
          <div>
            <p className="page-kicker">Regras</p>
            <h1 className="page-title">{selectedFamily ? "Regras do fecho do mês" : "Selecione uma família"}</h1>
            <p className="page-subtitle">
              {canEdit ? "Defina os valores fixos e o destino do resto do mês." : "Apenas os proprietários da família podem alterar estas regras."}
            </p>
          </div>
        </div>

        {!selectedFamily && <div className="card p-4">Selecione primeiro uma família.</div>}
        {loadError && (
          <div role="alert" className="card p-3 text-sm" style={{ background: "var(--danger-soft)", color: "var(--danger-text)" }}>
            {loadError.message}
          </div>
        )}
        {message && <div role="status" className="card p-3 text-sm">{message}</div>}
        {selectedFamily && !rules && !error && <div className="skeleton-block h-40" />}

        {rules && (
          <>
            <section className="card space-y-3 p-4" aria-label="Valores fixos por conta">
              <h2 className="text-base font-semibold">Valores fixos por conta</h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {rules.accounts.map((a) => (
                  <AmountField
                    key={a.accountId}
                    label={a.name}
                    value={fixedText(a.accountId, a.fixedAmount)}
                    readOnly={!canEdit}
                    onChange={(text) => update({ fixed: { ...d.fixed, [a.accountId]: text } })}
                  />
                ))}
              </div>
            </section>

            <section className="card space-y-3 p-4" aria-label="Poupanças fixas">
              <h2 className="text-base font-semibold">Poupanças fixas</h2>
              <p className="text-sm text-slate-600">Apenas poupanças sem prazo. As que têm prazo são calculadas automaticamente.</p>
              {fixedGoals.length === 0 && <p className="text-sm text-slate-600">Sem poupanças fixas.</p>}
              {fixedGoals.map((g) => (
                <AmountField
                  key={g.goalId}
                  label={g.name}
                  value={fixedText(g.goalId, g.fixedAmount)}
                  readOnly={!canEdit}
                  onChange={(text) => update({ fixed: { ...d.fixed, [g.goalId]: text } })}
                  onRemove={() =>
                    update({
                      removedGoals: [...d.removedGoals, g.goalId],
                      addedGoals: d.addedGoals.filter((id) => id !== g.goalId),
                    })
                  }
                />
              ))}
              {canEdit && addableGoals.length > 0 && (
                <div className="flex flex-col gap-2 border-t border-slate-200 pt-3 sm:flex-row sm:items-end">
                  <PrettySelect
                    aria-label="Poupança a adicionar"
                    value={addGoalValue}
                    onChange={setAddGoalValue}
                    placeholder="Poupança"
                    options={addableGoals.map((g) => ({ value: g.goalId, label: g.name }))}
                  />
                  <button
                    type="button"
                    className="btn btn-ghost border border-slate-200"
                    disabled={!addGoalValue}
                    onClick={() => {
                      update({ addedGoals: [...d.addedGoals, addGoalValue], removedGoals: d.removedGoals.filter((id) => id !== addGoalValue), fixed: { ...d.fixed, [addGoalValue]: d.fixed[addGoalValue] ?? "0,00" } });
                      setAddGoalValue("");
                    }}
                  >
                    Adicionar
                  </button>
                </div>
              )}
            </section>

            <section className="card space-y-3 p-4" aria-label="Destino do resto e dos eventos">
              <h2 className="text-base font-semibold">Destinos</h2>
              <div className="space-y-1">
                <p className="label">Resto do mês</p>
                <PrettySelect aria-label="Poupança que recebe o resto do mês" value={remainderId} onChange={(v) => update({ remainder: v })} placeholder="Escolha uma poupança" options={goalOptions} disabled={!canEdit} />
              </div>
              <div className="space-y-1">
                <p className="label">Presentes/Eventos do mês</p>
                <PrettySelect
                  aria-label="Poupança dos eventos do mês"
                  value={eventsId}
                  onChange={(v) => update({ events: v })}
                  placeholder="Nenhuma"
                  options={[{ value: "", label: "Nenhuma" }, ...goalOptions]}
                  disabled={!canEdit}
                />
              </div>
              {canEdit && (
                <button type="button" className="btn btn-primary w-full sm:w-auto" disabled={saving} onClick={() => void save()}>
                  {saving ? "A guardar..." : "Guardar regras"}
                </button>
              )}
            </section>

            <section className="card space-y-3 p-4" aria-label="Eventos">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-base font-semibold">Eventos do ano</h2>
                {canEdit && (
                  <button type="button" className="btn btn-ghost border border-slate-200" onClick={() => { setDialogError(null); setEventForm({ id: null, name: "", month: "", day: "", amount: "" }); }}>
                    Adicionar evento
                  </button>
                )}
              </div>
              {(eventsData?.events ?? []).length === 0 && <p className="text-sm text-slate-600">Sem eventos.</p>}
              <ul className="space-y-2">
                {(eventsData?.events ?? []).map((ev) => (
                  <li key={ev.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 p-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{ev.name}</p>
                      <p className="text-xs text-slate-500">
                        {ev.day ? `${ev.day} de ` : ""}{MONTHS[ev.month - 1]} · {formatEur(ev.amount)}
                      </p>
                    </div>
                    {canEdit && (
                      <div className="flex gap-2">
                        <button type="button" className="btn btn-ghost border border-slate-200" aria-label={`Editar ${ev.name}`} onClick={() => { setDialogError(null); setEventForm({ id: ev.id, name: ev.name, month: String(ev.month), day: ev.day ? String(ev.day) : "", amount: euroText(ev.amount) }); }}>
                          Editar
                        </button>
                        <button type="button" className="btn btn-danger" aria-label={`Eliminar ${ev.name}`} onClick={() => { setDialogError(null); setDeletingEvent(ev); }}>
                          Eliminar
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
      </main>

      <AppDialog open={eventForm !== null} title={eventForm?.id ? "Editar evento" : "Novo evento"} onClose={() => setEventForm(null)}>
        {eventForm && <EventForm form={eventForm} onChange={setEventForm} saving={saving} error={dialogError} onSubmit={() => void saveEvent()} />}
      </AppDialog>

      <AppDialog open={deletingEvent !== null} title="Eliminar evento" onClose={() => setDeletingEvent(null)}>
        <p className="text-sm text-slate-600">{`Pretende eliminar o evento "${deletingEvent?.name ?? ""}"?`}</p>
        {dialogError && (
          <p role="alert" className="text-sm" style={{ color: "var(--danger-text)" }}>{dialogError}</p>
        )}
        <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" className="btn btn-ghost border border-slate-200" onClick={() => setDeletingEvent(null)}>Cancelar</button>
          <button type="button" className="btn btn-danger" onClick={() => void removeEvent()}>Eliminar</button>
        </div>
      </AppDialog>
    </div>
  );
}

function AmountField({ label, value, readOnly, onChange, onRemove }: { label: string; value: string; readOnly: boolean; onChange: (t: string) => void; onRemove?: () => void }) {
  const id = useId();
  const invalid = parseEuroInput(value) === null;
  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1 space-y-1">
        <label className="label !mb-0" htmlFor={id}>{label} (€)</label>
        <input id={id} className="input w-full tabular-nums" type="text" inputMode="decimal" readOnly={readOnly} aria-invalid={invalid} value={value} onChange={(e) => onChange(e.target.value)} />
      </div>
      {!readOnly && onRemove && (
        <button type="button" className="btn btn-ghost h-11 border border-slate-200" aria-label={`Remover ${label}`} onClick={onRemove}>
          Remover
        </button>
      )}
    </div>
  );
}

function EventForm({ form, onChange, saving, error, onSubmit }: { form: { id: string | null; name: string; month: string; day: string; amount: string }; onChange: (f: typeof form) => void; saving: boolean; error: string | null; onSubmit: () => void }) {
  const nameId = useId();
  const dayId = useId();
  const amountId = useId();
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <div className="space-y-1">
        <label className="label" htmlFor={nameId}>Nome</label>
        <input id={nameId} className="input w-full" maxLength={80} value={form.name} onChange={(e) => onChange({ ...form, name: e.target.value })} />
      </div>
      <div className="space-y-1">
        <p className="label">Mês</p>
        <PrettySelect aria-label="Mês do evento" value={form.month} onChange={(v) => onChange({ ...form, month: v })} placeholder="Escolha o mês" options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))} />
      </div>
      <div className="space-y-1">
        <label className="label" htmlFor={dayId}>Dia (opcional)</label>
        <input id={dayId} className="input w-full" type="text" inputMode="numeric" value={form.day} onChange={(e) => onChange({ ...form, day: e.target.value })} />
      </div>
      <div className="space-y-1">
        <label className="label" htmlFor={amountId}>Montante (€)</label>
        <input id={amountId} className="input w-full tabular-nums" type="text" inputMode="decimal" value={form.amount} onChange={(e) => onChange({ ...form, amount: e.target.value })} />
      </div>
      {error && <p role="alert" className="text-sm" style={{ color: "var(--danger-text)" }}>{error}</p>}
      <button type="submit" className="btn btn-primary w-full" disabled={saving}>
        {saving ? "A guardar..." : "Guardar"}
      </button>
    </form>
  );
}
