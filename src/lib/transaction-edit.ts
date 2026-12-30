/** Helpers for the «Editar transação» dialog (Movimentos). */

export type EditableTxnType = "income" | "expense" | "transfer";

type CategoryLike = { id: string; name: string; type: EditableTxnType | string; affects_loan?: boolean };
type TxnLike = { type: EditableTxnType | string; goal_move_type?: string | null; category_id?: string | null };

/**
 * Incomes and expenses (including goal spending) have an editable category.
 * Reservation movements and transfers have no editable category.
 */
export const canEditCategory = (transaction: TxnLike): boolean =>
  (transaction.type === "income" || transaction.type === "expense") && (!transaction.goal_move_type || transaction.goal_move_type === "spend");

/**
 * Categories that a transaction of this type may take, sorted by name (pt).
 * The current category stays in the list even when its type does not match, so opening
 * the dialog never silently drops it.
 */
export const categoriesForTransaction = <C extends CategoryLike>(categories: readonly C[], transaction: TxnLike): C[] => {
  if (!canEditCategory(transaction)) return [];
  return categories
    .filter((category) => category.type === transaction.type || category.id === transaction.category_id)
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, "pt"));
};

/** An expense whose category affects a loan needs a loan (else SQL answers `loan_required`). */
export const categoryNeedsLoan = (category: CategoryLike | null | undefined, type: string): boolean =>
  type === "expense" && Boolean(category?.affects_loan);
