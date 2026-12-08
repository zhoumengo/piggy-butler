import { clampDayOfMonth, localDate, shiftMonth } from "../../shared/date";
import type { AnalyticsFilter, BreakdownBar, BreakdownQuery, DashboardSummary, MonthlyTrend, Totals } from "../../shared/types";
import type { LedgerDatabase } from "../db/database";
import { createBudgetService } from "./budgetService";
import { requireSafeTotal } from "./records";
import { transactionSums, transactionWhere } from "./transactionQuery";

type Amounts = Pick<Totals, "expense_cents" | "income_cents">;
interface MemberPortion {
  id: number;
  category_id: number;
  name: string;
  bar_cents: number;
  member_id: number;
  member_name: string;
  color: string;
  member_cents: number;
  member_count: number;
}

export function createAnalyticsService(db: LedgerDatabase, budgets = createBudgetService(db)) {
  return {
    summary({ startDate, endDate, memberIds, excludedCategoryIds }: AnalyticsFilter): DashboardSummary {
      const filter = { startDate, endDate, memberIds, excludedCategoryIds };
      const period = readTransactionPeriod(db, filter, true);
      const currentMonth = localDate().slice(0, 7);
      const startMonth = startDate?.slice(0, 7);
      const endMonth = endDate?.slice(0, 7);
      const includesCurrentMonth = (!startMonth || startMonth <= currentMonth) && (!endMonth || currentMonth <= endMonth);
      let budgetMonth = includesCurrentMonth ? currentMonth : undefined;
      if (period.trend.expandedToSixMonths) budgetMonth = startMonth;
      const budget = budgetMonth ? budgets.progress(budgetMonth) : null;

      return { ...period, budget: budget && (budget.total || budget.categories.length) ? budget : null };
    },

    breakdown(query: BreakdownQuery): BreakdownBar[] {
      return readBreakdown(db, query, query.categoryId === undefined ? "category" : "subtag")
        .map(({ category_id, transactionCount, ...bar }) => bar);
    },
  };
}

export function readTransactionPeriod(db: LedgerDatabase, filter: AnalyticsFilter, expandSingleMonth = false) {
  const selection = transactionWhere(filter);
  const [amounts] = db.query<Amounts>(`SELECT ${transactionSums} FROM transactions t` + selection.where, selection.params);
  const totals = withBalance(amounts!);
  return {
    totals: { ...totals, savingsRate: totals.income_cents > 0 ? totals.balance_cents / totals.income_cents : null },
    trend: monthlyTrend(db, filter, selection, localDate().slice(0, 7), expandSingleMonth),
  };
}

export function readBreakdown(db: LedgerDatabase, { startDate, endDate, memberIds, excludedCategoryIds, type, categoryId }: BreakdownQuery,
  level: "category" | "subtag") {
  const { where, params } = transactionWhere({ startDate, endDate, memberIds, excludedCategoryIds, type, categoryId }, true);
  const grouping = level === "category" ? "categories g ON g.id = t.category_id" : "subtags g ON g.id = t.subtag_id";
  const rows = db.query<MemberPortion>(`SELECT g.id, g.name, t.category_id, m.id AS member_id, m.name AS member_name, m.color,
    COUNT(*) AS member_count, SUM(t.amount_cents) AS member_cents, SUM(SUM(t.amount_cents)) OVER (PARTITION BY g.id) AS bar_cents
    FROM transactions t JOIN ${grouping} JOIN members m ON m.id = t.member_id ${where}
    GROUP BY g.id, m.id ORDER BY bar_cents DESC, g.sort_order, g.id, m.sort_order, m.id`, params);
  const bars: (BreakdownBar & { category_id: number; transactionCount: number })[] = [];
  let bar: (typeof bars)[number] | undefined;
  let totalCents = 0;
  for (const row of rows) {
    if (bar?.id !== row.id) {
      totalCents = requireSafeTotal(totalCents + row.bar_cents);
      bar = { id: row.id, name: row.name, category_id: row.category_id, amount_cents: row.bar_cents, share: 0, byMember: [], transactionCount: 0 };
      bars.push(bar);
    }
    bar.transactionCount += row.member_count;
    bar.byMember.push({ member_id: row.member_id, name: row.member_name, color: row.color, amount_cents: row.member_cents });
  }
  for (const item of bars) item.share = item.amount_cents / totalCents;
  return bars;
}

function withBalance({ expense_cents, income_cents }: Amounts) {
  return { expense_cents, income_cents, balance_cents: requireSafeTotal(income_cents) - requireSafeTotal(expense_cents) };
}

function monthlyTrend(db: LedgerDatabase, filter: AnalyticsFilter, selection: ReturnType<typeof transactionWhere>,
  currentMonth: string, expandSingleMonth: boolean): MonthlyTrend {
  let { startDate, endDate } = filter;
  const expandedToSixMonths = expandSingleMonth && startDate !== undefined && startDate.slice(0, 7) === endDate?.slice(0, 7);
  if (expandedToSixMonths) {
    const month = endDate!.slice(0, 7);
    startDate = shiftMonth(month, -5) + "-01";
    endDate = clampDayOfMonth(month, 31);
    selection = transactionWhere({ startDate, endDate, memberIds: filter.memberIds, excludedCategoryIds: filter.excludedCategoryIds });
  }
  const rows = db.query<Amounts & { month: string }>(`SELECT substr(t.date, 1, 7) AS month, ${transactionSums}
    FROM transactions t ${selection.where} GROUP BY month ORDER BY month`, selection.params);
  const first = startDate?.slice(0, 7) ?? rows[0]?.month ?? endDate?.slice(0, 7) ?? shiftMonth(currentMonth, -5);
  const last = endDate?.slice(0, 7) ?? rows.at(-1)?.month ?? startDate?.slice(0, 7) ?? currentMonth;
  const byMonth = new Map(rows.map((row) => [row.month, row]));
  const months: MonthlyTrend["months"] = [];
  for (let month = first; ; month = shiftMonth(month, 1)) {
    months.push({ month, ...withBalance(byMonth.get(month) ?? { expense_cents: 0, income_cents: 0 }) });
    if (month === last) break;
  }
  return { range: { startDate: startDate ?? first + "-01", endDate: endDate ?? clampDayOfMonth(last, 31) }, expandedToSixMonths, months };
}
