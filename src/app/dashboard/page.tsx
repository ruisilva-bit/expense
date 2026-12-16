"use client";

import { useState } from "react";
import useSWR from "swr";
import { AppDialog } from "@/components/AppDialog";
import { AppNav } from "@/components/AppNav";
import { TransactionWizard } from "@/components/TransactionWizard";
import { AccountAvailability } from "@/components/dashboard/AccountAvailability";
import { AnalysisPanel } from "@/components/dashboard/AnalysisPanel";
import { CategoryShare, SavingsPaidShare } from "@/components/dashboard/CategoryShare";
import { MonthIncome } from "@/components/dashboard/MonthIncome";
import { PendingRecurring } from "@/components/dashboard/PendingRecurring";
import { SavingsOverview } from "@/components/dashboard/SavingsOverview";
import { ALL_COLOR, monthTitle, type DashboardMonthPayload } from "@/components/dashboard/shared";
import { SixMonthSpend } from "@/components/dashboard/SixMonthSpend";
import { SpendHero } from "@/components/dashboard/SpendHero";
import { useAppState } from "@/context/AppState";
import { fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";
import { addMonths } from "@/lib/dashboard-month";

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

export default function DashboardPage() {
  const { selectedFamily, selectedAccount, isFamiliesLoading, familiesError } = useAppState();
  // null = what the server picks: the current month (Europe/Lisbon) and the shared account.
  // Choices are tied to the family they were made in: another family starts from the defaults again.
  const [choice, setChoice] = useState<{ familyId: string | null; month: string | null; scope: string | null }>({
    familyId: null,
    month: null,
    scope: null,
  });
  const [isWizardOpen, setIsWizardOpen] = useState(false);

  const familyId = selectedFamily?.id ?? null;
  const month = choice.familyId === familyId ? choice.month : null;
  const scope = choice.familyId === familyId ? choice.scope : null;
  const setMonth = (next: string | null) => setChoice({ familyId, month: next, scope });
  const setScope = (next: string | null) => setChoice({ familyId, month, scope: next });
  const query = familyId
    ? new URLSearchParams({ familyId, ...(month ? { month } : {}), ...(scope ? { scope } : {}) }).toString()
    : null;
  const { data, error, mutate } = useSWR(query ? `dashboard:${query}` : null, () => fetchDashboard(query!), {
    keepPreviousData: true,
  });
  // Keep-previous data of another family must not be shown.
  const view = data && data.familyId === familyId ? data : null;

  const activeScope = view?.scope ?? null;
  const scopeColor =
    activeScope && activeScope !== "all" ? (view?.accounts.find((a) => a.accountId === activeScope)?.color ?? ALL_COLOR) : ALL_COLOR;
  const hasRule =
    activeScope === "all"
      ? Boolean(view?.accounts.some((a) => a.hasRule))
      : Boolean(view?.accounts.find((a) => a.accountId === activeScope)?.hasRule);
  const tabs = view ? [...view.accounts.map((a) => ({ id: a.accountId, label: a.name })), { id: "all", label: "Todas" }] : [];
  const isCurrentMonth = view ? view.month === `${view.today.slice(0, 7)}-01` : true;

  return (
    <div className="min-h-screen app-shell">
      <AppNav />
      <main className="app-main page-dashboard mx-auto flex max-w-xl flex-col gap-4 pb-24 md:max-w-5xl xl:max-w-7xl">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="m-0 text-xs font-semibold uppercase tracking-[.06em] text-[var(--foreground-muted)]">
              {selectedFamily?.name ?? "Painel"}
            </p>
            <div className="mt-0.5 flex items-center gap-1">
              <button
                type="button"
                className="flex h-11 w-11 items-center justify-center rounded-xl text-[var(--foreground-soft)] hover:bg-[var(--surface-muted)]"
                aria-label="Mês anterior"
                disabled={!view}
                onClick={() => view && setMonth(addMonths(view.month, -1))}
              >
                <Chevron dir="left" />
              </button>
              <h1 className="m-0 text-2xl font-bold tabular-nums [font-family:var(--font-space-grotesk),var(--font-geist),sans-serif] sm:text-[28px]">
                {view ? monthTitle(view.month) : "Painel"}
              </h1>
              <button
                type="button"
                className="flex h-11 w-11 items-center justify-center rounded-xl text-[var(--foreground-soft)] hover:bg-[var(--surface-muted)] disabled:opacity-40"
                aria-label="Mês seguinte"
                disabled={!view || isCurrentMonth}
                onClick={() => view && setMonth(addMonths(view.month, 1))}
              >
                <Chevron dir="right" />
              </button>
            </div>
            {view && !isCurrentMonth && (
              <button type="button" className="ml-1 text-xs font-semibold text-[var(--accent-strong)]" onClick={() => setMonth(null)}>
                Voltar ao mês atual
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
          <div className="dash-grid" data-has-avail={activeScope === "all" ? "true" : "false"}>
            <div role="tablist" aria-label="Conta" className="dash-tabs flex gap-1.5 rounded-full bg-[var(--surface-muted)] p-1">
              {tabs.map((tab) => {
                const selected = tab.id === activeScope;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setScope(tab.id)}
                    className={`min-h-11 min-w-0 flex-1 truncate rounded-full px-2 text-[13px] font-semibold ${
                      selected ? "bg-[#1B1F2A] text-white" : "bg-transparent text-[var(--foreground-soft)]"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="dash-hero">
              <SpendHero
                spentCents={view.summary.spentCents}
                fixedCents={view.summary.fixedCents}
                availableCents={view.summary.availableCents}
                hasRule={hasRule}
                color={scopeColor}
              />
            </div>

            {activeScope === "all" && (
              <div className="dash-avail">
                <AccountAvailability perAccount={view.summary.perAccount} accounts={view.accounts} />
              </div>
            )}

            <div className="dash-col dash-col-a">
              <div className="dash-cats">
                <CategoryShare byCategory={view.summary.byCategory} />
              </div>

              {(view.summary.savingsPaidCents ?? 0) > 0 && (
                <div className="dash-fromsav">
                  <SavingsPaidShare
                    totalCents={view.summary.savingsPaidCents}
                    byCategory={view.summary.savingsByCategory ?? []}
                  />
                </div>
              )}
            </div>

            <div className="dash-col dash-col-b">
              <div className="dash-pending">
                <PendingRecurring
                  paidCount={view.pendingRecurring.paidCount}
                  items={view.pendingRecurring.items}
                  totalCents={view.pendingRecurring.totalCents}
                  color={scopeColor}
                />
              </div>

              <div className="dash-income">
                <MonthIncome incomeByMember={view.summary.incomeByMember} accounts={view.accounts} />
              </div>
            </div>

            <div className="dash-col dash-col-c">
              <div className="dash-savings">
                <SavingsOverview totalCents={view.savings.totalCents} goals={view.savings.goals} />
              </div>

              <div className="dash-six">
                <SixMonthSpend months={view.lastSixMonths} color={scopeColor} />
              </div>
            </div>

            <div className="dash-analysis">
              <AnalysisPanel
                familyId={selectedFamily.id}
                monthPoints={view.analysis.points}
                accounts={view.accounts}
                members={view.members}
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
