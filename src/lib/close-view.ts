import type { CloseAccountRule, ClosePlan } from "./monthly-close";

export type BarGroup = { label: string; cents: number; color: string };

const PERSONAL_COLORS = ["#6d6ef0", "#e0689a", "#3fa7c9", "#9a7be0"];
const COLORS = { shared: "#168776", savings: "#d18a23", events: "#df7a3c", remainder: "#4a5d8f" };

/**
 * Agrupa o plano em fatias para a barra "para onde vai cada euro".
 * Ordem: contas pessoais, Conjunta, poupanças, eventos, resto. A soma é `totalIncomeCents`.
 */
export function groupPlanForBar(plan: ClosePlan, accounts: CloseAccountRule[]): BarGroup[] {
  const incomeByMember = new Map<string, number>();
  const transferByMember = new Map<string, number>();
  let transfers = 0;
  let savings = 0;
  let events = 0;
  let remainder = 0;
  let remainderLabel = "Resto";

  for (const line of plan.lines) {
    if (line.kind === "income" && line.memberId) {
      incomeByMember.set(line.memberId, (incomeByMember.get(line.memberId) ?? 0) + line.finalCents);
    } else if (line.kind === "transfer") {
      transfers += line.finalCents;
      if (line.memberId) transferByMember.set(line.memberId, (transferByMember.get(line.memberId) ?? 0) + line.finalCents);
    } else if (line.key === "events") {
      events += line.finalCents;
    } else if (line.key === "remainder") {
      remainder += line.finalCents;
      remainderLabel = line.label;
    } else if (line.kind === "allocation") {
      savings += line.finalCents;
    }
  }

  const groups: BarGroup[] = [];
  let personalIndex = 0;
  for (const account of accounts.filter((a) => a.ownerMemberId !== null)) {
    const memberId = account.ownerMemberId as string;
    const kept = (incomeByMember.get(memberId) ?? 0) - (transferByMember.get(memberId) ?? 0);
    groups.push({ label: account.name, cents: Math.max(0, kept), color: PERSONAL_COLORS[personalIndex++ % PERSONAL_COLORS.length] });
  }
  const shared = accounts.find((a) => a.ownerMemberId === null);
  groups.push({ label: shared?.name ?? "Conjunta", cents: Math.max(0, transfers - savings - events - remainder), color: COLORS.shared });
  groups.push({ label: "Poupanças", cents: savings, color: COLORS.savings });
  groups.push({ label: "Eventos", cents: events, color: COLORS.events });
  groups.push({ label: remainderLabel, cents: remainder, color: COLORS.remainder });
  return groups.filter((g) => g.cents > 0);
}

/**
 * Converte texto digitado em euros: "1 606,21", "1606.21", "1.606,21", "150 €".
 * Devolve `null` se vazio, inválido, negativo ou com mais de 2 casas decimais.
 */
export function parseEuroInput(text: string): number | null {
  let s = text.replace(/[€\s  ]/g, "");
  if (s === "" || /[^0-9.,]/.test(s)) return null;
  if (s.includes(",")) {
    s = s.replace(/\./g, "").replace(",", ".");
  } else if ((s.match(/\./g) ?? []).length > 1) {
    s = s.replace(/\./g, "");
  }
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Number(s);
}

/** Cêntimos → texto editável "1606,21". */
export function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}
