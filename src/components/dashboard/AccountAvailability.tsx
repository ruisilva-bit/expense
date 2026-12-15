import type { MonthSummary } from "@/lib/dashboard-month";
import { eurCents, numClass, Panel, type DashboardAccountView } from "./shared";

export function AccountAvailability({
  perAccount,
  accounts,
}: {
  perAccount: MonthSummary["perAccount"];
  accounts: DashboardAccountView[];
}) {
  const colorOf = new Map(accounts.map((a) => [a.accountId, a.color]));
  return (
    <Panel title="Disponível por conta" labelledBy="dash-por-conta">
      {perAccount.map((a) => {
        const width = a.fixedCents > 0 ? Math.max(0, Math.min(100, Math.round((a.availableCents / a.fixedCents) * 100))) : 0;
        const over = a.availableCents < 0;
        return (
          <div key={a.accountId} className="flex flex-col gap-1.5">
            <div className="flex justify-between gap-2 text-[13px]">
              <span className="font-semibold">{a.name}</span>
              <span className={`${numClass} ${over ? "font-semibold text-[var(--danger-text)]" : "text-[var(--foreground-muted)]"}`}>
                {a.fixedCents > 0
                  ? over
                    ? `excedido ${eurCents(-a.availableCents)}`
                    : `${eurCents(a.availableCents)} de ${eurCents(a.fixedCents)}`
                  : "sem valor fixo definido"}
              </span>
            </div>
            <div
              className="h-3 overflow-hidden rounded-full bg-[var(--surface-muted)]"
              role="progressbar"
              aria-label={`Disponível em ${a.name}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={width}
            >
              <div className="h-full rounded-full" style={{ width: `${width}%`, background: colorOf.get(a.accountId) ?? "#7A8597" }} />
            </div>
          </div>
        );
      })}
    </Panel>
  );
}
