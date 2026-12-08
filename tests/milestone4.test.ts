import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LedgerDatabase } from "../src/main/db/database";
import { SecretStore } from "../src/main/security/secretStore";
import { createAiService } from "../src/main/services/aiService";
import { createBudgetService } from "../src/main/services/budgetService";
import { createCatalogService } from "../src/main/services/catalogService";
import type { ChatMessage } from "../src/main/services/llmClient";
import { createTransactionService, insertTransactions } from "../src/main/services/transactionService";
import { ReportMarkdown } from "../src/renderer/components/ReportReader";
import type { AiProfileInput, AiReportRequest, EntryType, Subtag } from "../src/shared/types";

const testKey = "sk-offline-example1234";
const config: AiProfileInput = { name: "  家庭模型 ", provider_preset: "custom", base_url: " https://example.invalid/v1/// ",
  model: "  offline-model ", apiKey: testKey, is_active: false };
const home = { members_desc: "两位成人", city: "苏州", savings_goal: "每月存 2000 元", extra_context: "与父母同住" };
const fetchMock = vi.fn<typeof fetch>();
const secrets = new SecretStore({ isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from(value).reverse(), decryptString: (bytes) => Buffer.from(bytes).reverse().toString() });
let db: LedgerDatabase, ai: ReturnType<typeof createAiService>, catalog: ReturnType<typeof createCatalogService>;
let a: number, b: number, family: number, food: Subtag, groceries: Subtag, rent: Subtag, salary: Subtag;

const completion = (content: unknown, finish_reason?: string) => Response.json({ choices: [{ finish_reason, message: { content } }] });
function payload(index = fetchMock.mock.calls.length - 1): { model: string; messages: ChatMessage[]; max_tokens?: number } {
  return JSON.parse(String(fetchMock.mock.calls[index]![1]!.body));
}
function request(profileId: number, fields: Partial<AiReportRequest> = {}): AiReportRequest {
  return { startDate: "2024-02-15", endDate: "2024-04-10", profileId, memberIds: [a, b], includeFullDetails: false, ...fields };
}
function entry(tag: Subtag, member_id: number, date: string, amount_cents: number, note = "", type: EntryType = "expense") {
  return { type, date, amount_cents, note, category_id: tag.category_id, subtag_id: tag.id, member_id, recurring_template_id: null, recurring_period: null };
}
beforeEach(async () => {
  db = new LedgerDatabase({ dataDir: mkdtempSync(path.join(tmpdir(), "猪猪管家-m4-")) });
  await db.init();
  fetchMock.mockReset().mockImplementation(async () => completion("## 财务报告"));
  ai = createAiService(db, secrets, fetchMock);
  catalog = createCatalogService(db);
  [a, b, family] = catalog.members.list().map((m) => m.id) as [number, number, number];
  const tags = new Map(catalog.subtags.list().map((s) => [s.name, s]));
  [food, groceries, rent, salary] = ["外卖", "买菜", "房租", "基本工资"].map((name) => tags.get(name)!) as [Subtag, Subtag, Subtag, Subtag];
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
  const target = path.resolve(db.dataDir);
  if (path.dirname(target) !== path.resolve(tmpdir()) || !path.basename(target).startsWith("猪猪管家-m4-")) throw new Error("测试目录不匹配");
  rmSync(target, { recursive: true, force: true });
});

