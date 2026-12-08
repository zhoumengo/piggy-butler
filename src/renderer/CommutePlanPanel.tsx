import { useCallback, useState } from "react";
import { CalendarDays, Plus, TramFront } from "lucide-react";
import { isValidDate, localDate } from "../shared/date";
import { formatCents } from "../shared/money";
import type { CalendarOverrideInput, CommuteRule } from "../shared/types";
import { describeCalendarDay, earliestCommuteDate } from "../shared/workday";
import { EntryFields, initialEntry, readEntry, tagsFor } from "./EntryFields";
import { CommuteDayBar } from "./components/TodayCommuteBar";
import { FormDialog, LoadState, MemberBadge, useLedgerAction, useLedgerData, type PageProps } from "./ledgerUi";

function RuleDialog({ item, catalog, onChange, onClose }: Pick<PageProps, "catalog" | "onChange"> & {
  item?: CommuteRule; onClose(): void;
}) {
  const [entry, setEntry] = useState(() => {
    const form = initialEntry(catalog, item);
    if (item) return form;
    const transport = catalog.categories.find((c) => c.type === "expense" && c.name === "交通" && !c.is_archived);
    if (!transport) return form;
    const tags = tagsFor(catalog, transport.id);
    const tag = tags.find((s) => s.name === "公共交通") ?? tags[0];
    return tag ? { ...form, category_id: transport.id, subtag_id: tag.id } : form;
  });
  const [name, setName] = useState(item?.name ?? "");
  const [start, setStart] = useState(() => item?.start_date ?? localDate());
  const [trips, setTrips] = useState<1 | 2>(item?.trips_per_day ?? 2);
  const [active, setActive] = useState(item?.is_active ?? true);
  return <FormDialog title={item ? "编辑通勤计划" : "新增通勤计划"} onClose={onClose} onSubmit={async () => {
    await window.ledgerApi.commute.saveRule({ ...readEntry(entry), type: "expense", name, start_date: start, is_active: active, trips_per_day: trips }, item?.id);
    onChange("通勤计划已保存");
  }}>
    <label className="field">计划名称<input value={name} placeholder="例如 地铁上下班" onChange={(e) => setName(e.target.value)} /></label>
    <EntryFields catalog={catalog} value={entry} original={item} onChange={setEntry} expenseOnly amountLabel="每趟金额（元）"
      dateField={<label className="field">起始日期<input type="date" value={start} min={earliestCommuteDate} max="9999-12-31"
        onChange={(e) => setStart(e.target.value)} /></label>} />
    <label className="field">每日趟数<select value={trips} onChange={(e) => setTrips(e.target.value === "1" ? 1 : 2)}>
      <option value={2}>每日 2 趟（早/晚）</option><option value={1}>每日 1 趟</option>
    </select></label>
    <label className="check-label"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />启用通勤计划</label>
    <p className="helper-text">启用后，从起始日期补记至今天，每个工作日按趟分别入账。</p>
  </FormDialog>;
}

export function CommutePlanPanel({ catalog, revision, onChange }: PageProps) {
  const load = useLedgerData(useCallback(() => window.ledgerApi.commute.listRules(), [revision]));
  const action = useLedgerAction();
  const [editing, setEditing] = useState<CommuteRule | "new">();
  const [deleting, setDeleting] = useState<CommuteRule>();
  const disabled = load.loading || Boolean(load.error) || action.busy;
  return <section className="card">
    <header className="panel-head"><h2 className="section-title"><TramFront size={18} />工作日通勤计划</h2>
      <button className="quiet-button" onClick={() => setEditing("new")}><Plus size={15} />新增计划</button></header>
    <LoadState {...load} onRetry={() => onChange()} />
    {action.error && <p className="error-text mx-5" role="alert">{action.error}</p>}
    {load.data?.map((rule) => {
      const member = catalog.members.find((m) => m.id === rule.member_id);
      const tag = catalog.subtags.find((s) => s.id === rule.subtag_id);
      const category = catalog.categories.find((c) => c.id === rule.category_id);
      return <article className="template-row" key={rule.id}>
        <div className="template-main">
          <div className="flex flex-wrap items-center gap-2"><h3>{rule.name}</h3><span className="badge">每日 {rule.trips_per_day} 趟</span></div>
          <div className="template-detail">{member && <MemberBadge name={member.name} color={member.color} />}
            <span>{category?.name} · {tag?.name}</span><span>{rule.start_date} 起</span></div>
        </div>
        <div className="template-controls"><strong className="money">¥{formatCents(rule.amount_cents)} / 趟</strong>
          <button className="status-toggle" role="switch" aria-checked={rule.is_active} aria-label={rule.name + "启用状态"}
            disabled={disabled} onClick={() => void action.run(async () => {
              await window.ledgerApi.commute.setRuleActive(rule.id, !rule.is_active);
              onChange(rule.is_active ? "通勤计划已暂停" : "通勤计划已启用");
            })}><span aria-hidden="true" />{rule.is_active ? "已启用" : "已暂停"}</button>
          <div className="row-actions"><button className="text-button" disabled={disabled} onClick={() => setEditing(rule)}>编辑</button>
            <button className="delete-link" disabled={disabled} onClick={() => setDeleting(rule)}>删除</button></div>
        </div>
      </article>;
    })}
    {!load.error && load.data?.length === 0 && <p className="empty-line">暂无通勤计划，可按成员设置工作日的默认通勤费用。</p>}
    {editing && <RuleDialog item={editing === "new" ? undefined : editing} catalog={catalog} onChange={onChange} onClose={() => setEditing(undefined)} />}
    {deleting && <FormDialog title="删除通勤计划？" danger submitLabel="确认删除" onClose={() => setDeleting(undefined)} onSubmit={async () => {
      await window.ledgerApi.commute.removeRule(deleting.id); onChange("通勤计划已删除");
    }}><p>删除「{deleting.name}」及其班次记录后，已入账的通勤费用会作为普通账单保留。</p></FormDialog>}
  </section>;
}

