import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LedgerDatabase } from "../src/main/db/database";
import { createAnalyticsService } from "../src/main/services/analyticsService";
import { createBudgetService } from "../src/main/services/budgetService";
import { createCatalogService } from "../src/main/services/catalogService";
import { createTransactionService } from "../src/main/services/transactionService";
import type { EntryType, Member, Subtag } from "../src/shared/types";

let db: LedgerDatabase;
let catalog: ReturnType<typeof createCatalogService>;
let transactions: ReturnType<typeof createTransactionService>;
let budgets: ReturnType<typeof createBudgetService>;
let analytics: ReturnType<typeof createAnalyticsService>;
let a: Member, b: Member, household: Member;
let takeout: Subtag, groceries: Subtag, rent: Subtag, salary: Subtag;
const april = { startDate: "2024-04-10", endDate: "2024-04-20" };

beforeEach(async () => {
  db = new LedgerDatabase({ dataDir: mkdtempSync(path.join(tmpdir(), "猪猪管家-m3-")) });
  await db.init();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2024, 4, 15, 12));
  catalog = createCatalogService(db);
  transactions = createTransactionService(db);
  budgets = createBudgetService(db);
  analytics = createAnalyticsService(db, budgets);
  const members = catalog.members.list();
  a = members[0]!;
  b = members[1]!;
  household = members[2]!;
  const tags = new Map(catalog.subtags.list().map((tag) => [tag.name, tag]));
  takeout = tags.get("外卖")!;
  groceries = tags.get("买菜")!;
  rent = tags.get("房租")!;
  salary = tags.get("基本工资")!;
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
  const target = path.resolve(db.dataDir);
  if (path.dirname(target) !== path.resolve(tmpdir()) || !path.basename(target).startsWith("猪猪管家-m3-")) throw new Error("测试目录不匹配");
  rmSync(target, { recursive: true, force: true });
});

function post(tag: Subtag, member: Member, date: string, amount_cents: number, type: EntryType = "expense") {
  return transactions.save({ date, amount_cents, type, member_id: member.id, category_id: tag.category_id, subtag_id: tag.id, note: "" });
}

function springLedger() {
  post(takeout, a, "2023-12-31", 900);
  post(groceries, b, "2024-02-29", 400);
  post(takeout, a, "2024-04-01", 125);
  post(takeout, a, "2024-04-10", 1001);
  post(takeout, b, "2024-04-20", 2002);
  post(groceries, b, "2024-04-11", 500);
  post(rent, household, "2024-04-12", 1500);
  post(salary, a, "2024-04-20", 8000, "income");
  post(salary, b, "2024-04-30", 2000, "income");
  post(rent, household, "2024-06-02", 999);
}

