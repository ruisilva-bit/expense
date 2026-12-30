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
import {
  applyRuleChange,
  describeHistory,
  monthLabel,
  RULE_ORIGIN,
  RuleChangeError,
  type RuleChangeResult,
  type RuleVersion,
} from "@/lib/rule-versions";

import type { MealAllowanceRule } from "@/lib/monthly-close";

type Rules = {
  members: { id: string; name: string }[];
  mealAllowanceRules: MealAllowanceRule[];
  can_edit: boolean;
  month: string;
  accounts: {
    accountId: string;
    name: string;
    ownerMemberId: string | null;
    fixedAmount: number | null;
    history: { effectiveFrom: string; fixedAmount: number }[];
  }[];
  goals: { goalId: string; name: string; isAnnual: boolean; deadline: string | null; fixedAmount: number | null }[];
  remainderGoalId: string | null;
  eventsGoalId: string | null;
};
type CloseEvent = { id: string; name: string; month: number; day: number | null; amount: number };
type EventFormState = { id: string | null; name: string; month: string; day: string; amount: string };
type Draft = { allowanceRules?: MealAllowanceRule[]; scope: string; fixed: Record<string, string>; remainder?: string; events?: string; removedGoals: string[]; addedGoals: string[] };
type FixedFormState = { accountId: string; name: string; amount: string; month: string; onlyThisMonth: boolean };