describe("AI 配置与密钥", () => {
  it("只公开掩码，区分保留、换钥和清除，重开后仍能使用原密钥", async () => {
    const p = ai.saveProfile(config);
    const cipher = () => db.query<{ api_key_encrypted: string }>("SELECT api_key_encrypted FROM ai_profiles")[0]!.api_key_encrypted;
    const original = cipher();
    expect(p).toMatchObject({ name: "家庭模型", model: "offline-model", base_url: "https://example.invalid/v1",
      is_active: true, hasApiKey: true, apiKeyMask: "sk-****1234" });
    expect(original).toBe(secrets.encrypt(testKey));
    expect(readFileSync(db.dbPath).includes(Buffer.from(testKey))).toBe(false);
    expect(ai.listProfiles()).toEqual([p]);
    for (const hidden of ["apiKey", "api_key_encrypted"]) expect(p).not.toHaveProperty(hidden);
    expect(JSON.stringify(p)).not.toContain(testKey);
    ai.saveProfile({ ...config, name: "改名", apiKey: undefined }, p.id);
    expect(cipher()).toBe(original);
    db.close(); await db.init();
    await ai.testConnection(p.id);
    expect(fetchMock.mock.calls[0]![0]).toBe("https://example.invalid/v1/chat/completions");
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get("Authorization")).toBe("Bearer " + testKey);
    expect(ai.saveProfile({ ...config, apiKey: "offline-replacement9876" }, p.id).apiKeyMask).toBe("****9876");
    expect(cipher()).not.toBe(original);
    expect(ai.saveProfile({ ...config, apiKey: "" }, p.id)).toMatchObject({ hasApiKey: false, apiKeyMask: "", is_active: true });
    expect(cipher()).toBe("");
    await ai.testConnection(p.id);
    expect(new Headers(fetchMock.mock.calls[1]![1]?.headers).has("Authorization")).toBe(false);
    expect(fetchMock.mock.calls[1]![1]?.method).toBe("POST");
    expect(payload()).toMatchObject({ model: "offline-model", max_tokens: 8, messages: [{ role: "user" }] });
  });

  it("新增、编辑、切换和删除后总有唯一默认模型，写入失败时保留旧默认项", () => {
    const first = ai.saveProfile(config), second = ai.saveProfile({ ...config, name: "本地" });
    const activeIds = () => ai.listProfiles().filter((p) => p.is_active).map((p) => p.id);
    expect(activeIds()).toEqual([first.id]);
    db.run(`CREATE TRIGGER fail_profile BEFORE INSERT ON ai_profiles WHEN NEW.name = '中断'
      BEGIN SELECT RAISE(ABORT, '模拟写入中断'); END`);
    expect(() => ai.saveProfile({ ...config, name: "中断", is_active: true })).toThrow(/中断/);
    expect(activeIds()).toEqual([first.id]);
    const third = ai.saveProfile({ ...config, name: "备用", is_active: true });
    expect(activeIds()).toEqual([third.id]);
    ai.saveProfile({ ...config, is_active: true }, second.id);
    expect(activeIds()).toEqual([second.id]);
    ai.saveProfile({ ...config, is_active: false }, second.id);
    expect(activeIds()).toEqual([first.id]);
    ai.setActiveProfile(second.id);
    ai.removeProfile(third.id);
    expect(activeIds()).toEqual([second.id]);
    ai.removeProfile(second.id);
    expect(activeIds()).toEqual([first.id]);
    expect(() => ai.setActiveProfile(second.id)).toThrow(/不存在/);
    ai.removeProfile(first.id);
    expect(ai.listProfiles()).toEqual([]);
  });

  it("无效预设、名称、地址或模型均不能写入", () => {
    for (const fields of [{ name: " " }, { model: "" }, { provider_preset: "invalid" },
      ...["relative/v1", "ftp://example.invalid", "http://", "https://name:pass@example.invalid", "https://example.invalid/?q=x"].map((base_url) => ({ base_url }))]) {
      expect(() => ai.saveProfile({ ...config, ...fields } as AiProfileInput)).toThrow();
    }
    expect(ai.listProfiles()).toEqual([]);
  });

  it("连通性失败给出中文原因，屏蔽服务端、网络和解析错误中回显的密钥", async () => {
    const p = ai.saveProfile(config);
    const cancel = vi.fn();
    const echoedBody = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode(testKey)); }, cancel,
    });
    const failures: [typeof fetch, RegExp][] = [
      [async () => new Response(echoedBody, { status: 401, statusText: testKey }), /401.*认证/],
      [() => { throw new Error(testKey); }, /网络/],
      [async () => new Response("invalid " + testKey), /JSON/],
      [async () => completion([{ type: "image", text: testKey }]), /文本回复/],
      [async () => completion("Bearer " + testKey), /认证信息/],
    ];
    for (const [mock, reason] of failures) {
      fetchMock.mockImplementationOnce(mock);
      const error = await ai.testConnection(p.id).then(() => "", (e: Error) => e.message);
      expect(error).toMatch(reason); expect(error).not.toContain(testKey);
    }
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("连通测试 20 秒、报告 90 秒超时会中止请求且不产生存档", async () => {
    const p = ai.saveProfile(config);
    vi.useFakeTimers();
    fetchMock.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(new Error(testKey)), { once: true });
    }));
    for (const [duration, call] of [[20_000, () => ai.testConnection(p.id)], [90_000, () => ai.generateReport(request(p.id))]] as const) {
      const check = expect(call()).rejects.toThrow("模型请求超时（" + duration / 1000 + " 秒）");
      const signal = fetchMock.mock.lastCall![1]!.signal!;
      await vi.advanceTimersByTimeAsync(duration - 1);
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await check;
      expect(signal.aborted).toBe(true);
    }
    expect(ai.listReports()).toEqual([]);
  });
});

