import { localDate, shiftMonth } from "../../shared/date";
import { calculateMortgagePlan, formatMonthsAsYearsMonths, monthDistance, monthlyFundOffset, simulatePrepayment,
  type PlanPrepayment } from "../../shared/mortgage";
import type { ActiveMortgageOverview, HouseholdPressureContext, LoanLeg, MortgageCalculationResult, MortgagePayment,
  MortgagePaymentInput, MortgagePlan, MortgagePlanInput, MortgagePrepayment, MortgagePrepaymentInput, MortgageSimulationInput } from "../../shared/types";
import type { LedgerDatabase } from "../db/database";
import { createAiService } from "./aiService";
import { mortgageAdviceMessages } from "./mortgageAdvice";
import { createProvidentFundService } from "./providentFundService";
import { deleteRow, getRow, requireBoolean, requireInteger, requireMonth, requireName, requireSafeTotal, saveRow, type Tables } from "./records";
import { createTransactionService } from "./transactionService";

export function mortgagePlanFromRow(row: Tables["mortgage_plans"]): MortgagePlan {
  return { ...row, use_fund_balance_offset: Boolean(row.use_fund_balance_offset) };
}
export function mortgagePrepaymentFromRow(row: Tables["mortgage_prepayments"]): MortgagePrepayment {
  return { ...row, after_monthly_payment: Boolean(row.after_monthly_payment) };
}

// A missed ledger entry never pays down principal. Reprice only after installments actually registered.
function scheduledPrepayments(months: readonly string[], prepayments: readonly MortgagePrepayment[]): PlanPrepayment[] {
  let count = 0;
  return prepayments.map((p) => {
    while (count < months.length && months[count]! < p.month) count++;
    return { loanLeg: p.loan_leg, amountCents: p.amount_cents, strategy: p.strategy,
      afterPeriod: count + Number(months[count] === p.month && p.after_monthly_payment) };
  });
}

// Multiple calendar months can fall between two posted installments. Recasts must retain their real month order.
function prepaymentInsertionIndex(existing: readonly MortgagePrepayment[], month: string | undefined) {
  const next = month === undefined ? -1 : existing.findIndex((p) => p.month > month);
  return next < 0 ? existing.length : next;
}

function checkPostedPayments(calculation: MortgageCalculationResult, payments: readonly MortgagePayment[], months: readonly string[]) {
  const periods = new Map(months.map((month, i) => [month, i]));
  for (const paid of payments) {
    const row = calculation.monthlySchedule[periods.get(paid.month)!];
    if (row?.principal_cents !== paid.principal_cents || row.interest_cents !== paid.interest_cents) {
      throw new Error("该变更与 " + paid.month + " 已登记的还款本息不符");
    }
  }
}

const emptyFund = { monthlyContributionCents: 0, initialBalanceCents: 0 };
function nextMonth(plan: MortgagePlan, payments: readonly MortgagePayment[], prepayments: readonly MortgagePrepayment[]) {
  const lastPaid = payments.at(-1)?.month;
  const due = lastPaid ? shiftMonth(lastPaid, 1) : plan.start_month;
  const lastPrepayment = prepayments.at(-1)?.month;
  return due && lastPrepayment && lastPrepayment > due ? lastPrepayment : due;
}

/** Also used by restore before publishing a candidate ledger. Inputs are in month / posting order. */
export function mortgagePosition(plan: MortgagePlan, payments: MortgagePayment[], prepayments: MortgagePrepayment[],
  fund: Parameters<typeof calculateMortgagePlan>[1] = emptyFund) {
  const months = payments.map((p) => p.month);
  const paidMonths = new Set(months);
  if (prepayments.some((p) => p.after_monthly_payment && !paidMonths.has(p.month))) throw new Error("期后提前还款缺少同月的月供登记");
  if ((payments.length || prepayments.length) && (plan.mode === "plan" || !plan.start_month ||
      months.some((m) => m < plan.start_month!) || prepayments.some((p) => p.month < plan.start_month!))) {
    throw new Error("实际还款须属于起贷月及以后的在还房贷");
  }
  const events = scheduledPrepayments(months, prepayments);
  const calculation = calculateMortgagePlan(plan, fund, events, { payments, nextMonth: nextMonth(plan, payments, prepayments) });
  checkPostedPayments(calculation, payments, months);
  const remaining = (leg: LoanLeg) => {
    if (months.length) return calculation.monthlySchedule[months.length - 1]![leg]?.remaining_principal_cents ?? 0;
    return events.reduce((sum, e) => sum - (e.loanLeg === leg ? e.amountCents : 0), plan[`${leg}_principal_cents`]);
  };
  const remainingByLeg = { fund: remaining("fund"), commercial: remaining("commercial") };
  const remainingPrincipalCents = remainingByLeg.fund + remainingByLeg.commercial;
  const remainingMonths = calculation.totalMonths - months.length;
  return { calculation, remainingByLeg, remainingPrincipalCents, remainingMonths, remainingTermLabel: formatMonthsAsYearsMonths(remainingMonths),
    paidPrincipalCents: calculation.totalPrincipalCents - remainingPrincipalCents,
    paidInterestCents: payments.reduce((n, row) => n + row.interest_cents, 0) };
}