const MONTHS = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const euroText = (v: number | null | undefined) => centsToInput(Math.round((v ?? 0) * 100));
const jsonHeaders = async () => ({ "content-type": "application/json", ...(await getClientAuthHeaders()) });
const eventCountLabel = (n: number) => (n === 1 ? "1 evento" : `${n} eventos`);
const eventDateLabel = (ev: CloseEvent) => `${ev.day ? `${ev.day} de ` : ""}${MONTHS[ev.month - 1]}`;
const currentMonthStart = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
};
const versionsOf = (account: Rules["accounts"][number]): RuleVersion[] =>
  account.history.map((h) => ({ accountId: account.accountId, effectiveFrom: h.effectiveFrom, amountCents: Math.round(h.fixedAmount * 100) }));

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
  const [fixedForm, setFixedForm] = useState<FixedFormState | null>(null);
  const [fixedSaving, setFixedSaving] = useState(false);
  const [fixedError, setFixedError] = useState<string | null>(null);
  const [confirmDeleteFrom, setConfirmDeleteFrom] = useState<string | null>(null);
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

  const allowanceRules = d.allowanceRules ?? rules?.mealAllowanceRules ?? [];
  const cardGoals = new Set(allowanceRules.filter((r) => r.destination === "goal").map((r) => r.goalId));
  const fixedGoals = (rules?.goals ?? []).filter(
    (g) => !cardGoals.has(g.goalId) && !g.deadline && ((g.fixedAmount !== null && !d.removedGoals.includes(g.goalId)) || d.addedGoals.includes(g.goalId)),
  );
  const goalOptions = (rules?.goals ?? []).filter((g) => !cardGoals.has(g.goalId)).map((g) => ({ value: g.goalId, label: g.name }));
  const remainderId = d.remainder ?? rules?.remainderGoalId ?? "";
  const eventsId = d.events ?? rules?.eventsGoalId ?? "";
  const addableGoals = (rules?.goals ?? []).filter(
    (g) => !cardGoals.has(g.goalId) && !g.deadline && g.goalId !== remainderId && g.goalId !== eventsId && !fixedGoals.some((f) => f.goalId === g.goalId),
  );

  // Something really changed (typing the same value back does not count).
  // Only the goals still shown count (a goal added then removed leaves no change behind); a goal without
  // a rule compares against 0 (adding it is a change through goalsChanged).
  const dirty = (() => {
    if (!rules) return false;
    const original = new Map<string, number | null>();
    for (const g of rules.goals) original.set(g.goalId, g.fixedAmount);
    const shown = new Set(fixedGoals.map((g) => g.goalId));
    const fixedChanged = Object.entries(d.fixed).some(([id, text]) => shown.has(id) && parseEuroInput(text) !== (original.get(id) ?? 0));
    const goalsChanged =
      d.removedGoals.some((id) => rules.goals.some((g) => g.goalId === id && g.fixedAmount !== null)) ||
      d.addedGoals.some((id) => rules.goals.some((g) => g.goalId === id && g.fixedAmount === null) && !d.removedGoals.includes(id));
    return JSON.stringify(allowanceRules) !== JSON.stringify(rules.mealAllowanceRules) || fixedChanged || goalsChanged || remainderId !== (rules.remainderGoalId ?? "") || eventsId !== (rules.eventsGoalId ?? "");
  })();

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
        body: JSON.stringify({ familyId, goals, mealAllowanceRules: allowanceRules, remainderGoalId: remainderId, eventsGoalId: eventsId || null }),
      });
      // Clear the draft only once the new rules are in: clearing first showed the old values for a moment.
      await mutateRules();
      setDraft(null);
      await globalMutate((key) => typeof key === "string" && key.startsWith("close:"));
      setMessage({ tone: "ok", text: "Alterações guardadas." });
    } catch (e) {
      setMessage({ tone: "error", text: e instanceof Error ? e.message : "Não foi possível guardar as regras." });
    } finally {
      setSaving(false);
    }
  };

  const openFixedForm = (a: Rules["accounts"][number], month = currentMonthStart(), amount?: number) => {
    setFixedError(null);
    setConfirmDeleteFrom(null);
    const inForce = amount ?? a.fixedAmount;
    setFixedForm({ accountId: a.accountId, name: a.name, amount: inForce === null ? "" : euroText(inForce), month, onlyThisMonth: false });
  };
  const fixedAccount = fixedForm ? rules?.accounts.find((a) => a.accountId === fixedForm.accountId) ?? null : null;

  const afterFixedChange = async () => {
    await mutateRules();
    await globalMutate((key) => typeof key === "string" && (key.startsWith("close:") || key.startsWith("dashboard")));
  };

  const saveFixed = async () => {
    if (!fixedForm || !familyId) return;
    const amount = parseEuroInput(fixedForm.amount);
    if (amount === null) return setFixedError("Indique um montante válido (0 ou mais, até 2 casas decimais).");
    setFixedSaving(true);
    setFixedError(null);
    try {
      await fetchClientJson<unknown>("/api/monthly-close/rules/fixed", {
        method: "POST",
        headers: await jsonHeaders(),
        body: JSON.stringify({ familyId, accountId: fixedForm.accountId, amount, fromMonth: fixedForm.month, onlyThisMonth: fixedForm.onlyThisMonth }),
      });
      await afterFixedChange();
      setFixedForm(null);
      setMessage({ tone: "ok", text: `Valor fixo de «${fixedForm.name}» atualizado.` });
    } catch (e) {
      setFixedError(e instanceof Error ? e.message : "Não foi possível guardar o valor fixo.");
    } finally {
      setFixedSaving(false);
    }
  };

  const deleteFixedVersion = async (effectiveFrom: string) => {
    if (!fixedForm || !familyId) return;
    setFixedSaving(true);
    setFixedError(null);
    try {
      await fetchClientJson<unknown>("/api/monthly-close/rules/fixed", {
        method: "DELETE",
        headers: await jsonHeaders(),
        body: JSON.stringify({ familyId, accountId: fixedForm.accountId, effectiveFrom }),
      });
      setConfirmDeleteFrom(null);
      await afterFixedChange();
    } catch (e) {
      setFixedError(e instanceof Error ? e.message : "Não foi possível eliminar a alteração.");
    } finally {
      setFixedSaving(false);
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
              <SectionHeader
                id="regras-contas"
                title="Valores fixos por conta"
                hint="Quanto cada conta recebe por mês. Uma alteração vale a partir do mês escolhido (ou só nesse mês); os meses anteriores mantêm o seu valor."
              />
              <ul className="divide-y divide-[var(--border)]">
                {rules.accounts.map((a) => (
                  <AccountFixedRow key={a.accountId} account={a} canEdit={canEdit} onEdit={() => openFixedForm(a)} />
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

            <section className="card p-4 sm:p-5" aria-labelledby="regras-subsidios">
              <SectionHeader id="regras-subsidios" title="Subsídios de alimentação" hint="Separe o cartão do salário. A totalidade do subsídio pode entrar na conjunta ou ficar por receber num goal da conjunta." />
              {rules.members.map((member) => {
                const rule = allowanceRules.find((r) => r.memberId === member.id);
                const value = rule ? rule.destination === "shared" ? "shared" : rule.goalId ?? "" : "personal";
                return <label key={member.id} className="grid gap-2 py-3 sm:grid-cols-2 sm:items-center">
                  <span className="text-sm font-medium">{member.name}</span>
                  <PrettySelect placeholder="Escolha o destino" aria-label={`Destino do subsídio de ${member.name}`} value={value} disabled={!canEdit}
                    options={[{ value: "personal", label: "Conta pessoal (regra anterior)" }, { value: "shared", label: "Entrada normal na conjunta" },
                      ...rules.goals.filter((g) => g.goalId !== remainderId && g.goalId !== eventsId).map((g) => ({ value: g.goalId, label: `Totalidade para ${g.name} (por receber)` }))]}
                    onChange={(v) => update({ allowanceRules: [...allowanceRules.filter((r) => r.memberId !== member.id),
                      ...(v === "personal" ? [] : [{ memberId: member.id, destination: v === "shared" ? "shared" as const : "goal" as const,
                        ...(v === "shared" ? {} : { goalId: v }) }])] })} />
                </label>;
              })}
              <p className="text-xs text-[var(--foreground-muted)]">Crie primeiro o goal nas poupanças. O valor por receber só passa a disponível quando registar uma devolução.</p>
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
                    className="flex min-h-[5.25rem] flex-col items-start justify-between dash-tile rounded-xl border p-3 text-left transition-colors hover:border-[var(--border-strong)]"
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
                <div className="dash-tile mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3 sm:p-4">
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
                disabled={events.length === 0 && !showList}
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

      <AppDialog
        open={fixedForm !== null}
        title={fixedForm ? `Valor fixo · ${fixedForm.name}` : "Valor fixo"}
        onClose={() => setFixedForm(null)}
      >
        {fixedForm && fixedAccount && (
          <FixedForm
            form={fixedForm}
            versions={versionsOf(fixedAccount)}
            onChange={(f) => {
              setFixedError(null);
              setFixedForm(f);
            }}
            saving={fixedSaving}
            error={fixedError}
            confirmDeleteFrom={confirmDeleteFrom}
            onAskDelete={setConfirmDeleteFrom}
            onDelete={(from) => void deleteFixedVersion(from)}
            onEditVersion={(from, amount) => {
              setFixedError(null);
              setConfirmDeleteFrom(null);
              setFixedForm({ ...fixedForm, month: from, amount: euroText(amount), onlyThisMonth: false });
            }}
            onCancel={() => setFixedForm(null)}
            onSubmit={() => void saveFixed()}
          />
        )}
      </AppDialog>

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

function AccountFixedRow({ account, canEdit, onEdit }: { account: Rules["accounts"][number]; canEdit: boolean; onEdit: () => void }) {
  const history = describeHistory(versionsOf(account), account.accountId);
  return (
    <li className="flex items-center gap-2 py-2.5 sm:gap-3">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{account.name}</p>
        <p className="text-xs text-[var(--foreground-muted)]">
          {history.length === 0 ? (
            "Sem valor fixo definido."
          ) : (
            <>
              <span className="sr-only">Histórico: </span>
              {history.map((h) => h.label).join(" · ")}
            </>
          )}
        </p>
      </div>
      <div className="shrink-0 text-right">
        <p className="text-sm font-semibold tabular-nums">{account.fixedAmount === null ? "—" : formatEur(account.fixedAmount)}</p>
        <p className="text-[11px] text-[var(--foreground-muted)]">este mês</p>
      </div>
      {canEdit && (
        <IconButton label={`Alterar o valor fixo de ${account.name}`} onClick={onEdit}>
          <PencilIcon />
        </IconButton>
      )}
    </li>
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

function FixedForm({
  form,
  versions,
  onChange,
  saving,
  error,
  confirmDeleteFrom,
  onAskDelete,
  onDelete,
  onEditVersion,
  onCancel,
  onSubmit,
}: {
  form: FixedFormState;
  versions: RuleVersion[];
  onChange: (f: FixedFormState) => void;
  saving: boolean;
  error: string | null;
  confirmDeleteFrom: string | null;
  onAskDelete: (from: string | null) => void;
  onDelete: (from: string) => void;
  onEditVersion: (from: string, amount: number) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const amountId = useId();
  const monthId = useId();
  const onlyId = useId();
  const previewId = useId();
  const origin = form.month === RULE_ORIGIN;
  const amount = parseEuroInput(form.amount);
  let preview: RuleChangeResult | null = null;
  let previewError: string | null = null;
  if (amount !== null) {
    try {
      preview = applyRuleChange(versions, { accountId: form.accountId, amountCents: Math.round(amount * 100), fromMonth: form.month, onlyThisMonth: form.onlyThisMonth && !origin });
    } catch (e) {
      previewError = e instanceof RuleChangeError ? e.message : "Alteração inválida.";
    }
  }
  const unchanged = preview !== null && preview.upserts.length === 0 && preview.deletes.length === 0;
  const current = describeHistory(versions, form.accountId);
  const after = preview ? describeHistory(preview.next, form.accountId) : [];
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!unchanged && !previewError) onSubmit();
      }}
    >
      <p className="text-sm text-[var(--foreground-muted)]">Os meses anteriores ao escolhido mantêm o valor que tinham.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label className="label" htmlFor={amountId}>Montante (€)</label>
          <input
            id={amountId}
            className="input w-full text-right tabular-nums"
            type="text"
            inputMode="decimal"
            aria-invalid={form.amount !== "" && amount === null}
            value={form.amount}
            onChange={(e) => onChange({ ...form, amount: e.target.value })}
          />
        </div>
        <div className="space-y-1">
          <label className="label" htmlFor={monthId}>A partir de</label>
          {origin ? (
            <div className="flex items-center gap-2">
              <p id={monthId} className="input flex-1 truncate">Desde o início</p>
              <button type="button" className="btn btn-ghost shrink-0 px-3" onClick={() => onChange({ ...form, month: currentMonthStart() })}>
                Mudar
              </button>
            </div>
          ) : (
            <input
              id={monthId}
              className="input w-full"
              type="month"
              required
              value={form.month.slice(0, 7)}
              onChange={(e) => {
                if (/^\d{4}-\d{2}$/.test(e.target.value)) onChange({ ...form, month: `${e.target.value}-01` });
              }}
            />
          )}
        </div>
      </div>
      {!origin && (
        <label htmlFor={onlyId} className="flex cursor-pointer items-start gap-2.5 text-sm">
          <input id={onlyId} type="checkbox" className="mt-0.5" checked={form.onlyThisMonth} onChange={(e) => onChange({ ...form, onlyThisMonth: e.target.checked })} />
          <span>
            <span className="font-medium">Só em {monthLabel(form.month)}</span>
            <span className="block text-xs text-[var(--foreground-muted)]">No mês seguinte volta o valor que estava em vigor.</span>
          </span>
        </label>
      )}

      <div className="dash-tile rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3" aria-live="polite" id={previewId}>
        <p className="text-xs font-semibold uppercase tracking-wide text-[var(--foreground-muted)]">Resultado</p>
        {previewError ? (
          <p className="mt-1 text-sm" style={{ color: "var(--danger-text)" }}>{previewError}</p>
        ) : amount === null ? (
          <p className="mt-1 text-sm text-[var(--foreground-muted)]">Indique o montante para ver o resultado.</p>
        ) : unchanged ? (
          <p className="mt-1 text-sm text-[var(--foreground-muted)]">Sem alterações: este valor já está em vigor.</p>
        ) : (
          <ul className="mt-1 space-y-0.5 text-sm tabular-nums">
            {after.map((h) => (
              <li key={h.effectiveFrom}>{h.label}</li>
            ))}
          </ul>
        )}
      </div>

      {current.length > 0 && (
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--foreground-muted)]">Histórico atual</p>
          <ul className="divide-y divide-[var(--border)]">
            {current.map((h) => (
              <li key={h.effectiveFrom} className="flex items-center gap-1 py-1">
                <span className="min-w-0 flex-1 text-sm tabular-nums">{h.label}</span>
                {confirmDeleteFrom === h.effectiveFrom ? (
                  <span className="flex shrink-0 items-center gap-1">
                    <button type="button" className="btn btn-ghost px-3" onClick={() => onAskDelete(null)}>Não</button>
                    <button type="button" className="btn btn-danger px-3" disabled={saving} onClick={() => onDelete(h.effectiveFrom)}>
                      Eliminar
                    </button>
                  </span>
                ) : (
                  <>
                    <IconButton label={`Editar «${h.label}»`} onClick={() => onEditVersion(h.effectiveFrom, h.amountCents / 100)}>
                      <PencilIcon />
                    </IconButton>
                    <IconButton
                      label={current.length === 1 ? "Não é possível eliminar o único valor" : `Eliminar «${h.label}»`}
                      tone="danger"
                      disabled={current.length === 1}
                      onClick={() => onAskDelete(h.effectiveFrom)}
                    >
                      <TrashIcon />
                    </IconButton>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && <p role="alert" className="text-sm" style={{ color: "var(--danger-text)" }}>{error}</p>}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancelar</button>
        <button type="submit" className="btn btn-primary" disabled={saving || unchanged || amount === null || previewError !== null}>
          {saving ? "A guardar..." : "Guardar"}
        </button>
      </div>
    </form>
  );
}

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
