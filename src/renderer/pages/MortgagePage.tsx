import { lazy, Suspense, useCallback, useState } from "react";
import { Calculator, Check, House, Landmark, Plus, Sparkles } from "lucide-react";
import { localDate } from "../../shared/date";
import type { ActiveMortgageOverview, MortgagePlan } from "../../shared/types";
import { FormDialog, LoadState, useLedgerData, type PageProps } from "../ledgerUi";
import { loanNames, methodNames, money } from "../mortgageUi";
import { MortgageAnalysis, MortgageKpis, PlanComparison } from "../components/MortgageAnalysis";
import { MortgagePaymentModal } from "../components/MortgagePaymentModal";
import { MortgagePlanModal } from "../components/MortgagePlanModal";
import { MortgagePrepaymentModal } from "../components/MortgagePrepaymentModal";
import { ProvidentFundPanel } from "../components/ProvidentFundPanel";
import { EmptyMascot } from "../components/PiggyMascot";

const MortgageAdvisorDialog = lazy(() => import("../components/MortgageAdvisorDialog"));
type Mode = "plan" | "active";
type Dialog = { kind: "new" } | { kind: "edit" | "activate" | "advisor" | "delete" | "payment" | "prepayment"; id: number };

function ActivationDialog({ plan, onSave, onClose, stale }: { plan: MortgagePlan; onSave(plan: MortgagePlan): void; onClose(): void; stale: boolean }) {
  const [month, setMonth] = useState(plan.start_month ?? localDate().slice(0, 7));
  return <FormDialog title="转为在还房贷" submitLabel="确认转为在还房贷" submitDisabled={stale} onClose={onClose}
    onSubmit={async () => onSave(await window.ledgerApi.mortgage.activatePlan(plan.id, month))}>
    <p>将「{plan.name}」加入在还房贷追踪，从首次还款月份开始登记。</p>
    <label className="field">首次还款月份<input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
  </FormDialog>;
}

function PlanItem({ view, selected, stale, onSelect, onAction }: {
  view: ActiveMortgageOverview; selected: boolean; stale: boolean; onSelect(): void; onAction(kind: "edit" | "activate" | "advisor" | "delete"): void;
}) {
  const { plan } = view;
  return <article className="mortgage-item mortgage-plan-item" aria-label={plan.name} data-selected={selected}>
    <button className="mortgage-select" aria-pressed={selected} onClick={onSelect} disabled={stale}>
      <strong>{plan.name}</strong>{selected && <Check size={16} aria-hidden="true" />}</button>
    <div className="mortgage-plan-meta">{loanNames[plan.loan_type]} · {methodNames[plan.repayment_method]}
      {plan.mode !== "plan" && <span className="badge">{plan.mode === "active" ? "在还" : "已还清"}</span>}</div>
    <dl className="mortgage-values"><div><dt>{plan.mode === "plan" ? "贷款总额" : "剩余本金"}</dt>
      <dd>{money(plan.mode === "plan" ? view.calculation.totalPrincipalCents : view.remainingPrincipalCents)}</dd></div>
      <div><dt>{plan.mode === "plan" ? "首月月供" : "剩余年限"}</dt>
        <dd>{plan.mode === "plan" ? money(view.calculation.firstMonthPaymentCents) : view.remainingTermLabel}</dd></div></dl>
    <div className="row-actions mt-3"><button className="text-button" disabled={stale} onClick={() => onAction("edit")}>编辑</button>
      {plan.mode === "plan" && <><button className="text-button" disabled={stale} onClick={() => onAction("activate")}>转为在还房贷</button>
        <button className="text-button" disabled={stale} onClick={() => onAction("advisor")}>AI 购房建议</button></>}
      <button className="delete-link" disabled={stale} onClick={() => onAction("delete")}>删除</button></div>
  </article>;
}