export function createMortgageService(db: LedgerDatabase, ai?: Pick<ReturnType<typeof createAiService>, "completeWithProfile">) {
  const { deduct, fundTotals, postedCredits, getFundCredit, ...accounts } = createProvidentFundService(db);

  function getPressureContext(): HouseholdPressureContext {
    const today = localDate();
    const endMonth = today.slice(0, 7);
    const startMonth = shiftMonth(endMonth, -2);
    const rows = db.query<{ month: string; income: number; expense: number }>(`
      SELECT substr(date, 1, 7) AS month,
        SUM(CASE WHEN type = 'income' THEN amount_cents ELSE 0 END) AS income,
        SUM(CASE WHEN type = 'expense' THEN amount_cents ELSE 0 END) AS expense
      FROM transactions WHERE date BETWEEN ? AND ? GROUP BY month ORDER BY month`, [startMonth + "-01", today]);
    const income = requireSafeTotal(rows.reduce((n, r) => n + r.income, 0));
    const expense = requireSafeTotal(rows.reduce((n, r) => n + r.expense, 0));
    const count = BigInt(rows.length || 1);
    const average = (total: number) => Math.sign(total) * Number((BigInt(Math.abs(total)) + count / 2n) / count);
    return { startMonth, endMonth, months: rows.map((r) => r.month), averageIncomeCents: average(income),
      averageExpenseCents: average(expense), averageBalanceCents: average(income - expense), ...fundTotals() };
  }

  function history(id: number) {
    const payments = db.query<MortgagePayment>("SELECT * FROM mortgage_payments WHERE mortgage_id = ? ORDER BY month", [id]);
    const prepayments = db.query<Tables["mortgage_prepayments"]>(
      "SELECT * FROM mortgage_prepayments WHERE mortgage_id = ? ORDER BY month, id", [id]).map(mortgagePrepaymentFromRow);
    return { payments, prepayments };
  }
  function overview(plan: MortgagePlan, pressure: HouseholdPressureContext): ActiveMortgageOverview {
    const { payments, prepayments } = history(plan.id);
    const position = mortgagePosition(plan, payments, prepayments,
      { monthlyContributionCents: pressure.monthlyContributionCents, initialBalanceCents: pressure.totalFundBalanceCents,
        credits: plan.mode === "active" ? postedCredits(plan.start_month!) : undefined });
    const next = position.calculation.monthlySchedule[payments.length];
    const nextPaymentCents = next?.payment_cents ?? 0;
    const estimatedCashCents = next?.cash_paid_cents ?? 0;
    return { plan, payments, prepayments, ...position, compareMethods: position.calculation.compareMethods,
      nextDueMonth: next?.month ?? null, nextPaymentCents, estimatedFundOffsetCents: next?.fund_offset_cents ?? 0, estimatedCashCents,
      paymentToIncomeRatio: pressure.averageIncomeCents > 0 ? nextPaymentCents / pressure.averageIncomeCents : null,
      cashToBalanceRatio: pressure.averageBalanceCents > 0 ? estimatedCashCents / pressure.averageBalanceCents : null };
  }
  function getPlanOverview(id: number) {
    return overview(mortgagePlanFromRow(getRow(db, "mortgage_plans", id)), getPressureContext());
  }

  function savePlan(input: MortgagePlanInput, id?: number): MortgagePlan {
    const prior = id === undefined ? undefined : getRow(db, "mortgage_plans", id);
    if (!["plan", "active", "paid_off"].includes(input.mode)) throw new Error("请选择有效房贷状态");
    if ((prior && prior.mode !== "plan" && prior.mode !== input.mode) || (input.mode === "paid_off" && prior?.mode !== "paid_off")) {
      throw new Error("还清状态由实际还款记录决定，在还房贷不能转回方案");
    }
    const start = input.start_month ?? null;
    if (start !== null || input.mode !== "plan") requireMonth(start ?? "");
    const offset = input.use_fund_balance_offset ?? false;
    requireBoolean(offset);
    const house = requireInteger(input.house_price_cents ?? 0, "房屋总价", 0);
    const down = requireInteger(input.down_payment_cents ?? 0, "首付", 0);
    if (house > 0 && down > house) throw new Error("首付不能超过房屋总价");
    const terms = { loan_type: input.loan_type, repayment_method: input.repayment_method, start_month: start,
      fund_principal_cents: input.fund_principal_cents ?? 0, fund_rate_milli_pct: input.fund_rate_milli_pct ?? 0,
      fund_term_months: input.fund_term_months ?? 0, commercial_principal_cents: input.commercial_principal_cents ?? 0,
      commercial_rate_milli_pct: input.commercial_rate_milli_pct ?? 0, commercial_term_months: input.commercial_term_months ?? 0 };
    calculateMortgagePlan(terms, emptyFund);
    if (prior && (Object.keys(terms) as (keyof typeof terms)[]).some((k) => terms[k] !== prior[k]) &&
        db.query(`SELECT 1 FROM mortgage_payments WHERE mortgage_id = ? UNION ALL
          SELECT 1 FROM mortgage_prepayments WHERE mortgage_id = ? LIMIT 1`, [id!, id!]).length) {
      throw new Error("已有还款记录，不能修改历史贷款条件");
    }
    const now = new Date().toISOString();
    return mortgagePlanFromRow(saveRow(db, "mortgage_plans", { ...terms, name: requireName(input.name), mode: input.mode,
      house_price_cents: house, down_payment_cents: down, use_fund_balance_offset: Number(offset), note: input.note ?? "",
      created_at: prior?.created_at ?? now, updated_at: now }, id));
  }
  function activatePlan(id: number, startMonth: string): MortgagePlan {
    const plan = mortgagePlanFromRow(getRow(db, "mortgage_plans", id));
    if (plan.mode !== "plan") throw new Error("只有测算方案可以转为在还房贷");
    requireMonth(startMonth);
    return savePlan({ ...plan, mode: "active", start_month: startMonth }, id);
  }

  function simulate(view: ActiveMortgageOverview, input: MortgageSimulationInput) {
    const { plan, payments, prepayments } = view;
    if (input.includeProjectedPayments !== undefined) requireBoolean(input.includeProjectedPayments);
    let afterPeriod = payments.length;
    if (input.month !== undefined) {
      requireMonth(input.month);
      if (!plan.start_month || input.month < plan.start_month) throw new Error("模拟月份须在起贷月及以后");
      if (plan.mode === "plan") afterPeriod = monthDistance(plan.start_month, input.month) + 1;
      else {
        afterPeriod = payments.filter((p) => p.month <= input.month!).length;
        const now = localDate().slice(0, 7);
        const forecastFrom = view.nextDueMonth && view.nextDueMonth > now ? view.nextDueMonth : now;
        // Only future installments before the proposed month may be assumed. Historical gaps never pay principal.
        if (input.includeProjectedPayments !== false && input.month > forecastFrom) afterPeriod += monthDistance(forecastFrom, input.month);
      }
    }
    return simulatePrepayment(plan, { afterPeriod, loanLeg: input.loanLeg, amountCents: input.amount_cents },
      scheduledPrepayments(payments.map((p) => p.month), prepayments), prepaymentInsertionIndex(prepayments, input.month));
  }

  function cashExpense(sync: MortgagePaymentInput["syncCashExpense"], amount: number, month: string, note: string) {
    if (sync === undefined || sync === false || !amount) return null;
    if (sync !== true && (!sync || typeof sync !== "object" || Array.isArray(sync))) throw new Error("请选择有效的同步记账选项");
    const selection = sync === true ? {} : sync;
    const tag = selection.subtag_id === undefined ? db.query<{ id: number; category_id: number }>(`
      SELECT s.id, s.category_id FROM subtags s JOIN categories c ON c.id = s.category_id
      WHERE c.type = 'expense' AND s.name = '房贷' AND s.is_archived = 0 AND c.is_archived = 0
        AND ${selection.category_id === undefined ? "c.name = '住房'" : "c.id = ?"}`,
      selection.category_id === undefined ? [] : [selection.category_id])[0] : getRow(db, "subtags", selection.subtag_id);
    if (!tag) throw new Error("请选择有效的房贷支出大类和子标签");
    const member = selection.member_id ?? db.query<{ id: number }>(
      "SELECT id FROM members WHERE is_archived = 0 ORDER BY (name = '家庭共用') DESC, sort_order, id LIMIT 1")[0]?.id;
    if (!member) throw new Error("请选择记账成员");
    return createTransactionService(db).save({ type: "expense", amount_cents: amount, date: selection.date ?? month + "-01",
      member_id: member, category_id: selection.category_id ?? tag.category_id, subtag_id: tag.id, note: selection.note ?? note }).id;
  }

  function activePlan(id: number, month: string) {
    requireMonth(month);
    const plan = mortgagePlanFromRow(getRow(db, "mortgage_plans", id));
    if (plan.mode !== "active") throw new Error("只有在还房贷可以登记还款");
    if (month < plan.start_month!) throw new Error("还款月份不能早于起贷月");
    return plan;
  }
  function closeIfPaid(id: number, remaining: number) {
    if (remaining === 0) db.run("UPDATE mortgage_plans SET mode = 'paid_off', updated_at = ? WHERE id = ?", [new Date().toISOString(), id]);
  }

  function installmentForPosting(plan: MortgagePlan, month: string) {
    const { payments, prepayments } = history(plan.id);
    const months = payments.map((p) => p.month);
    if (months.includes(month)) throw new Error("该月已登记房贷还款");
    months.push(month);
    months.sort();
    const calculation = calculateMortgagePlan(plan, emptyFund, scheduledPrepayments(months, prepayments));
    checkPostedPayments(calculation, payments, months);
    const row = calculation.monthlySchedule[months.indexOf(month)];
    if (!row) throw new Error("已无待还月供");
    return { row, remaining: calculation.monthlySchedule[months.length - 1]!.remaining_principal_cents };
  }
  function fundEstimate(plan: MortgagePlan, month: string, total: number) {
    const { monthlyContributionCents, totalFundBalanceCents } = fundTotals();
    const { offset } = monthlyFundOffset(total, monthlyContributionCents, totalFundBalanceCents,
      plan.use_fund_balance_offset, getFundCredit(month) ?? undefined);
    return { offset, balance: totalFundBalanceCents };
  }
  function previewPayment(id: number, month: string) {
    const plan = activePlan(id, month);
    const { row } = installmentForPosting(plan, month);
    const { offset } = fundEstimate(plan, month, row.payment_cents);
    return { total_payment_cents: row.payment_cents, principal_cents: row.principal_cents, interest_cents: row.interest_cents,
      fund_offset_cents: offset, cash_paid_cents: row.payment_cents - offset };
  }
  function recordPayment(input: MortgagePaymentInput): MortgagePayment {
    return db.transaction(() => {
      const plan = activePlan(input.mortgage_id, input.month);
      const { row, remaining } = installmentForPosting(plan, input.month);
      const total = row.payment_cents;
      if ((input.total_payment_cents !== undefined && input.total_payment_cents !== total) ||
          (input.principal_cents !== undefined && input.principal_cents !== row.principal_cents) ||
          (input.interest_cents !== undefined && input.interest_cents !== row.interest_cents)) throw new Error("登记本息与本期还款计划不符");
      const deductFund = input.deductFundBalance ?? true;
      requireBoolean(deductFund);
      let split = input.fund_offset_cents;
      if (split === undefined && input.cash_paid_cents !== undefined) split = total - input.cash_paid_cents;
      if (split === undefined) {
        const estimate = fundEstimate(plan, input.month, total);
        split = deductFund ? Math.min(estimate.offset, estimate.balance) : estimate.offset;
      }
      const offset = requireInteger(split, "公积金抵扣金额", 0, total);
      const cash = total - offset;
      if (input.cash_paid_cents !== undefined && input.cash_paid_cents !== cash) throw new Error("公积金抵扣与现金实付须等于本期月供");
      const note = input.note ?? plan.name + " · 月度还款";
      if (deductFund && offset) deduct(offset, input.month, plan.id, "mortgage_offset", note);
      const transactionId = cashExpense(input.syncCashExpense, cash, input.month, note);
      const result = saveRow(db, "mortgage_payments", { mortgage_id: plan.id, month: input.month, principal_cents: row.principal_cents,
        interest_cents: row.interest_cents, total_payment_cents: total, fund_offset_cents: offset, cash_paid_cents: cash,
        transaction_id: transactionId, note, created_at: new Date().toISOString() });
      closeIfPaid(plan.id, remaining);
      return result;
    });
  }

  function recordPrepayment(input: MortgagePrepaymentInput): MortgagePrepayment {
    return db.transaction(() => {
      const plan = activePlan(input.mortgage_id, input.month);
      if (input.loan_leg !== "fund" && input.loan_leg !== "commercial") throw new Error("请选择贷款分项");
      if (input.funding_source !== "cash" && input.funding_source !== "provident_fund") throw new Error("请选择资金来源");
      if (input.strategy !== "shorten_term" && input.strategy !== "reduce_payment") throw new Error("请选择提前还款策略");
      const { payments, prepayments } = history(plan.id);
      const current = mortgagePosition(plan, payments, prepayments);
      const amount = requireInteger(input.amount_cents, "提前还款金额", 1);
      if (amount > current.remainingByLeg[input.loan_leg]) throw new Error("提前还款金额超过该笔贷款的剩余本金");
      const note = input.note ?? plan.name + " · 提前还本";
      if (input.funding_source === "provident_fund") deduct(amount, input.month, plan.id, "prepayment_offset", note);
      const transactionId = input.funding_source === "cash" ? cashExpense(input.syncCashExpense, amount, input.month, note) : null;
      const result = mortgagePrepaymentFromRow(saveRow(db, "mortgage_prepayments", { mortgage_id: plan.id, month: input.month,
        loan_leg: input.loan_leg, amount_cents: amount, strategy: input.strategy, funding_source: input.funding_source,
        after_monthly_payment: Number(payments.some((p) => p.month === input.month)), transaction_id: transactionId,
        note, created_at: new Date().toISOString() }));
      // A backdated event must also reconcile with every already-posted installment.
      prepayments.splice(prepaymentInsertionIndex(prepayments, result.month), 0, result);
      const position = mortgagePosition(plan, payments, prepayments);
      closeIfPaid(plan.id, position.remainingPrincipalCents);
      return result;
    });
  }

  async function generateAiAdvice(planId: number, profileId?: number) {
    const generation = db.restoreGeneration;
    const pressure = getPressureContext();
    const view = overview(mortgagePlanFromRow(getRow(db, "mortgage_plans", planId)), pressure);
    const leg = view.remainingByLeg.commercial > 0 ? "commercial" : "fund";
    const sampleAmount = Math.min(view.remainingByLeg[leg], pressure.totalFundBalanceCents || view.nextPaymentCents || view.remainingByLeg[leg]);
    const example = sampleAmount ? simulate(view, { loanLeg: leg, amount_cents: sampleAmount }) : null;
    const messages = mortgageAdviceMessages(getRow(db, "household_profile", 1), accounts.listFundAccounts(), pressure, view, example);
    const response = await (ai ?? createAiService(db)).completeWithProfile(profileId, messages);
    if (db.restoreGeneration !== generation) throw new Error("账本已从备份恢复，请重新生成房贷建议");
    return { ...response, generatedAt: new Date().toISOString(), planName: view.plan.name };
  }

  return { ...accounts, getFundCredit, savePlan, activatePlan, getPlanOverview, previewPayment, recordPayment, recordPrepayment, getPressureContext, generateAiAdvice,
    removePlan: (id: number) => deleteRow(db, "mortgage_plans", id),
    listPlans() {
      const pressure = getPressureContext();
      return db.query<Tables["mortgage_plans"]>(`SELECT * FROM mortgage_plans
        ORDER BY CASE mode WHEN 'active' THEN 0 WHEN 'plan' THEN 1 ELSE 2 END, created_at DESC, id DESC`)
        .map((p) => overview(mortgagePlanFromRow(p), pressure));
    },
    simulatePlanPrepayment: (id: number, input: MortgageSimulationInput) =>
      simulate(getPlanOverview(id), input),
  };
}
