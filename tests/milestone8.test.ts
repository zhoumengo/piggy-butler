import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LedgerDatabase } from "../src/main/db/database";
import { migrateToV1, migrateToV2, migrateToV3 } from "../src/main/db/schema";
import { SecretStore } from "../src/main/security/secretStore";
import { createAiService } from "../src/main/services/aiService";
import { createBackupService } from "../src/main/services/backupService";
import { createCatalogService } from "../src/main/services/catalogService";
import { createMortgageService } from "../src/main/services/mortgageService";
import { createTransactionService } from "../src/main/services/transactionService";
import { calculateLegSchedule, calculateMortgagePlan, formatMonthsAsYearsMonths, formatRateMilliPct,
  monthlyFundOffset, parsePercentToMilliPct, simulatePrepayment } from "../src/shared/mortgage";
import { mortgageRatePresets } from "../src/shared/presets";
import type { MortgagePlanInput, RepaymentMethod } from "../src/shared/types";

const noFund = { monthlyContributionCents: 0, initialBalanceCents: 0 };
const benchmark: MortgagePlanInput = { name: "首套住房", mode: "plan", loan_type: "fund", repayment_method: "equal_installment",
  fund_principal_cents: 100_000_000, fund_rate_milli_pct: 2600, fund_term_months: 360, start_month: "2026-01" };
const twoYears: MortgagePlanInput = { ...benchmark, fund_principal_cents: 2_400_000, fund_rate_milli_pct: 0, fund_term_months: 24,
  use_fund_balance_offset: true };

