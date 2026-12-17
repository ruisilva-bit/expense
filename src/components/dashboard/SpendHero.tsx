import type { MonthSummary } from "@/lib/dashboard-month";
import { eurCents, figureClass, numClass, type DashboardAccountView } from "./shared";

const R = 52;
const C = 2 * Math.PI * R;
// Lighter tints of the account colours, readable on the dark hero card of every theme.
const RING_TINTS: Record<string, string> = {
  "#0f8b7e": "#2BB3A3",
  "#3d6be0": "#6E95F2",
  "#e08418": "#F5B062",
};
// Hero card colours come from the active theme (themes.css: --hero-*).
const OVER = "var(--hero-over)";
const OK = "var(--hero-ok)";
const MUTED = "var(--hero-muted)";
const TRACK = "var(--hero-track)";

export type HeroStat = { label: string; value: string };

/**
 * The first block of the dashboard: spent vs the fixed amounts (ring), what is still available and,
 * on the right, either the availability per account (scope "Todas") or a few pace figures.
 */
export function SpendHero({
  label,
  spentCents,
  fixedCents,
  availableCents,
  hasRule,
  color,
  fixedCaption,
  perAccount,
  accounts,
  stats = [],
}: {
  label: string;
  spentCents: number;
  fixedCents: number;
  availableCents: number;
  hasRule: boolean;
  color: string;
  /** e.g. "de 650,00 € fixos" */
  fixedCaption: string;
  perAccount?: MonthSummary["perAccount"];
  accounts?: DashboardAccountView[];
  stats?: HeroStat[];
}) {
  const showRing = hasRule && fixedCents > 0;
  const pct = showRing ? Math.round((spentCents / fixedCents) * 100) : 0;
  const over = availableCents < 0;
  const ring = pct > 100 ? OVER : (RING_TINTS[color.toLowerCase()] ?? OK);
  const dash = `${((Math.min(pct, 100) / 100) * C).toFixed(1)} ${C.toFixed(1)}`;
  const colorOf = new Map((accounts ?? []).map((a) => [a.accountId, a.color]));
  const showAccounts = Boolean(perAccount && perAccount.length);

  return (
    <section
      aria-label={label}
      className="dash-hero-card flex flex-col gap-5 p-5 md:flex-row md:items-center md:gap-8"
    >
      <div className="flex min-w-0 items-center gap-[18px] md:flex-none">
        {showRing ? (
          <svg width="128" height="128" viewBox="0 0 128 128" role="img" aria-label={`Gastou ${pct}% do valor fixo`} className="flex-none">
            <circle cx="64" cy="64" r={R} fill="none" strokeWidth="14" style={{ stroke: TRACK }} />
            {pct > 0 && (
              <circle
                cx="64"
                cy="64"
                r={R}
                fill="none"
                strokeWidth="14"
                style={{ stroke: ring }}
                strokeLinecap="round"
                strokeDasharray={dash}
                transform="rotate(-90 64 64)"
              />
            )}
            <text x="64" y="62" textAnchor="middle" fontSize="26" fontWeight="700" className={figureClass} style={{ fill: "var(--hero-fg)" }}>
              {pct}%
            </text>
            <text x="64" y="82" textAnchor="middle" fontSize="11" style={{ fill: MUTED }}>
              do valor fixo
            </text>
          </svg>
        ) : (
          <div className="flex h-32 w-32 flex-none items-center justify-center rounded-full border-[14px] border-[var(--hero-track)] p-1 text-center text-[11px] leading-tight text-[var(--hero-muted)]">
            sem valor fixo definido
          </div>
        )}
        <div className="flex min-w-0 flex-col gap-2.5">
          <div>
            <p className="m-0 text-xs text-[var(--hero-muted)]">{label}</p>
            <p className={`m-0 mt-0.5 text-[28px] font-bold leading-tight sm:text-[32px] ${figureClass}`}>{eurCents(spentCents)}</p>
          </div>
          {showRing && (
            <div>
              <p className="m-0 text-xs text-[var(--hero-muted)]">{over ? "Excedido" : "Disponível"}</p>
              <p className={`m-0 mt-0.5 text-xl font-semibold ${numClass}`} style={{ color: over ? OVER : OK }}>
                {eurCents(Math.abs(availableCents))}
              </p>
            </div>
          )}
          <p className="m-0 text-xs text-[var(--hero-muted)]">{showRing ? fixedCaption : "Defina o valor fixo nas regras do fecho."}</p>
        </div>
      </div>

      {showAccounts && perAccount && (
        <div className="flex min-w-0 flex-1 flex-col gap-3 border-t border-[var(--hero-divider)] pt-4 md:border-l md:border-t-0 md:pl-8 md:pt-0">
          <h2 className="m-0 text-xs font-semibold uppercase tracking-[.06em] text-[var(--hero-muted)]">Disponível por conta</h2>
          <ul className="m-0 grid list-none gap-3 p-0 lg:grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] lg:gap-x-6">
            {perAccount.map((a) => {
              const width = a.fixedCents > 0 ? Math.max(0, Math.min(100, Math.round((a.availableCents / a.fixedCents) * 100))) : 0;
              const accountOver = a.availableCents < 0;
              return (
                <li key={a.accountId} className="flex min-w-0 flex-col gap-1.5">
                  <div className="flex justify-between gap-2 text-[13px]">
                    <span className="truncate font-semibold" title={a.name}>{a.name}</span>
                    <span className={`flex-none ${numClass}`} style={{ color: accountOver ? OVER : MUTED }}>
                      {a.fixedCents > 0
                        ? accountOver
                          ? `excedido ${eurCents(-a.availableCents)}`
                          : `${eurCents(a.availableCents)} de ${eurCents(a.fixedCents)}`
                        : "sem valor fixo"}
                    </span>
                  </div>
                  <div
                    className="h-2.5 overflow-hidden rounded-full bg-[var(--hero-track)]"
                    role="progressbar"
                    aria-label={`Disponível em ${a.name}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={width}
                  >
                    <div className="h-full rounded-full" style={{ width: `${width}%`, background: colorOf.get(a.accountId) ?? "#7A8597" }} />
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {!showAccounts && stats.length > 0 && (
        <dl className="m-0 grid min-w-0 flex-1 grid-cols-2 gap-3 border-t border-[var(--hero-divider)] pt-4 md:border-l md:border-t-0 md:pl-8 md:pt-0 lg:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]">
          {stats.map((s) => (
            <div key={s.label} className="min-w-0">
              <dt className="text-xs text-[var(--hero-muted)]">{s.label}</dt>
              <dd className={`m-0 mt-0.5 text-lg font-semibold ${numClass}`}>{s.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
