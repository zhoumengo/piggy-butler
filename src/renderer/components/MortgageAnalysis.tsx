import { useState } from "react";
import { Activity, CalendarRange, ChartColumnIncreasing, Columns3, Landmark, ListOrdered, ReceiptText, Scale, Wallet } from "lucide-react";
import { formatMonthsAsYearsMonths } from "../../shared/mortgage";
import type { ActiveMortgageOverview, HouseholdPressureContext, MortgageCalculationResult } from "../../shared/types";
import { legNames, legs, loanNames, methodNames, methods, money, ratioLabel, strategyNames } from "../mortgageUi";
import { MortgageCharts } from "./MortgageCharts";

export function PlanComparison({ views, selectedId, onSelect, stale }: {
  views: ActiveMortgageOverview[]; selectedId?: number; onSelect(id: number): void; stale: boolean;
}) {
  const rows: [string, (v: ActiveMortgageOverview) => string][] = [
    ["房屋总价", (v) => money(v.plan.house_price_cents)], ["首付", (v) => money(v.plan.down_payment_cents)],
    ["贷款构成", (v) => legs.filter((l) => v.plan[`${l}_principal_cents`] > 0).map((l) => legNames[l] + " " + money(v.plan[`${l}_principal_cents`])).join(" + ")],
    ["贷款总额", (v) => money(v.calculation.totalPrincipalCents)], ["还款方式", (v) => methodNames[v.plan.repayment_method]],
    ["首月月供", (v) => money(v.calculation.firstMonthPaymentCents)], ["公积金抵扣后银行卡自掏", (v) => money(v.calculation.firstMonthCashCents)],
    ["总利息", (v) => money(v.calculation.totalInterestCents)], ["还款年限", (v) => formatMonthsAsYearsMonths(v.calculation.totalMonths)],
    ["月供占收入比", (v) => ratioLabel(v.paymentToIncomeRatio)],
  ];
  return <section className="card" aria-label="多方案并排对比"><header className="panel-head"><h2 className="section-title"><Columns3 size={18} />多方案并排对比</h2></header>
    <div className="table-scroll"><table className="ledger-table mortgage-comparison"><thead><tr><th scope="col">方案名称</th>{views.map(({ plan }) =>
      <th scope="col" key={plan.id} data-selected={selectedId === plan.id}><button className="text-button" disabled={stale} aria-pressed={selectedId === plan.id}
        onClick={() => onSelect(plan.id)}>{plan.name}</button></th>)}</tr></thead>
      <tbody>{rows.map(([label, value]) => <tr key={label}><th scope="row">{label}</th>{views.map((v) =>
        <td key={v.plan.id} data-selected={selectedId === v.plan.id}>{value(v)}</td>)}</tr>)}</tbody></table></div>
  </section>;
}

export function MortgageKpis({ view: v }: { view: ActiveMortgageOverview }) {
  return <dl className="dashboard-metrics mortgage-kpis" aria-label="在还房贷概览">
    <div className="card dashboard-metric"><dt>剩余本金<span className="icon-tile mint"><Landmark size={17} /></span></dt>
      <dd>{money(v.remainingPrincipalCents)}</dd><dd className="metric-detail">{v.plan.loan_type === "combo"
        ? "公积金贷 " + money(v.remainingByLeg.fund) + " · 商贷 " + money(v.remainingByLeg.commercial) : loanNames[v.plan.loan_type]}</dd></div>
    <div className="card dashboard-metric mortgage-term"><dt>剩余应还年限<span className="icon-tile mint"><CalendarRange size={17} /></span></dt>
      <dd>{v.remainingTermLabel}</dd><dd className="metric-detail">剩余 {v.remainingMonths} 期</dd></div>
    <div className="card dashboard-metric"><dt>下月应还与自掏<span className="icon-tile plum"><Wallet size={17} /></span></dt>
      <dd>{money(v.estimatedCashCents)}</dd><dd className="metric-detail"><b>银行卡自掏</b>{v.nextDueMonth && " · " + v.nextDueMonth}<br />
        总月供 {money(v.nextPaymentCents)} · 公积金抵扣 {money(v.estimatedFundOffsetCents)}</dd></div>
    <div className="card dashboard-metric"><dt>累计已还与剩余利息<span className="icon-tile amber"><ReceiptText size={17} /></span></dt>
      <dd>{money(v.calculation.totalInterestCents - v.paidInterestCents)}</dd><dd className="metric-detail">剩余利息<br />
        已还本金 {money(v.paidPrincipalCents)} · 已还利息 {money(v.paidInterestCents)}</dd></div>
  </dl>;
}

