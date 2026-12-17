import type { CategorySlice, MonthSummary } from "@/lib/dashboard-month";
import { resolveCategoryColor } from "@/lib/category-color";
import { eurCents, numClass, Panel, useShowMore } from "./shared";

const ICONS = {
  cart: "M6 6h15l-2 8H8L6 3H3M9 20h.01M18 20h.01",
  food: "M7 3v8M4 3v5a3 3 0 0 0 6 0V3M7 11v10M17 3c-2 2-2 6 0 8v10",
  home: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z",
  fuel: "M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M3 21h12M14 10h2a2 2 0 0 1 2 2v4a2 2 0 0 0 4 0V8l-3-3",
  star: "M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z",
  health: "M12 21s-7-4.5-9-9a5 5 0 0 1 9-3 5 5 0 0 1 9 3c-2 4.5-9 9-9 9z",
  gift: "M3 8h18v4H3zM5 12v9h14v-9M12 8v13M12 8c-2-4-6-4-6-1s6 1 6 1zm0 0c2-4 6-4 6-1s-6 1-6 1z",
  car: "M5 17h14M6 17v2M18 17v2M4 13l2-5h12l2 5v4H4zM7 14h.01M17 14h.01",
  bolt: "M13 2L4 14h7l-1 8 9-12h-7z",
  piggy: "M5 11a7 6 0 0 1 13-2h2v4l-2 1v3h-3v-1.5a8 8 0 0 1-4 0V17H8v-2.5A6 6 0 0 1 5 11zM15 10h.01",
  tag: "M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9zM7.5 7.5h.01",
} as const;

const RULES: Array<[RegExp, keyof typeof ICONS]> = [
  [/super|mercado|mercearia|compras/i, "cart"],
  [/restaura|caf[eé]|comida|refei|take/i, "food"],
  [/casa|renda|habita|condom/i, "home"],
  [/[aá]gua|luz|eletric|electric|g[aá]s\b|internet|telem|comunica/i, "bolt"],
  [/combust|gasolin|gas[oó]leo/i, "fuel"],
  [/carro|auto|transport|portagem|estaciona|seguro|selo/i, "car"],
  [/lazer|entreten|f[eé]rias|viage|stream/i, "star"],
  [/sa[uú]de|farm[aá]c|m[eé]dic|dentist/i, "health"],
  [/presente|evento|anivers/i, "gift"],
  [/poupan/i, "piggy"],
];

export const categoryIcon = (name: string) => ICONS[RULES.find(([re]) => re.test(name))?.[1] ?? "tag"];

function CategoryRows({ items, unit, limit }: { items: CategorySlice[]; unit: string; limit: number }) {
  const { visible, toggle } = useShowMore(items, limit);
  if (!items.length) return null;
  return (
    <>
      <ul className="dash-cat-list m-0 list-none p-0">
        {visible.map((c) => {
          const color = resolveCategoryColor(c.color, c.name);
          // share is already a 0-100 percentage (sharesOf); never multiply or divide it again.
          const pct = Math.min(100, Math.max(0, Math.round(c.share)));
          return (
            <li key={c.categoryId ?? "none"} className="flex min-w-0 items-center gap-3">
              <div className="flex h-9 w-9 flex-none items-center justify-center dash-tile rounded-xl" style={{ background: color }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={categoryIcon(c.name)} />
                </svg>
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex justify-between gap-2 text-[13px]">
                  <span className="truncate font-semibold" title={c.name}>{c.name}</span>
                  <span className={`flex-none font-semibold ${numClass}`}>{eurCents(c.cents)}</span>
                </div>
                <div
                  className="h-2 overflow-hidden rounded-full bg-[var(--surface-muted)]"
                  role="progressbar"
                  aria-label={`${c.name}: ${pct}% ${unit}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pct}
                >
                  <div className="h-full rounded-full" style={{ width: `${pct}%`, background: color }} />
                </div>
                <span className="text-[11px] text-[var(--foreground-muted)]">
                  {pct.toLocaleString("pt-PT")}% {unit}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      {toggle}
    </>
  );
}

/** Budget spending of the period (paid from the fixed amounts) by category; shares add up to 100. */
export function CategoryShare({
  byCategory,
  emptyText = "Ainda não há despesas neste mês.",
  limit = 8,
}: {
  byCategory: MonthSummary["byCategory"];
  emptyText?: string;
  limit?: number;
}) {
  return (
    <Panel
      title="Por categoria"
      labelledBy="dash-categorias"
      aside={<span className="text-xs text-[var(--foreground-muted)]">% do gasto dos fixos</span>}
    >
      {!byCategory.length && <p className="m-0 text-sm text-[var(--foreground-muted)]">{emptyText}</p>}
      <CategoryRows items={byCategory} unit="do gasto" limit={limit} />
    </Panel>
  );
}

/**
 * Expenses of the period paid with savings (goal "spend" or marked paid_from_savings), apart from the
 * fixed budget, with their own breakdown by category.
 */
export function SavingsPaidShare({
  totalCents,
  byCategory,
  emptyText = "Nada pago com poupanças neste mês.",
  limit = 4,
}: {
  totalCents: number;
  byCategory: CategorySlice[];
  emptyText?: string;
  limit?: number;
}) {
  return (
    <Panel
      title="Pago com poupanças"
      labelledBy="dash-pago-poupancas"
      aside={<span className={`text-sm font-semibold ${numClass}`}>{eurCents(totalCents)}</span>}
    >
      <p className="m-0 flex items-center gap-1.5 text-xs text-[var(--foreground-muted)]">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={ICONS.piggy} />
        </svg>
        Não conta para os valores fixos.
      </p>
      {totalCents > 0 ? (
        <CategoryRows items={byCategory} unit="do pago com poupanças" limit={limit} />
      ) : (
        <p className="m-0 text-sm text-[var(--foreground-muted)]">{emptyText}</p>
      )}
    </Panel>
  );
}
