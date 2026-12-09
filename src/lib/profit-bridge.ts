/** Reconcile signed changes on one accounting and currency basis. Net tax is
 * the change in current plus signed deferred tax, not an absolute expense. */
export function reconcileProfitChange(revenueChange: number, otherIncomeChange: number, expenseChange: number,
  netTaxChange: number, profitChange: number): number {
  const reconciled = revenueChange + otherIncomeChange - expenseChange - netTaxChange;
  if (!Number.isFinite(reconciled) || reconciled !== profitChange) {
    throw new Error("Profit change does not reconcile to income, expenses and signed tax.");
  }
  return reconciled;
}
