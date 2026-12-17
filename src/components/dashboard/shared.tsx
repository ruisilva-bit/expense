import { useState, type ReactNode } from "react";
import { formatEur } from "@/lib/format";
import type { MonthEventView } from "@/lib/month-events";
import type { MonthSummary } from "@/lib/dashboard-month";

/** T708: the /api/dashboard payload (month or year view) as the page reads it. */
export type DashboardAccountView = {
  accountId: string;
  ownerMemberId: string | null;
  name: string;
  fixedCents: number;
  hasRule: boolean;
  color: string;
};
export type PendingItem = { id: string; name: string; date: string; cents: number; accountId: string };
export type SavingsGoal = { id: string; name: string; cents: number; color: string; accountId?: string };
export type AnalysisPoint = { period: string; spend: Record<string, number>; income: Record<string, number> };
export type SpendPoint = { month: string; spentCents: number; fixedCents: number };
export type DashboardMonthPayload = {
  familyId: string;
  /** Absent in answers of older servers: month. */
  period?: "month" | "year";
  /** Year view only (`YYYY`). */
  year?: string;
  /** Month view: the month; year view: January of the year. */
  month: string;
  today: string;
  scope: string;
  defaultScope: string;
  accounts: DashboardAccountView[];
  summary: MonthSummary;
  /** null in the year view. */
  pendingRecurring: { paidCount: number; totalCents: number; items: PendingItem[] } | null;
  /** Month view: the family's annual events of the month; null in the year view. */
  monthEvents?: MonthEventView[] | null;
  monthEventsTotalCents?: number | null;
  savings: { totalCents: number; goals: SavingsGoal[] };
  /** Month view: the last 6 months. */
  lastSixMonths?: SpendPoint[];
  /** Year view: the 12 months of the year. */
  months?: SpendPoint[];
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
      className="card flex flex-col gap-3.5 p-4 text-[var(--foreground)]"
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

/** Figures in the theme's number font (themes.css: --font-num). */
export const numClass = "dash-num tabular-nums";
/** Large figures (hero amounts, totals) in the theme's display figure font (--font-figure). */
export const figureClass = "dash-figure tabular-nums";

/** First `limit` items, and a "Ver mais / Ver menos" toggle when there are more (keeps cards short). */
export function useShowMore<T>(items: T[], limit: number) {
  const [open, setOpen] = useState(false);
  const hidden = Math.max(0, items.length - limit);
  return {
    visible: open || hidden === 0 ? items : items.slice(0, limit),
    toggle:
      hidden > 0 ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex min-h-11 items-center self-start text-[13px] font-semibold text-[var(--accent-strong)]"
        >
          {open ? "Ver menos" : `Ver mais (${hidden})`}
        </button>
      ) : null,
  };
}
