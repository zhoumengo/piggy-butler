import { useCallback, useRef, useState } from "react";
import { FileText, MessageCircle, Send } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { AiMessage, AiProfile, AiReport } from "../../shared/types";
import { LoadState, useLedgerAction, useLedgerData } from "../ledgerUi";
import { AdvisorBadge } from "./PiggyMascot";

export function ReportMarkdown({ children }: { children: string }) {
  return <div className="report-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={["img"]}
    components={{ table: ({ children }) => <div className="table-scroll"><table>{children}</table></div>,
      a: ({ children }) => <span>{children}</span> }}>{children}</ReactMarkdown></div>;
}

const starters = [
  "如果下月想多存 2000 元，最容易从哪几类下手？",
  "对比分析家庭成员之间的消费习惯差异",
  "排查近期高频或大额非必要消费",
];

function FollowUpChat({ reportId, messages, active, onChange, openSettings }: {
  reportId: number; messages: AiMessage[]; active?: AiProfile; onChange(): void; openSettings(): void;
}) {
  const [question, setQuestion] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const action = useLedgerAction();
  function send() {
    if (!question.trim() || !active) return;
    void action.run(async () => {
      await window.ledgerApi.ai.followUp(reportId, question);
      setQuestion("");
      onChange();
    });
  }
  return <section className="card">
    <header className="panel-head flex-wrap"><h2 className="section-title"><MessageCircle size={18} />继续追问</h2>
      {active && <span className="badge">默认模型 · {active.name} / {active.model}</span>}</header>
    <div className="panel-body space-y-4">
      <ol className="chat-history" aria-label="追问记录">{messages.map((m) => <li key={m.id} className={"chat-bubble " + m.role}>
        <div className="chat-author">{m.role === "user" ? "我" : <AdvisorBadge />}</div>
        {m.role === "assistant" ? <ReportMarkdown>{m.content}</ReportMarkdown> : <p className="whitespace-pre-wrap">{m.content}</p>}
      </li>)}</ol>
      <div className="pills" aria-label="建议追问">{starters.map((text) => <button key={text} className="pill text-left"
        disabled={action.busy} onClick={() => { setQuestion(text); input.current?.focus(); }}>{text}</button>)}</div>
      <form onSubmit={(e) => { e.preventDefault(); send(); }}>
        <label className="field"><span className="sr-only">追问内容</span><textarea ref={input} rows={3} value={question}
          placeholder="根据这份报告继续追问…" disabled={action.busy} onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => { if (e.ctrlKey && e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} /></label>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          {active ? <span className="chart-caption">Ctrl + Enter 发送</span>
            : <button type="button" className="text-button" onClick={openSettings}>前往设置与数据配置默认模型</button>}
          <button className="primary-button" disabled={!active || !question.trim() || action.busy}><Send size={15} />
            {action.busy ? "正在回复…" : "发送追问"}</button>
        </div>
      </form>
      {action.busy && <p className="helper-text" role="status">正在结合原报告和历史对话生成回复…</p>}
      {action.error && <p className="error-text" role="alert">{action.error}</p>}
    </div>
  </section>;
}

function ReportArticle({ report }: { report: AiReport }) {
  return <article className="card">
    <header className="panel-body border-b border-warm-200">
      <h2 className="section-title"><FileText size={20} />{report.title}</h2>
      <div className="report-meta"><span>{report.start_date} 至 {report.end_date}</span>
        <span>{report.profile_name} / {report.model_name}</span><time dateTime={report.created_at}>{new Date(report.created_at).toLocaleString("zh-CN")}</time>
        <span>{report.member_ids.length ? report.context_snapshot.members.map((m) => m.name).join("、") : "全部成员"}</span>
        <span>{report.include_full_details ? `附带 ${report.context_snapshot.details?.length ?? 0} 笔明细` : "汇总和大额账单"}
          {report.context_snapshot.detailsTruncated && "（已截断）"}</span></div>
    </header>
    <div className="panel-body"><ReportMarkdown>{report.report_markdown}</ReportMarkdown></div>
  </article>;
}

export function ReportReader({ id, revision, active, onChange, openSettings }: {
  id: number; revision: number; active?: AiProfile; onChange(): void; openSettings(): void;
}) {
  const load = useLedgerData(useCallback(() => window.ledgerApi.ai.getReport(id), [id, revision]));
  return <>
    <LoadState error={load.error} loading={load.loading && !load.data} onRetry={onChange} />
    {load.data && <><ReportArticle report={load.data.report} />
      <FollowUpChat reportId={id} messages={load.data.messages} active={active} onChange={onChange} openSettings={openSettings} /></>}
  </>;
}
