import { aiProviderPresets } from "../../shared/presets";
import type {
  AiMessage, AiProfile, AiProfileInput, AiReport, AiReportRequest, AiReportSummary, HouseholdProfile, HouseholdProfileInput,
} from "../../shared/types";
import type { LedgerDatabase } from "../db/database";
import { SecretStore } from "../security/secretStore";
import { buildAnalysisContext, initialMessages } from "./aiContext";
import { createLlmClient, normalizeBaseUrl, type ChatMessage } from "./llmClient";
import { deleteRow, getRow, requireBoolean, requireId, requireName, saveRow, type Tables } from "./records";

type ProfileRow = Tables["ai_profiles"];
type ReportRow = Tables["ai_reports"];
type SummaryRow = Omit<ReportRow, "report_markdown" | "context_snapshot_json">;

function reportSummary({ member_ids_json, include_full_details, ...fields }: SummaryRow): AiReportSummary {
  return { ...fields, member_ids: JSON.parse(member_ids_json), include_full_details: Boolean(include_full_details) };
}

export function reportFromRow({ context_snapshot_json, report_markdown, ...summary }: ReportRow): AiReport {
  return { ...reportSummary(summary), context_snapshot: JSON.parse(context_snapshot_json), report_markdown };
}

// If the default is removed or unchecked, prefer another profile, then the sole remaining one.
const ensureDefault = `UPDATE ai_profiles SET is_active = 1, updated_at = :now
  WHERE NOT EXISTS (SELECT 1 FROM ai_profiles WHERE is_active = 1)
  AND id = (SELECT id FROM ai_profiles ORDER BY (id = :id), id LIMIT 1)`;

