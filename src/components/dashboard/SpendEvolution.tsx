import { eurCents, monthShort, numClass, Panel, type SpendPoint } from "./shared";

const PLOT = 120;
const short = (cents: number) => `${Math.round(cents / 100).toLocaleString("pt-PT")} €`;

/**
 * Budget spending per month (savings-paid excluded) against the fixed amount in force each month
 * (dashed step line: the fixed amounts are versioned by month, SQL 33): the last 6 months in the month
 * view, the 12 months of the year in the year view.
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
  const fixedValues = months.map((m) => m.fixedCents);
  const anyFixed = fixedValues.some((f) => f > 0);
  const constant = fixedValues.every((f) => f === fixedValues[0]);
  const max = Math.max(...fixedValues, ...months.map((m) => m.spentCents), 1);
  const scale = (cents: number) => Math.round((cents / max) * PLOT);
  const dense = months.length > 6;
  // Bars sit above the month label and the value (42px); the step line uses the same baseline.
  const BASE = 42;
  const minFixed = Math.min(...fixedValues);
  const maxFixed = Math.max(...fixedValues);
  return (
    <Panel
      title="Evolução"
      labelledBy="dash-evolucao"
      aside={<span className="text-xs text-[var(--foreground-muted)]">{caption} · gasto vs fixos</span>}
    >
      <div
        className={`relative flex items-end gap-[var(--col-gap)] pt-2.5 ${dense ? "[--col-gap:0.25rem] sm:[--col-gap:0.625rem]" : "[--col-gap:0.625rem]"}`}
        style={{ height: PLOT + 52 }}
        aria-hidden="true"
      >
        {months.map((m, i) => {
          const strong = highlight === null || m.month === highlight;
          const over = m.fixedCents > 0 && m.spentCents > m.fixedCents;
          const prev = i > 0 ? months[i - 1].fixedCents : m.fixedCents;
          const step = anyFixed && prev !== m.fixedCents;
          return (
            <div key={m.month} className="relative flex min-w-0 flex-1 flex-col items-center gap-1">
              {anyFixed && m.fixedCents > 0 && (
                // Segment of the step line over this month (half a gap past each side, so it reads as one line).
                <div
                  className="pointer-events-none absolute z-10 border-t-2 border-dashed border-[var(--border-strong)]"
                  style={{ bottom: scale(m.fixedCents) + BASE, left: "calc(var(--col-gap) / -2)", right: "calc(var(--col-gap) / -2)" }}
                />
              )}
              {step && (
                <div
                  className="pointer-events-none absolute z-10 border-l-2 border-dashed border-[var(--border-strong)]"
                  style={{
                    bottom: scale(Math.min(prev, m.fixedCents)) + BASE,
                    height: Math.abs(scale(prev) - scale(m.fixedCents)) + 2,
                    left: "calc(var(--col-gap) / -2 - 1px)",
                  }}
                />
              )}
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
          <caption>Gasto e valor fixo por mês</caption>
          <thead>
            <tr>
              <th scope="col">Mês</th>
              <th scope="col">Gasto</th>
              <th scope="col">Valor fixo</th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.month}>
                <th scope="row">{m.month.slice(0, 7)}</th>
                <td>{eurCents(m.spentCents)}</td>
                <td>{m.fixedCents > 0 ? eurCents(m.fixedCents) : "Sem valor fixo"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={`m-0 text-[11px] text-[var(--foreground-muted)] ${numClass}`}>
        {!anyFixed
          ? "Sem valor fixo definido."
          : constant
            ? `Linha tracejada: ${eurCents(maxFixed)} de valores fixos por mês.`
            : `Linha tracejada: valores fixos de cada mês (entre ${eurCents(minFixed)} e ${eurCents(maxFixed)}).`}
      </p>
    </Panel>
  );
}
