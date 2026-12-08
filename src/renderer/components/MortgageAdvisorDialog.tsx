import { useCallback, useState } from "react";
import { Sparkles } from "lucide-react";
import type { MortgageAiAdviceResult, MortgagePlan } from "../../shared/types";
import { LedgerDialog, LoadState, useLedgerAction, useLedgerData } from "../ledgerUi";
import { ReportMarkdown } from "./ReportReader";
import { AdvisorBadge } from "./PiggyMascot";

export default function MortgageAdvisorDialog({ plan, revision, openSettings, onRetry, onClose }: {
  plan: MortgagePlan; revision: number; openSettings(): void; onRetry(): void; onClose(): void;
}) {
  const profiles = useLedgerData(useCallback(() => window.ledgerApi.ai.listProfiles(), [revision]));
  const [id, setId] = useState<number>();
  const [report, setReport] = useState<MortgageAiAdviceResult>();
  const action = useLedgerAction();
  const selected = profiles.data?.find((p) => p.id === id) ?? profiles.data?.find((p) => p.is_active) ?? profiles.data?.[0];
  const buying = plan.mode === "plan";
  return <LedgerDialog wide title={buying ? "AI 购房建议" : "AI 还贷策略建议"} headerBadge={<AdvisorBadge />} onClose={onClose}>
    <div className="dialog-body"><h3 className="section-title">{plan.name}</h3>
      <LoadState {...profiles} onRetry={onRetry} />
      <div className="model-shortcut"><span>{selected ? "AI 模型配置" : "请先添加 AI 模型配置。"}</span>
        <button type="button" className="text-button" onClick={openSettings}>前往设置与数据</button></div>
      {selected && <><label className="field">建议模型<select value={selected.id} disabled={action.busy || profiles.loading}
        onChange={(e) => { setId(Number(e.target.value)); setReport(undefined); }}>
        {profiles.data?.map((p) => <option value={p.id} key={p.id}>{p.name} · {p.model}{p.is_active && "（默认）"}</option>)}</select></label>
        <p className="chart-caption">将向所选模型发送家庭画像、近期月均收支、公积金账户和这笔房贷的测算与还款情况。</p>
        <button className="primary-button" disabled={action.busy || profiles.loading || Boolean(profiles.error)} onClick={() => void action.run(async () => {
          setReport(await window.ledgerApi.mortgage.generateAiAdvice(plan.id, selected.id));
        })}><Sparkles size={16} />{action.busy ? "正在生成建议…" : buying ? "生成购房分析建议" : "生成还贷分析建议"}</button></>}
      {action.error && <p className="error-text" role="alert">{action.error}</p>}
      {report && <article className="space-y-3 border-t border-warm-200 pt-4">
        <p className="chart-caption">{report.planName} · {report.profileName} · {report.modelName}</p><ReportMarkdown>{report.markdown}</ReportMarkdown>
      </article>}
    </div></LedgerDialog>;
}
