import { clampDayOfMonth } from "../../shared/date";
import type { AnalyticsFilter, Budget, BudgetInput, BudgetProgress, MonthlyBudgets } from "../../shared/types";
import type { LedgerDatabase } from "../db/database";
import { deleteRow, getRow, requireAmount, requireMonth, requireSafeTotal } from "./records";
import { transactionWhere } from "./transactionQuery";

function requireBudgetMonth(month: string): void {
  if (month !== "DEFAULT") requireMonth(month);
}

export function createBudgetService(db: LedgerDatabase) {
  return {
    list(month: string): Budget[] {
      requireBudgetMonth(month);
      return db.query<Budget>("SELECT * FROM budgets WHERE month = ? ORDER BY category_id", [month]);
    },
    save(input: BudgetInput): Budget {
      const { month, category_id, amount_cents } = input;
      requireBudgetMonth(month);
      requireAmount(amount_cents);
      if (category_id !== null) {
        const category = getRow(db, "categories", category_id);
        if (category.type !== "expense") throw new Error("预算只能用于支出大类");
        if (category.is_archived && !db.query("SELECT id FROM budgets WHERE month = ? AND category_id = ?", [month, category_id]).length) {
          throw new Error("不能为已归档的大类新增预算");
        }
      }
      return db.writeRows<Budget>(`INSERT INTO budgets (month, category_id, amount_cents) VALUES (?, ?, ?)
        ON CONFLICT DO UPDATE SET amount_cents = excluded.amount_cents RETURNING *`, [[month, category_id, amount_cents]])[0]!;
    },
    remove: (id: number) => deleteRow(db, "budgets", id),
    progress(month: string): MonthlyBudgets {
      requireMonth(month);
      return readBudgetMonths(db, [month], { startDate: month + "-01", endDate: clampDayOfMonth(month, 31) })[0]!;
    },
  };
}

/** Budget limits belong to the whole household. The caller supplies the spending selection. */
export function readBudgetMonths(db: LedgerDatabase, months: string[], filter: AnalyticsFilter): MonthlyBudgets[] {
  const { where, params } = transactionWhere({ ...filter, type: "expense" });
  const effective = db.query<Budget & { period: string; category_name: string | null; spent_cents: number }>(
    `WITH months AS (SELECT value AS month FROM json_each(?)), category_spending AS (
      SELECT substr(t.date, 1, 7) AS month, t.category_id, SUM(t.amount_cents) AS spent
      FROM transactions t ${where} GROUP BY month, t.category_id
    ), spending AS (
      SELECT * FROM category_spending UNION ALL SELECT month, NULL, SUM(spent) FROM category_spending GROUP BY month
    )
    SELECT p.month AS period, b.*, c.name AS category_name, COALESCE(s.spent, 0) AS spent_cents FROM months p
    JOIN budgets b ON b.month = p.month OR (b.month = 'DEFAULT' AND NOT EXISTS (
      SELECT 1 FROM budgets m WHERE m.month = p.month AND m.category_id IS b.category_id))
    LEFT JOIN categories c ON c.id = b.category_id
    LEFT JOIN spending s ON s.month = p.month AND s.category_id IS b.category_id ORDER BY p.month, b.category_id`,
    [JSON.stringify(months), ...params]);
  const byMonth = new Map<string, MonthlyBudgets>(months.map((month) => [month, { month, total: null, categories: [] }]));
  for (const { period, ...budget } of effective) {
    const spent = requireSafeTotal(budget.spent_cents);
    const usageRatio = spent / budget.amount_cents;
    let status: BudgetProgress["status"] = usageRatio >= 0.8 ? "warning" : "normal";
    if (spent >= budget.amount_cents) status = "over";
    const item = { ...budget, remaining_cents: budget.amount_cents - spent, usageRatio, status };
    const result = byMonth.get(period)!;
    if (budget.category_id === null) result.total = item;
    else result.categories.push(item);
  }
  return [...byMonth.values()];
}
