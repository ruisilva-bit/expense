import type { ReactNode } from "react";
import { formatEur } from "@/lib/format";
import type { MonthSummary } from "@/lib/dashboard-month";

/** T708: the /api/dashboard payload (month view) as the page reads it. */
export type DashboardAccountView = {
  accountId: string;
  ownerMemberId: string | null;
  name: string;
  fixedCents: number;
  hasRule: boolean;
  color: string;
  balanceCents: number;
};
export type PendingItem = { id: string; name: string; date: string; cents: number; accountId: string };
export type SavingsGoal = { id: string; name: string; cents: number; color: string; accountId?: string };
export type AnalysisPoint = { period: string; spend: Record<string, number>; income: Record<string, number> };
export type DashboardMonthPayload = {
  familyId: string;
  month: string;
  today: string;
  scope: string;
  defaultScope: string;
  accounts: DashboardAccountView[];
  summary: MonthSummary;
  pendingRecurring: { paidCount: number; totalCents: number; items: PendingItem[] };
  savings: { totalCents: number; goals: SavingsGoal[] };
  lastSixMonths: { month: string; spentCents: number; fixedCents: number }[];
  analysis: { granularity: "month" | "year"; points: AnalysisPoint[] };
  members: { id: string; name: string; user_id?: string | null }[];
  wizardAccounts: { id: string; name: string; is_shared: boolean; member_ids: string[] }[];
  categories: {
    id: string;
    name: string;
    type: "income" | "expense" | "transfer";
    affects_loan: boolean;
    color?: string | null;
  }[];
  loans: { id: string; name: string; remaining_amount: number }[];
  category_usage: Record<string, number>;
};

export const ALL_COLOR = "#0F8B7E";

export const eurCents = (cents: number) => formatEur(cents / 100);

const MONTHS_SHORT = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const MONTHS_LONG = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];
export const monthShort = (iso: string) => MONTHS_SHORT[Number(iso.slice(5, 7)) - 1] ?? "";
export const monthLong = (iso: string) => MONTHS_LONG[Number(iso.slice(5, 7)) - 1] ?? "";
export const monthTitle = (iso: string) => {
  const name = monthLong(iso);
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${iso.slice(0, 4)}`;
};

/** Black or white text, whichever reads better on `hex` (WCAG relative luminance). */
export function readableText(hex: string) {
  const m = hex.replace("#", "");
  if (m.length !== 6) return "#ffffff";
  const channel = (i: number) => {
    const c = parseInt(m.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
  // #1B1F2A has a relative luminance of ~0.014.
  return (l + 0.05) / 0.064 > 1.05 / (l + 0.05) ? "#1B1F2A" : "#ffffff";
}

export function Panel({ title, aside, children, labelledBy }: { title?: string; aside?: ReactNode; children: ReactNode; labelledBy?: string }) {
  return (
    <section
      aria-labelledby={labelledBy}
      className="flex flex-col gap-3.5 rounded-[20px] border border-[var(--border)] bg-[var(--surface)] p-4 text-[var(--foreground)]"
    >
      {(title || aside) && (
        <div className="flex items-baseline justify-between gap-3">
          {title && (
            <h2 id={labelledBy} className="m-0 text-[15px] font-bold">
              {title}
            </h2>
          )}
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

export const numClass = "tabular-nums [font-family:var(--font-space-grotesk),var(--font-geist),sans-serif]";
