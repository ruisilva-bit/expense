"use client";

import { useState } from "react";
import useSWR from "swr";
import { AppDialog } from "@/components/AppDialog";
import { AppNav } from "@/components/AppNav";
import { TransactionWizard } from "@/components/TransactionWizard";
import { AnalysisPanel } from "@/components/dashboard/AnalysisPanel";
import { CategoryShare, SavingsPaidShare } from "@/components/dashboard/CategoryShare";
import { MonthEvents } from "@/components/dashboard/MonthEvents";
import { MonthIncome } from "@/components/dashboard/MonthIncome";
import { PendingRecurring } from "@/components/dashboard/PendingRecurring";
import { SavingsOverview } from "@/components/dashboard/SavingsOverview";
import { ALL_COLOR, eurCents, monthTitle, type DashboardMonthPayload } from "@/components/dashboard/shared";
import { SpendEvolution } from "@/components/dashboard/SpendEvolution";
import { SpendHero } from "@/components/dashboard/SpendHero";
import { useAppState } from "@/context/AppState";
import { fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";
import { addMonths } from "@/lib/dashboard-month";
import { paceStats, type DashboardPeriod } from "@/lib/dashboard-period";

const fetchDashboard = async (query: string) => {
  const headers = await getClientAuthHeaders();
  return fetchClientJson<DashboardMonthPayload>(`/api/dashboard?${query}`, { method: "GET", headers });
};

function Chevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={dir === "left" ? "M15 6l-6 6 6 6" : "M9 6l6 6-6 6"} />
    </svg>
  );
}

type Choice = {
  familyId: string | null;
  period: DashboardPeriod;
  month: string | null;
  year: string | null;
  scope: string | null;
};

const PERIODS: Array<[DashboardPeriod, string]> = [
  ["month", "Mês"],
  ["year", "Ano"],
];

