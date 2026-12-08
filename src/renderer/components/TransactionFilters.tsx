import { EyeOff } from "lucide-react";
import { getPresetRange } from "../../shared/date";
import type { Category, DateRange, DateRangePreset, EntryType, Member } from "../../shared/types";
import { ColorDot } from "../ledgerUi";

const presets: DateRangePreset[] = ["本月", "上月", "近3个月", "今年", "全部"];

export function DateRangeFields({ range, onChange, allowAll = true }: { range: DateRange; onChange(range: DateRange): void; allowAll?: boolean }) {
  return <div className="date-row">
    <label className="field">开始日期<input type="date" min="0001-01-01" max="9999-12-31" value={range.startDate ?? ""}
      onChange={(e) => onChange({ startDate: e.target.value || undefined })} /></label>
    <label className="field">结束日期<input type="date" min="0001-01-01" max="9999-12-31" value={range.endDate ?? ""}
      onChange={(e) => onChange({ endDate: e.target.value || undefined })} /></label>
    <div className="pills" role="group" aria-label="快捷日期">{presets.filter((preset) => allowAll || preset !== "全部").map((preset) => {
      const { startDate, endDate } = getPresetRange(preset);
      return <button type="button" key={preset} className="pill" aria-pressed={range.startDate === startDate && range.endDate === endDate}
        onClick={() => onChange({ startDate, endDate })}>{preset}</button>;
    })}</div>
  </div>;
}

export function MemberFilter({ members, selected = [], onChange }: { members: Member[]; selected?: number[]; onChange(ids: number[]): void }) {
  return <fieldset className="field"><legend>成员</legend><div className="pills">
    <button className="pill" type="button" aria-pressed={!selected.length} onClick={() => onChange([])}>全部成员</button>
    {members.map((m) => <button className="pill" type="button" key={m.id} aria-pressed={selected.includes(m.id)}
      onClick={() => onChange(selected.includes(m.id) ? selected.filter((id) => id !== m.id) : [...selected, m.id])}>
      <ColorDot color={m.color} />{m.name}{m.is_archived && "（已归档）"}
    </button>)}
  </div></fieldset>;
}

export function CategoryExcludeFilter({ categories, activeType, excluded = [], onChange }: {
  categories: Category[]; activeType: EntryType; excluded?: number[]; onChange(ids: number[]): void;
}) {
  const current = categories.filter((c) => c.type === activeType);
  const otherHidden = categories.filter((c) => c.type !== activeType && excluded.includes(c.id));
  const toggle = (id: number) => onChange(excluded.includes(id) ? excluded.filter((item) => item !== id) : [...excluded, id]);
  return <fieldset className="field"><legend>隐藏分类</legend><div className="pills">
    <button className="pill" type="button" aria-pressed={!excluded.length} onClick={() => onChange([])}>全部展示</button>
    {current.map((c) => {
      const hidden = excluded.includes(c.id);
      return <button className={hidden ? "pill excluded" : "pill"} type="button" key={c.id} aria-pressed={hidden}
        title={hidden ? "点击恢复展示该分类" : "点击隐藏该分类（不参与看板统计与图表）"} onClick={() => toggle(c.id)}>
        {hidden ? <EyeOff size={12} /> : <ColorDot color={c.color} />}{c.name}{c.is_archived && "（已归档）"}
      </button>;
    })}
    {otherHidden.map((c) => <button className="pill excluded" type="button" key={c.id} aria-pressed={true}
      title="点击恢复展示该分类" onClick={() => toggle(c.id)}>
      <EyeOff size={12} />{c.type === "expense" ? "支出·" : "收入·"}{c.name}
    </button>)}
  </div></fieldset>;
}
