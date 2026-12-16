import { eurCents, numClass } from "./shared";

const R = 52;
const C = 2 * Math.PI * R;
// Lighter tints of the account colours, readable on the dark card.
const RING_TINTS: Record<string, string> = {
  "#0f8b7e": "#2BB3A3",
  "#3d6be0": "#6E95F2",
  "#e08418": "#F5B062",
};
const OVER = "#FF8A70";

export function SpendHero({
  spentCents,
  fixedCents,
  availableCents,
  hasRule,
  color,
  savingsPaidCents = 0,
}: {
  spentCents: number;
  fixedCents: number;
  availableCents: number;
  hasRule: boolean;
  color: string;
  /** Expenses paid with savings this month: shown apart, never counted against the fixed budget. */
  savingsPaidCents?: number;
}) {
  const showRing = hasRule && fixedCents > 0;
  const pct = showRing ? Math.round((spentCents / fixedCents) * 100) : 0;
  const over = availableCents < 0;
  const ring = pct > 100 ? OVER : (RING_TINTS[color.toLowerCase()] ?? "#7EE0C8");
  const dash = `${((Math.min(pct, 100) / 100) * C).toFixed(1)} ${C.toFixed(1)}`;

  return (
    <section aria-label="Gasto este mês" className="flex items-center gap-[18px] rounded-3xl bg-[#1B1F2A] p-5 text-white">
      {showRing ? (
        <svg width="128" height="128" viewBox="0 0 128 128" role="img" aria-label={`Gastou ${pct}% do valor fixo`} className="flex-none">
          <circle cx="64" cy="64" r={R} fill="none" stroke="#343A4A" strokeWidth="14" />
          {pct > 0 && (
            <circle
              cx="64"
              cy="64"
              r={R}
              fill="none"
              stroke={ring}
              strokeWidth="14"
              strokeLinecap="round"
              strokeDasharray={dash}
              transform="rotate(-90 64 64)"
            />
          )}
          <text x="64" y="62" textAnchor="middle" fill="#fff" fontSize="26" fontWeight="700" className={numClass}>
            {pct}%
          </text>
          <text x="64" y="82" textAnchor="middle" fill="#B9BFCC" fontSize="11">
            do valor fixo
          </text>
        </svg>
      ) : (
        <div className="flex h-32 w-32 flex-none items-center justify-center rounded-full border-[14px] border-[#343A4A] p-1 text-center text-[11px] leading-tight text-[#B9BFCC]">
          sem valor fixo definido
        </div>
      )}
      <div className="flex min-w-0 flex-col gap-2.5">
        <div>
          <p className="m-0 text-xs text-[#B9BFCC]">Gasto este mês</p>
          <p className={`m-0 mt-0.5 text-[28px] font-bold leading-tight sm:text-[32px] ${numClass}`}>{eurCents(spentCents)}</p>
        </div>
        {showRing && (
          <div>
            <p className="m-0 text-xs text-[#B9BFCC]">{over ? "Excedido" : "Disponível"}</p>
            <p className={`m-0 mt-0.5 text-xl font-semibold ${numClass}`} style={{ color: over ? OVER : "#7EE0C8" }}>
              {eurCents(Math.abs(availableCents))}
            </p>
          </div>
        )}
        <p className="m-0 text-xs text-[#B9BFCC]">
          {showRing ? `de ${eurCents(fixedCents)} fixos` : "Defina o valor fixo nas regras do fecho."}
        </p>
        {savingsPaidCents > 0 && (
          <p className="m-0 border-t border-[#343A4A] pt-2 text-xs text-[#B9BFCC]">
            Pago com poupanças este mês:{" "}
            <strong className={`font-semibold text-white ${numClass}`}>{eurCents(savingsPaidCents)}</strong>
            <span className="block text-[11px]">Não conta para os fixos.</span>
          </p>
        )}
      </div>
    </section>
  );
}
