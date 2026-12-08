import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LedgerDatabase } from "../src/main/db/database";
import { createBudgetService } from "../src/main/services/budgetService";
import { createCatalogService } from "../src/main/services/catalogService";
import { createRecurringService } from "../src/main/services/recurringService";
import { createTransactionService } from "../src/main/services/transactionService";
import { ProgressCard } from "../src/renderer/BudgetPanel";
import { EntryFields, initialEntry } from "../src/renderer/EntryFields";
import type { RecurringTemplateInput, TransactionInput } from "../src/shared/types";

let directory: string;
let db: LedgerDatabase;
let catalog: ReturnType<typeof createCatalogService>;
let transactions: ReturnType<typeof createTransactionService>;
let recurring: ReturnType<typeof createRecurringService>;
let budgets: ReturnType<typeof createBudgetService>;
let expense: TransactionInput;
let income: TransactionInput;
const page = { page: 1, pageSize: 20 };

beforeEach(async () => {
  directory = mkdtempSync(path.join(tmpdir(), "猪猪管家-m2-"));
  db = new LedgerDatabase({ dataDir: directory });
  await db.init();
  catalog = createCatalogService(db);
  transactions = createTransactionService(db);
  recurring = createRecurringService(db);
  budgets = createBudgetService(db);
  const members = catalog.members.list();
  const tags = catalog.subtags.list();
  const food = tags.find((tag) => tag.name === "外卖")!;
  const salary = tags.find((tag) => tag.name === "基本工资")!;
  expense = { type: "expense", date: "2024-02-29", amount_cents: 1299,
    member_id: members[0]!.id, category_id: food.category_id, subtag_id: food.id, note: "午餐" };
  income = { ...expense, type: "income", member_id: members[1]!.id, category_id: salary.category_id, subtag_id: salary.id, note: "" };
});

afterEach(() => {
  db.close();
  const target = path.resolve(directory);
  if (path.dirname(target) !== path.resolve(tmpdir()) || !path.basename(target).startsWith("猪猪管家-m2-")) throw new Error("测试目录不匹配");
  rmSync(target, { recursive: true, force: true });
});

function schedule(fields: Partial<RecurringTemplateInput> = {}): RecurringTemplateInput {
  return { ...expense, name: "月底餐费", day_of_month: 31, auto_generate: true, is_active: true, start_month: "2023-12", ...fields };
}

describe("收支流水", () => {
  it("补录任意历史日期，修改后重开读取关联名称和整数金额，再删除", async () => {
    const original = transactions.save({ ...expense, date: "0004-02-29" });
    expect(original).toMatchObject({ date: "0004-02-29", recurring_template_id: null, recurring_period: null });
    const edited = transactions.save({ ...income, date: "1899-12-31", amount_cents: 1 }, original.id);
    expect(edited).toMatchObject({ id: original.id, created_at: original.created_at, type: "income" });
    db.close();
    await db.init();
    expect(transactions.list(page)).toMatchObject({ total: 1, expense_cents: 0, income_cents: 1,
      items: [{ ...edited, member_name: "成员B", member_color: "#F59E0B", category_name: "工资薪金", subtag_name: "基本工资" }] });
    transactions.remove(original.id);
    expect(transactions.list(page)).toMatchObject({ total: 0, items: [] });
    expect(() => transactions.save(expense, original.id)).toThrow(/不存在/);
    expect(() => transactions.remove(original.id)).toThrow(/不存在/);
  });

  it("拒绝非法日期、金额、类型和不属于大类的子标签，原流水不变", () => {
    const row = transactions.save(expense);
    for (const invalid of [{ date: "1900-02-29" }, { date: "2024-2-02" }, { amount_cents: 0 },
      { amount_cents: 1.2 }, { amount_cents: Number.MAX_SAFE_INTEGER + 1 }, { member_id: 9999 },
      { type: "income" as const }, { subtag_id: income.subtag_id }]) {
      expect(() => transactions.save({ ...expense, ...invalid }, row.id)).toThrow();
    }
    expect(transactions.list(page).items[0]).toMatchObject(row);
  });

  it("组合区间、多人、类型、分类、子标签和关键词，跨页汇总并稳定排序", () => {
    const first = transactions.save({ ...expense, note: "Lunch%_AA" });
    const second = transactions.save({ ...expense, member_id: income.member_id, amount_cents: 101, note: "lUnCh%_bb" });
    const otherTag = catalog.subtags.list(expense.category_id).find((tag) => tag.id !== expense.subtag_id)!;
    transactions.save({ ...expense, note: "lunch", subtag_id: otherTag.id });
    transactions.save({ ...expense, date: "2024-03-01", note: "lunch" });
    transactions.save({ ...expense, member_id: catalog.members.list()[2]!.id, note: "lunch" });
    transactions.save(income);
    const filter = { page: 1, pageSize: 1, startDate: "2024-02-01", endDate: "2024-02-29", type: expense.type,
      memberIds: [expense.member_id, income.member_id], categoryId: expense.category_id, subtagId: expense.subtag_id, keyword: " Lunch " };
    expect(transactions.list(filter)).toMatchObject({ total: 2, expense_cents: 1400, income_cents: 0, items: [{ id: second.id }] });
    expect(transactions.list({ ...filter, page: 2 })).toMatchObject({ page: 2, total: 2, items: [{ id: first.id }] });
    expect(transactions.list({ ...page, memberIds: [] }).items[0]!.date).toBe("2024-03-01");
    for (const [keyword, total] of [["%_", 2], ["成员B", 2], ["工资薪金", 1], ["基本工资", 1], ["食物", 5]] as const) {
      expect(transactions.list({ ...page, keyword }).total, keyword).toBe(total);
    }
    expect(() => transactions.list({ ...page, startDate: "2024-03-01", endDate: "2024-02-29" })).toThrow(/开始日期/);
    expect(() => transactions.list({ ...page, pageSize: 0 })).toThrow();
  });
});