describe("看板汇总与月趋势", () => {
  it("区间含首尾两天，多成员的 KPI 按天计算，仅趋势展开至跨年的六个完整月份", () => {
    springLedger();
    const result = analytics.summary({ ...april, memberIds: [a.id, b.id] });
    expect(result.totals).toEqual({ expense_cents: 3503, income_cents: 8000, balance_cents: 4497, savingsRate: 4497 / 8000 });
    expect(result.budget).toBeNull();
    expect(result.trend).toEqual({ expandedToSixMonths: true, range: { startDate: "2023-11-01", endDate: "2024-04-30" }, months: [
      { month: "2023-11", expense_cents: 0, income_cents: 0, balance_cents: 0 },
      { month: "2023-12", expense_cents: 900, income_cents: 0, balance_cents: -900 },
      { month: "2024-01", expense_cents: 0, income_cents: 0, balance_cents: 0 },
      { month: "2024-02", expense_cents: 400, income_cents: 0, balance_cents: -400 },
      { month: "2024-03", expense_cents: 0, income_cents: 0, balance_cents: 0 },
      { month: "2024-04", expense_cents: 3628, income_cents: 10000, balance_cents: 6372 },
    ] });
    expect(analytics.summary(april).totals).toEqual({ expense_cents: 5003, income_cents: 8000, balance_cents: 2997, savingsRate: 2997 / 8000 });
    expect(analytics.summary({ ...april, memberIds: [b.id] }).totals).toEqual({
      expense_cents: 2502, income_cents: 0, balance_cents: -2502, savingsRate: null,
    });
  });

  it("多月自选区间按天截取首尾月，补齐中间所有空月", () => {
    springLedger();
    const range = { startDate: "2023-12-31", endDate: "2024-04-10" };
    const trend = analytics.summary({ ...range, memberIds: [a.id] }).trend;
    expect(trend.range).toEqual(range);
    expect(trend.expandedToSixMonths).toBe(false);
    expect(trend.months.map((point) => [point.month, point.expense_cents, point.income_cents, point.balance_cents])).toEqual([
      ["2023-12", 900, 0, -900], ["2024-01", 0, 0, 0], ["2024-02", 0, 0, 0], ["2024-03", 0, 0, 0], ["2024-04", 1126, 0, -1126],
    ]);
  });

  it("全部日期从选中成员的首末笔取月份，空成员数组涵盖全家，单侧日期约束另一端", () => {
    springLedger();
    const all = analytics.summary({ memberIds: [] });
    expect(all.trend).toMatchObject({ expandedToSixMonths: false, range: { startDate: "2023-12-01", endDate: "2024-06-30" } });
    expect(all.trend.months).toHaveLength(7);
    const subset = analytics.summary({ memberIds: [b.id] });
    expect(subset.trend.months.map((m) => m.month)).toEqual(["2024-02", "2024-03", "2024-04"]);
    expect(subset.totals).toEqual({ expense_cents: 2902, income_cents: 2000, balance_cents: -902, savingsRate: -902 / 2000 });
    expect(analytics.summary({ endDate: "2024-04-10", memberIds: [b.id] }).trend).toMatchObject({
      expandedToSixMonths: false, range: { startDate: "2024-02-01", endDate: "2024-04-10" },
    });
    const openEnd = analytics.summary({ startDate: "2024-04-21", memberIds: [a.id] });
    expect(openEnd.trend).toEqual({ expandedToSixMonths: false, range: { startDate: "2024-04-21", endDate: "2024-04-30" },
      months: [{ month: "2024-04", expense_cents: 0, income_cents: 0, balance_cents: 0 }] });
  });

  it("无匹配流水的全部日期回落到本月末前六个月，空账本及年份边界均可读取", () => {
    post(takeout, a, "2020-01-01", 10);
    const result = analytics.summary({ memberIds: [household.id] });
    expect(result.totals).toEqual({ expense_cents: 0, income_cents: 0, balance_cents: 0, savingsRate: null });
    expect(result.trend).toMatchObject({ expandedToSixMonths: false, range: { startDate: "2023-12-01", endDate: "2024-05-31" } });
    expect(result.trend.months.map((m) => [m.month, m.balance_cents])).toEqual([
      ["2023-12", 0], ["2024-01", 0], ["2024-02", 0], ["2024-03", 0], ["2024-04", 0], ["2024-05", 0],
    ]);
    expect(analytics.summary({ startDate: "0001-01-02", endDate: "0001-01-03" }).trend.range).toEqual({
      startDate: "0001-01-01", endDate: "0001-01-31",
    });
    expect(analytics.summary({ startDate: "9999-12-01", endDate: "9999-12-31" }).trend.months.at(-1)?.month).toBe("9999-12");
  });

  it("单月预算按整户整月计算，支持仅分类预算；跨月仅在覆盖当前月时返回本月预算", () => {
    springLedger();
    budgets.save({ month: "DEFAULT", category_id: takeout.category_id, amount_cents: 4000 });
    expect(analytics.summary({ ...april, memberIds: [a.id] }).budget).toMatchObject({
      month: "2024-04", total: null, categories: [{ category_id: takeout.category_id, spent_cents: 3628, status: "warning" }],
    });
    budgets.save({ month: "2024-04", category_id: null, amount_cents: 5000 });
    expect(analytics.summary(april).budget?.total).toMatchObject({ spent_cents: 5128, remaining_cents: -128, status: "over" });
    for (const range of [{}, { startDate: "2024-04-30", endDate: "2024-05-01" }, { endDate: "2024-06-01" }]) {
      expect(analytics.summary(range).budget?.month).toBe("2024-05");
    }
    for (const range of [{ startDate: "2024-03-01", endDate: "2024-04-30" }, { startDate: "2024-06-01" }]) {
      expect(analytics.summary(range).budget).toBeNull();
    }
  });
});