function MethodComparison({ view }: { view: ActiveMortgageOverview }) {
  const summaries = view.compareMethods;
  const difference = summaries.equal_installment.totalInterestCents - summaries.equal_principal.totalInterestCents;
  return <section className="card"><header className="panel-head flex-wrap"><h3 className="section-title"><Scale size={18} />等额本息与等额本金对比</h3>
    <span className="chart-caption">{difference === 0 ? "两种方式总利息相同" : methodNames[difference > 0 ? "equal_principal" : "equal_installment"] + "少付利息 " + money(Math.abs(difference))}</span></header>
    <div className="mortgage-methods">{methods.map((m) => <div key={m}><h4>{methodNames[m]} {view.plan.repayment_method === m && <span className="badge">当前方式</span>}</h4>
      <dl className="mortgage-values"><div><dt>首月月供</dt><dd>{money(summaries[m].firstMonthPaymentCents)}</dd></div>
        <div><dt>末月月供</dt><dd>{money(summaries[m].lastMonthPaymentCents)}</dd></div>
        <div><dt>总利息</dt><dd>{money(summaries[m].totalInterestCents)}</dd></div></dl>
    </div>)}</div></section>;
}

function PressureCard({ view, pressure: p }: { view: ActiveMortgageOverview; pressure: HouseholdPressureContext }) {
  const ratio = view.paymentToIncomeRatio;
  const coverage = view.calculation.fundFullCoverageMonths;
  const tone = ratio === null ? "" : ratio <= 0.35 ? "healthy" : ratio <= 0.5 ? "moderate" : "high";
  return <section className="card"><header className="panel-head flex-wrap"><h3 className="section-title"><Activity size={18} />家庭还贷压力评估</h3>
    <span className="chart-caption">{p.startMonth} 至 {p.endMonth} · {p.months.length} 个有流水月份</span></header>
    <div className="panel-body"><dl className="mortgage-figures pressure-figures">
      <div><dt>月均收入</dt><dd>{money(p.averageIncomeCents)}</dd></div><div><dt>月均支出</dt><dd>{money(p.averageExpenseCents)}</dd></div>
      <div><dt>月均结余</dt><dd>{money(p.averageBalanceCents)}</dd></div>
      <div><dt>月供占家庭月收入比</dt><dd className="pressure-ratio" data-tone={tone}>{ratioLabel(ratio)}</dd>
        {ratio === null && <small>暂无正收入</small>}</div>
      <div><dt>自掏现金占家庭月结余比</dt><dd>{ratioLabel(view.cashToBalanceRatio)}</dd>
        {view.cashToBalanceRatio === null && <small>暂无正结余</small>}</div></dl>
      <p className="mortgage-insight">{view.calculation.totalMonths === 0 ? "房贷已全部结清。"
        : coverage === null ? "全程月供均可由家庭公积金月缴覆盖。"
        : coverage === 0 ? "首期还款就需要银行卡自掏现金。" : "从首期起，公积金可连续全额覆盖 " + coverage + " 个月的月供。"}</p>
    </div></section>;
}