describe("家庭成员与两级分类", () => {
  const color = "#12aBcD";
  it("按所属范围校验名称、颜色与唯一性，未使用的项目可改名、调整分类并删除", () => {
    const member = catalog.members.save({ name: "  阿禾 ", color, sort_order: 4 });
    expect(member).toMatchObject({ name: "阿禾", color, is_archived: false });
    expect(() => catalog.members.save({ ...member, name: "阿禾 " })).toThrow(/已存在/);
    expect(() => catalog.members.save({ ...member, name: "  " }, member.id)).toThrow(/名称/);
    expect(() => catalog.members.save({ ...member, color: "#abc" }, member.id)).toThrow(/颜色/);
    expect(catalog.members.save({ ...member, name: "小禾" }, member.id).name).toBe("小禾");
    const c = catalog.categories.save({ name: "通讯", color, type: "expense", sort_order: 20 });
    const other = catalog.categories.save({ ...c, type: "income" });
    expect(() => catalog.categories.save({ ...c, name: " 通讯" })).toThrow(/已存在/);
    expect(catalog.categories.save({ ...other, name: "通信", type: "expense" }, other.id).type).toBe("expense");
    const tag = catalog.subtags.save({ category_id: c.id, name: " 话费 ", sort_order: 0 });
    const tag2 = catalog.subtags.save({ ...tag, category_id: other.id });
    expect(() => catalog.subtags.save({ ...tag, name: "话费 " })).toThrow(/已存在/);
    expect(catalog.subtags.save({ ...tag, name: "宽带", category_id: other.id }, tag.id).name).toBe("宽带");
    expect(catalog.subtags.list(c.id)).toEqual([]);
    expect(catalog.subtags.remove(tag.id)).toBe("deleted");
    expect(catalog.subtags.remove(tag2.id)).toBe("deleted");
    expect(catalog.categories.remove(c.id)).toBe("deleted");
    expect(catalog.members.remove(member.id)).toBe("deleted");
  });

  it("保护最后一位在用成员，已使用和未使用两种删除路径都受保护", () => {
    for (const m of catalog.members.list().filter((m) => m.id !== expense.member_id)) catalog.members.remove(m.id);
    expect(() => catalog.members.remove(expense.member_id)).toThrow(/至少一位/);
    transactions.save(expense);
    expect(() => catalog.members.remove(expense.member_id)).toThrow(/至少一位/);
    expect(catalog.members.list()[0]!.is_archived).toBe(false);
  });

  it("流水引用触发归档，编辑可沿用旧归属，新分配须选有效项目，历史名称持续可读", () => {
    const row = transactions.save(expense);
    const other = transactions.save(income);
    const member = catalog.members.list().find((m) => m.id === expense.member_id)!;
    expect(catalog.members.remove(member.id)).toBe("archived");
    expect(() => transactions.save(expense)).toThrow(/成员已归档/);
    expect(() => transactions.save({ ...income, member_id: member.id }, other.id)).toThrow(/成员已归档/);
    expect(catalog.subtags.remove(expense.subtag_id)).toBe("archived");
    expect(() => transactions.save({ ...expense, member_id: income.member_id })).toThrow(/子标签已归档/);
    expect(catalog.categories.remove(expense.category_id)).toBe("archived");
    expect(() => transactions.save(expense)).toThrow(/大类已归档/);
    expect(transactions.save({ ...expense, note: "复核" }, row.id).note).toBe("复核");
    expect(transactions.list({ ...page, keyword: "复核" }).items[0]).toMatchObject({ member_name: member.name, subtag_name: "外卖" });
    expect(() => catalog.subtags.restore(expense.subtag_id)).toThrow(/先恢复/);
    expect(catalog.categories.restore(expense.category_id).is_archived).toBe(false);
    expect(catalog.subtags.list(expense.category_id).find((s) => s.id === expense.subtag_id)?.is_archived).toBe(true);
    expect(catalog.subtags.restore(expense.subtag_id).is_archived).toBe(false);
    expect(catalog.members.restore(member.id).id).toBe(member.id);
    expect(transactions.save(expense).id).toBeGreaterThan(row.id);
  });

  it("仅有子标签或预算引用时仍保留大类；预算引用阻止更改类型", () => {
    expect(catalog.categories.remove(expense.category_id)).toBe("archived");
    const c = catalog.categories.save({ name: "应急", type: "expense", color, sort_order: 0 });
    budgets.save({ month: "DEFAULT", category_id: c.id, amount_cents: 20000 });
    expect(() => catalog.categories.save({ ...c, type: "income" }, c.id)).toThrow(/引用/);
    expect(catalog.categories.remove(c.id)).toBe("archived");
    expect(budgets.list("DEFAULT")[0]?.category_id).toBe(c.id);
  });

  it("父类归档后，编辑旧流水或暂停的模板只能沿用其原子标签", () => {
    const row = transactions.save(expense);
    const template = recurring.save(schedule());
    const sibling = catalog.subtags.list(expense.category_id).find((s) => s.id !== expense.subtag_id)!;
    catalog.categories.remove(expense.category_id);
    const choices = { members: catalog.members.list(), categories: catalog.categories.list(), subtags: catalog.subtags.list() };
    const editor = renderToStaticMarkup(createElement(EntryFields, { catalog: choices, value: initialEntry(choices, row),
      original: row, onChange: () => {} }));
    expect(editor).toContain("外卖");
    expect(editor).not.toContain(sibling.name);
    expect(() => transactions.save({ ...row, subtag_id: sibling.id }, row.id)).toThrow(/归档/);
    expect(() => recurring.save({ ...template, is_active: false, subtag_id: sibling.id }, template.id)).toThrow(/归档/);
    expect(recurring.save({ ...template, is_active: false, note: "留存" }, template.id).subtag_id).toBe(expense.subtag_id);
    catalog.categories.restore(expense.category_id);
    expect(transactions.save({ ...row, subtag_id: sibling.id }, row.id).subtag_id).toBe(sibling.id);
  });

  it("仅有模板引用时也保护成员和分类归属，归档操作同时暂停模板，恢复后可重新启用", () => {
    const row = recurring.save(schedule());
    const c = catalog.categories.list().find((item) => item.id === expense.category_id)!;
    const tag = catalog.subtags.list(c.id).find((item) => item.id === expense.subtag_id)!;
    expect(() => catalog.categories.save({ ...c, type: "income" }, c.id)).toThrow(/引用/);
    expect(() => catalog.subtags.save({ ...tag, category_id: income.category_id }, tag.id)).toThrow(/引用/);
    for (const [service, id] of [[catalog.members, row.member_id], [catalog.categories, row.category_id], [catalog.subtags, row.subtag_id]] as const) {
      expect(service.remove(id)).toBe("archived");
      expect(recurring.list()[0]?.is_active).toBe(false);
      expect(recurring.runAutoGeneration("2024-03-31")).toEqual([]);
      expect(() => recurring.record(row.id, "2024-03-01")).toThrow(/归档/);
      expect(() => recurring.setActive(row.id, true)).toThrow(/归档/);
      service.restore(id);
      recurring.setActive(row.id, true);
    }
  });
});

