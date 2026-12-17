import { eurCents, monthShort, numClass, Panel, useShowMore, type PendingItem } from "./shared";

export function PendingRecurring({
  paidCount,
  items,
  totalCents,
  color,
}: {
  paidCount: number;
  items: PendingItem[];
  totalCents: number;
  color: string;
}) {
  const total = paidCount + items.length;
  const { visible, toggle } = useShowMore(items, 3);
  return (
    <Panel
      title="Recorrentes por pagar"
      labelledBy="dash-recorrentes"
      aside={<span className={`text-[13px] font-semibold ${numClass}`}>{eurCents(totalCents)}</span>}
    >
      {total > 0 ? (
        <>
          <div className="flex gap-1" role="img" aria-label={`${paidCount} de ${total} já pagas`}>
            {Array.from({ length: total }, (_, i) => (
              <div
                key={i}
                className="h-2 flex-1 rounded"
                style={{ background: i < paidCount ? color : "var(--surface-muted)" }}
              />
            ))}
          </div>
          <p className="m-0 text-xs text-[var(--foreground-muted)]">
            {paidCount} de {total} já {total === 1 ? "paga" : "pagas"}
          </p>
        </>
      ) : (
        <p className="m-0 text-sm text-[var(--foreground-muted)]">Sem despesas recorrentes neste mês.</p>
      )}
      {items.length > 0 && (
        <ul className="m-0 list-none p-0">
          {visible.map((item) => (
            <li key={item.id} className="flex items-center gap-3 border-t border-[var(--border)] py-2">
              <div className="dash-tile w-11 flex-none rounded-xl bg-[var(--surface-muted)] py-1.5 text-center">
                <p className={`m-0 text-base font-bold ${numClass}`}>{Number(item.date.slice(8, 10))}</p>
                <p className="m-0 text-[10px] text-[var(--foreground-muted)]">{monthShort(item.date)}</p>
              </div>
              <span className="line-clamp-2 min-w-0 flex-1 text-sm font-medium leading-snug break-words" title={item.name}>
                {item.name}
              </span>
              <span className={`flex-none whitespace-nowrap text-sm font-semibold ${numClass}`}>{eurCents(item.cents)}</span>
            </li>
          ))}
        </ul>
      )}
      {toggle}
    </Panel>
  );
}