describe("画像和报告", () => {
  it("单行画像可以从空值保存、清空字段并从磁盘读回", async () => {
    expect(ai.getHousehold()).toMatchObject({ id: 1, members_desc: "", city: "", savings_goal: "", extra_context: "" });
    expect(ai.saveHousehold({ ...home, city: " 苏州 " })).toMatchObject(home);
    const saved = ai.saveHousehold({ ...home, city: "" });
    db.close(); await db.init();
    expect(ai.getHousehold()).toEqual(saved);
    expect(db.query("SELECT id FROM household_profile")).toEqual([{ id: 1 }]);
  });

  it("按区间和成员冻结两级分类、笔数、预算与空月，发给模型的所有金额均带元单位", async () => {
    const p = ai.saveProfile(config);
    ai.saveHousehold(home);
    insertTransactions(db, [
      entry(food, a, "2024-02-14", 888888, "范围外"), entry(rent, family, "2024-02-20", 999999, "其他成员"),
      entry(food, a, "2024-02-15", 123456), entry(food, b, "2024-02-29", 300), entry(groceries, a, "2024-04-10", 50),
      entry(rent, b, "2024-04-05", 2050), entry(salary, a, "2024-04-01", 250000, "", "income"), entry(rent, b, "2024-04-11", 777777),
    ]);
    catalog.members.remove(b);
    const budgets = createBudgetService(db);
    budgets.save({ month: "DEFAULT", category_id: null, amount_cents: 200000 });
    budgets.save({ month: "DEFAULT", category_id: food.category_id, amount_cents: 120000 });
    budgets.save({ month: "2024-04", category_id: null, amount_cents: 5000 });
    fetchMock.mockResolvedValueOnce(completion([{ type: "text", text: "## 概览\n" }, { type: "image", text: "丢弃" }, { type: "text", text: "结余健康" }]));
    const report = await ai.generateReport(request(p.id));
    expect(report).toMatchObject({ profile_name: p.name, model_name: p.model, member_ids: [a, b], include_full_details: false,
      start_date: "2024-02-15", end_date: "2024-04-10", report_markdown: "## 概览\n结余健康" });
    const ctx = report.context_snapshot;
    expect(ctx.household).toEqual(home);
    expect(ctx.totals).toEqual({ income_cents: 250000, expense_cents: 125856, balance_cents: 124144, savingsRate: 124144 / 250000 });
    expect(ctx.expenseCategories).toMatchObject([
      { id: food.category_id, amount_cents: 123806, transactionCount: 3, byMember: [{ member_id: a, amount_cents: 123506 }, { member_id: b, amount_cents: 300 }] },
      { id: rent.category_id, amount_cents: 2050, byMember: [{ member_id: b, amount_cents: 2050 }] },
    ]);
    expect(ctx.expenseSubtags).toMatchObject([
      { id: food.id, category_id: food.category_id, transactionCount: 2, byMember: [{ member_id: a, amount_cents: 123456 }, { member_id: b, amount_cents: 300 }] },
      { id: rent.id, category_id: rent.category_id, amount_cents: 2050 }, { id: groceries.id, category_id: food.category_id, amount_cents: 50 },
    ]);
    expect(ctx.members.map((m) => [m.id, m.is_archived])).toEqual([[a, false], [b, true]]);
    expect(ctx.memberExpenses.map((m) => [m.member_id, m.amount_cents])).toEqual([[a, 123506], [b, 2350]]);
    expect(ctx.trend.map((m) => [m.month, m.expense_cents, m.income_cents])).toEqual([
      ["2024-02", 123756, 0], ["2024-03", 0, 0], ["2024-04", 2100, 250000],
    ]);
    expect(ctx.budgets).toMatchObject([
      { month: "2024-02", total: { amount_cents: 200000, spent_cents: 123756 }, categories: [{ category_name: "食物", remaining_cents: -3756 }] },
      { month: "2024-03", total: { spent_cents: 0 } }, { month: "2024-04", total: { amount_cents: 5000, spent_cents: 2100 } },
    ]);
    expect(ctx.largestTransactions.map((t) => t.amount_cents)).toEqual([123456, 2050, 300, 50]);
    expect(ctx).not.toHaveProperty("details");
    expect(ctx.detailsTruncated).toBe(false);
    const [system, prompt] = payload().messages;
    for (const section of ["收支总览", "子标签", "家庭成员消费对比", "高频", "下月可执行优化建议"]) expect(system!.content).toContain(section);
    for (const amount of ["1234.56 元", "1258.56 元", "2500.00 元", "1241.44 元", "0.00 元", "-37.56 元"]) expect(prompt!.content).toContain(amount);
    expect(prompt!.content).not.toMatch(/_cents|123456|范围外|其他成员|"details":/);
    expect(prompt!.content).not.toContain(testKey);
    expect(JSON.parse(db.query<{ snapshot: string }>("SELECT context_snapshot_json AS snapshot FROM ai_reports")[0]!.snapshot)).toEqual(ctx);
    db.close(); await db.init();
    expect(ai.getReport(report.id)).toEqual({ report, messages: [] });
    const { context_snapshot, report_markdown, ...summary } = report;
    expect(ai.listReports()).toEqual([summary]);
  });

  it("大额榜按金额取前 20 笔支出，完整明细含收入且只在第 501 笔匹配时截断", async () => {
    const p = ai.saveProfile(config);
    const dates = { startDate: "2024-03-01", endDate: "2024-03-15", memberIds: [a] };
    insertTransactions(db, [entry(food, a, "2024-03-01", 99999, "月初大额"), entry(salary, a, "2024-03-02", 999999, "仅明细收入", "income"),
      ...Array.from({ length: 498 }, (_, i) => entry(food, a, "2024-03-03", i + 1)),
      entry(rent, b, "2024-03-03", 888888), entry(rent, a, "2024-03-16", 777777)]);
    const summary = await ai.generateReport(request(p.id, dates));
    expect(summary.context_snapshot).not.toHaveProperty("details");
    expect(payload().messages[1]!.content).not.toContain("仅明细收入");
    const full = request(p.id, { ...dates, includeFullDetails: true });
    const exact = await ai.generateReport(full);
    expect(exact.context_snapshot.details).toHaveLength(500);
    expect(exact.context_snapshot.detailsTruncated).toBe(false);
    expect(exact.context_snapshot.trend).toHaveLength(1);
    expect(exact.context_snapshot.largestTransactions.map((t) => t.amount_cents)).toEqual([99999, ...Array.from({ length: 19 }, (_, i) => 498 - i)]);
    insertTransactions(db, [entry(food, a, "2024-03-15", 1)]);
    const capped = await ai.generateReport(full);
    expect(capped.context_snapshot.detailsTruncated).toBe(true);
    expect(capped.context_snapshot.details).toHaveLength(500);
    expect(capped.context_snapshot.details![0]!.date).toBe("2024-03-15");
    expect(payload().messages[1]!.content).toContain('"detailsTruncated":true');
    expect(payload().messages[1]!.content).toContain("仅明细收入");
    expect(ai.listReports().map((r) => r.id)).toEqual([capped.id, exact.id, summary.id]);
  });

  it("无效日期、反向区间、未知成员或配置均在发出请求前拒绝", async () => {
    const p = ai.saveProfile(config);
    for (const fields of [{ endDate: "2023-02-29" }, { startDate: "2024-04-11" }, { memberIds: [9999] }, { profileId: p.id + 1 }]) {
      await expect(ai.generateReport(request(p.id, fields))).rejects.toThrow();
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ai.listReports()).toEqual([]);
  });
});