function ScheduleTable({ calculation: c }: { calculation: MortgageCalculationResult }) {
  const [monthly, setMonthly] = useState(false);
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(c.monthlySchedule.length / 12));
  const current = Math.min(page, pages);
  const rows = monthly ? c.monthlySchedule.slice((current - 1) * 12, current * 12) : c.yearlySchedule;
  return <section className="card" aria-label="完整还款计划明细">
    <header className="panel-head flex-wrap"><h3 className="section-title"><ListOrdered size={18} />完整还款计划明细</h3>
      <div className="segmented" role="group" aria-label="计划明细粒度">
        <button type="button" aria-pressed={!monthly} onClick={() => setMonthly(false)}>按年汇总</button>
        <button type="button" aria-pressed={monthly} onClick={() => setMonthly(true)}>逐月明细</button></div></header>
    {monthly && c.openingPrepaymentCents > 0 && <p className="chart-caption px-5">首期月供前已提前还本 {money(c.openingPrepaymentCents)}</p>}
    <div className="table-scroll"><table className="ledger-table mortgage-schedule"><thead><tr>
      {[monthly ? "期次 / 月份" : "年份", "月供总额", "本金", "利息", "提前还本", "公积金抵扣", "银行卡自掏", "剩余本金"].map((s) => <th key={s}>{s}</th>)}
    </tr></thead><tbody>{rows.map((r) => <tr key={"year" in r ? r.year : r.period}>
      <th scope="row">{"year" in r ? "第 " + r.year + " 年" : "第 " + r.period + " 期" + (r.month ? " · " + r.month : "")}</th>
      {[r.payment_cents, r.principal_cents, r.interest_cents, r.prepayment_cents, r.fund_offset_cents, r.cash_paid_cents, r.remaining_principal_cents]
        .map((v, i) => <td key={i}>{money(v)}</td>)}</tr>)}</tbody></table></div>
    {monthly && <div className="pagination"><span>共 {c.monthlySchedule.length} 期 · 每页 12 期</span><div>
      <button className="quiet-button" disabled={current <= 1} onClick={() => setPage(current - 1)}>上一页</button>
      <span>{current} / {pages}</span><button className="quiet-button" disabled={current >= pages} onClick={() => setPage(current + 1)}>下一页</button>
    </div></div>}
  </section>;
}

function PaymentHistory({ view }: { view: ActiveMortgageOverview }) {
  return <section className="card" aria-label="已登记还贷与提前还本记录"><header className="panel-head">
    <h3 className="section-title"><ReceiptText size={18} />已登记还贷与提前还本记录</h3></header>
    <div className="panel-body space-y-3"><h4>月度还贷 · {view.payments.length} 笔</h4>
      {view.payments.length > 0 && <div className="table-scroll"><table className="ledger-table mortgage-schedule">
        <thead><tr>{["月份", "月供", "本金", "利息", "公积金抵扣", "银行卡自掏", "关联账单"].map((s) => <th key={s}>{s}</th>)}</tr></thead>
        <tbody>{view.payments.slice().reverse().map((p) => <tr key={p.id}><td>{p.month}</td><td>{money(p.total_payment_cents)}</td>
          <td>{money(p.principal_cents)}</td><td>{money(p.interest_cents)}</td><td>{money(p.fund_offset_cents)}</td><td>{money(p.cash_paid_cents)}</td>
          <td>{p.transaction_id ? "#" + p.transaction_id : "—"}</td></tr>)}</tbody></table></div>}
      <h4>提前还本 · {view.prepayments.length} 笔</h4>
      {view.prepayments.length > 0 && <div className="table-scroll"><table className="ledger-table">
        <thead><tr>{["月份", "贷款分项", "还本金额", "策略", "资金来源", "关联账单"].map((s) => <th key={s}>{s}</th>)}</tr></thead>
        <tbody>{view.prepayments.slice().reverse().map((p) => <tr key={p.id}><td>{p.month}</td><td>{legNames[p.loan_leg]}</td><td>{money(p.amount_cents)}</td>
          <td>{strategyNames[p.strategy]}</td><td>{p.funding_source === "cash" ? "自有现金" : "公积金余额"}</td><td>{p.transaction_id ? "#" + p.transaction_id : "—"}</td></tr>)}</tbody>
      </table></div>}
    </div></section>;
}

export function MortgageAnalysis({ view, pressure }: { view: ActiveMortgageOverview; pressure?: HouseholdPressureContext }) {
  return <div className="page-stack" aria-label={view.plan.name + " · 房贷分析"}>
    <h2 className="section-title"><ChartColumnIncreasing size={19} />{view.plan.name}</h2>
    <MethodComparison view={view} />
    {pressure && <PressureCard view={view} pressure={pressure} />}
    <MortgageCharts years={view.calculation.yearlySchedule} />
    <ScheduleTable calculation={view.calculation} />
    {view.plan.mode !== "plan" && <PaymentHistory view={view} />}
  </div>;
}