export function createAiService(db: LedgerDatabase, secrets = new SecretStore(), fetchImpl: typeof fetch = fetch) {
  const complete = createLlmClient(fetchImpl);
  const pendingTurns = new Map<number, number>();

  function requireSameLedger(generation: number) {
    if (db.restoreGeneration !== generation) throw new Error("账本已从备份恢复，请在当前账本重新发起分析或追问");
  }

  function publicProfile({ api_key_encrypted, is_active, ...fields }: ProfileRow): AiProfile {
    return { ...fields, is_active: Boolean(is_active), ...secrets.describe(api_key_encrypted) };
  }

  // Main-process callers receive reply text and public model identity only.
  async function completeWithProfile(id: number | undefined, messages: ChatMessage[], purpose: "analysis" | "ping" = "analysis") {
    const profile = id === undefined
      ? db.query<ProfileRow>("SELECT * FROM ai_profiles WHERE is_active = 1 ORDER BY id LIMIT 1")[0]
      : getRow(db, "ai_profiles", id);
    if (!profile) throw new Error("请先在「设置与数据」中配置并启用默认模型");
    const markdown = await complete({ base_url: profile.base_url, model: profile.model,
      apiKey: secrets.decrypt(profile.api_key_encrypted) }, messages, purpose);
    return { markdown, modelName: profile.model, profileName: profile.name };
  }

  function saveProfile(input: AiProfileInput, id?: number): AiProfile {
    const name = requireName(input.name);
    if (!aiProviderPresets.some((p) => p.id === input.provider_preset)) throw new Error("请选择有效的模型服务预设");
    const baseUrl = normalizeBaseUrl(input.base_url);
    if (typeof input.model !== "string" || !input.model.trim()) throw new Error("模型名称不能为空");
    if (input.apiKey !== undefined && typeof input.apiKey !== "string") throw new Error("API Key 必须为文本");
    requireBoolean(input.is_active);
    const current = id === undefined ? undefined : getRow(db, "ai_profiles", id);
    const encrypted = input.apiKey === undefined ? current?.api_key_encrypted ?? "" : secrets.encrypt(input.apiKey);
    const deactivate = input.is_active ? "UPDATE ai_profiles SET is_active = 0, updated_at = :now WHERE is_active = 1 AND id <> :id;" : "";
    const save = current
      ? `UPDATE ai_profiles SET name = :name, provider_preset = :preset, base_url = :url, model = :model,
          api_key_encrypted = :key, is_active = :active, updated_at = :now WHERE id = :id`
      : `INSERT INTO ai_profiles (name, provider_preset, base_url, model, api_key_encrypted, is_active, created_at, updated_at)
          VALUES (:name, :preset, :url, :model, :key, :active, :now, :now)`;
    db.run(deactivate + save + ";" + ensureDefault, { ":id": id ?? 0, ":name": name, ":preset": input.provider_preset,
      ":url": baseUrl, ":model": input.model.trim(), ":key": encrypted, ":active": Number(input.is_active), ":now": new Date().toISOString() });
    // No await between the committed insert and this read on the single main-process connection.
    return publicProfile(id === undefined ? db.query<ProfileRow>("SELECT * FROM ai_profiles ORDER BY id DESC LIMIT 1")[0]!
      : getRow(db, "ai_profiles", id));
  }

  function getHousehold(): HouseholdProfile {
    return getRow(db, "household_profile", 1);
  }

  function messages(reportId: number): AiMessage[] {
    return db.query<AiMessage>("SELECT * FROM ai_messages WHERE report_id = ? ORDER BY id", [reportId]);
  }

  function getReport(id: number) {
    return { report: reportFromRow(getRow(db, "ai_reports", id)), messages: messages(id) };
  }

  return {
    completeWithProfile,
    listProfiles: () => db.query<ProfileRow>("SELECT * FROM ai_profiles ORDER BY is_active DESC, id").map(publicProfile),
    saveProfile,
    setActiveProfile(id: number): void {
      getRow(db, "ai_profiles", id);
      db.run("UPDATE ai_profiles SET is_active = (id = :id), updated_at = :now WHERE is_active = 1 OR id = :id",
        { ":id": id, ":now": new Date().toISOString() });
    },
    removeProfile(id: number): void {
      getRow(db, "ai_profiles", id);
      db.run("DELETE FROM ai_profiles WHERE id = :id;" + ensureDefault, { ":id": id, ":now": new Date().toISOString() });
    },
    async testConnection(id: number): Promise<void> {
      await completeWithProfile(requireId(id), [{ role: "user", content: "请只回复 OK。" }], "ping");
    },
    getHousehold,
    saveHousehold({ members_desc, city, savings_goal, extra_context }: HouseholdProfileInput): HouseholdProfile {
      if (![members_desc, city, savings_goal, extra_context].every((s) => typeof s === "string")) throw new Error("家庭财务画像须填写文本");
      return saveRow(db, "household_profile", { members_desc: members_desc.trim(), city: city.trim(),
        savings_goal: savings_goal.trim(), extra_context: extra_context.trim(), updated_at: new Date().toISOString() }, 1);
    },
    async generateReport(input: AiReportRequest): Promise<AiReport> {
      const generation = db.restoreGeneration;
      const { members_desc, city, savings_goal, extra_context } = getHousehold();
      const context = buildAnalysisContext(db, input, { members_desc, city, savings_goal, extra_context });
      const memberIds = [...new Set(input.memberIds)];
      const scope = memberIds.length ? context.members.map((m) => m.name).join("、") : "全家";
      const { startDate, endDate } = context.range;
      const { markdown, profileName, modelName } = await completeWithProfile(requireId(input.profileId), initialMessages(context));
      requireSameLedger(generation);
      return reportFromRow(saveRow(db, "ai_reports", {
        title: `${startDate} 至 ${endDate} · ${scope}财务分析`, start_date: startDate, end_date: endDate,
        member_ids_json: JSON.stringify(memberIds), include_full_details: Number(context.details !== undefined),
        profile_name: profileName, model_name: modelName, context_snapshot_json: JSON.stringify(context),
        report_markdown: markdown, created_at: new Date().toISOString(),
      }));
    },
    listReports: (): AiReportSummary[] => db.query<SummaryRow>(`SELECT id, title, start_date, end_date, member_ids_json,
      include_full_details, profile_name, model_name, created_at FROM ai_reports ORDER BY created_at DESC, id DESC`).map(reportSummary),
    getReport,
    removeReport: (id: number) => deleteRow(db, "ai_reports", id),
    async followUp(reportId: number, content: string): Promise<AiMessage[]> {
      const generation = db.restoreGeneration;
      if (typeof content !== "string" || !content.trim()) throw new Error("请填写追问内容");
      if (pendingTurns.get(reportId) === generation) throw new Error("这份报告的上一条追问仍在生成，请稍后重试");
      const { report, messages: history } = getReport(reportId);
      const question = content.trim();
      pendingTurns.set(reportId, generation);
      try {
        const { markdown: reply } = await completeWithProfile(undefined, [
          ...initialMessages(report.context_snapshot), { role: "assistant", content: report.report_markdown },
          ...history.map(({ role, content }) => ({ role, content })), { role: "user", content: question },
        ]);
        requireSameLedger(generation);
        const now = new Date().toISOString();
        const saved = db.writeRows(`INSERT INTO ai_messages (report_id, role, content, created_at)
          SELECT id, ?, ?, ? FROM ai_reports WHERE id = ? RETURNING id`,
          [["user", question, now, reportId], ["assistant", reply, now, reportId]]);
        if (!saved.length) throw new Error("报告已删除，追问未保存");
        return messages(reportId);
      } finally {
        if (pendingTurns.get(reportId) === generation) pendingTurns.delete(reportId);
      }
    },
  };
}