describe("按整数分与千分比推演房贷", () => {
  it("七个利率预设可精确往返，起贷年限按年月显示", () => {
    const rates = mortgageRatePresets.map((r) => r.rate_milli_pct);
    expect(rates).toEqual([2100, 2600, 2525, 3075, 3500, 3100, 3400]);
    expect(rates.map((r) => parsePercentToMilliPct(formatRateMilliPct(r)))).toEqual(rates);
    expect(formatRateMilliPct(3075)).toBe("3.075%");
    expect(["0", "0.001", "2.600", "30.000%"].map(parsePercentToMilliPct)).toEqual([0, 1, 2600, 30000]);
    for (const invalid of ["", "2.0001", "-1", "30.001", "1e1", "3.0.5"]) expect(() => parsePercentToMilliPct(invalid)).toThrow();
    expect([0, 14, 360, 7].map(formatMonthsAsYearsMonths)).toEqual(["已还清", "1 年 2 个月", "30 年", "7 个月"]);
  });

  it.each([
    ["equal_installment", 400340, 183673, 400175, 44122235],
    ["equal_principal", 494445, 277778, 278380, 39108334],
  ] as const)("100 万元、2.60%%、30 年的 %s 逐期结清", (method, first, principal, last, interest) => {
    const calc = calculateMortgagePlan({ ...benchmark, repayment_method: method }, noFund);
    expect(calc).toMatchObject({ firstMonthPaymentCents: first, totalPrincipalCents: 100000000, lastMonthPaymentCents: last,
      totalInterestCents: interest, totalPaymentCents: 100000000 + interest, totalMonths: 360 });
    expect(calc.monthlySchedule[0]).toMatchObject({ period: 1, month: "2026-01", principal_cents: principal, interest_cents: 216667 });
    expect(calc.monthlySchedule.at(-1)).toMatchObject({ month: "2055-12", remaining_principal_cents: 0 });
    expect(calc.yearlySchedule).toHaveLength(30);
    expect(calc.yearlySchedule.reduce((n, y) => n + y.principal_cents, 0)).toBe(100000000);
    expect(calc.yearlySchedule.reduce((n, y) => n + y.payment_cents, 0)).toBe(calc.totalPaymentCents);
    expect(calc.compareMethods.equal_installment.totalInterestCents).toBe(44122235);
    expect(calc.compareMethods.equal_principal.totalInterestCents).toBe(39108334);
  });

  it("组合贷分项在第 240、360 期分别还清，家庭月供与缩期取两项合计后的实际期限", () => {
    const plan = { ...benchmark, loan_type: "combo" as const, fund_principal_cents: 50000000, fund_term_months: 240,
      commercial_principal_cents: 50000000, commercial_term_months: 360, commercial_rate_milli_pct: 3100 };
    const calc = calculateMortgagePlan(plan, noFund);
    expect(calc).toMatchObject({ firstMonthPaymentCents: 480902, lastMonthPaymentCents: 213623, totalInterestCents: 41037559, totalMonths: 360 });
    expect(calc.monthlySchedule[239]!.fund!.remaining_principal_cents).toBe(0);
    expect(calc.monthlySchedule[240]).toMatchObject({ fund: null, payment_cents: 213508 });
    expect(simulatePrepayment(plan, { loanLeg: "fund", amountCents: 50000000 }).shorten_term).toMatchObject({
      remainingMonthsBefore: 360, remainingMonthsAfter: 360, savedMonths: 0, legRemainingMonthsAfter: 0,
      monthlyPaymentAfterCents: 213508, savedInterestCents: 14174564 });
  });

  it.each(["equal_principal", "equal_installment"] as RepaymentMethod[])("%s 的零利率、分以下尾差和连续两种提前还款策略", (method) => {
    const terms = { principalCents: 120000, rateMilliPct: 0, termMonths: 12, method, startMonth: "2026-01" };
    const rows = calculateLegSchedule({ ...terms, prepayments: [
      { month: "2026-04", strategy: "reduce_payment", amountCents: 10000 },
      { afterPeriod: 2, strategy: "shorten_term", amountCents: 30000 },
    ] });
    expect(rows.map((r) => r.payment_cents)).toEqual([10000, 10000, 10000, 10000, 8000, 8000, 8000, 8000, 8000]);
    expect(rows.reduce((n, r) => n + r.principal_cents + r.prepayment_cents, 0)).toBe(120000);
    expect(rows.at(-1)!.remaining_principal_cents).toBe(0);
    const odd = calculateLegSchedule({ ...terms, principalCents: 101, termMonths: 3 });
    expect(odd.map((p) => p.principal_cents)).toEqual([34, 33, 34]);
    expect(odd.every((p) => p.interest_cents === 0)).toBe(true);
    const residual = calculateLegSchedule({ ...terms, termMonths: 4, prepayments: [
      { afterPeriod: 1, strategy: "reduce_payment", amountCents: 89999 },
    ] });
    expect(residual.map((p) => p.principal_cents)).toEqual([30000, 0, 0, 1]);
  });

  it("月缴优先，存量余额用尽后才出现现金，多缴部分保留在账户", () => {
    const plan = { ...twoYears, fund_principal_cents: 40000, fund_term_months: 4 };
    const fund = { monthlyContributionCents: 6000, initialBalanceCents: 9000 };
    const withBalance = calculateMortgagePlan(plan, fund);
    expect(withBalance.monthlySchedule.map((m) => [m.fund_offset_cents, m.cash_paid_cents, m.fund_balance_cents]))
      .toEqual([[10000, 0, 5000], [10000, 0, 1000], [7000, 3000, 0], [6000, 4000, 0]]);
    expect(withBalance.fundFullCoverageMonths).toBe(2);
    expect(calculateMortgagePlan({ ...plan, use_fund_balance_offset: false }, fund)).toMatchObject({
      firstMonthFundOffsetCents: 6000, firstMonthCashCents: 4000, fundFullCoverageMonths: 0 });
    expect(calculateMortgagePlan(plan, { ...fund, initialBalanceCents: 16000 }).fundFullCoverageMonths).toBe(4);
    const surplus = calculateMortgagePlan(plan, { ...fund, monthlyContributionCents: 12000 });
    expect(surplus.fundFullCoverageMonths).toBeNull();
    expect(surplus.monthlySchedule.at(-1)!.fund_balance_cents).toBe(17000);
  });

  it("手工抵扣先占已实缴款，真实账户扣款保留尚待到账的月缴", () => {
    // Of two 100-yuan deposits, one is posted, with 25 yuan already debited. A reconciled 100 uses 75 posted + 25 expected.
    expect(monthlyFundOffset(10000, 20000, 0, true, { recordedDefaultCents: 10000, contributedCents: 10000,
      withdrawnCents: 2500, reconciledOffsetCents: 10000 })).toEqual({ offset: 7500, balance: 0, coveredByContribution: false });
    // A real debit from savings is already reflected in the zero balance. The unposted deposit can still arrive.
    expect(monthlyFundOffset(10000, 10000, 0, true, { recordedDefaultCents: 0, contributedCents: 0,
      withdrawnCents: 10000 })).toEqual({ offset: 10000, balance: 0, coveredByContribution: false });
  });

  it("第 12 期后提前还 10 万，两种策略逐分对比，足额还清将后续利息和月供归零", () => {
    const result = simulatePrepayment(benchmark, { loanLeg: "fund", month: "2026-12", amountCents: 10000000 });
    expect(result.shorten_term).toMatchObject({ remainingMonthsBefore: 348, remainingMonthsAfter: 298, savedMonths: 50,
      savedInterestCents: 10124811, monthlyPaymentBeforeCents: 400340, monthlyPaymentAfterCents: 400340, monthlyReductionCents: 0 });
    expect(result.reduce_payment).toMatchObject({ remainingMonthsBefore: 348, remainingMonthsAfter: 348, savedMonths: 0,
      savedInterestCents: 4249537, monthlyPaymentBeforeCents: 400340, monthlyPaymentAfterCents: 359392, monthlyReductionCents: 40948 });
    const full = simulatePrepayment(benchmark, { loanLeg: "fund", afterPeriod: 12, amountCents: 97769465 });
    expect(full.shorten_term).toEqual(full.reduce_payment);
    expect(full.shorten_term).toMatchObject({ remainingMonthsAfter: 0, savedMonths: 348, monthlyPaymentAfterCents: 0 });
    expect(() => simulatePrepayment(benchmark, { loanLeg: "fund", afterPeriod: 12, amountCents: 97769466 })).toThrow(/剩余本金/);
    expect(calculateMortgagePlan(benchmark, noFund, [{ loanLeg: "fund", amountCents: 100000000, afterPeriod: 0, strategy: "shorten_term" }]))
      .toMatchObject({ totalMonths: 0, totalPaymentCents: 100000000, totalInterestCents: 0, openingPrepaymentCents: 100000000, monthlySchedule: [] });
  });
});