export default function DashboardPage() {
  const { selectedFamily, selectedAccount, isFamiliesLoading, familiesError } = useAppState();
  // null = what the server picks: the current month / year (Europe/Lisbon) and the shared account.
  // Choices are tied to the family they were made in: another family starts from the defaults again.
  const [choice, setChoice] = useState<Choice>({ familyId: null, period: "month", month: null, year: null, scope: null });
  const [isWizardOpen, setIsWizardOpen] = useState(false);

  const familyId = selectedFamily?.id ?? null;
  const current: Choice =
    choice.familyId === familyId ? choice : { familyId, period: choice.period, month: null, year: null, scope: null };
  const { period, month, year, scope } = current;
  const update = (patch: Partial<Choice>) => setChoice({ ...current, familyId, ...patch });
  const query = familyId
    ? new URLSearchParams({
        familyId,
        ...(period === "year" ? { period: "year", ...(year ? { year } : {}) } : month ? { month } : {}),
        ...(scope ? { scope } : {}),
      }).toString()
    : null;
  const { data, error, mutate } = useSWR(query ? `dashboard:${query}` : null, () => fetchDashboard(query!), {
    keepPreviousData: true,
  });
  // Keep-previous data of another family (or of the other period) must not be shown.
  const view = data && data.familyId === familyId && (data.period ?? "month") === period ? data : null;

  const activeScope = view?.scope ?? null;
  const scopeColor =
    activeScope && activeScope !== "all" ? (view?.accounts.find((a) => a.accountId === activeScope)?.color ?? ALL_COLOR) : ALL_COLOR;
  const hasRule =
    activeScope === "all"
      ? Boolean(view?.accounts.some((a) => a.hasRule))
      : Boolean(view?.accounts.find((a) => a.accountId === activeScope)?.hasRule);
  const tabs = view ? [...view.accounts.map((a) => ({ id: a.accountId, label: a.name })), { id: "all", label: "Todas" }] : [];

  // Events are household-level (paid from the shared "Presentes/Eventos do mês" savings): Conjunta and Todas only.
  const activeAccount = view?.accounts.find((a) => a.accountId === activeScope);
  const showEvents = Boolean(
    view?.monthEvents && (activeScope === "all" || (activeAccount && activeAccount.ownerMemberId === null))
  );
  const isYear = period === "year";
  const viewYear = view ? (view.year ?? view.month.slice(0, 4)) : null;
  const isCurrent = view ? (isYear ? viewYear === view.today.slice(0, 4) : view.month === `${view.today.slice(0, 7)}-01`) : true;
  const title = view ? (isYear ? (viewYear as string) : monthTitle(view.month)) : "Painel";
  const step = (delta: number) => {
    if (!view) return;
    if (isYear) update({ year: String(Number(viewYear) + delta) });
    else update({ month: addMonths(view.month, delta) });
  };
  const inPeriod = isYear ? `em ${viewYear}` : "este mês";
  const emptyIn = isYear ? "neste ano" : "neste mês";
  const evolution = (isYear ? view?.months : view?.lastSixMonths) ?? [];
  const stats =
    view && activeScope !== "all"
      ? paceStats({
          period,
          key: isYear ? (viewYear as string) : view.month,
          today: view.today,
          spentCents: view.summary.spentCents,
          availableCents: view.summary.availableCents,
          hasFixed: hasRule && view.summary.fixedCents > 0,
        }).map((st) => ({ label: st.label, value: st.cents !== undefined ? eurCents(st.cents) : String(st.count ?? 0) }))
      : [];

  return (
    <div className="min-h-screen app-shell">
      <AppNav />
      <main className="app-main page-dashboard mx-auto flex max-w-xl flex-col gap-4 pb-24 md:max-w-5xl xl:max-w-7xl">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="m-0 text-xs font-semibold uppercase tracking-[.06em] text-[var(--foreground-muted)]">
              {selectedFamily?.name ?? "Painel"}
            </p>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className="flex h-11 w-11 items-center justify-center rounded-xl text-[var(--foreground-soft)] hover:bg-[var(--surface-muted)]"
                  aria-label={isYear ? "Ano anterior" : "Mês anterior"}
                  disabled={!view}
                  onClick={() => step(-1)}
                >
                  <Chevron dir="left" />
                </button>
                <h1 className="m-0 text-2xl font-bold tabular-nums [font-family:var(--font-space-grotesk),var(--font-geist),sans-serif] sm:text-[28px]">
                  {title}
                </h1>
                <button
                  type="button"
                  className="flex h-11 w-11 items-center justify-center rounded-xl text-[var(--foreground-soft)] hover:bg-[var(--surface-muted)] disabled:opacity-40"
                  aria-label={isYear ? "Ano seguinte" : "Mês seguinte"}
                  disabled={!view || isCurrent}
                  onClick={() => step(1)}
                >
                  <Chevron dir="right" />
                </button>
              </div>
              <div role="group" aria-label="Período do painel" className="dash-seg flex gap-1 rounded-full bg-[var(--surface-muted)] p-1">
                {PERIODS.map(([id, text]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={period === id}
                    onClick={() => update({ period: id })}
                    className={`min-h-11 min-w-16 rounded-full px-3 text-[13px] font-semibold ${
                      period === id ? "bg-[#1B1F2A] text-white" : "text-[var(--foreground-soft)]"
                    }`}
                  >
                    {text}
                  </button>
                ))}
              </div>
            </div>
            {view && !isCurrent && (
              <button
                type="button"
                className="ml-1 min-h-11 text-xs font-semibold text-[var(--accent-strong)]"
                onClick={() => update(isYear ? { year: null } : { month: null })}
              >
                {isYear ? "Voltar ao ano atual" : "Voltar ao mês atual"}
              </button>
            )}
          </div>
          {view && view.wizardAccounts.length > 0 && (
            <button
              type="button"
              aria-label="Registar despesa"
              className="flex h-12 w-12 flex-none items-center justify-center rounded-2xl bg-[#1B1F2A] text-white"
              onClick={() => setIsWizardOpen(true)}
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
          )}
        </div>

        {familiesError && <div className="status-banner status-banner-error">Erro ao carregar as famílias: {familiesError}</div>}
        {error && <div className="status-banner status-banner-error">Erro no painel: {error.message}</div>}
        {!selectedFamily && !isFamiliesLoading && <div className="empty-state">Selecione primeiro uma família.</div>}

        {(isFamiliesLoading || (!view && !error && selectedFamily)) && (
          <div className="loading-state space-y-4">
            <div className="skeleton-block h-11 rounded-full" />
            <div className="skeleton-block h-40 rounded-3xl" />
            <div className="skeleton-block h-48" />
          </div>
        )}

        {selectedFamily && view && view.accounts.length === 0 && (
          <div className="card p-4 text-sm">Ainda não tem acesso a nenhuma conta ativa desta família.</div>
        )}

        {selectedFamily && view && view.accounts.length > 0 && (
          <div className="dash-grid" data-period={period}>
            <div role="tablist" aria-label="Conta" className="dash-tabs flex gap-1.5 rounded-full bg-[var(--surface-muted)] p-1">
              {tabs.map((tab) => {
                const selected = tab.id === activeScope;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => update({ scope: tab.id })}
                    className={`min-h-11 min-w-0 flex-1 truncate rounded-full px-2 text-[13px] font-semibold ${
                      selected ? "bg-[#1B1F2A] text-white" : "bg-transparent text-[var(--foreground-soft)]"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Order of interest: what is left, where it went, what is still due, the rest. */}
            <div className="dash-card dash-hero">
              <SpendHero
                label={`Gasto ${inPeriod}`}
                spentCents={view.summary.spentCents}
                fixedCents={view.summary.fixedCents}
                availableCents={view.summary.availableCents}
                hasRule={hasRule}
                color={scopeColor}
                fixedCaption={`de ${eurCents(view.summary.fixedCents)} fixos${isYear ? " (12 meses)" : ""}`}
                perAccount={activeScope === "all" ? view.summary.perAccount : undefined}
                accounts={view.accounts}
                stats={stats}
              />
            </div>

            <div className="dash-card dash-cats">
              <CategoryShare byCategory={view.summary.byCategory} emptyText={`Ainda não há despesas ${emptyIn}.`} />
            </div>

            {(view.pendingRecurring || showEvents) && (
              <div className="dash-side">
                {view.pendingRecurring && (
                  <div className="dash-card dash-pending">
                    <PendingRecurring
                      paidCount={view.pendingRecurring.paidCount}
                      items={view.pendingRecurring.items}
                      totalCents={view.pendingRecurring.totalCents}
                      color={scopeColor}
                    />
                  </div>
                )}
                {showEvents && (
                  <div className="dash-card dash-events">
                    <MonthEvents events={view.monthEvents ?? []} totalCents={view.monthEventsTotalCents ?? 0} month={view.month} color={scopeColor} />
                  </div>
                )}
              </div>
            )}

            <div className="dash-card dash-fromsav">
              <SavingsPaidShare
                totalCents={view.summary.savingsPaidCents ?? 0}
                byCategory={view.summary.savingsByCategory ?? []}
                emptyText={`Nada pago com poupanças ${emptyIn}.`}
              />
            </div>

            <div className="dash-card dash-savings">
              <SavingsOverview totalCents={view.savings.totalCents} goals={view.savings.goals} />
            </div>

            <div className="dash-card dash-income">
              <MonthIncome
                incomeByMember={view.summary.incomeByMember}
                accounts={view.accounts}
                title={`Entrou ${inPeriod}`}
                emptyText={`Ainda não há rendimentos com referência a ${isYear ? "este ano" : "este mês"}.`}
              />
            </div>

            <div className="dash-card dash-six">
              <SpendEvolution
                months={evolution}
                color={scopeColor}
                caption={isYear ? (viewYear as string) : "últimos 6 meses"}
                highlight={isYear ? (isCurrent ? `${view.today.slice(0, 7)}-01` : null) : view.month}
              />
            </div>

            <div className="dash-card dash-analysis">
              <AnalysisPanel
                familyId={selectedFamily.id}
                monthPoints={view.analysis.points}
                accounts={view.accounts}
                members={view.members}
                monthCaption={isYear ? `Os 12 meses de ${viewYear}.` : "Últimos 12 meses."}
              />
            </div>

            {isWizardOpen && (
              <AppDialog
                open={isWizardOpen}
                onClose={() => setIsWizardOpen(false)}
                title="Criar transação"
                subtitle={selectedFamily.name}
                maxWidthClassName="max-w-2xl"
              >
                <TransactionWizard
                  familyId={selectedFamily.id}
                  accounts={view.wizardAccounts}
                  categories={view.categories}
                  loans={view.loans}
                  goals={view.savings.goals}
                  defaultAccountId={
                    activeScope && activeScope !== "all" ? activeScope : (selectedAccount?.id ?? view.defaultScope)
                  }
                  categoryUsageCount={view.category_usage}
                  onCreated={() => {
                    setIsWizardOpen(false);
                    void mutate();
                  }}
                />
              </AppDialog>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