export function CalendarPanel(props: PageProps) {
  const { revision, onChange } = props;
  const load = useLedgerData(useCallback(() => window.ledgerApi.commute.listOverrides(), [revision]));
  const action = useLedgerAction();
  const [date, setDate] = useState(localDate);
  const [draft, setDraft] = useState<string>();
  const selected = load.data?.find((o) => o.date === date);
  const info = isValidDate(date) ? describeCalendarDay(date) : undefined;
  const disabled = load.loading || Boolean(load.error) || action.busy;
  const note = draft ?? selected?.note ?? "";
  function selectDate(value: string) { setDate(value); setDraft(undefined); }
  function apply(day_type: CalendarOverrideInput["day_type"]) {
    void action.run(async () => {
      await window.ledgerApi.commute.saveOverride({ date, day_type, note });
      setDraft(undefined); onChange("日历覆盖已保存");
    });
  }
  return <><section className="card">
    <header className="panel-head"><h2 className="section-title"><CalendarDays size={18} />节假日与调休设置</h2></header>
    <LoadState {...load} onRetry={() => onChange()} />
    <div className="panel-body grid gap-3">
      <div className="form-grid"><label className="field">查询日期<input type="date" min="0001-01-01" max="9999-12-31" value={date}
        disabled={action.busy} onChange={(e) => selectDate(e.target.value)} /></label>
        <label className="field">覆盖备注（选填）<input value={note} disabled={disabled} onChange={(e) => setDraft(e.target.value)} /></label></div>
      {info && <div className="flex flex-wrap items-center gap-2"><span className="badge">内置 · {info.label}</span>
        {selected && <span className="filter-chip active">自定义覆盖 · {describeCalendarDay(date, [selected]).label}</span>}</div>}
      <div className="row-actions"><button className="quiet-button" disabled={!info || disabled} onClick={() => apply("workday")}>设为工作日</button>
        <button className="quiet-button" disabled={!info || disabled} onClick={() => apply("holiday")}>设为休息日</button></div>
      <p className="muted">日历覆盖只影响待生成的班次。选择日期后，可在下方调整或恢复当日已记录的班次。</p>
    </div>
    {action.error && <p role="alert" className="error-text mx-5">{action.error}</p>}
    {load.data?.map((o) => <div className="management-row flex-wrap" key={o.date}>
      <div className="flex flex-wrap items-center gap-2"><time>{o.date}</time><span className="badge">{o.day_type === "workday" ? "工作日" : "休息日"}</span>
        {o.note && <span>{o.note}</span>}</div>
      <div className="row-actions"><button className="text-button" disabled={disabled} onClick={() => selectDate(o.date)}>选择日期</button>
        <button className="delete-link" disabled={disabled} onClick={() => void action.run(async () => {
          await window.ledgerApi.commute.removeOverride(o.date);
          if (o.date === date) setDraft(undefined);
          onChange("已恢复内置日历");
        })}>删除覆盖</button></div>
    </div>)}
  </section>
    {info && <CommuteDayBar {...props} date={date} />}
  </>;
}