export default function MortgagePage({ catalog, revision, onChange, openSettings }: PageProps & { openSettings(): void }) {
  const [mode, setMode] = useState<Mode>("plan");
  const [selections, setSelections] = useState<Partial<Record<Mode, number>>>({});
  const [dialog, setDialog] = useState<Dialog>();
  const plans = useLedgerData(useCallback(() => window.ledgerApi.mortgage.listPlans(), [revision]));
  const pressure = useLedgerData(useCallback(() => window.ledgerApi.mortgage.getPressureContext(), [revision]));
  const list = plans.data?.filter((v) => (v.plan.mode === "plan") === (mode === "plan")) ?? [];
  const active = mode === "active";
  const selected = list.find((v) => v.plan.id === selections[mode]) ?? list[0];
  const target = dialog && "id" in dialog ? plans.data?.find((v) => v.plan.id === dialog.id) : undefined;
  const stale = plans.loading || Boolean(plans.error) || pressure.loading || Boolean(pressure.error);
  const close = () => setDialog(undefined);
  function saved(plan: MortgagePlan) {
    const next = plan.mode === "plan" ? "plan" : "active";
    setSelections((s) => ({ ...s, [next]: plan.id }));
    setMode(next);
    onChange(dialog?.kind === "activate" ? "已转为在还房贷" : "贷款方案已保存");
  }
  const select = (id: number) => setSelections((s) => ({ ...s, [mode]: id }));
  return <div className="page-stack">
    <LoadState {...pressure} onRetry={onChange} />
    <ProvidentFundPanel catalog={catalog} revision={revision} onChange={onChange} pressure={pressure.data} />
    <section className="card" aria-label="房贷方案"><div className="mortgage-mode-bar">
      <div className="segmented" role="group" aria-label="房贷模式">
        <button aria-pressed={!active} onClick={() => setMode("plan")}><House size={16} />买房测算规划</button>
        <button aria-pressed={active} onClick={() => setMode("active")}><Landmark size={16} />在还房贷追踪</button></div>
      <button className="primary-button" disabled={stale} aria-label={active ? "+ 录入在还房贷" : "+ 新建买房方案"}
        onClick={() => setDialog({ kind: "new" })}><Plus size={16} />{active ? "录入在还房贷" : "新建买房方案"}</button></div>
      <LoadState {...plans} onRetry={onChange} />
      {!plans.error && plans.data && !list.length && <EmptyMascot variant="home" title={active ? "尚未录入在还房贷" : "还没有买房方案"}>
        {active ? "录入现有房贷后，就能在这里查看剩余本金和还款进度。" : "填好房屋总价和首付，一起算算未来小家的月供。"}
      </EmptyMascot>}
      {!!list.length && <div className="mortgage-card-grid" aria-busy={plans.loading}>{list.map((v) =>
        <PlanItem key={v.plan.id} view={v} selected={v.plan.id === selected?.plan.id} stale={stale} onSelect={() => select(v.plan.id)}
          onAction={(kind) => { select(v.plan.id); setDialog({ kind, id: v.plan.id }); }} />)}</div>}
      {active && !list.some((v) => v.plan.mode === "active") && plans.data?.some((v) => v.plan.mode === "plan") &&
        <button className="text-button mx-5 mb-4" disabled={stale} onClick={() => setMode("plan")}>从已有买房方案转入</button>}
    </section>
    {!active && list.length >= 2 && <PlanComparison views={list} selectedId={selected?.plan.id} onSelect={select} stale={stale} />}
    {active && selected && <><MortgageKpis view={selected} /><div className="mortgage-actions">
      {selected.plan.mode === "active" && <><button className="primary-button" disabled={stale} onClick={() => setDialog({ kind: "payment", id: selected.plan.id })}>
        登记月度还贷</button><button className="quiet-button" disabled={stale} onClick={() => setDialog({ kind: "prepayment", id: selected.plan.id })}>
        <Calculator size={16} />提前还本 / 公积金年冲模拟器</button></>}
      <button className="quiet-button" disabled={stale} onClick={() => setDialog({ kind: "advisor", id: selected.plan.id })}><Sparkles size={16} />AI 还贷策略建议</button>
    </div></>}
    {selected && <MortgageAnalysis key={selected.plan.id} view={selected} pressure={pressure.data} />}
    {(dialog?.kind === "new" || (dialog?.kind === "edit" && target)) && pressure.data && <MortgagePlanModal view={target} mode={mode}
      pressure={pressure.data} revision={revision} onRetry={onChange} onSave={saved} onClose={close} stale={stale} />}
    {dialog?.kind === "activate" && target && <ActivationDialog plan={target.plan} onSave={saved} onClose={close} stale={stale} />}
    {dialog?.kind === "payment" && target && pressure.data && <MortgagePaymentModal view={target} catalog={catalog} revision={revision}
      balance={pressure.data.totalFundBalanceCents} onChange={onChange} onClose={close} stale={stale} />}
    {dialog?.kind === "prepayment" && target && pressure.data && <MortgagePrepaymentModal view={target} catalog={catalog} revision={revision}
      balance={pressure.data.totalFundBalanceCents} onChange={onChange} onClose={close} stale={stale} />}
    {dialog?.kind === "advisor" && target && <Suspense fallback={<p role="status" className="muted">正在打开房贷顾问…</p>}>
      <MortgageAdvisorDialog plan={target.plan} revision={revision} onRetry={onChange} openSettings={openSettings} onClose={close} /></Suspense>}
    {dialog?.kind === "delete" && target && <FormDialog title="删除这笔贷款？" danger submitLabel="确认删除" submitDisabled={stale} onClose={close}
      onSubmit={async () => { await window.ledgerApi.mortgage.removePlan(target.plan.id); onChange("贷款已删除"); }}>
      <p>删除「{target.plan.name}」{target.plan.mode !== "plan" && "及其月度还贷和提前还本记录"}？</p>
      {target.plan.mode !== "plan" && <p>已同步的账单及公积金流水会保留，账户余额保持当前金额。</p>}
    </FormDialog>}
  </div>;
}