describe("报告追问", () => {
  it("区分连通性和完整正文：模型明确截断报告或过滤追问时保留原档并支持重试", async () => {
    const p = ai.saveProfile(config);
    fetchMock.mockResolvedValueOnce(completion("OK", "length"));
    await ai.testConnection(p.id);
    fetchMock.mockResolvedValueOnce(completion("## 收支总览\n本月支出为", "length"));
    await expect(ai.generateReport(request(p.id))).rejects.toThrow(/已截断/);
    expect(ai.listReports()).toEqual([]);
    const report = await ai.generateReport(request(p.id));
    for (const [reason, error] of [["length", /已截断/], ["content_filter", /过滤/]] as const) {
      fetchMock.mockResolvedValueOnce(completion("要减少这部分", reason));
      await expect(ai.followUp(report.id, "怎样减少支出")).rejects.toThrow(error);
      expect(ai.getReport(report.id)).toEqual({ report, messages: [] });
    }
    fetchMock.mockResolvedValueOnce(completion("按周核对餐费。", "stop"));
    expect(await ai.followUp(report.id, "怎样减少支出")).toMatchObject([{ role: "user" }, { role: "assistant", content: "按周核对餐费。" }]);
  });

  it("换用当前默认配置，按冻结快照、原报告和历史顺序追问，失败可重试，删除只级联该报告", async () => {
    const p = ai.saveProfile(config);
    ai.saveHousehold(home);
    const tx = createTransactionService(db).save(entry(food, a, "2024-03-02", 9876, "原始账单"));
    const first = await ai.generateReport(request(p.id, { includeFullDetails: true }));
    const initial = payload().messages;
    const other = await ai.generateReport(request(p.id));
    ai.saveHousehold({ ...home, city: "另一城市" });
    createTransactionService(db).save({ ...tx, amount_cents: 1200, note: "后来的更正" }, tx.id);
    const local = ai.saveProfile({ ...config, name: "本地", base_url: "http://localhost:11434/v1/", model: "local",
      provider_preset: "ollama", apiKey: "", is_active: true });
    ai.removeProfile(p.id);
    await expect(ai.followUp(first.id, "  ")).rejects.toThrow(/内容/);
    fetchMock.mockResolvedValueOnce(completion("先从餐饮支出着手。"));
    const pair = await ai.followUp(first.id, "  怎样优化？  ");
    const question: ChatMessage = { role: "user", content: "怎样优化？" };
    const answer: ChatMessage = { role: "assistant", content: "先从餐饮支出着手。" };
    const base: ChatMessage[] = [...initial, { role: "assistant", content: first.report_markdown }];
    expect(payload().messages).toEqual([...base, question]);
    expect(payload().messages[1]!.content).toContain("98.76 元");
    expect(payload().messages[1]!.content).not.toMatch(/另一城市|后来的更正/);
    expect(fetchMock.mock.lastCall![0]).toBe("http://localhost:11434/v1/chat/completions");
    expect(new Headers(fetchMock.mock.lastCall![1]!.headers).has("Authorization")).toBe(false);
    expect(payload().model).toBe(local.model);
    expect(pair).toMatchObject([{ ...question, report_id: first.id }, { ...answer, report_id: first.id }]);
    fetchMock.mockResolvedValueOnce(new Response(testKey, { status: 503 }));
    await expect(ai.followUp(first.id, "再具体一点")).rejects.toThrow(/503/);
    const failedPayload = payload().messages;
    expect(failedPayload).toEqual([...base, question, answer, { role: "user", content: "再具体一点" }]);
    db.close(); await db.init();
    expect(ai.getReport(first.id).messages).toEqual(pair);
    fetchMock.mockResolvedValueOnce(completion("每周核对一次外卖笔数。"));
    const history = await ai.followUp(first.id, "再具体一点");
    expect(payload().messages).toEqual(failedPayload);
    expect(history).toMatchObject([...pair, { role: "user", content: "再具体一点" }, { role: "assistant", content: "每周核对一次外卖笔数。" }]);
    const independent = await ai.followUp(other.id, "另一份报告");
    ai.removeProfile(local.id);
    const calls = fetchMock.mock.calls.length;
    await expect(ai.followUp(first.id, "还有吗")).rejects.toThrow(/默认模型/);
    expect(fetchMock).toHaveBeenCalledTimes(calls);
    expect(ai.getReport(first.id).messages).toEqual(history);
    ai.removeReport(first.id);
    expect(() => ai.getReport(first.id)).toThrow(/不存在/);
    expect(db.query("SELECT id FROM ai_messages WHERE report_id = ?", [first.id])).toEqual([]);
    expect(ai.getReport(other.id).messages).toEqual(independent);
  });

  it("模型成功但第二条消息写入失败时，一起回滚用户问题并允许原样重试", async () => {
    const report = await ai.generateReport(request(ai.saveProfile(config).id));
    db.run(`CREATE TRIGGER interrupt_reply BEFORE INSERT ON ai_messages WHEN NEW.role = 'assistant'
      BEGIN SELECT RAISE(ABORT, '模拟保存失败'); END`);
    await expect(ai.followUp(report.id, "如何存钱")).rejects.toThrow(/保存失败/);
    expect(ai.getReport(report.id).messages).toEqual([]);
    db.run("DROP TRIGGER interrupt_reply");
    expect(await ai.followUp(report.id, "如何存钱")).toHaveLength(2);
    expect(payload(1).messages).toEqual(payload(2).messages);
  });

  it("同一报告只接受一个在途追问，等待中删除报告不会留下孤立消息", async () => {
    const report = await ai.generateReport(request(ai.saveProfile(config).id));
    let respond!: (r: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { respond = resolve; }));
    const first = ai.followUp(report.id, "先分析餐饮");
    await expect(ai.followUp(report.id, "再看住房")).rejects.toThrow(/仍在生成/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    ai.removeReport(report.id);
    respond(completion("答复"));
    await expect(first).rejects.toThrow(/已删除/);
    expect(db.getCounts()).toMatchObject({ aiMessages: 0, aiReports: 0 });
  });
});

it("报告和回复共用的 Markdown 阅读器能显示 GFM 表格、列表、引用并屏蔽原始 HTML 和远程图片", () => {
  const html = renderToStaticMarkup(createElement(ReportMarkdown, {
    children: "## 分析\n\n| 分类 | 金额 |\n| --- | --- |\n| 餐饮 | 12.00 元 |\n\n- 控制预算\n\n> 预算提醒\n\n<script>raw_secret()</script>\n\n![image](https://example.invalid/track)",
  }));
  for (const tag of ["<h2", "<table", "<li", "<blockquote"]) expect(html).toContain(tag);
  expect(html).not.toMatch(/<script|raw_secret|<img|example\.invalid/);
});
