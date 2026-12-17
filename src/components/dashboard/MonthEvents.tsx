import Link from "next/link";
import type { MonthEventView } from "@/lib/month-events";
import { eurCents, monthShort, numClass, Panel, useShowMore } from "./shared";

function CheckIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="flex-none">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

/** «Eventos do mês»: the family's annual events of the month shown, past ones muted with a check. */
export function MonthEvents({
  events,
  totalCents,
  month,
  color,
}: {
  events: MonthEventView[];
  totalCents: number;
  /** `YYYY-MM-01`. */
  month: string;
  color: string;
}) {
  const total = events.length;
  const pastCount = events.filter((e) => e.past).length;
  const { visible, toggle } = useShowMore(events, 5);
  const short = monthShort(month);
  return (
    <Panel
      title="Eventos do mês"
      labelledBy="dash-eventos"
      aside={<span className={`text-[13px] font-semibold ${numClass}`}>{eurCents(totalCents)}</span>}
    >
      {total > 0 ? (
        <>
          <div className="flex gap-1" role="img" aria-label={`${pastCount} de ${total} já ${pastCount === 1 ? "passou" : "passaram"}`}>
            {events.map((e) => (
              <div key={e.id} className="h-2 flex-1 rounded" style={{ background: e.past ? color : "var(--surface-muted)" }} />
            ))}
          </div>
          <p className="m-0 text-xs text-[var(--foreground-muted)]">
            {pastCount} de {total} já {pastCount === 1 ? "passou" : "passaram"}
          </p>
          <ul className="m-0 list-none p-0">
            {visible.map((e) => (
              <li key={e.id} className="flex items-center gap-3 border-t border-[var(--border)] py-2">
                <div className="dash-tile w-11 flex-none rounded-xl bg-[var(--surface-muted)] py-1.5 text-center">
                  {e.day !== null ? (
                    <>
                      <p className={`m-0 text-base font-bold ${e.past ? "text-[var(--foreground-muted)]" : ""} ${numClass}`}>{e.day}</p>
                      <p className="m-0 text-[10px] text-[var(--foreground-muted)]">{short}</p>
                    </>
                  ) : (
                    <p className="m-0 px-0.5 py-1 text-[10px] font-semibold leading-tight text-[var(--foreground-muted)]">sem dia</p>
                  )}
                </div>
                <span
                  className={`line-clamp-2 min-w-0 flex-1 text-sm font-medium leading-snug break-words ${e.past ? "text-[var(--foreground-muted)]" : ""}`}
                  title={e.name}
                >
                  {e.name}
                  {e.past && <span className="sr-only"> (já passou)</span>}
                </span>
                {e.past && <span className="text-[var(--foreground-muted)]"><CheckIcon /></span>}
                <span className={`flex-none whitespace-nowrap text-sm font-semibold ${e.past ? "text-[var(--foreground-muted)]" : ""} ${numClass}`}>{eurCents(e.amountCents)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="m-0 text-sm text-[var(--foreground-muted)]">Sem eventos neste mês.</p>
      )}
      {toggle}
      <Link href="/regras" className="flex min-h-11 items-center self-start text-[13px] font-semibold text-[var(--accent-strong)]">
        Gerir eventos
      </Link>
    </Panel>
  );
}
