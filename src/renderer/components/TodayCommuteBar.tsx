import { useCallback, useState } from "react";
import { TramFront } from "lucide-react";
import { formatCents } from "../../shared/money";
import type { CommuteOccurrenceDetail } from "../../shared/types";
import { LoadState, MemberBadge, useLedgerAction, useLedgerData, type PageProps } from "../ledgerUi";
import { CommuteAdjustModal } from "./CommuteAdjustModal";

const statusLabels = { auto: "自动通勤", modified: "已改通勤", skipped: "已跳过" };

export function TodayCommuteBar(props: PageProps) {
  return <CommuteDayBar {...props} />;
}

/** The calendar inspector also reaches skipped historical slots that no longer have a ledger row. */
export function CommuteDayBar({ date, catalog, revision, onChange }: PageProps & { date?: string }) {
  const load = useLedgerData(useCallback(() => window.ledgerApi.commute.listDay(date), [date, revision]));
  const action = useLedgerAction();
  const [editing, setEditing] = useState<CommuteOccurrenceDetail>();
  const day = load.data;
  const state = <LoadState {...load} onRetry={() => onChange()} />;
  if (!day) return state;
  const visible = date ? day.items.length > 0 : day.hasActiveRules && (day.dayInfo.isWorkday || day.items.length > 0);
  if (!visible) return state;
  const title = date ? "所选日期通勤" : "今日通勤";
  const disabled = load.loading || Boolean(load.error) || action.busy;
  return <section className="card" aria-label={title}>
    <header className="panel-head"><h2 className="section-title"><TramFront size={18} />{title}</h2>
      <div className="flex items-center gap-2"><time className="muted">{day.date}</time><span className="filter-chip active">{day.dayInfo.label}</span></div>
    </header>
    {state}
    {action.error && <p className="error-text mx-5" role="alert">{action.error}</p>}
    {day.items.map((item) => <div className="management-row flex-wrap" key={item.id}>
      <div className="flex flex-wrap items-center gap-2"><MemberBadge name={item.member_name} color={item.member_color} />
        <span title={item.rule_name}>{item.slot_label}</span><span className="badge">{statusLabels[item.status]}</span>
        {item.status !== "skipped" && <span className="tabular-nums">{item.subtag_name} · ¥{formatCents(item.amount_cents)}</span>}
      </div>
      <div className="row-actions">
        <button type="button" className="text-button" disabled={disabled} onClick={() => setEditing(item)}>改通勤</button>
        {item.status !== "skipped" && <button type="button" className="text-button" disabled={disabled}
          onClick={() => void action.run(async () => { await window.ledgerApi.commute.skipOccurrence(item.id); onChange("已跳过本次通勤"); })}>跳过</button>}
        {item.status !== "auto" && <button type="button" className="text-button" disabled={disabled}
          onClick={() => void action.run(async () => { await window.ledgerApi.commute.restoreOccurrence(item.id); onChange("已恢复默认通勤"); })}>恢复默认</button>}
      </div>
    </div>)}
    {!day.items.length && <p className="empty-line">今天暂无已生成的通勤班次</p>}
    {editing && <CommuteAdjustModal item={editing} catalog={catalog} onChange={onChange} onClose={() => setEditing(undefined)} />}
  </section>;
}