describe("周期模板及启动补记", () => {
  it("维护模板与启停状态，手动记账可以重复、可指定过去或未来日期，移除模板保留流水", () => {
    const row = recurring.save(schedule({ name: "  月票  ", auto_generate: false }));
    expect(row).toMatchObject({ name: "月票", auto_generate: false, is_active: true });
    expect(recurring.save({ ...row, amount_cents: 500 }, row.id)).toMatchObject({ id: row.id, created_at: row.created_at });
    recurring.setActive(row.id, false);
    expect(recurring.list()).toMatchObject([{ id: row.id, is_active: false }]);
    for (const date of ["1900-01-01", "1900-01-01", "2099-12-31"]) {
      expect(recurring.record(row.id, date)).toMatchObject({ date, amount_cents: 500, recurring_template_id: row.id, recurring_period: null });
    }
    expect(() => recurring.record(row.id, "2025-02-29")).toThrow(/日期/);
    for (const invalid of [{ day_of_month: 32 }, { day_of_month: 1.5 }, { start_month: "2024-00" },
      { name: "  " }, { amount_cents: 0 }, { type: "income" as const }, { subtag_id: income.subtag_id }]) {
      expect(() => recurring.save(schedule(invalid))).toThrow();
    }
    recurring.remove(row.id);
    expect(recurring.list()).toEqual([]);
    expect(transactions.list(page).items.map((t) => t.recurring_template_id)).toEqual([null, null, null]);
  });

  it("多模板跨年补齐到期月份，区分闰年、平年和当天边界；重开、编辑及手动记账均不会重复自动入账", async () => {
    const leap = recurring.save(schedule());
    const common = recurring.save(schedule({ start_month: "2025-02" }));
    recurring.save(schedule({ auto_generate: false }));
    recurring.save(schedule({ is_active: false }));
    recurring.save(schedule({ start_month: "2026-01" }));
    recurring.record(leap.id, "2024-02-29");
    expect(recurring.runAutoGeneration("2024-02-28").map((t) => t.date)).toEqual(["2023-12-31", "2024-01-31"]);
    const [feb] = recurring.runAutoGeneration("2024-03-30");
    expect(feb).toMatchObject({ date: "2024-02-29", recurring_period: "2024-02", recurring_template_id: leap.id });
    transactions.save({ ...feb!, date: "2024-03-01" }, feb!.id);
    db.close();
    await db.init();
    expect(recurring.runAutoGeneration("2024-03-30")).toEqual([]);
    const next = recurring.runAutoGeneration("2025-02-28");
    expect(next.filter((t) => t.recurring_template_id === leap.id)).toHaveLength(12);
    expect(next.filter((t) => t.recurring_template_id === common.id)).toMatchObject([{ date: "2025-02-28", recurring_period: "2025-02" }]);
    expect(next.some((t) => t.date === "2024-04-30")).toBe(true);
    expect(recurring.runAutoGeneration("2025-02-28")).toEqual([]);
    expect(transactions.list(page).total).toBe(17);
    const april = next.find((t) => t.recurring_period === "2024-04")!;
    transactions.remove(april.id);
    expect(recurring.runAutoGeneration("2025-02-28")).toMatchObject([
      { date: "2024-04-30", recurring_period: "2024-04", recurring_template_id: leap.id },
    ]);
  });

  it("补记中途失败不发布部分月份，解除故障后可一次补齐", () => {
    recurring.save(schedule({ start_month: "2024-01" }));
    db.run(`CREATE TRIGGER fail_feb BEFORE INSERT ON transactions WHEN NEW.recurring_period = '2024-02'
      BEGIN SELECT RAISE(ABORT, '测试中断'); END`);
    expect(() => recurring.runAutoGeneration("2024-03-31")).toThrow(/测试中断/);
    expect(transactions.list(page).total).toBe(0);
    db.run("DROP TRIGGER fail_feb");
    expect(recurring.runAutoGeneration("2024-03-31")).toHaveLength(3);
    expect(recurring.runAutoGeneration("2024-03-31")).toEqual([]);
  });

  it("打开旧账本时暂停仍指向归档项目的模板，同时补齐其他可用模板", async () => {
    const blocked = recurring.save(schedule({ start_month: "2024-02" }));
    const active = recurring.save(schedule({ ...income, start_month: "2024-02" }));
    // Version 1 allowed these flags to be written independently.
    db.run("UPDATE members SET is_archived = 1 WHERE id = ?", [blocked.member_id]);
    db.close();
    await db.init();
    expect(recurring.runAutoGeneration("2024-02-29")).toMatchObject([{ recurring_template_id: active.id }]);
    expect(recurring.list().find((row) => row.id === blocked.id)?.is_active).toBe(false);
    expect(recurring.runAutoGeneration("2024-02-29")).toEqual([]);
  });
});

