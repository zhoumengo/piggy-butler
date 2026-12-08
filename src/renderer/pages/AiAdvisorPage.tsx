import { useCallback, useRef, useState } from "react";
import { Archive, ChevronDown, House, Plus, SlidersHorizontal, Sparkles, Trash2 } from "lucide-react";
import { getPresetRange, isValidDate } from "../../shared/date";
import { aiContextLimits } from "../../shared/types";
import type { AiReportSummary, DateRange, HouseholdProfileInput, Member } from "../../shared/types";
import { ReportReader } from "../components/ReportReader";
import { AdvisorBadge, EmptyMascot } from "../components/PiggyMascot";
import { DateRangeFields, MemberFilter } from "../components/TransactionFilters";
import { FormDialog, LoadState, useLedgerAction, useLedgerData } from "../ledgerUi";

function HouseholdEditor({ initial, onChange }: { initial: HouseholdProfileInput; onChange(message: string): void }) {
  const [form, setForm] = useState(initial);
  const save = useLedgerAction();
  const fields = [["members_desc", "家庭成员结构"], ["city", "所在城市"], ["savings_goal", "储蓄与消费目标"], ["extra_context", "其他背景说明"]] as const;
  return <details className="card household-card">
    <summary><span className="section-title"><House size={18} />家庭财务画像</span><ChevronDown size={16} /></summary>
    <form className="panel-body border-t border-warm-200" onSubmit={(e) => { e.preventDefault(); void save.run(async () => {
      setForm(await window.ledgerApi.ai.saveHousehold(form)); onChange("家庭财务画像已保存");
    }); }}>
      <fieldset className="form-grid" disabled={save.busy}>{fields.map(([field, label]) =>
        <label className="field" key={field}>{label}{field === "city" ? <input value={form[field]}
          onChange={(e) => setForm({ ...form, [field]: e.target.value })} /> : <textarea rows={2} value={form[field]}
          onChange={(e) => setForm({ ...form, [field]: e.target.value })} />}</label>)}</fieldset>
      {save.error && <p role="alert" className="error-text">{save.error}</p>}
      <button className="quiet-button mt-3" disabled={save.busy}>{save.busy ? "保存中…" : "保存画像"}</button>
    </form>
  </details>;
}