describe("v4 公积金、在还房贷与账本联动", () => {
  let db: LedgerDatabase;
  let loans: ReturnType<typeof createMortgageService>;
  let backup: ReturnType<typeof createBackupService>;
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 2, 10, 12));
    db = new LedgerDatabase({ dataDir: mkdtempSync(path.join(tmpdir(), "猪猪管家-m8-")) });
    await db.init();
    loans = createMortgageService(db);
    backup = createBackupService(db);
  });
  afterEach(() => {
    vi.useRealTimers();
    db.close();
    const dir = path.resolve(db.dataDir);
    if (path.dirname(dir) !== path.resolve(tmpdir()) || !path.basename(dir).startsWith("猪猪管家-m8-")) throw new Error("测试目录不匹配");
    rmSync(dir, { recursive: true, force: true });
  });

  it("真实 v3 文件保留所有旧表的 rowid、原数据和预留序列，再次打开文件字节不变", async () => {
    db.close();
    const SQL = await initSqlJs();
    const old = new SQL.Database();
    old.run("PRAGMA foreign_keys = ON; CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    migrateToV1(old); migrateToV2(old); migrateToV3(old);
    old.run(`UPDATE household_profile SET city = '武汉' WHERE id = 1;
      INSERT INTO transactions (id,type,date,amount_cents,category_id,subtag_id,member_id,note,created_at,updated_at)
        VALUES (42,'expense','2026-03-01',1200,1,2,1,'保留原备注','t1','t2');
      INSERT INTO budgets (month,category_id,amount_cents) VALUES ('DEFAULT',1,7000);
      INSERT INTO commute_rules (name,member_id,category_id,subtag_id,amount_cents,trips_per_day,slot_labels_json,start_date,created_at,updated_at)
        VALUES ('地铁',1,1,2,600,1,'["早"]','2026-03-01','t1','t2');
      INSERT INTO inventory_batches (id,name,zone_id,food_category_id,inbound_date,initial_weight_g,remaining_weight_g,
        cost_cents,transaction_id,created_at,updated_at) VALUES (12,'鸡肉',3,1,'2026-03-01',700,400,1200,42,'t1','t2');
      INSERT INTO inventory_movements (batch_id,action,date,weight_delta_g,created_at)
        VALUES (12,'inbound','2026-03-01',700,'t1'),(12,'consume','2026-03-02',-300,'t2');
      INSERT INTO ai_reports (title,start_date,end_date,member_ids_json,include_full_details,profile_name,model_name,
        context_snapshot_json,report_markdown,created_at) VALUES ('旧报告','2026-03-01','2026-03-02','[]',0,'旧配置','旧模型','{"x": 1}','## 原文','t1');
      UPDATE sqlite_sequence SET seq = seq + 73;`);
    const tables = old.exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")[0]!.values;
    const queries = tables.map(([t]) => "SELECT rowid, * FROM " + t + (t === "schema_migrations" ? " WHERE version <= 3" : "") + " ORDER BY rowid");
    const before = queries.map((q) => old.exec(q));
    writeFileSync(db.dbPath, old.export());
    old.close();
    await db.init();
    expect(db.query("SELECT version FROM schema_migrations ORDER BY version")).toEqual([1, 2, 3, 4].map((version) => ({ version })));
    expect(db.query("PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
    expect(db.query("PRAGMA foreign_key_check")).toEqual([]);
    const bytes = readFileSync(db.dbPath);
    const migrated = new SQL.Database(bytes);
    try { expect(queries.map((q) => migrated.exec(q))).toEqual(before); } finally { migrated.close(); }
    db.close();
    await db.init();
    expect(readFileSync(db.dbPath)).toEqual(bytes);
  });

  it("成员实缴的更正用差额更新，批量登记只补缺月，归档成员保留余额和历史", () => {
    const a = loans.saveFundAccount({ member_id: 1, balance_cents: 100, personal_contribution_cents: 200, company_contribution_cents: 300 });
    const b = loans.saveFundAccount({ member_id: 2, balance_cents: 0, monthly_contribution_cents: 800 });
    loans.saveFundAccount({ member_id: 3, balance_cents: 100 });
    expect(a.monthly_contribution_cents).toBe(500);
    expect(() => loans.saveFundAccount({ member_id: 1, balance_cents: 100, monthly_contribution_cents: 12 })).toThrow(/之和/);
    const payment = loans.recordMonthlyContribution({ account_id: a.id, month: "2026-01", amount_cents: 400 });
    expect(loans.quickRecordAllForMonth("2026-01")).toBe(1);
    expect(loans.quickRecordAllForMonth("2026-01")).toBe(0);
    loans.recordMonthlyContribution({ account_id: a.id, month: "2026-02" });
    const corrected = loans.recordMonthlyContribution({ account_id: a.id, month: "2026-01", amount_cents: 250 });
    expect(corrected).toMatchObject({ id: payment.id, balance_after_cents: 350 });
    expect(loans.listFundRecords({ accountId: a.id }).find((r) => r.month === "2026-02")!.balance_after_cents).toBe(850);
    expect(loans.listFundAccounts()[0]).toMatchObject({ id: a.id, balance_cents: 850, member_name: "成员A",
      member_color: "#2563EB", member_is_archived: false, latest_contribution_month: "2026-02" });
    const catalog = createCatalogService(db);
    expect(catalog.members.remove(2)).toBe("archived");
    expect(loans.listFundAccounts().find((r) => r.id === b.id)).toMatchObject({ member_is_archived: true, balance_cents: 800 });
    expect(loans.quickRecordAllForMonth("2026-03")).toBe(1);
    loans.saveFundAccount({ member_id: 1, balance_cents: 10 });
    const bytes = readFileSync(db.dbPath);
    expect(() => loans.recordMonthlyContribution({ account_id: a.id, month: "2026-01", amount_cents: 0 })).toThrow(/余额不足/);
    expect(readFileSync(db.dbPath)).toEqual(bytes);
    loans.removeFundAccount(b.id);
    expect(loans.listFundRecords({ accountId: b.id })).toEqual([]);
    expect(() => loans.saveFundAccount({ member_id: 2, balance_cents: 0 })).toThrow(/归档/);
    expect(() => loans.quickRecordAllForMonth("2026-13")).toThrow();
    expect(loans.saveFundAccount({ member_id: 1, balance_cents: 10, personal_contribution_cents: 0, company_contribution_cents: 0 })
      .monthly_contribution_cents).toBe(0);
    expect(loans.quickRecordAllForMonth("2026-04")).toBe(0);
  });

  it("当月实缴已经入账时按实际数月冲，预测和登记均只抵扣一次", () => {
    const a = loans.saveFundAccount({ member_id: 1, balance_cents: 0, monthly_contribution_cents: 6000 });
    loans.recordMonthlyContribution({ account_id: a.id, month: "2026-01", amount_cents: 1500 });
    const plan = loans.savePlan({ ...twoYears, mode: "active", fund_principal_cents: 20000, fund_term_months: 2 });
    expect(loans.getPlanOverview(plan.id)).toMatchObject({ estimatedFundOffsetCents: 1500, estimatedCashCents: 8500 });
    const beforePreview = readFileSync(db.dbPath);
    expect(loans.previewPayment(plan.id, "2026-02")).toEqual({ total_payment_cents: 10000, principal_cents: 10000,
      interest_cents: 0, fund_offset_cents: 7500, cash_paid_cents: 2500 });
    expect(loans.previewPayment(plan.id, "2026-01")).toMatchObject({ fund_offset_cents: 1500, cash_paid_cents: 8500 });
    expect(readFileSync(db.dbPath)).toEqual(beforePreview);
    expect(loans.recordPayment({ mortgage_id: plan.id, month: "2026-01" })).toMatchObject({ fund_offset_cents: 1500, cash_paid_cents: 8500 });
    expect(loans.getPlanOverview(plan.id)).toMatchObject({ estimatedFundOffsetCents: 6000, estimatedCashCents: 4000 });
    expect(() => loans.previewPayment(plan.id, "2026-01")).toThrow(/已登记/);
  });

  it("两笔在还房贷共用一笔当月实缴，优先扣缴存账户，关闭余额月冲时第二笔走现金", () => {
    loans.saveFundAccount({ member_id: 1, balance_cents: 50000 });
    const a = loans.saveFundAccount({ member_id: 2, balance_cents: 0, monthly_contribution_cents: 10000 });
    loans.quickRecordAllForMonth("2026-01");
    const plans = ["甲", "乙"].map((name) => loans.savePlan({ ...twoYears, name, mode: "active", use_fund_balance_offset: false,
      fund_principal_cents: 20000, fund_term_months: 2 }));
    expect(loans.recordPayment({ mortgage_id: plans[0]!.id, month: "2026-01" }).fund_offset_cents).toBe(10000);
    expect(loans.getPlanOverview(plans[1]!.id).estimatedFundOffsetCents).toBe(0);
    expect(loans.recordPayment({ mortgage_id: plans[1]!.id, month: "2026-01" }).cash_paid_cents).toBe(10000);
    expect(loans.listFundRecords().filter((r) => r.record_type === "mortgage_offset")).toMatchObject([{ account_id: a.id, amount_cents: -10000 }]);
    expect(loans.listFundAccounts().map((r) => r.balance_cents)).toEqual([50000, 0]);
  });

  it("账户扣款与手工对账的实抵各占用一次月缴额度，保留已删贷款的扣款", () => {
    const month = "2026-01";
    const account = loans.saveFundAccount({ member_id: 1, balance_cents: 50000, monthly_contribution_cents: 10000 });
    loans.recordMonthlyContribution({ account_id: account.id, month });
    const loan = (name: string) => loans.savePlan({ ...twoYears, name, mode: "active",
      use_fund_balance_offset: false, fund_principal_cents: 20000, fund_term_months: 2 }).id;
    const bank = loan("甲"), manual = loan("乙"), next = loan("丙");
    loans.recordPayment({ mortgage_id: bank, month, fund_offset_cents: 2500 });
    expect(loans.previewPayment(manual, month).fund_offset_cents).toBe(7500);
    loans.removePlan(bank);
    expect(loans.previewPayment(manual, month).fund_offset_cents).toBe(7500);
    loans.saveFundAccount({ member_id: 1, balance_cents: 50000 });
    loans.recordPayment({ mortgage_id: manual, month, deductFundBalance: false });
    expect(loans.getPlanOverview(next).estimatedFundOffsetCents).toBe(0);
    expect(loans.recordPayment({ mortgage_id: next, month })).toMatchObject({ fund_offset_cents: 0, cash_paid_cents: 10000 });
    expect(loans.listFundAccounts()[0]?.balance_cents).toBe(50000);
    expect(loans.listFundRecords().filter((r) => r.record_type === "mortgage_offset")).toMatchObject([
      { amount_cents: -2500, related_mortgage_id: null },
    ]);
    // No account activity exists in February. The payment is the only evidence that month's allowance was used.
    loans.saveFundAccount({ member_id: 1, balance_cents: 0 });
    loans.recordPayment({ mortgage_id: manual, month: "2026-02", deductFundBalance: false });
    for (const useBalance of [false, true]) {
      loans.savePlan({ ...loans.getPlanOverview(next).plan, use_fund_balance_offset: useBalance }, next);
      expect(loans.previewPayment(next, "2026-02")).toMatchObject({ fund_offset_cents: 0, cash_paid_cents: 10000 });
      expect(loans.getPlanOverview(next).calculation.monthlySchedule[1]).toMatchObject({ fund_balance_cents: 0, cash_paid_cents: 10000 });
    }
  });

  it("已过去的漏登月份不虚构月供，模拟和实际提前还款按同一剩余本金计算", () => {
    const plan = loans.savePlan({ ...twoYears, mode: "active", start_month: "2025-01", fund_principal_cents: 120000, fund_term_months: 12 });
    const sim = loans.simulatePlanPrepayment(plan.id, { month: "2025-03", loanLeg: "fund", amount_cents: 115000 });
    expect(sim.shorten_term).toMatchObject({ remainingMonthsBefore: 12, remainingMonthsAfter: 1, monthlyPaymentAfterCents: 5000 });
    loans.recordPrepayment({ mortgage_id: plan.id, month: "2025-03", loan_leg: "fund", amount_cents: 115000,
      strategy: "shorten_term", funding_source: "cash" });
    expect(loans.getPlanOverview(plan.id)).toMatchObject({ remainingPrincipalCents: 5000, remainingMonths: 1, nextPaymentCents: 5000 });
  });

  it("两个提前还本月之间未登记月供，补记较早月份的模拟与实际按相同次序重算", () => {
    const plan = loans.savePlan({ ...twoYears, repayment_method: "equal_principal", mode: "active",
      start_month: "2025-01", fund_principal_cents: 120000, fund_term_months: 12 });
    const input = { mortgage_id: plan.id, loan_leg: "fund", amount_cents: 20000, funding_source: "cash" } as const;
    loans.recordPrepayment({ ...input, month: "2025-04", strategy: "shorten_term" });
    const preview = loans.simulatePlanPrepayment(plan.id, { month: "2025-03", loanLeg: "fund", amount_cents: 20000 });
    loans.recordPrepayment({ ...input, month: "2025-03", strategy: "reduce_payment" });
    const actual = loans.getPlanOverview(plan.id);
    expect(actual).toMatchObject({ nextPaymentCents: 8333, remainingMonths: 10, remainingPrincipalCents: 80000 });
    expect(preview.reduce_payment).toMatchObject({ monthlyPaymentAfterCents: actual.nextPaymentCents, remainingMonthsAfter: actual.remainingMonths });
  });

  it("贷款参数在服务与 SQLite 边界校验，方案排序按状态和新增顺序", () => {
    for (const patch of [{ fund_term_months: 0 }, { fund_rate_milli_pct: 30001 }, { loan_type: "combo" as const },
      { commercial_principal_cents: 100 }, { fund_principal_cents: 1.5 }, { mode: "active" as const, start_month: null },
      { house_price_cents: 100, down_payment_cents: 101 }]) expect(() => loans.savePlan({ ...twoYears, ...patch })).toThrow();
    const first = loans.savePlan(twoYears);
    const second = loans.savePlan({ ...twoYears, name: "第二套" });
    expect(loans.listPlans().map((v) => v.plan.id)).toEqual([second.id, first.id]);
    expect(() => db.run("UPDATE mortgage_plans SET fund_rate_milli_pct = 3.5 WHERE id = ?", [first.id])).toThrow();
    expect(() => db.run("UPDATE mortgage_plans SET loan_type = 'combo' WHERE id = ?", [first.id])).toThrow();
    loans.activatePlan(first.id, "2026-01");
    expect(() => loans.activatePlan(first.id, "2026-02")).toThrow();
    expect(loans.listPlans().map((v) => v.plan.id)).toEqual([first.id, second.id]);
    expect(() => loans.recordPayment({ mortgage_id: second.id, month: "2026-01" })).toThrow(/在还/);
  });

  it("月供、公积金跨账户扣款、房贷支出原子登记，缩期年冲和现金结清后保留账单", () => {
    const a = loans.saveFundAccount({ member_id: 1, balance_cents: 20000, monthly_contribution_cents: 20000 });
    const b = loans.saveFundAccount({ member_id: 2, balance_cents: 340000, monthly_contribution_cents: 10000 });
    const id = loans.activatePlan(loans.savePlan(twoYears).id, "2026-01").id;
    const monthly = { mortgage_id: id, month: "2026-01", fund_offset_cents: 60000, syncCashExpense: { member_id: 1 } };
    const bytes = readFileSync(db.dbPath);
    expect(() => loans.recordPayment({ ...monthly, syncCashExpense: { member_id: 99999 } })).toThrow(/成员不存在/);
    expect(readFileSync(db.dbPath)).toEqual(bytes);
    expect(loans.getPlanOverview(id).payments).toEqual([]);
    const paid = loans.recordPayment(monthly);
    expect(paid).toMatchObject({ total_payment_cents: 100000, principal_cents: 100000, interest_cents: 0, fund_offset_cents: 60000, cash_paid_cents: 40000 });
    expect(db.query(`SELECT c.name AS category, s.name AS subtag, t.amount_cents FROM transactions t
      JOIN categories c ON c.id=t.category_id JOIN subtags s ON s.id=t.subtag_id WHERE t.id=?`, [paid.transaction_id]))
      .toEqual([{ category: "住房", subtag: "房贷", amount_cents: 40000 }]);
    expect(loans.listFundRecords().filter((r) => r.record_type === "mortgage_offset").map((r) => [r.account_id, r.amount_cents]))
      .toEqual([[b.id, -40000], [a.id, -20000]]);
    expect(() => loans.recordPayment(monthly)).toThrow(/已登记/);
    expect(loans.getPlanOverview(id)).toMatchObject({ remainingMonths: 23, remainingTermLabel: "1 年 11 个月", paidPrincipalCents: 100000,
      remainingPrincipalCents: 2300000, nextDueMonth: "2026-02", nextPaymentCents: 100000, estimatedFundOffsetCents: 100000 });
    const pre = { mortgage_id: id, month: "2026-01", loan_leg: "fund", strategy: "shorten_term", funding_source: "provident_fund" } as const;
    const before = readFileSync(db.dbPath);
    expect(() => loans.recordPrepayment({ ...pre, amount_cents: 300001 })).toThrow(/余额不足/);
    expect(readFileSync(db.dbPath)).toEqual(before);
    expect(loans.simulatePlanPrepayment(id, { month: pre.month, loanLeg: "fund", amount_cents: 300000 }).shorten_term.savedMonths).toBe(3);
    loans.recordPrepayment({ ...pre, amount_cents: 300000 });
    expect(loans.getPlanOverview(id)).toMatchObject({ remainingMonths: 20, remainingTermLabel: "1 年 8 个月",
      remainingByLeg: { fund: 2000000, commercial: 0 }, nextDueMonth: "2026-02", estimatedFundOffsetCents: 30000, estimatedCashCents: 70000 });
    expect(loans.listFundAccounts().every((r) => r.balance_cents === 0)).toBe(true);
    expect(() => loans.recordPayment({ ...monthly, month: "2026-02" })).toThrow(/余额不足/);
    const payoff = loans.recordPrepayment({ ...pre, month: "2026-02", funding_source: "cash", amount_cents: 2000000,
      syncCashExpense: { category_id: 1, subtag_id: 2, member_id: 2 } });
    expect(loans.getPlanOverview(id)).toMatchObject({ plan: { mode: "paid_off" }, remainingMonths: 0, remainingTermLabel: "已还清",
      remainingPrincipalCents: 0, paidPrincipalCents: 2400000, nextDueMonth: null });
    expect(() => loans.recordPayment({ ...monthly, month: "2026-02" })).toThrow(/在还/);
    loans.removePlan(id);
    expect(db.query("SELECT id FROM mortgage_payments UNION ALL SELECT id FROM mortgage_prepayments")).toEqual([]);
    expect(db.query("SELECT id FROM transactions ORDER BY id")).toEqual([{ id: paid.transaction_id }, { id: payoff.transaction_id }]);
    expect(loans.listFundRecords().filter((r) => r.record_type.endsWith("offset")).every((r) => r.related_mortgage_id === null)).toBe(true);
  });

  it("组合贷可在首笔月供前结清一条腿，漏登月份不虚减本金，最后一笔月供切换还清状态", () => {
    const plan = loans.savePlan({ ...twoYears, mode: "active", loan_type: "combo", fund_principal_cents: 10001, fund_term_months: 3,
      commercial_principal_cents: 30000, commercial_term_months: 2, commercial_rate_milli_pct: 12000 });
    const input = { mortgage_id: plan.id, month: "2026-02", loan_leg: "fund" as const, amount_cents: 10001,
      strategy: "reduce_payment" as const, funding_source: "cash" as const };
    loans.recordPrepayment(input);
    expect(loans.getPlanOverview(plan.id)).toMatchObject({ remainingByLeg: { commercial: 30000, fund: 0 }, remainingMonths: 2, nextDueMonth: "2026-02" });
    expect(() => loans.recordPrepayment({ ...input, amount_cents: 1 })).toThrow(/剩余本金/);
    const first = loans.recordPayment({ mortgage_id: plan.id, month: "2026-02", syncCashExpense: true });
    expect(first).toMatchObject({ total_payment_cents: 15225, interest_cents: 300, principal_cents: 14925 });
    const tx = createTransactionService(db);
    expect(() => tx.save({ date: "2026-02-01", category_id: 10, subtag_id: 34, member_id: 1, amount_cents: 15225,
      type: "income", note: "" }, first.transaction_id!)).toThrow();
    tx.remove(first.transaction_id!);
    expect(loans.getPlanOverview(plan.id).payments[0]!.transaction_id).toBeNull();
    loans.recordPayment({ mortgage_id: plan.id, month: "2026-03" });
    expect(loans.getPlanOverview(plan.id)).toMatchObject({ plan: { mode: "paid_off" }, remainingPrincipalCents: 0, paidInterestCents: 451 });
  });

  it("压力取近期有流水的月份，顾问收到家庭画像、元金额与两种方案，凭据只用于 HTTP 认证", async () => {
    const tx = createTransactionService(db);
    const tag = db.query<{ id: number; category_id: number }>("SELECT id, category_id FROM subtags WHERE name = '基本工资'")[0]!;
    function entry(date: string, amount: number, income = false) {
      tx.save({ date, type: income ? "income" : "expense", amount_cents: amount, category_id: income ? tag.category_id : 1,
        subtag_id: income ? tag.id : 2, member_id: 1, note: "" });
    }
    expect(loans.getPressureContext()).toMatchObject({ months: [], averageBalanceCents: 0 });
    entry("2025-12-31", 9900000, true);
    entry("2026-01-02", 1000000, true);
    entry("2026-01-03", 200000);
    entry("2026-03-05", 50000);
    entry("2026-03-11", 7000000, true);
    loans.saveFundAccount({ member_id: 1, balance_cents: 12345, monthly_contribution_cents: 20000 });
    const context = loans.getPressureContext();
    expect(context).toEqual({ startMonth: "2026-01", endMonth: "2026-03", months: ["2026-01", "2026-03"],
      averageIncomeCents: 500000, averageExpenseCents: 125000, averageBalanceCents: 375000, monthlyContributionCents: 20000, totalFundBalanceCents: 12345 });
    const key = "offline-test-key";
    const secrets = new SecretStore({ isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s).reverse(),
      decryptString: (b) => Buffer.from(b).reverse().toString() });
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ choices: [{ message: { content: "## 购房预算" } }] }));
    const ai = createAiService(db, secrets, fetchImpl);
    const profile = { name: "购房助手", provider_preset: "custom" as const, base_url: "https://example.invalid/v1", model: "offline", is_active: true, apiKey: key };
    ai.saveProfile(profile);
    const alternate = ai.saveProfile({ ...profile, name: "备选模型", model: "offline-alt", is_active: false });
    ai.saveHousehold({ members_desc: "两口之家", city: "杭州", savings_goal: "首付", extra_context: "保留应急金" });
    loans = createMortgageService(db, ai);
    const plan = loans.savePlan(twoYears);
    expect(loans.getPlanOverview(plan.id)).toMatchObject({ paymentToIncomeRatio: 0.2, cashToBalanceRatio: 67655 / 375000 });
    const result = await loans.generateAiAdvice(plan.id, alternate.id);
    expect(result).toEqual({ markdown: "## 购房预算", modelName: "offline-alt", profileName: "备选模型", planName: plan.name,
      generatedAt: new Date().toISOString() });
    const [url, request] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://example.invalid/v1/chat/completions");
    expect(request!.headers).toMatchObject({ Authorization: "Bearer " + key });
    const body = String(request!.body);
    const payload = JSON.parse(JSON.parse(body).messages[1].content);
    expect(payload).toMatchObject({ 家庭画像: { city: "杭州", savings_goal: "首付" }, 近三个月: { 月均结余: "3750.00 元" },
      公积金: { 总余额: "123.45 元" }, 房贷: { 名称: plan.name, 预计自掏现金: "676.55 元", 双方式测算: { 等额本金: { 首期月供: "1000.00 元" } } },
      假设现在提前还款: { 测算金额: "123.45 元", 缩短年限: { 节省利息: "0.00 元" }, 降低月供: { 原下期月供: "1000.00 元" } } });
    for (const hidden of [key, secrets.encrypt(key), "api_key_encrypted"]) {
      expect(body + JSON.stringify(result) + JSON.stringify(backup.createBackupSnapshot())).not.toContain(hidden);
    }
    fetchImpl.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: key } }] }));
    await expect(loans.generateAiAdvice(plan.id)).rejects.toThrow("模型回复包含认证信息，已丢弃本次回复");
  });

  it("v4 五张新表、同期先后顺序、支出关联可往返，恢复损坏还款历史时原账本不变", () => {
    const a = loans.saveFundAccount({ member_id: 1, balance_cents: 70000, monthly_contribution_cents: 5000 });
    loans.recordMonthlyContribution({ account_id: a.id, month: "2026-01" });
    const plan = loans.savePlan({ ...benchmark, mode: "active" });
    loans.recordPrepayment({ mortgage_id: plan.id, month: "2026-01", loan_leg: "fund", amount_cents: 20000,
      strategy: "reduce_payment", funding_source: "provident_fund" });
    loans.recordPayment({ mortgage_id: plan.id, month: "2026-01", fund_offset_cents: 1000, syncCashExpense: true });
    loans.recordPrepayment({ mortgage_id: plan.id, month: "2026-01", loan_leg: "fund", amount_cents: 111000,
      strategy: "shorten_term", funding_source: "cash", syncCashExpense: true });
    const snapshot = backup.createBackupSnapshot();
    expect(snapshot.schemaVersion).toBe(4);
    expect(snapshot.data.mortgage_prepayments.map((r) => r.after_monthly_payment)).toEqual([false, true]);
    const before = loans.getPlanOverview(plan.id);
    loans.removePlan(plan.id);
    loans.removeFundAccount(a.id);
    backup.restoreBackupSnapshot(JSON.parse(JSON.stringify(snapshot)));
    expect(backup.createBackupSnapshot().data).toEqual(snapshot.data);
    expect(loans.getPlanOverview(plan.id)).toEqual(before);
    const bytes = readFileSync(db.dbPath);
    const invalid = structuredClone(snapshot);
    invalid.data.mortgage_prepayments[0]!.amount_cents = 110000000;
    expect(() => backup.restoreBackupSnapshot(invalid)).toThrow(/备份无效/);
    const missingInstallment = structuredClone(snapshot);
    missingInstallment.data.mortgage_payments = [];
    expect(() => backup.restoreBackupSnapshot(missingInstallment)).toThrow(/缺少同月的月供/);
    for (const field of ["account", "record"] as const) {
      const broken = structuredClone(snapshot);
      if (field === "account") broken.data.provident_fund_accounts[0]!.balance_cents += 10000;
      else broken.data.provident_fund_records[0]!.balance_after_cents++;
      expect(() => backup.restoreBackupSnapshot(broken)).toThrow(/备份无效.*公积金/);
    }
    expect(readFileSync(db.dbPath)).toEqual(bytes);
    expect(db.query("PRAGMA foreign_key_check")).toEqual([]);
  });

  it.each([1, 2, 3] as const)("恢复真实 v%i 表集合，保留旧业务且清空当前房贷与公积金", (version) => {
    const transaction = createTransactionService(db).save({ type: "expense", date: "2026-01-10", amount_cents: 2100,
      category_id: 1, subtag_id: 2, member_id: 1, note: "旧账本" });
    db.run("INSERT INTO calendar_overrides VALUES ('2026-01-10','workday','值班','2026-01-10T00:00:00Z')");
    db.run("UPDATE storage_zones SET name='旧冷柜' WHERE id=3");
    const { data, exportedAt } = backup.createBackupSnapshot();
    const { provident_fund_accounts: _a, provident_fund_records: _r, mortgage_plans: _p, mortgage_payments: _m, mortgage_prepayments: _pre, ...v3 } = data;
    const { storage_zones: _z, food_categories: _c, inventory_batches: _b, inventory_movements: _i, ...v2 } = v3;
    const { commute_rules: _rules, commute_occurrences: _o, calendar_overrides: _cal, ...v1 } = v2;
    loans.saveFundAccount({ member_id: 1, balance_cents: 51000 });
    const plan = loans.savePlan({ ...twoYears, mode: "active" });
    loans.recordPayment({ mortgage_id: plan.id, month: "2026-01", fund_offset_cents: 50000, syncCashExpense: true });
    loans.recordPrepayment({ mortgage_id: plan.id, month: "2026-01", loan_leg: "fund", strategy: "shorten_term", amount_cents: 1000, funding_source: "cash" });
    backup.restoreBackupSnapshot({ schemaVersion: version, exportedAt, data: version === 1 ? v1 : version === 2 ? v2 : v3 });
    const result = backup.createBackupSnapshot().data;
    expect(result).toMatchObject({ transactions: [transaction], provident_fund_accounts: [], provident_fund_records: [],
      mortgage_plans: [], mortgage_payments: [], mortgage_prepayments: [], calendar_overrides: version === 1 ? [] : data.calendar_overrides });
    expect(result.storage_zones.find((z) => z.id === 3)!.name).toBe(version === 3 ? "旧冷柜" : "冰柜");
  });
});
