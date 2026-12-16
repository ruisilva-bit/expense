import { CSV_BOM, csvAmount, csvText, toCsv } from "./csv";
import { stripGoalTags } from "./goal-moves";
import { effectiveMemberIds, stripMemberTag } from "./member-tags";
import { normalizeTransactionType } from "./transaction-balance";
import { effectiveTransactionMeta, type TransactionMetaSource } from "./tx-meta";

/** T601: pure building of the transactions CSV (the route only fetches and streams). */

export const EXPORT_HEADER = ["Data", "Descrição", "Categoria", "Conta", "Tipo", "Montante", "Membros"];

const LOAN_TAG = /\s*\[loan:[0-9a-fA-F-]{36}\]\s*/g;
const TRANSFER_TAG = /\s*\[transfer:[0-9a-fA-F-]{36}(?::(?:source|dest))?\]\s*/g;
const RECURRING_TAG = /\s*\[recurring:[0-9a-fA-F-]{36}:\d{4}-\d{2}-\d{2}\]\s*/g;

/** Description without the system tags (goal, goal-move, transfer, loan, recurring, members). */
export function stripSystemTags(description: string | null | undefined): string {
  const goal = stripGoalTags(description);
  if (!goal) return "";
  const stripped = stripMemberTag(
    goal.replace(RECURRING_TAG, " ").replace(TRANSFER_TAG, " ").replace(LOAN_TAG, " ").trim()
  );
  return stripped ?? "";
}

export type ExportTransaction = TransactionMetaSource & {
  date: string | null;
  description: string | null;
  amount: number | string | null;
  type: string | null;
  category_id: string | null;
  bank_account_id: string;
  assigned_to: string | null;
};

export type ExportLookups = {
  categoryName: (id: string) => string | undefined;
  accountName: (id: string) => string | undefined;
  memberName: (id: string) => string | undefined;
};

const TYPE_LABEL = { income: "Receita", expense: "Despesa", transfer: "Transferência" } as const;

export function exportRow(txn: ExportTransaction, lookups: ExportLookups): string[] {
  const meta = effectiveTransactionMeta(txn);
  const goalMove = meta.goalMove;
  const kind = goalMove && goalMove.moveType !== "spend" ? "transfer" : normalizeTransactionType(txn.type);
  const category =
    goalMove?.moveType === "allocate"
      ? "Reserva para poupança"
      : goalMove?.moveType === "release"
        ? "Libertação da poupança"
        : (txn.category_id ? lookups.categoryName(txn.category_id) : undefined) ??
          (goalMove?.moveType === "spend" ? "Despesa da poupança" : "");
  const members = effectiveMemberIds(txn.assigned_to, txn.description)
    .map((id) => lookups.memberName(id))
    .filter((name): name is string => Boolean(name))
    .join(", ");
  const amount = Number(txn.amount ?? 0);
  return [
    txn.date ?? "",
    csvText(stripSystemTags(txn.description)),
    csvText(category),
    csvText(lookups.accountName(txn.bank_account_id) ?? ""),
    TYPE_LABEL[kind],
    csvAmount(Number.isFinite(amount) ? amount : 0),
    csvText(members),
  ];
}

export function buildTransactionsCsv(txns: ExportTransaction[], lookups: ExportLookups): string {
  return toCsv([EXPORT_HEADER, ...txns.map((txn) => exportRow(txn, lookups))], { bom: true });
}

export function exportFilename(from: string, to: string) {
  return `homefund-${from}-${to}.csv`;
}

export { CSV_BOM };
