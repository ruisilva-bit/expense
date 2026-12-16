import { eurCents, monthShort, numClass, Panel } from "./shared";

const PLOT = 110;

export function SixMonthSpend({
  months,
  color,
}: {
  months: { month: string; spentCents: number; fixedCents: number }[];
  color: string;
}) {
  const fixed = months[months.length - 1]?.fixedCents ?? 0;
  const max = Math.max(fixed, ...months.map((m) => m.spentCents), 1);
  const scale = (cents: number) => Math.round((cents / max) * PLOT);
  return (
    <Panel
      title="Últimos 6 meses"
      labelledBy="dash-seis-meses"
      aside={<span className="text-xs text-[var(--foreground-muted)]">gasto vs fixos</span>}
    >
      <div className="relative flex items-end gap-2.5 pt-2.5" style={{ height: PLOT + 34 }}>
        {fixed > 0 && (
          <div
            className="pointer-events-none absolute inset-x-0 border-t-2 border-dashed border-[var(--border-strong)]"
            style={{ bottom: scale(fixed) + 24 }}
            aria-hidden="true"
          />
        )}
        {months.map((m, i) => {
          const last = i === months.length - 1;
          return (
            <div key={m.month} className="flex flex-1 flex-col items-center gap-1.5">
              <div
                className="w-full rounded-t-lg rounded-b"
                title={`${monthShort(m.month)}: ${eurCents(m.spentCents)}`}
                style={{
                  height: Math.max(2, scale(m.spentCents)),
                  background: color,
                  opacity: last ? 1 : 0.35,
                }}
              />
              <span className="text-[11px] leading-[18px] text-[var(--foreground-muted)]">{monthShort(m.month)}</span>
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
        {fixed > 0 ? `Linha tracejada: ${eurCents(fixed)} de valores fixos.` : "Sem valor fixo definido."}
      </p>
    </Panel>
  );
}
