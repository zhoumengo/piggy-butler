import { useCallback, useState } from "react";
import { CalendarDays, Plus, Repeat2 } from "lucide-react";
import { clampDayOfMonth, isValidDate, localDate } from "../shared/date";
import type { RecurringTemplate } from "../shared/types";
import { BudgetPanel } from "./BudgetPanel";
import { CalendarPanel, CommutePlanPanel } from "./CommutePlanPanel";
import { EntryFields, initialEntry, readEntry } from "./EntryFields";
import { FormDialog, LoadState, MemberBadge, SignedAmount, useLedgerAction, useLedgerData, type PageProps } from "./ledgerUi";

function TemplateModal({ catalog, item, onChange, onClose }: Pick<PageProps, "catalog" | "onChange"> & {
  item?: RecurringTemplate; onClose(): void;
}) {
  const [entry, setEntry] = useState(() => initialEntry(catalog, item));
  const [name, setName] = useState(item?.name ?? "");
  const [day, setDay] = useState(String(item?.day_of_month ?? 1));
  const [month, setMonth] = useState(() => item?.start_month ?? localDate().slice(0, 7));
  const [auto, setAuto] = useState(item?.auto_generate ?? true);
  const [active, setActive] = useState(item?.is_active ?? true);
  return <FormDialog title={item ? "编辑周期模板" : "新增周期模板"} onClose={onClose} onSubmit={async () => {
    await window.ledgerApi.recurring.save({ ...readEntry(entry), name, day_of_month: Number(day), start_month: month,
      auto_generate: auto, is_active: active }, item?.id);
    onChange("周期模板已保存");
  }}>
    <label className="field">模板名称<input value={name} placeholder="例如 房租" onChange={(e) => setName(e.target.value)} /></label>
    <EntryFields catalog={catalog} original={item} value={entry} onChange={setEntry}
      dateField={<label className="field">每月记账日<input type="number" min={1} max={31} step={1} value={day}
        onChange={(e) => setDay(e.target.value)} /></label>} />
    <label className="field">起始月份<input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
    <div className="flex flex-wrap gap-x-6">
      <label className="check-label"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />启动时自动补记</label>
      <label className="check-label"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />启用模板</label>
    </div>
  </FormDialog>;
}

function RecordDialog({ item, onClose, onChange }: { item: RecurringTemplate; onClose(): void; onChange(message: string): void }) {
  const [date, setDate] = useState(() => clampDayOfMonth(localDate().slice(0, 7), item.day_of_month));
  return <FormDialog title="立即记一笔" submitLabel="确认记入" onClose={onClose} onSubmit={async () => {
    if (!isValidDate(date)) throw new Error("请选择有效的记账日期");
    await window.ledgerApi.recurring.record(item.id, date);
    onChange("已按模板记入一笔账单");
  }}>
    <p className="flex items-center justify-between gap-4"><strong>{item.name}</strong><SignedAmount type={item.type} cents={item.amount_cents} /></p>
    <label className="field">记账日期<input type="date" value={date} min="0001-01-01" max="9999-12-31"
      onChange={(e) => setDate(e.target.value)} /></label>
    {item.auto_generate && item.is_active && <p className="helper-text">手动记入会新增一笔，仍保留每月自动记账安排。</p>}
  </FormDialog>;
}

export function RecurringBudgetsPage(props: PageProps) {
  const { catalog, revision, onChange } = props;
  const load = useLedgerData(useCallback(() => window.ledgerApi.recurring.list(), [revision]));
  const [editing, setEditing] = useState<RecurringTemplate | "new">();
  const [deleting, setDeleting] = useState<RecurringTemplate>();
  const [recording, setRecording] = useState<RecurringTemplate>();
  const action = useLedgerAction();
  return <div className="page-stack">
    <section className="card">
      <header className="panel-head"><h2 className="section-title"><Repeat2 size={19} />固定周期账单模板</h2>
        <button className="quiet-button" onClick={() => setEditing("new")}><Plus size={15} />新增模板</button></header>
      <LoadState {...load} onRetry={() => onChange()} />
      {action.error && <p role="alert" className="error-text mx-5">{action.error}</p>}
      {!load.error && load.data?.map((item) => {
        const member = catalog.members.find((m) => m.id === item.member_id);
        const category = catalog.categories.find((c) => c.id === item.category_id);
        const tag = catalog.subtags.find((s) => s.id === item.subtag_id);
        return <article className="template-row" key={item.id}>
          <div className="template-main">
            <div className="flex flex-wrap items-center gap-2"><h3>{item.name}</h3>
              <span className="badge"><CalendarDays size={12} />每月 {item.day_of_month} 日</span>
              <span className="badge">{item.auto_generate ? "自动生成" : "手动模板"}</span></div>
            <div className="template-detail">{member && <MemberBadge name={member.name} color={member.color} />}
              <span>{category?.name} · {tag?.name}</span><span>{item.start_month} 起</span>
            </div>
          </div>
          <div className="template-controls">
            <SignedAmount type={item.type} cents={item.amount_cents} />
            <button className="status-toggle" role="switch" aria-checked={item.is_active} aria-label={item.name + "启用状态"} disabled={load.loading || action.busy}
              onClick={() => void action.run(async () => {
                await window.ledgerApi.recurring.setActive(item.id, !item.is_active);
                onChange(item.is_active ? "模板已暂停" : "模板已启用");
              })}><span aria-hidden="true" />{item.is_active ? "已启用" : "已暂停"}</button>
            <div className="row-actions"><button className="text-button" disabled={load.loading || action.busy} onClick={() => setRecording(item)}>立即记一笔</button>
              <button className="text-button" disabled={load.loading || action.busy} onClick={() => setEditing(item)}>编辑</button>
              <button className="delete-link" disabled={load.loading || action.busy} onClick={() => setDeleting(item)}>删除</button></div>
          </div>
        </article>;
      })}
      {!load.error && load.data?.length === 0 && <p className="empty-line">暂无周期模板，可添加房租、工资等固定收支。</p>}
    </section>
    <CommutePlanPanel {...props} />
    <CalendarPanel {...props} />
    <BudgetPanel {...props} />
    {editing && <TemplateModal catalog={catalog} item={editing === "new" ? undefined : editing}
      onChange={onChange} onClose={() => setEditing(undefined)} />}
    {recording && <RecordDialog item={recording} onChange={onChange} onClose={() => setRecording(undefined)} />}
    {deleting && <FormDialog title="删除周期模板？" submitLabel="确认删除" danger onClose={() => setDeleting(undefined)}
      onSubmit={async () => { await window.ledgerApi.recurring.remove(deleting.id); onChange("周期模板已删除"); }}>
      <p>删除「{deleting.name}」后将停止按此模板记账，已经记入的流水会保留。</p>
    </FormDialog>}
  </div>;
}