describe("月度预算", () => {
  it("总预算与支出大类分别覆盖默认值，删除覆盖后回退，只统计目标月支出", () => {
    const total = budgets.save({ month: "DEFAULT", category_id: null, amount_cents: 10000 });
    const food = budgets.save({ ...total, category_id: expense.category_id, amount_cents: 4000 });
    const override = budgets.save({ ...total, month: "2024-02", amount_cents: 9000 });
    expect(budgets.save({ ...override, amount_cents: 5000 }).id).toBe(override.id);
    expect(budgets.save({ ...food, amount_cents: 5000 }).id).toBe(food.id);
    const categoryOverride = budgets.save({ ...food, month: "2024-03", amount_cents: 2000 });
    expect(budgets.list("2024-02")).toHaveLength(1);
    transactions.save({ ...expense, date: "2024-02-01", amount_cents: 1000 });
    transactions.save({ ...expense, date: "2024-02-29", amount_cents: 2999 });
    transactions.save({ ...income, amount_cents: 9000 });
    transactions.save({ ...expense, date: "2024-03-01", amount_cents: 2500 });
    const february = budgets.progress("2024-02");
    expect(february).toMatchObject({ month: "2024-02",
      total: { id: override.id, status: "normal", spent_cents: 3999, remaining_cents: 1001 },
      categories: [{ id: food.id, month: "DEFAULT", usageRatio: 3999 / 5000 }] });
    expect(renderToStaticMarkup(createElement(ProgressCard, { item: february.total!, name: "月度总支出" }))).toContain("79.98%");
    transactions.save({ ...expense, amount_cents: 1 });
    expect(budgets.progress("2024-02").categories[0]).toMatchObject({ status: "warning", spent_cents: 4000, usageRatio: 0.8 });
    transactions.save({ ...expense, amount_cents: 1000 });
    expect(budgets.progress("2024-02").total).toMatchObject({ status: "over", remaining_cents: 0 });
    expect(budgets.progress("2024-03")).toMatchObject({ total: { id: total.id, spent_cents: 2500 },
      categories: [{ id: categoryOverride.id, status: "over", remaining_cents: -500 }] });
    budgets.remove(override.id);
    expect(budgets.progress("2024-02").total).toMatchObject({ id: total.id, remaining_cents: 5000, status: "normal" });
    const taxi = catalog.subtags.list().find((tag) => tag.name === "打车")!;
    transactions.save({ ...expense, category_id: taxi.category_id, subtag_id: taxi.id, amount_cents: 3700 });
    expect(budgets.progress("2024-02")).toMatchObject({
      total: { spent_cents: 8700, status: "warning" }, categories: [{ id: food.id, spent_cents: 5000, status: "over" }],
    });
    expect(budgets.progress("2024-01").total).toMatchObject({ spent_cents: 0, remaining_cents: 10000, status: "normal" });
  });

  it("拒绝收入大类、非法月份、非整数分与失效归属；无预算时返回空进度", () => {
    expect(budgets.progress("2024-02")).toEqual({ month: "2024-02", total: null, categories: [] });
    const valid = { month: "DEFAULT", category_id: null, amount_cents: 1000 };
    for (const invalid of [{ category_id: income.category_id }, { category_id: 9999 }, { month: "2024-13" }, { amount_cents: 0.5 }]) {
      expect(() => budgets.save({ ...valid, ...invalid })).toThrow();
    }
    expect(() => budgets.progress("DEFAULT")).toThrow(/月份/);
    expect(budgets.list("DEFAULT")).toEqual([]);
  });
});