describe("成员分类对比和子标签下钻", () => {
  it("两层均按金额降序，按层计算占比，每个成员分项与该柱和筛选明细对账", () => {
    springLedger();
    const query = { ...april, type: "expense" as const };
    const categories = analytics.breakdown(query);
    const subtags = analytics.breakdown({ ...query, categoryId: takeout.category_id });
    expect(categories).toMatchObject([
      { id: takeout.category_id, name: "食物", amount_cents: 3503, share: 3503 / 5003, byMember: [
        { member_id: a.id, name: a.name, color: a.color, amount_cents: 1001 }, { member_id: b.id, name: b.name, color: b.color, amount_cents: 2502 },
      ] },
      { id: rent.category_id, name: "住房", amount_cents: 1500, share: 1500 / 5003, byMember: [{ member_id: household.id, amount_cents: 1500 }] },
    ]);
    expect(subtags).toMatchObject([
      { id: takeout.id, name: "外卖", amount_cents: 3003, share: 3003 / 3503, byMember: [
        { member_id: a.id, amount_cents: 1001 }, { member_id: b.id, amount_cents: 2002 }] },
      { id: groceries.id, name: "买菜", amount_cents: 500, share: 500 / 3503, byMember: [{ member_id: b.id, amount_cents: 500 }] },
    ]);
    for (const bar of [...categories, ...subtags]) expect(bar.byMember.reduce((sum, m) => sum + m.amount_cents, 0)).toBe(bar.amount_cents);
    const rows = transactions.list({ ...query, categoryId: takeout.category_id, subtagId: takeout.id, page: 1, pageSize: 1 });
    expect(rows).toMatchObject({ total: 2, expense_cents: 3003, items: [{ member_id: b.id }] });
    expect(analytics.breakdown({ ...query, categoryId: takeout.category_id, memberIds: [a.id, household.id] })).toMatchObject([
      { id: takeout.id, amount_cents: 1001, share: 1, byMember: [{ member_id: a.id }] },
    ]);
    expect(analytics.breakdown({ ...query, type: "income" })).toMatchObject([{ id: salary.category_id, amount_cents: 8000, share: 1 }]);
    expect(analytics.breakdown({ ...query, type: "income", categoryId: salary.category_id })).toMatchObject([{ id: salary.id, amount_cents: 8000 }]);
    expect(analytics.breakdown({ ...query, type: "income", categoryId: takeout.category_id })).toEqual([]);
  });

  it("金额并列时按目录排序值和 ID 排序，成员顺序独立于入账顺序", () => {
    const taxi = catalog.subtags.list().find((tag) => tag.name === "打车")!;
    for (const category of catalog.categories.list().filter((c) => [rent.category_id, taxi.category_id].includes(c.id))) {
      catalog.categories.save({ ...category, sort_order: -1 }, category.id);
    }
    catalog.members.save({ ...b, sort_order: -1 }, b.id);
    post(taxi, a, "2024-04-11", 200);
    post(rent, a, "2024-04-11", 200);
    post(takeout, a, "2024-04-11", 100);
    post(groceries, b, "2024-04-11", 100);
    const query = { type: "expense" as const };
    const bars = analytics.breakdown(query);
    expect(bars.map((bar) => bar.id)).toEqual([rent.category_id, taxi.category_id, takeout.category_id]);
    expect(bars[2]?.byMember.map((m) => m.member_id)).toEqual([b.id, a.id]);
    catalog.subtags.save({ ...groceries, sort_order: -1 }, groceries.id);
    expect(analytics.breakdown({ ...query, categoryId: takeout.category_id }).map((bar) => bar.id)).toEqual([groceries.id, takeout.id]);
  });

  it("归档后仍能按原成员颜色和两级分类查询，编辑及删除后汇总与明细同时更新", () => {
    const row = post(takeout, a, "2024-04-10", 1234);
    expect(catalog.members.remove(a.id)).toBe("archived");
    expect(catalog.subtags.remove(takeout.id)).toBe("archived");
    expect(catalog.categories.remove(takeout.category_id)).toBe("archived");
    const query = { ...april, memberIds: [a.id], type: "expense" as const };
    expect(analytics.breakdown(query)).toMatchObject([{ name: "食物", amount_cents: 1234 }]);
    transactions.save({ ...row, amount_cents: 2001 }, row.id);
    const byMember = [{ name: a.name, color: a.color, member_id: a.id, amount_cents: 2001 }];
    expect(analytics.breakdown({ ...query, categoryId: takeout.category_id })).toEqual([
      { name: "外卖", id: takeout.id, amount_cents: 2001, share: 1, byMember },
    ]);
    expect(analytics.summary(query).trend.months.at(-1)?.expense_cents).toBe(2001);
    transactions.remove(row.id);
    expect(analytics.breakdown(query)).toEqual([]);
    expect(analytics.summary(query).totals.expense_cents).toBe(0);
    expect(transactions.list({ ...query, page: 1, pageSize: 10 }).items).toEqual([]);
  });

  it("隐藏指定分类后，KPI、单月六个月趋势、柱状图占比与关联明细口径完全一致", () => {
    springLedger();
    const excluded = [rent.category_id, rent.category_id];
    const summary = analytics.summary({ ...april, excludedCategoryIds: excluded });
    expect(summary.totals).toEqual({ expense_cents: 3503, income_cents: 8000, balance_cents: 4497, savingsRate: 4497 / 8000 });
    expect(summary.trend.expandedToSixMonths).toBe(true);
    expect(summary.trend.months.at(-1)).toEqual({ month: "2024-04", expense_cents: 3628, income_cents: 10000, balance_cents: 6372 });
    const multi = analytics.summary({ startDate: "2024-04-01", endDate: "2024-06-30", excludedCategoryIds: [rent.category_id] });
    expect(multi.trend.months.find((m) => m.month === "2024-06")).toEqual({ month: "2024-06", expense_cents: 0, income_cents: 0, balance_cents: 0 });
    const bars = analytics.breakdown({ ...april, type: "expense", excludedCategoryIds: excluded });
    expect(bars).toMatchObject([{ id: takeout.category_id, name: "食物", amount_cents: 3503, share: 1 }]);
    expect(analytics.breakdown({ ...april, type: "expense", categoryId: rent.category_id, excludedCategoryIds: [rent.category_id] })).toEqual([]);
    const list = transactions.list({ ...april, type: "expense", excludedCategoryIds: excluded, page: 1, pageSize: 20 });
    expect(list).toMatchObject({ total: 3, expense_cents: 3503 });
    expect(list.items.every((item) => item.category_id !== rent.category_id)).toBe(true);
    const excludeIncome = analytics.summary({ ...april, excludedCategoryIds: [salary.category_id] });
    expect(excludeIncome.totals).toEqual({ expense_cents: 5003, income_cents: 0, balance_cents: -5003, savingsRate: null });
    expect(() => analytics.summary({ excludedCategoryIds: [0] })).toThrow(/编号/);
    expect(() => analytics.summary({ excludedCategoryIds: Array(1) as unknown as number[] })).toThrow(/编号/);
    expect(() => analytics.summary({ excludedCategoryIds: "1" as unknown as number[] })).toThrow(/排除分类/);
    const manyExcluded = Array.from({ length: 35000 }, (_, i) => i + 100000);
    expect(analytics.summary({ ...april, excludedCategoryIds: manyExcluded }).totals.expense_cents).toBe(5003);
  });
});

it("拒绝非法日期、倒序区间、无效成员或类型，以及超出精确整数范围的聚合", () => {
  expect(() => analytics.summary({ startDate: 2024 as unknown as string })).toThrow(/有效的公历日期/);
  for (const filter of [{ startDate: "2023-02-29" }, { endDate: "" }, { startDate: "2024-04-30", endDate: "2024-04-01" }, { memberIds: [0] }]) {
    expect(() => analytics.summary(filter)).toThrow();
    expect(() => analytics.breakdown({ ...filter, type: "income" })).toThrow();
  }
  expect(() => analytics.breakdown({ type: undefined as unknown as EntryType })).toThrow(/支出或收入/);
  expect(() => analytics.breakdown({ type: "expense", categoryId: -1 })).toThrow(/编号/);
  post(takeout, a, "2024-01-01", Number.MAX_SAFE_INTEGER);
  post(rent, b, "2024-01-01", 1);
  expect(() => analytics.summary({})).toThrow(/精确/);
  expect(() => analytics.breakdown({ type: "expense" })).toThrow(/精确/);
});
