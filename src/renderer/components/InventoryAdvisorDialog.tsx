import { useCallback, useState } from "react";
import { Sparkles } from "lucide-react";
import type { InventoryAiAdviceResult } from "../../shared/types";
import { LedgerDialog, LoadState, useLedgerAction, useLedgerData } from "../ledgerUi";
import { ReportMarkdown } from "./ReportReader";
import { AdvisorBadge } from "./PiggyMascot";

export default function InventoryAdvisorDialog({ revision, onRetry, onClose, openSettings }: {
  revision: number; onRetry(): void; onClose(): void; openSettings(): void;
}) {
  const profiles = useLedgerData(useCallback(() => window.ledgerApi.ai.listProfiles(), [revision]));
  const [profileId, setProfileId] = useState<number>();
  const [result, setResult] = useState<InventoryAiAdviceResult>();
  const action = useLedgerAction();
  const selected = profiles.data?.find((p) => p.id === profileId) ?? profiles.data?.find((p) => p.is_active) ?? profiles.data?.[0];
  return <LedgerDialog wide title="AI 清冰箱建议" headerBadge={<AdvisorBadge />} onClose={onClose}>
    <div className="dialog-body">
      <LoadState {...profiles} onRetry={onRetry} />
      {profiles.data?.length === 0 && <div className="model-shortcut">
        <span>请先添加 AI 模型配置。</span><button type="button" className="text-button" onClick={openSettings}>前往设置与数据</button>
      </div>}
      {selected && <><label className="field">建议模型<select value={selected.id} disabled={action.busy || profiles.loading}
        onChange={(e) => { setProfileId(Number(e.target.value)); setResult(undefined); }}>
        {profiles.data?.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.model}{p.is_active && "（默认）"}</option>)}
      </select></label>
        <p className="chart-caption">将向所选模型发送在库食材、近 30 天消耗与浪费汇总，以及家庭画像。</p>
        <button type="button" className="primary-button" disabled={action.busy || profiles.loading || Boolean(profiles.error)} onClick={() => void action.run(async () => {
          setResult(await window.ledgerApi.inventory.generateAiAdvice(selected.id));
        })}><Sparkles size={16} />{action.busy ? "正在生成建议…" : "生成清冰箱与备菜建议"}</button>
      </>}
      {action.error && <p role="alert" className="error-text">{action.error}</p>}
      {result && <article className="space-y-3 border-t border-warm-200 pt-4">
        <p className="chart-caption">{result.profileName} · {result.modelName} · 在库 {result.itemCount} 件 · 过期或临期 {result.urgentCount} 件</p>
        <ReportMarkdown>{result.markdown}</ReportMarkdown>
      </article>}
    </div>
  </LedgerDialog>;
}
