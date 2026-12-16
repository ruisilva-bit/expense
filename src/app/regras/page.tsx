"use client";

import { useId, useMemo, useRef, useState } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import { AppDialog } from "@/components/AppDialog";
import { AppNav } from "@/components/AppNav";
import { PrettySelect } from "@/components/PrettySelect";
import { useAppState } from "@/context/AppState";
import { fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";
import { groupEventsByMonth } from "@/lib/close-events";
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
type EventFormState = { id: string | null; name: string; month: string; day: string; amount: string };
type Draft = { scope: string; fixed: Record<string, string>; remainder?: string; events?: string; removedGoals: string[]; addedGoals: string[] };

const MONTHS = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const euroText = (v: number | null | undefined) => centsToInput(Math.round((v ?? 0) * 100));
const jsonHeaders = async () => ({ "content-type": "application/json", ...(await getClientAuthHeaders()) });
const eventCountLabel = (n: number) => (n === 1 ? "1 evento" : `${n} eventos`);
const eventDateLabel = (ev: CloseEvent) => `${ev.day ? `${ev.day} de ` : ""}${MONTHS[ev.month - 1]}`;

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

  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [addGoalValue, setAddGoalValue] = useState("");
  const [eventForm, setEventForm] = useState<EventFormState | null>(null);
  const [eventSaving, setEventSaving] = useState(false);
  const [deletingEvent, setDeletingEvent] = useState<CloseEvent | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [openMonth, setOpenMonth] = useState<number | null>(null);
  const [showList, setShowList] = useState(false);
  const monthPanelRef = useRef<HTMLDivElement | null>(null);
  const monthPanelId = useId();
  const listId = useId();

  const canEdit = Boolean(rules?.can_edit);
  const canEditEvents = Boolean(eventsData?.can_edit ?? rules?.can_edit);
  const scope = `${familyId}`;
  const d: Draft = draft?.scope === scope ? draft : { scope, fixed: {}, removedGoals: [], addedGoals: [] };
  const update = (patch: Partial<Draft>) => {
    setMessage(null);
    setDraft({ ...d, ...patch });
  };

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

  // Something really changed (typing the same value back does not count).
  const dirty = useMemo(() => {
    if (!rules) return false;
    const original = new Map<string, number | null>();
    for (const a of rules.accounts) original.set(a.accountId, a.fixedAmount);
    for (const g of rules.goals) original.set(g.goalId, g.fixedAmount);
    const fixedChanged = Object.entries(d.fixed).some(([id, text]) => parseEuroInput(text) !== (original.get(id) ?? 0) || (original.get(id) ?? null) === null);
    const goalsChanged =
      d.removedGoals.some((id) => rules.goals.some((g) => g.goalId === id && g.fixedAmount !== null)) ||
      d.addedGoals.some((id) => rules.goals.some((g) => g.goalId === id && g.fixedAmount === null) && !d.removedGoals.includes(id));
    return fixedChanged || goalsChanged || remainderId !== (rules.remainderGoalId ?? "") || eventsId !== (rules.eventsGoalId ?? "");
  }, [rules, d.fixed, d.removedGoals, d.addedGoals, remainderId, eventsId]);

  const events = useMemo(() => eventsData?.events ?? [], [eventsData?.events]);
  const months = useMemo(() => groupEventsByMonth(events), [events]);
  const yearTotalCents = months.reduce((sum, m) => sum + m.totalCents, 0);
  const currentMonth = new Date().getMonth() + 1;
  const maxMonthCents = Math.max(1, ...months.map((m) => m.totalCents));

  const save = async () => {
    if (!rules || !familyId) return;
    if (!remainderId) {
      setMessage({ tone: "error", text: "Escolha a poupança que recebe o resto do mês." });
      return;
    }
    const accounts: { accountId: string; fixedAmount: number }[] = [];
    for (const a of rules.accounts) {
      if (a.fixedAmount === null && d.fixed[a.accountId] === undefined) continue;
      const v = parseEuroInput(fixedText(a.accountId, a.fixedAmount));
      if (v === null) return setMessage({ tone: "error", text: `Valor inválido em «${a.name}».` });
      accounts.push({ accountId: a.accountId, fixedAmount: v });
    }
    const goals: { goalId: string; fixedAmount: number }[] = [];
    for (const g of fixedGoals) {
      const v = parseEuroInput(fixedText(g.goalId, g.fixedAmount));
      if (v === null) return setMessage({ tone: "error", text: `Valor inválido em «${g.name}».` });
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
      setMessage({ tone: "ok", text: "Alterações guardadas." });
    } catch (e) {
      setMessage({ tone: "error", text: e instanceof Error ? e.message : "Não foi possível guardar as regras." });
    } finally {
      setSaving(false);
    }
  };

  const openEventForm = (form: EventFormState) => {
    setDialogError(null);
    setEventForm(form);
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
    setEventSaving(true);
    setDialogError(null);
    try {
      await fetchClientJson<unknown>("/api/monthly-close/events", {
        method: eventForm.id ? "PATCH" : "POST",
        headers: await jsonHeaders(),
        body: JSON.stringify({ familyId, ...(eventForm.id ? { id: eventForm.id } : {}), name: eventForm.name.trim(), month, day, amount }),
      });
      setEventForm(null);
      setOpenMonth(month);
      await mutateEvents();
      await globalMutate((key) => typeof key === "string" && key.startsWith("close:"));
    } catch (e) {
      setDialogError(e instanceof Error ? e.message : "Não foi possível guardar o evento.");
    } finally {
      setEventSaving(false);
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

  const toggleMonth = (month: number) => {
    const next = openMonth === month ? null : month;
    setOpenMonth(next);
    if (next !== null) {
      requestAnimationFrame(() => monthPanelRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    }
  };

  const loadError = error ?? eventsError;
  const opened = openMonth ? months[openMonth - 1] : null;

  const eventRow = (ev: CloseEvent, showMonth: boolean) => (
    <li key={ev.id} className="flex items-center gap-2 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{ev.name}</p>
        <p className="text-xs text-[var(--foreground-muted)]">{showMonth ? eventDateLabel(ev) : ev.day ? `Dia ${ev.day}` : "Sem dia definido"}</p>
      </div>
      <span className="shrink-0 text-sm font-semibold tabular-nums">{formatEur(ev.amount)}</span>
      {canEditEvents && (
        <div className="flex shrink-0">
          <IconButton label={`Editar ${ev.name}`} onClick={() => openEventForm({ id: ev.id, name: ev.name, month: String(ev.month), day: ev.day ? String(ev.day) : "", amount: euroText(ev.amount) })}>
            <PencilIcon />
          </IconButton>
          <IconButton label={`Eliminar ${ev.name}`} tone="danger" onClick={() => { setDialogError(null); setDeletingEvent(ev); }}>
            <TrashIcon />
          </IconButton>
        </div>
      )}
    </li>
  );

  return (
    <div className="min-h-screen app-shell">
      <AppNav />
      <main className="app-main max-w-4xl space-y-6">
        <div className="page-header">
          <div>
            <p className="page-kicker">Regras</p>
            <h1 className="page-title">{selectedFamily ? "Regras do fecho do mês" : "Selecione uma família"}</h1>
            <p className="page-subtitle">
              {canEdit ? "Defina os valores fixos, o destino do resto do mês e os eventos do ano." : "Apenas os proprietários da família podem alterar estas regras."}
            </p>
          </div>
        </div>

        {!selectedFamily && <div className="card p-4">Selecione primeiro uma família.</div>}
        {loadError && (
          <div role="alert" className="status-banner status-banner-error">
            {loadError.message}
          </div>
        )}
        {selectedFamily && !rules && !error && <div className="skeleton-block h-40" />}

        {rules && (
          <form
            className="space-y-6"
            aria-label="Regras do fecho"
            onSubmit={(e) => {
              e.preventDefault();
              if (canEdit && dirty && !saving) void save();
            }}
          >
            <section className="card p-4 sm:p-5" aria-labelledby="regras-contas">
              <SectionHeader id="regras-contas" title="Valores fixos por conta" hint="Quanto cada conta recebe todos os meses." />
              <ul className="divide-y divide-[var(--border)]">
                {rules.accounts.map((a) => (
                  <AmountRow
                    key={a.accountId}
                    label={a.name}
                    value={fixedText(a.accountId, a.fixedAmount)}
                    readOnly={!canEdit}
                    onChange={(text) => update({ fixed: { ...d.fixed, [a.accountId]: text } })}
                  />
                ))}
              </ul>
            </section>

            <section className="card p-4 sm:p-5" aria-labelledby="regras-poupancas">
              <SectionHeader id="regras-poupancas" title="Poupanças fixas" hint="Apenas poupanças sem prazo. As que têm prazo são calculadas automaticamente." />
              {fixedGoals.length === 0 && <p className="py-2 text-sm text-[var(--foreground-muted)]">Sem poupanças fixas.</p>}
              <ul className="divide-y divide-[var(--border)]">
                {fixedGoals.map((g) => (
                  <AmountRow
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
              </ul>
              {canEdit && addableGoals.length > 0 && (
                <div className="mt-2 flex items-center gap-2 border-t border-[var(--border)] pt-3">
                  <div className="min-w-0 flex-1">
                    <PrettySelect
                      aria-label="Poupança a adicionar"
                      value={addGoalValue}
                      onChange={setAddGoalValue}
                      placeholder="Adicionar uma poupança…"
                      options={addableGoals.map((g) => ({ value: g.goalId, label: g.name }))}
                    />
                  </div>
                  <IconButton
                    label="Adicionar poupança fixa"
                    bordered
                    disabled={!addGoalValue}
                    onClick={() => {
                      update({ addedGoals: [...d.addedGoals, addGoalValue], removedGoals: d.removedGoals.filter((id) => id !== addGoalValue), fixed: { ...d.fixed, [addGoalValue]: d.fixed[addGoalValue] ?? "0,00" } });
                      setAddGoalValue("");
                    }}
                  >
                    <PlusIcon />
                  </IconButton>
                </div>
              )}
            </section>

            <section className="card p-4 sm:p-5" aria-labelledby="regras-destinos">
              <SectionHeader id="regras-destinos" title="Destinos" hint="Para onde vai o que sobra no fim do mês e o dinheiro dos eventos." />
              <div className="divide-y divide-[var(--border)]">
                <div className="grid gap-1.5 py-3 sm:grid-cols-[minmax(0,1fr)_17rem] sm:items-center sm:gap-4">
                  <p className="text-sm font-medium" id="regras-sobra">Resto do mês (sobra)</p>
                  <PrettySelect aria-labelledby="regras-sobra" value={remainderId} onChange={(v) => update({ remainder: v })} placeholder="Escolha uma poupança" options={goalOptions} disabled={!canEdit} />
                </div>
                <div className="grid gap-1.5 py-3 sm:grid-cols-[minmax(0,1fr)_17rem] sm:items-center sm:gap-4">
                  <p className="text-sm font-medium" id="regras-eventos-destino">Presentes e eventos do mês</p>
                  <PrettySelect
                    aria-labelledby="regras-eventos-destino"
                    value={eventsId}
                    onChange={(v) => update({ events: v })}
                    placeholder="Nenhuma"
                    options={[{ value: "", label: "Nenhuma" }, ...goalOptions]}
                    disabled={!canEdit}
                  />
                </div>
              </div>
            </section>

            {canEdit && (
              <div className="sticky bottom-3 z-20 sm:bottom-4">
                <div className="card flex items-center gap-3 p-3 shadow-[var(--shadow-md)]">
                  <p
                    role={message?.tone === "error" ? "alert" : "status"}
                    className="min-w-0 flex-1 text-sm"
                    style={{ color: message?.tone === "error" ? "var(--danger-text)" : message?.tone === "ok" ? "var(--accent)" : "var(--foreground-muted)" }}
                  >
                    {message?.text ?? (dirty ? "Tem alterações por guardar." : "Sem alterações.")}
                  </p>
                  <button type="submit" className="btn btn-primary shrink-0" disabled={!dirty || saving}>
                    {saving ? "A guardar..." : "Guardar alterações"}
                  </button>
                </div>
              </div>
            )}
          </form>
        )}

        {rules && (
          <section className="card p-4 sm:p-5" aria-labelledby="regras-eventos">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 id="regras-eventos" className="text-base font-semibold">Eventos do ano</h2>
                <p className="text-sm text-[var(--foreground-muted)]">
                  <span className="font-semibold tabular-nums text-[var(--foreground)]">{formatEur(yearTotalCents / 100)}</span> por ano · {eventCountLabel(events.length)}
                </p>
              </div>
              {canEditEvents && (
                <IconButton label="Adicionar evento" bordered onClick={() => openEventForm({ id: null, name: "", month: openMonth ? String(openMonth) : "", day: "", amount: "" })}>
                  <PlusIcon />
                </IconButton>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4">
              {months.map((m) => {
                const isOpen = openMonth === m.month;
                const isCurrent = m.month === currentMonth;
                return (
                  <button
                    key={m.month}
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={monthPanelId}
                    aria-label={`${MONTHS[m.month - 1]}: ${m.count ? `${formatEur(m.totalCents / 100)}, ${eventCountLabel(m.count)}` : "sem eventos"}`}
                    onClick={() => toggleMonth(m.month)}
                    className="flex min-h-[5.25rem] flex-col items-start justify-between rounded-xl border p-3 text-left transition-colors hover:border-[var(--border-strong)]"
                    style={{
                      borderColor: isOpen ? "var(--accent)" : "var(--border)",
                      background: isOpen ? "var(--accent-soft)" : m.count ? "var(--surface)" : "var(--surface-muted)",
                      boxShadow: isOpen ? "0 0 0 2px var(--ring)" : undefined,
                    }}
                  >
                    <span className="flex w-full items-center justify-between gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--foreground-muted)]">
                      {MONTHS[m.month - 1]}
                      {isCurrent && <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--gold)]" title="Mês atual" />}
                    </span>
                    <span className={`text-base font-semibold tabular-nums ${m.count ? "" : "text-[var(--foreground-soft)]"}`}>
                      {m.count ? formatEur(m.totalCents / 100) : "—"}
                    </span>
                    <span className="flex w-full items-center gap-2">
                      <span className="text-xs text-[var(--foreground-muted)]">{m.count ? eventCountLabel(m.count) : "Sem eventos"}</span>
                      {m.count > 0 && (
                        <span aria-hidden className="ml-auto h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-strong)]" style={{ maxWidth: "3.5rem" }}>
                          <span className="block h-full rounded-full bg-[var(--accent)]" style={{ width: `${Math.max(8, Math.round((m.totalCents / maxMonthCents) * 100))}%` }} />
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>

            <div id={monthPanelId} ref={monthPanelRef} className="scroll-mb-28">
              {opened && (
                <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3 sm:p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">
                      {MONTHS[opened.month - 1]} · <span className="tabular-nums">{formatEur(opened.totalCents / 100)}</span>
                    </h3>
                    <IconButton label={`Fechar ${MONTHS[opened.month - 1]}`} onClick={() => setOpenMonth(null)}>
                      <CloseIcon />
                    </IconButton>
                  </div>
                  {opened.count === 0 ? (
                    <p className="py-2 text-sm text-[var(--foreground-muted)]">Sem eventos neste mês.</p>
                  ) : (
                    <ul className="divide-y divide-[var(--border)]">{opened.events.map((ev) => eventRow(ev, false))}</ul>
                  )}
                  {canEditEvents && (
                    <button
                      type="button"
                      className="btn btn-ghost mt-2 w-full sm:w-auto"
                      onClick={() => openEventForm({ id: null, name: "", month: String(opened.month), day: "", amount: "" })}
                    >
                      <PlusIcon /> Adicionar evento em {MONTHS[opened.month - 1]}
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="mt-4 border-t border-[var(--border)] pt-3">
              <button
                type="button"
                className="btn btn-ghost w-full sm:w-auto"
                aria-expanded={showList}
                aria-controls={listId}
                onClick={() => setShowList((v) => !v)}
                disabled={events.length === 0}
              >
                <ChevronIcon open={showList} /> {showList ? "Esconder lista completa" : "Ver lista completa"}
              </button>
              <div id={listId} hidden={!showList}>
                {showList && (
                  <div className="mt-3 space-y-3">
                    {months
                      .filter((m) => m.count > 0)
                      .map((m) => (
                        <div key={m.month}>
                          <p className="flex justify-between text-xs font-semibold uppercase tracking-wide text-[var(--foreground-muted)]">
                            <span>{MONTHS[m.month - 1]}</span>
                            <span className="tabular-nums">{formatEur(m.totalCents / 100)}</span>
                          </p>
                          <ul className="divide-y divide-[var(--border)]">{m.events.map((ev) => eventRow(ev, true))}</ul>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </div>
          </section>
        )}
      </main>

      <AppDialog open={eventForm !== null} title={eventForm?.id ? "Editar evento" : "Novo evento"} onClose={() => setEventForm(null)}>
        {eventForm && <EventForm form={eventForm} onChange={setEventForm} saving={eventSaving} error={dialogError} onCancel={() => setEventForm(null)} onSubmit={() => void saveEvent()} />}
      </AppDialog>

      <AppDialog open={deletingEvent !== null} title="Eliminar evento" onClose={() => setDeletingEvent(null)}>
        <p className="text-sm text-[var(--foreground-muted)]">{`Pretende eliminar o evento «${deletingEvent?.name ?? ""}»?`}</p>
        {dialogError && (
          <p role="alert" className="text-sm" style={{ color: "var(--danger-text)" }}>{dialogError}</p>
        )}
        <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" className="btn btn-ghost" onClick={() => setDeletingEvent(null)}>Cancelar</button>
          <button type="button" className="btn btn-danger" onClick={() => void removeEvent()}>Eliminar</button>
        </div>
      </AppDialog>
    </div>
  );
}

function SectionHeader({ id, title, hint }: { id: string; title: string; hint?: string }) {
  return (
    <div className="mb-1">
      <h2 id={id} className="text-base font-semibold">{title}</h2>
      {hint && <p className="text-sm text-[var(--foreground-muted)]">{hint}</p>}
    </div>
  );
}

function AmountRow({ label, value, readOnly, onChange, onRemove }: { label: string; value: string; readOnly: boolean; onChange: (t: string) => void; onRemove?: () => void }) {
  const id = useId();
  const invalid = parseEuroInput(value) === null;
  return (
    <li className="flex items-center gap-2 py-2.5 sm:gap-3">
      <label className="min-w-0 flex-1 truncate text-sm font-medium" htmlFor={id}>{label}</label>
      <div className="relative w-28 shrink-0 sm:w-40">
        <input
          id={id}
          className="input text-right tabular-nums"
          style={{ paddingRight: "1.9rem" }}
          type="text"
          inputMode="decimal"
          readOnly={readOnly}
          aria-invalid={invalid}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <span aria-hidden className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-[var(--foreground-soft)]">€</span>
      </div>
      {!readOnly && onRemove && (
        <IconButton label={`Remover ${label}`} tone="danger" onClick={onRemove}>
          <TrashIcon />
        </IconButton>
      )}
    </li>
  );
}

function IconButton({ label, onClick, children, tone, bordered, disabled }: { label: string; onClick: () => void; children: React.ReactNode; tone?: "danger"; bordered?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-[var(--surface-strong)] disabled:cursor-not-allowed disabled:opacity-45 ${bordered ? "border border-[var(--border-strong)] bg-[var(--surface)]" : ""}`}
      style={{ color: tone === "danger" ? "var(--danger-text)" : "var(--foreground-muted)" }}
    >
      {children}
    </button>
  );
}

const svgProps = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;
const PlusIcon = () => (<svg {...svgProps}><path d="M12 5v14M5 12h14" /></svg>);
const TrashIcon = () => (<svg {...svgProps}><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></svg>);
const PencilIcon = () => (<svg {...svgProps}><path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4" /></svg>);
const CloseIcon = () => (<svg {...svgProps}><path d="M6 6l12 12M18 6L6 18" /></svg>);
const ChevronIcon = ({ open }: { open: boolean }) => (
  <svg {...svgProps} style={{ transform: open ? "rotate(180deg)" : undefined, transition: "transform 150ms ease" }}><path d="M6 9l6 6 6-6" /></svg>
);

function EventForm({ form, onChange, saving, error, onCancel, onSubmit }: { form: EventFormState; onChange: (f: EventFormState) => void; saving: boolean; error: string | null; onCancel: () => void; onSubmit: () => void }) {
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
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className="label" htmlFor={dayId}>Dia (opcional)</label>
          <input id={dayId} className="input w-full" type="text" inputMode="numeric" value={form.day} onChange={(e) => onChange({ ...form, day: e.target.value })} />
        </div>
        <div className="space-y-1">
          <label className="label" htmlFor={amountId}>Montante (€)</label>
          <input id={amountId} className="input w-full text-right tabular-nums" type="text" inputMode="decimal" value={form.amount} onChange={(e) => onChange({ ...form, amount: e.target.value })} />
        </div>
      </div>
      {error && <p role="alert" className="text-sm" style={{ color: "var(--danger-text)" }}>{error}</p>}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancelar</button>
        <button type="submit" className="btn btn-primary" disabled={saving}>
          {saving ? "A guardar..." : "Guardar"}
        </button>
      </div>
    </form>
  );
}
