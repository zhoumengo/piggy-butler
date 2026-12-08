import { useCallback, useState } from "react";
import { ChartNoAxesColumnIncreasing, Plus, Wallet } from "lucide-react";
import { isValidMonth, localDate } from "../shared/date";
import { formatCents, parseYuanToCents } from "../shared/money";
import type { Budget, BudgetProgress } from "../shared/types";
import { FormDialog, LoadState, useLedgerData, type Catalog, type PageProps } from "./ledgerUi";

function BudgetEditor({ scope, catalog, item, onClose, onChange }: {
  scope: string; catalog: Catalog; item?: Budget; onClose(): void; onChange(message: string): void;
}) {
  const targetMonth = item?.month ?? scope;
  const [category, setCategory] = useState(item?.category_id?.toString() ?? "");
  const [amount, setAmount] = useState(item ? formatCents(item.amount_cents) : "");
  return <FormDialog title={item ? "编辑预算" : "设置预算"} onClose={onClose} onSubmit={async () => {
    await window.ledgerApi.budgets.save({ month: targetMonth, category_id: category ? Number(category) : null, amount_cents: parseYuanToCents(amount) });
    onChange("预算已保存");
  }}>
    <p className="muted">{targetMonth === "DEFAULT" ? "默认每月预算" : targetMonth + " 月预算"}</p>
    <label className="field">预算范围<select value={category} disabled={Boolean(item)} onChange={(e) => setCategory(e.target.value)}>
      <option value="">月度总支出</option>
      {catalog.categories.filter((c) => c.type === "expense" && (!c.is_archived || c.id === item?.category_id)).map((c) =>
        <option value={c.id} key={c.id}>{c.name}{c.is_archived && "（已归档）"}</option>)}
    </select></label>
    <label className="field">预算金额（元）<input inputMode="decimal" value={amount} placeholder="0.00" onChange={(e) => setAmount(e.target.value)} /></label>
  </FormDialog>;
}

const statusText = { normal: "正常", warning: "接近上限", over: "已达预算" };
// Keep a displayed percentage below the next warning threshold until spending actually reaches it.
const percentOptions = { style: "percent", maximumFractionDigits: 2, roundingMode: "trunc" } as const;
const percentFormat = new Intl.NumberFormat("zh-CN", percentOptions);

export function ProgressCard({ item, name }: { item: BudgetProgress; name: string }) {
  const percent = percentFormat.format(item.usageRatio);
  return <article className={"budget-progress " + item.status}>
    <div className="flex items-center justify-between gap-2"><h3>{name}</h3>
      <span className="budget-status">{item.remaining_cents < 0 ? "已超支" : statusText[item.status]}</span></div>
    <p className="mt-3 text-sm">已花 <strong>¥{formatCents(item.spent_cents)}</strong> <span className="muted">/ ¥{formatCents(item.amount_cents)}</span></p>
    <progress value={Math.min(1, item.usageRatio)} max={1} aria-label={name + "预算进度"} aria-valuetext={percent} />
    <div className="progress-foot"><span>{item.remaining_cents < 0 ? "超出" : "剩余"} ¥{formatCents(Math.abs(item.remaining_cents))}</span>
      <span>{percent} · {item.month === "DEFAULT" ? "默认预算" : "本月预算"}</span></div>
  </article>;
}

export function BudgetPanel({ catalog, revision, onChange }: PageProps) {
  const [specific, setSpecific] = useState(false);
  const [month, setMonth] = useState(() => localDate().slice(0, 7));
  const [editing, setEditing] = useState<Budget | "new">();
  const [deleting, setDeleting] = useState<Budget>();
  const scope = specific ? month : "DEFAULT";
  const validMonth = isValidMonth(month);
  const config = useLedgerData(useCallback(() => scope === "DEFAULT" || isValidMonth(scope)
    ? window.ledgerApi.budgets.list(scope) : Promise.resolve([]), [scope, revision]));
  const progress = useLedgerData(useCallback(() => isValidMonth(month)
    ? window.ledgerApi.budgets.progress(month) : Promise.resolve(null), [month, revision]));
  const name = (id: number | null) => id === null ? "月度总支出" : catalog.categories.find((c) => c.id === id)?.name ?? "支出大类";
  const report = progress.data;
  const items = report ? [...(report.total ? [report.total] : []), ...report.categories] : [];
  return <>
    <section className="card">
      <header className="panel-head"><h2 className="section-title"><Wallet size={19} />月度预算管理</h2>
        <button className="quiet-button" disabled={specific && !validMonth} onClick={() => setEditing("new")}><Plus size={15} />设置预算</button></header>
      <div className="budget-toolbar">
        <div className="segmented" role="group" aria-label="预算配置范围">
          <button aria-pressed={!specific} onClick={() => setSpecific(false)}>默认每月预算</button>
          <button aria-pressed={specific} onClick={() => setSpecific(true)}>指定月份预算</button>
        </div>
        <label className="inline-field">查看月份<input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
      </div>
      {!validMonth && <p role="alert" className="error-text mx-5">请选择有效的预算月份</p>}
      <LoadState {...config} onRetry={() => onChange()} />
      {!config.error && config.data?.map((item) => <div className="management-row" key={item.id}>
        <strong>{name(item.category_id)}</strong><span className="money ml-auto">¥{formatCents(item.amount_cents)}</span>
        <div className="row-actions"><button className="text-button" disabled={config.loading} onClick={() => setEditing(item)}>编辑</button>
          <button className="delete-link" disabled={config.loading} onClick={() => setDeleting(item)}>删除</button></div>
      </div>)}
      {!config.error && config.data?.length === 0 && <p className="empty-line">
        {specific ? "尚未设置本月专属预算，已配置的默认预算会继续生效。" : "尚未设置默认预算"}
      </p>}
    </section>
    <section className="card">
      <header className="panel-head"><h2 className="section-title"><ChartNoAxesColumnIncreasing size={18} />预算执行进度</h2><span className="muted">{month}</span></header>
      <LoadState {...progress} onRetry={() => onChange()} />
      {!progress.error && report && (items.length
        ? <div className="progress-grid">{items.map((item) => <ProgressCard key={item.id} item={item} name={name(item.category_id)} />)}</div>
        : <p className="empty-line">该月暂无生效的预算</p>)}
    </section>
    {editing && <BudgetEditor catalog={catalog} scope={scope} item={editing === "new" ? undefined : editing}
      onChange={onChange} onClose={() => setEditing(undefined)} />}
    {deleting && <FormDialog title="删除这项预算？" danger submitLabel="确认删除" onClose={() => setDeleting(undefined)}
      onSubmit={async () => { await window.ledgerApi.budgets.remove(deleting.id); onChange("预算已删除"); }}>
      <p>{deleting.month === "DEFAULT" ? "默认每月预算" : deleting.month} · {name(deleting.category_id)} · ¥{formatCents(deleting.amount_cents)}</p>
      {deleting.month !== "DEFAULT" && <p className="helper-text">删除后，该项将沿用已配置的默认预算。</p>}
    </FormDialog>}
  </>;
}
