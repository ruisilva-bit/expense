import { eurCents, monthShort, numClass, Panel, type SpendPoint } from "./shared";

const PLOT = 120;
const short = (cents: number) => `${Math.round(cents / 100).toLocaleString("pt-PT")} €`;

/**
 * Budget spending per month (savings-paid excluded) against the monthly fixed amount (dashed line):
 * the last 6 months in the month view, the 12 months of the year in the year view.
 */
export function SpendEvolution({
  months,
  color,
  caption,
  highlight,
}: {
  months: SpendPoint[];
  color: string;
  /** e.g. "últimos 6 meses" or "2026" */
  caption: string;
  /** The month drawn at full opacity (YYYY-MM-01); the others are lighter. */
  highlight: string | null;
}) {
  const fixed = months[months.length - 1]?.fixedCents ?? 0;
  const max = Math.max(fixed, ...months.map((m) => m.spentCents), 1);
  const scale = (cents: number) => Math.round((cents / max) * PLOT);
  const dense = months.length > 6;
  return (
    <Panel
      title="Evolução"
      labelledBy="dash-evolucao"
      aside={<span className="text-xs text-[var(--foreground-muted)]">{caption} · gasto vs fixos</span>}
    >
      <div className={`relative flex items-end pt-2.5 ${dense ? "gap-1 sm:gap-2.5" : "gap-2.5"}`} style={{ height: PLOT + 52 }} aria-hidden="true">
        {fixed > 0 && (
          <div
            className="pointer-events-none absolute inset-x-0 border-t-2 border-dashed border-[var(--border-strong)]"
            style={{ bottom: scale(fixed) + 42 }}
          />
        )}
        {months.map((m) => {
          const strong = highlight === null || m.month === highlight;
          const over = fixed > 0 && m.spentCents > fixed;
          return (
            <div key={m.month} className="flex min-w-0 flex-1 flex-col items-center gap-1">
              <div
                className="w-full max-w-14 rounded-t-lg rounded-b"
                title={`${monthShort(m.month)}: ${eurCents(m.spentCents)}`}
                style={{
                  height: Math.max(2, scale(m.spentCents)),
                  background: over ? "var(--danger-text)" : color,
                  opacity: strong ? 1 : 0.4,
                }}
              />
              <span className="text-[11px] leading-[18px] text-[var(--foreground-muted)]">{monthShort(m.month)}</span>
              <span className={`${dense ? "invisible md:visible" : ""} block max-w-full truncate text-[11px] leading-4 font-semibold ${numClass}`}>
                {short(m.spentCents)}
              </span>
            </div>
          );
        })}
      </div>
      {/* The wrapper carries sr-only: the global `table { width: 100% }` (unlayered) beats the
          sr-only utility on the table itself and widened the page. */}
      <div className="sr-only">
        <table>
          <caption>Gasto por mês</caption>
          <tbody>
            {months.map((m) => (
              <tr key={m.month}>
                <th scope="row">{m.month.slice(0, 7)}</th>
                <td>{eurCents(m.spentCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={`m-0 text-[11px] text-[var(--foreground-muted)] ${numClass}`}>
        {fixed > 0 ? `Linha tracejada: ${eurCents(fixed)} de valores fixos por mês.` : "Sem valor fixo definido."}
      </p>
    </Panel>
  );
}