export default function AiAdvisorPage({ members, revision, onChange, openSettings }: {
  members: Member[]; revision: number; onChange(message?: string): void; openSettings(): void;
}) {
  const profiles = useLedgerData(useCallback(() => window.ledgerApi.ai.listProfiles(), [revision]));
  const archives = useLedgerData(useCallback(() => window.ledgerApi.ai.listReports(), [revision]));
  const household = useLedgerData(useCallback(() => window.ledgerApi.ai.getHousehold(), [revision]));
  const [range, setRange] = useState<DateRange>(() => getPresetRange("本月"));
  const [memberIds, setMemberIds] = useState<number[]>([]);
  const [profileId, setProfileId] = useState<number>();
  const [includeFullDetails, setDetails] = useState(false);
  const [reportId, setReportId] = useState<number>();
  const [deleting, setDeleting] = useState<AiReportSummary>();
  const viewVersion = useRef(0);
  const generate = useLedgerAction();
  const active = profiles.data?.find((p) => p.is_active);
  const selected = profiles.data?.find((p) => p.id === profileId) ?? active ?? profiles.data?.[0];
  const { startDate, endDate } = range;
  let dateError = "";
  if (!startDate || !endDate || !isValidDate(startDate) || !isValidDate(endDate)) dateError = "请选择有效的起止日期";
  else if (startDate > endDate) dateError = "开始日期不能晚于结束日期";

  function view(id?: number) {
    viewVersion.current++;
    setReportId(id);
  }
  function newAnalysis() {
    view();
    setRange(getPresetRange("本月")); setMemberIds([]); setProfileId(undefined); setDetails(false);
  }
  function generateReport() {
    if (!startDate || !endDate || dateError || !selected) return;
    const origin = viewVersion.current;
    void generate.run(async () => {
      const report = await window.ledgerApi.ai.generateReport({ startDate, endDate, memberIds, profileId: selected.id, includeFullDetails });
      if (viewVersion.current === origin) view(report.id);
      onChange("分析报告已归档");
    });
  }
  return <div className="advisor-layout">
    <aside className="card archive-pane" aria-label="历史报告">
      <div className="panel-body"><h2 className="section-title"><Archive size={18} />历史报告</h2>
        <button className="quiet-button mt-4 w-full" onClick={newAnalysis}><Plus size={15} />新建分析</button></div>
      <LoadState error={archives.error} loading={archives.loading && !archives.data} onRetry={() => onChange()} />
      {!archives.error && archives.data?.length === 0 && <EmptyMascot variant="advisor" title="暂无已归档报告">
        生成的分析报告会保存在这里。
      </EmptyMascot>}
      <ul className="archive-list">{archives.data?.map((r) => <li key={r.id} data-selected={r.id === reportId}>
        <button className="archive-entry" aria-pressed={r.id === reportId} onClick={() => view(r.id)}>
          <strong>{r.title}</strong><span>{r.start_date} 至 {r.end_date}</span>
          <span className="badge">{r.model_name}</span><time dateTime={r.created_at}>{new Date(r.created_at).toLocaleString("zh-CN")}</time>
        </button><button className="icon-button" aria-label={"删除报告 " + r.title} onClick={() => setDeleting(r)}><Trash2 size={14} /></button>
      </li>)}</ul>
    </aside>
    <div className="page-stack">
      <section className="card dashboard-filters">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="section-title"><SlidersHorizontal size={18} />分析范围</h2><AdvisorBadge />
        </div>
        <DateRangeFields range={range} onChange={(value) => setRange((prev) => ({ ...prev, ...value }))} allowAll={false} />
        <MemberFilter members={members} selected={memberIds} onChange={setMemberIds} />
        <LoadState error={profiles.error} loading={profiles.loading && !profiles.data} onRetry={() => onChange()} />
        {profiles.data?.length === 0 ? <div className="model-shortcut"><span>还没有可用的 AI 模型。</span>
          <button className="text-button" onClick={openSettings}>前往设置与数据</button></div>
          : <label className="field">分析模型<select value={selected?.id ?? ""} onChange={(e) => setProfileId(Number(e.target.value))}>
            {profiles.data?.map((p) => <option value={p.id} key={p.id}>{p.name} · {p.model}{p.is_active ? "（默认）" : ""}</option>)}
          </select></label>}
        <label className="check-label mt-0"><input type="checkbox" checked={includeFullDetails}
          onChange={(e) => setDetails(e.target.checked)} />附带完整明细（默认仅发送汇总和大额账单）</label>
        {includeFullDetails && <p className="chart-caption">最多发送所选范围内最近的 {aiContextLimits.details} 笔流水。</p>}
        {dateError && <p className="error-text" role="alert">{dateError}</p>}
        <button className="primary-button self-start" disabled={!selected || Boolean(dateError) || generate.busy}
          onClick={generateReport}><Sparkles size={16} />{generate.busy ? "正在生成报告…" : "生成家庭财务分析报告"}</button>
        {generate.busy && <p className="chart-caption" role="status">正在等待模型完成分析，报告将自动归档。</p>}
        {generate.error && <p className="error-text" role="alert">{generate.error}</p>}
      </section>
      <LoadState error={household.error} loading={household.loading && !household.data} onRetry={() => onChange()} />
      {household.data && <HouseholdEditor initial={household.data} onChange={onChange} />}
      {reportId !== undefined && <ReportReader key={reportId} id={reportId} revision={revision} active={active}
        onChange={() => onChange()} openSettings={openSettings} />}
    </div>
    {deleting && <FormDialog title="删除历史报告？" danger submitLabel="确认删除" onClose={() => setDeleting(undefined)} onSubmit={async () => {
      await window.ledgerApi.ai.removeReport(deleting.id);
      if (reportId === deleting.id) view();
      onChange("报告和追问记录已删除");
    }}><p>「{deleting.title}」及其全部追问记录将从本地账本中删除。</p></FormDialog>}
  </div>;
}
