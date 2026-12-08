import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFileAtomically } from "../src/main/atomicFile";
import { LedgerDatabase } from "../src/main/db/database";
import { registerLedgerIpc } from "../src/main/ipc/ledgerIpc";
import { SecretStore } from "../src/main/security/secretStore";
import { createAiService } from "../src/main/services/aiService";
import { createBackupService } from "../src/main/services/backupService";
import { createBudgetService } from "../src/main/services/budgetService";
import { createCatalogService } from "../src/main/services/catalogService";
import { createRecurringService } from "../src/main/services/recurringService";
import { createTransactionService, insertTransactions } from "../src/main/services/transactionService";
import type { AiProfileInput, BackupSnapshot, LedgerApi, TransactionFilter } from "../src/shared/types";
import { ledgerMethods } from "../src/shared/types";

const desktop = vi.hoisted(() => ({
  save: vi.fn(), open: vi.fn(), expose: vi.fn(), frame: {},
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
}));
vi.mock("electron", () => ({
  BrowserWindow: { getFocusedWindow: () => null }, dialog: { showSaveDialog: desktop.save, showOpenDialog: desktop.open },
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => desktop.handlers.set(channel, handler) },
  ipcRenderer: { invoke: async (channel: string, ...args: unknown[]) => desktop.handlers.get(channel)!(desktop.frame, ...args) },
  contextBridge: { exposeInMainWorld: desktop.expose },
}));

const sourceKey = "sk-offline-source1234";
const localKey = "sk-offline-local5678";
const secrets = new SecretStore({ isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s).reverse(), decryptString: (bytes) => Buffer.from(bytes).reverse().toString() });
const model: AiProfileInput = { name: "家庭模型", provider_preset: "custom", base_url: "https://example.invalid/v1",
  model: "offline-model", is_active: true, apiKey: sourceKey };
const reply = () => Response.json({ choices: [{ message: { content: "本月分析与建议" } }] });
const period = { startDate: "2024-02-01", endDate: "2024-02-29" };
let db: LedgerDatabase, backup: ReturnType<typeof createBackupService>, catalog: ReturnType<typeof createCatalogService>;
let ai: ReturnType<typeof createAiService>;

beforeEach(async () => {
  db = new LedgerDatabase({ dataDir: mkdtempSync(path.join(tmpdir(), "猪猪管家-m5-")) });
  await db.init();
  backup = createBackupService(db);
  catalog = createCatalogService(db);
  ai = createAiService(db, secrets, async () => reply());
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
  const target = path.resolve(db.dataDir);
  if (path.dirname(target) !== path.resolve(tmpdir()) || !path.basename(target).startsWith("猪猪管家-m5-")) throw new Error("测试目录不匹配");
  rmSync(target, { recursive: true, force: true });
});

function entry(tag: string, member_id = catalog.members.list()[0]!.id) {
  const subtag = catalog.subtags.list().find((s) => s.name === tag)!;
  const category = catalog.categories.list().find((c) => c.id === subtag.category_id)!;
  return { type: category.type, category_id: category.id, subtag_id: subtag.id, member_id,
    note: "", amount_cents: 10, date: "2024-02-29", recurring_template_id: null, recurring_period: null };
}

async function fillLedger() {
  const member = catalog.members.save({ name: "小周", color: "#258255", sort_order: 10 });
  const category = catalog.categories.save({ name: "养宠", type: "expense", color: "#884411", sort_order: 12 });
  catalog.subtags.save({ category_id: category.id, name: "猫粮", sort_order: 0 });
  const expense = { ...entry("猫粮", member.id), amount_cents: 12850, note: "每月配送" };
  const recurring = createRecurringService(db);
  const template = recurring.save({ ...expense, name: "猫粮订阅", day_of_month: 31, start_month: "2024-02", auto_generate: true, is_active: true });
  recurring.runAutoGeneration("2024-02-29");
  recurring.record(template.id, "2024-02-20");
  createTransactionService(db).save({ ...entry("基本工资"), amount_cents: 600000 });
  const budgets = createBudgetService(db);
  budgets.save({ month: "DEFAULT", category_id: null, amount_cents: 150000 });
  budgets.save({ month: "2024-02", category_id: category.id, amount_cents: 20000 });
  ai.saveHousehold({ members_desc: "两人一猫", city: "苏州", savings_goal: "旅行", extra_context: "按月记账" });
  const p = ai.saveProfile(model);
  const other = ai.saveProfile({ ...model, model: "另一个模型", is_active: false, apiKey: "offline-secondary" });
  const request = { ...period, profileId: p.id, memberIds: [member.id], includeFullDetails: true };
  const report = await ai.generateReport(request);
  await ai.followUp(report.id, "猫粮预算执行如何？");
  catalog.members.remove(member.id);
  return { p, other, report, member, template, request };
}

describe("CSV 账单", () => {
  const header = "\uFEFF日期,类型,大类,子标签,家庭成员,金额(元),备注\r\n";

  it("写入 BOM、中文表头和精确的两位元金额，逐字段处理逗号、引号及各种换行", () => {
    const member = catalog.members.save({ name: '小"周', color: "#558833", sort_order: 12 });
    const category = catalog.categories.save({ type: "expense", name: "食,物", color: "#118822", sort_order: 12 });
    catalog.subtags.save({ category_id: category.id, name: "买\r菜", sort_order: 0 });
    insertTransactions(db, [
      { ...entry("买\r菜", member.id), note: '两份,"少辣"\r\n自取\n谢谢', amount_cents: 1 },
      { ...entry("基本工资"), amount_cents: Number.MAX_SAFE_INTEGER },
      { ...entry("外卖"), date: "2024-02-01", amount_cents: 2900 },
    ]);
    expect(backup.buildTransactionsCsv({})).toBe(header +
      '2024-02-29,收入,工资薪金,基本工资,成员A,90071992547409.91,\r\n' +
      '2024-02-29,支出,"食,物","买\r菜","小""周",0.01,"两份,""少辣""\r\n自取\n谢谢"\r\n' +
      '2024-02-01,支出,食物,外卖,成员A,29.00,\r\n');
  });

  it("按当前组合筛选导出跨页的全部记录，含边界日期与归档成员，无匹配时只保留表头", () => {
    const food = entry("外卖");
    const matches = Array.from({ length: 25 }, (_, i) => ({ ...food, date: i ? "2024-02-29" : "2024-02-01", note: "订餐" + i }));
    insertTransactions(db, [...matches, { ...food, note: "水果" }, { ...food, note: "订餐", date: "2024-03-01" },
      { ...entry("买菜"), note: "订餐" }, { ...entry("外卖", catalog.members.list()[1]!.id), note: "订餐" },
      { ...entry("基本工资"), note: "订餐" }]);
    catalog.members.remove(food.member_id);
    const filter: TransactionFilter = { ...period, type: "expense", categoryId: food.category_id,
      subtagId: food.subtag_id, memberIds: [food.member_id], keyword: "订餐" };
    const lines = backup.buildTransactionsCsv(filter).slice(header.length).trimEnd().split("\r\n");
    expect(lines.map((line) => line.split(",").at(-1))).toEqual(matches.reverse().map((row) => row.note));
    expect(backup.buildTransactionsCsv({ ...filter, keyword: "不存在的账单" })).toBe(header);
  });
});

describe("全量备份与恢复", () => {
  it("导出全部业务表及历史快照，仅包含公开配置字段，序列化后无密钥、密文及掩码", async () => {
    const { report, p, member } = await fillLedger();
    const snapshot = backup.createBackupSnapshot();
    expect(snapshot.schemaVersion).toBe(4);
    expect(new Date(snapshot.exportedAt).toISOString()).toBe(snapshot.exportedAt);
    expect(Object.keys(snapshot.data).sort()).toEqual(["ai_messages", "ai_profiles", "ai_reports", "budgets",
      "calendar_overrides", "categories", "commute_occurrences", "commute_rules", "food_categories", "household_profile",
      "inventory_batches", "inventory_movements", "members", "mortgage_payments", "mortgage_plans", "mortgage_prepayments",
      "provident_fund_accounts", "provident_fund_records", "recurring_templates", "storage_zones", "subtags", "transactions"]);
    expect(snapshot.data.members.find((m) => m.id === member.id)?.is_archived).toBe(true);
    expect(snapshot.data.ai_reports).toEqual([report]);
    expect(snapshot.data.ai_messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(Object.keys(snapshot.data.ai_profiles[0]!).sort()).toEqual(["base_url", "created_at", "id", "is_active",
      "model", "name", "provider_preset", "updated_at"]);
    const json = JSON.stringify(snapshot);
    for (const secret of [sourceKey, secrets.encrypt(sourceKey), p.apiKeyMask, "offline-secondary", secrets.encrypt("offline-secondary"),
      "api_key_encrypted", "apiKey", "hasApiKey"]) expect(json).not.toContain(secret);
  });

  it("按外键和确切 ID 恢复各表，保留匹配的本机密文，安全副本逐字节相同，重开后继续分配新编号", async () => {
    const { p, other, member, template, report } = await fillLedger();
    const snapshot = backup.createBackupSnapshot();
    const restoredProfile = snapshot.data.ai_profiles.find((row) => row.id === p.id)!;
    restoredProfile.id += 90;
    snapshot.data.ai_profiles.sort((a, b) => a.id - b.id);
    ai.saveProfile({ ...model, apiKey: localKey }, p.id);
    ai.saveProfile({ ...model, base_url: "https://other.invalid/v1", model: other.model, is_active: false }, other.id);
    catalog.members.save({ name: "仅在原账本", color: "#119922", sort_order: 14 });
    ai.removeReport(report.id);
    const original = readFileSync(db.dbPath);
    const expected = structuredClone(snapshot.data);
    for (const profile of snapshot.data.ai_profiles) Object.assign(profile, {
      apiKey: "offline-injected", api_key_encrypted: "offline-injected-cipher", apiKeyMask: "****fake", hasApiKey: true,
    });
    Object.assign(snapshot.data.ai_reports[0]!.context_snapshot.household, { apiKey: "offline-injected" });
    const { safetyCopyPath } = backup.restoreBackupSnapshot(JSON.parse(JSON.stringify(snapshot)));
    expect(path.dirname(safetyCopyPath)).toBe(db.dataDir);
    expect(path.basename(safetyCopyPath)).toMatch(/^ledger\.pre-restore\.\d{8}-\d{6}-\d{3}\.sqlite$/);
    expect(readFileSync(safetyCopyPath)).toEqual(original);
    db.close();
    await db.init();
    expect(backup.createBackupSnapshot().data).toEqual(expected);
    expect(db.query("PRAGMA foreign_key_check")).toEqual([]);
    expect(db.query("PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
    expect(db.query("SELECT id, api_key_encrypted FROM ai_profiles ORDER BY id")).toEqual([
      { id: other.id, api_key_encrypted: "" }, { id: restoredProfile.id, api_key_encrypted: secrets.encrypt(localKey) },
    ]);
    expect(ai.getReport(report.id).report.context_snapshot.members[0]?.id).toBe(member.id);
    expect(expected.transactions.filter((t) => t.recurring_template_id === template.id)).toHaveLength(2);
    for (const [table, rows] of Object.entries(expected)) {
      if (!Array.isArray(rows)) continue;
      const sequence = db.query("SELECT seq FROM sqlite_sequence WHERE name = ?", [table]);
      if (table === "calendar_overrides" || !rows.length) expect(sequence, table).toEqual([]);
      else expect(sequence, table).toEqual([{ seq: Math.max(...rows.map((r: { id: number }) => r.id)) }]);
    }
    const inserted = createTransactionService(db).save(entry("外卖"));
    expect(inserted.id).toBe(Math.max(...expected.transactions.map((t) => t.id)) + 1);
    expect(catalog.members.save({ name: "新成员", color: "#118833", sort_order: 3 }).id).toBe(member.id + 1);
  });

  it("损坏的结构、类型、关联或历史上下文均在发布前拒绝，原文件和内存数据保持一致", async () => {
    await fillLedger();
    const initial = backup.createBackupSnapshot();
    const bytes = readFileSync(db.dbPath);
    const cases: [string, (data: BackupSnapshot["data"]) => void][] = [
      ["缺表", (d) => { Reflect.deleteProperty(d, "budgets"); }],
      ["数组形状", (d) => { Object.assign(d, { categories: {} }); }],
      ["归档状态类型", (d) => { Object.assign(d.members[0]!, { is_archived: 1 }); }],
      ["重复编号", (d) => { d.members.push(d.members[0]!); }],
      ["子标签大类", (d) => { d.subtags[0]!.category_id = 880; }],
      ["非法日", (d) => { d.transactions[0]!.date = "2024-02-30"; }],
      ["非整数分", (d) => { d.transactions[0]!.amount_cents = 1.5; }],
      ["零预算", (d) => { d.budgets[0]!.amount_cents = 0; }],
      ["模板金额溢出", (d) => { d.recurring_templates[0]!.amount_cents = Number.MAX_SAFE_INTEGER + 1; }],
      ["流水成员引用", (d) => { d.transactions[0]!.member_id = 880; }],
      ["流水子标签归属", (d) => { d.transactions[0]!.subtag_id = d.subtags[0]!.id; }],
      ["流水收支类型", (d) => { d.transactions[0]!.type = "income"; }],
      ["流水模板引用", (d) => { d.transactions[0]!.recurring_template_id = 880; }],
      ["模板收支类型", (d) => { d.recurring_templates[0]!.type = "income"; }],
      ["模板成员引用", (d) => { d.recurring_templates[0]!.member_id = 880; }],
      ["无效起始月", (d) => { d.recurring_templates[0]!.start_month = "2024-13"; }],
      ["无效记账日", (d) => { d.recurring_templates[0]!.day_of_month = 32; }],
      ["收入分类预算", (d) => { d.budgets[0]!.category_id = d.categories.find((c) => c.type === "income")!.id; }],
      ["重复预算范围", (d) => { d.budgets.push({ ...d.budgets[0]!, id: 880 }); }],
      ["画像单行", (d) => { Object.assign(d, { household_profile: [d.household_profile] }); }],
      ["画像编号", (d) => { Object.assign(d.household_profile, { id: 2 }); }],
      ["多个默认配置", (d) => { d.ai_profiles.forEach((p) => { p.is_active = true; }); }],
      ["模型预设", (d) => { Object.assign(d.ai_profiles[0]!, { provider_preset: "unknown" }); }],
      ["报告区间", (d) => { d.ai_reports[0]!.end_date = "2020-01-01"; }],
      ["单选报告混入未选成员", (d) => { d.ai_reports[0]!.context_snapshot.members.push(d.members[0]!); }],
      ["汇总混入其他成员", (d) => { d.ai_reports[0]!.context_snapshot.expenseCategories[0]!.byMember[0]!.member_id = d.members[0]!.id; }],
      ["明细混入其他成员", (d) => { d.ai_reports[0]!.context_snapshot.details![0]!.member_id = d.members[0]!.id; }],
      ["明细超出报告区间", (d) => { d.ai_reports[0]!.context_snapshot.details![0]!.date = "2024-03-01"; }],
      ["汇总附带超过 20 笔大额支出", (d) => {
        const ctx = d.ai_reports[0]!.context_snapshot;
        ctx.largestTransactions = Array(21).fill(ctx.largestTransactions[0]);
      }],
      ["超过 500 笔明细", (d) => {
        const ctx = d.ai_reports[0]!.context_snapshot;
        ctx.details = Array(501).fill(ctx.details![0]);
      }],
      ["冻结的成员金额", (d) => { Object.assign(d.ai_reports[0]!.context_snapshot.memberExpenses[0]!, { amount_cents: "12" }); }],
      ["冻结的预算结构", (d) => { Object.assign(d.ai_reports[0]!.context_snapshot.budgets[0]!, { categories: null }); }],
      ["冻结的明细", (d) => { d.ai_reports[0]!.context_snapshot.details![0]!.date = "2023-02-29"; }],
      ["快照缺少汇总", (d) => { Reflect.deleteProperty(d.ai_reports[0]!.context_snapshot, "totals"); }],
      ["消息报告引用", (d) => { d.ai_messages[0]!.report_id = 880; }],
      ["消息角色", (d) => { Object.assign(d.ai_messages[0]!, { role: "system" }); }],
    ];
    for (const [label, corrupt] of cases) {
      const snapshot = structuredClone(initial);
      corrupt(snapshot.data);
      expect(() => backup.restoreBackupSnapshot(snapshot), label).toThrow(/备份无效/);
    }
    for (const raw of [null, "损坏", { ...initial, schemaVersion: 5 }, { ...initial, exportedAt: "2023-02-29T00:00:00Z" }]) {
      expect(() => backup.restoreBackupSnapshot(raw)).toThrow(/备份无效/);
    }
    expect(backup.createBackupSnapshot().data).toEqual(initial.data);
    expect(readFileSync(db.dbPath)).toEqual(bytes);
    expect(readdirSync(db.dataDir)).toEqual(["ledger.sqlite"]);
  });

  it("同一配置有多个本机密钥时依原编号保留，编号无法区分账号时要求重新填钥", () => {
    const first = ai.saveProfile(model);
    const second = ai.saveProfile({ ...model, is_active: false, apiKey: localKey });
    const snapshot = backup.createBackupSnapshot();
    const keys = () => db.query("SELECT id, api_key_encrypted FROM ai_profiles ORDER BY id");
    backup.restoreBackupSnapshot(snapshot);
    expect(keys()).toEqual([{ id: first.id, api_key_encrypted: secrets.encrypt(sourceKey) },
      { id: second.id, api_key_encrypted: secrets.encrypt(localKey) }]);
    snapshot.data.ai_profiles.forEach((p) => { p.id += 20; });
    backup.restoreBackupSnapshot(snapshot);
    expect(keys()).toEqual([{ id: first.id + 20, api_key_encrypted: "" }, { id: second.id + 20, api_key_encrypted: "" }]);
  });

  it("可恢复旧版已清空的名册，历史报告继续使用生成时的成员范围", async () => {
    const historical = catalog.members.list()[0]!;
    const profile = ai.saveProfile(model);
    const report = await ai.generateReport({ ...period, profileId: profile.id, memberIds: [historical.id], includeFullDetails: false });
    db.run("DELETE FROM members");
    const snapshot = backup.createBackupSnapshot();
    catalog.members.save({ name: "临时成员", color: "#226655", sort_order: 0 });
    backup.restoreBackupSnapshot(snapshot);
    expect(catalog.members.list()).toEqual([]);
    expect(ai.getReport(report.id).report.context_snapshot.members).toEqual([historical]);
    expect((await ai.followUp(report.id, "回顾当时的收支")).map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("同毫秒内的两次恢复各自保留副本，落盘失败时仍可使用原账本", () => {
    const snapshot = backup.createBackupSnapshot();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2024-02-29T08:00:00.123Z"));
    const first = backup.restoreBackupSnapshot(snapshot);
    catalog.members.save({ name: "第二份保护副本", color: "#559933", sort_order: 6 });
    const second = backup.restoreBackupSnapshot(snapshot);
    expect(first.safetyCopyPath).not.toBe(second.safetyCopyPath);
    expect(readFileSync(first.safetyCopyPath)).not.toEqual(readFileSync(second.safetyCopyPath));
    const before = readFileSync(db.dbPath);
    mkdirSync(db.dbPath + ".tmp");
    snapshot.data.household_profile.city = "计划恢复的城市";
    expect(() => backup.restoreBackupSnapshot(snapshot)).toThrow();
    expect(db.ready).toBe(true);
    expect(ai.getHousehold().city).toBe("");
    expect(readFileSync(db.dbPath)).toEqual(before);
  });

  it("最终重命名失败会移除已写好的临时账本", () => {
    const destination = path.join(db.dataDir, "无法替换的目标");
    mkdirSync(destination);
    const temporary = destination + ".tmp";
    expect(() => writeFileAtomically(destination, readFileSync(db.dbPath), temporary)).toThrow();
    expect(existsSync(temporary)).toBe(false);
    expect(readdirSync(destination)).toEqual([]);
  });

  it("恢复后丢弃旧账本在途的报告和追问，即使新账本复用了相同报告编号", async () => {
    const { report, request } = await fillLedger();
    const snapshot = backup.createBackupSnapshot();
    snapshot.data.ai_reports[0]!.report_markdown = "换入的历史报告";
    const responses: ((r: Response) => void)[] = [];
    const delayed = createAiService(db, secrets, () => new Promise<Response>((resolve) => responses.push(resolve)));
    const oldReport = expect(delayed.generateReport(request)).rejects.toThrow(/已从备份恢复/);
    const oldTurn = expect(delayed.followUp(report.id, "旧账本问题")).rejects.toThrow(/已从备份恢复/);
    backup.restoreBackupSnapshot(snapshot);
    const newTurn = delayed.followUp(report.id, "新账本问题");
    for (const respond of responses) respond(reply());
    await Promise.all([oldReport, oldTurn, newTurn]);
    expect(ai.listReports()).toHaveLength(1);
    const saved = ai.getReport(report.id);
    expect(saved.report.report_markdown).toBe("换入的历史报告");
    expect(saved.messages.map((m) => m.content)).toEqual([...snapshot.data.ai_messages.map((m) => m.content), "新账本问题", "本月分析与建议"]);
  });
});

it("从 preload 白名单经主进程完成三个文件对话框操作，取消静默，坏 JSON 不写库", async () => {
  registerLedgerIpc(db, createRecurringService(db), ai, (event) => event === desktop.frame);
  await import("../src/preload/index");
  const [world, api] = desktop.expose.mock.lastCall as [string, LedgerApi];
  expect(world).toBe("ledgerApi");
  for (const name of ["transactions:exportCsv", "backup:export", "backup:restore"]) {
    expect(() => desktop.handlers.get(name)!({})).toThrow(/只接受本地应用/);
  }
  desktop.save.mockResolvedValue({ canceled: true });
  desktop.open.mockResolvedValue({ canceled: true, filePaths: [] });
  expect(await api.transactions.exportCsv({})).toBeNull();
  expect(await api.backup.export()).toBeNull();
  expect(await api.backup.restore()).toBeNull();
  const csv = path.join(db.dataDir, "家用账单.csv");
  const json = path.join(db.dataDir, "账本备份.json");
  desktop.save.mockResolvedValueOnce({ canceled: false, filePath: csv }).mockResolvedValueOnce({ canceled: false, filePath: json });
  expect(await api.transactions.exportCsv({})).toBe(csv);
  expect(readFileSync(csv).subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  expect(desktop.save.mock.lastCall![0]).toMatchObject({ defaultPath: expect.stringMatching(/^猪猪管家账单-\d{8}\.csv$/),
    filters: [{ extensions: ["csv"] }] });
  expect(await api.backup.export()).toBe(json);
  expect(readFileSync(json, "utf8")).toContain('\n  "schemaVersion": 4');
  expect(desktop.save.mock.lastCall![0]).toMatchObject({ defaultPath: expect.stringMatching(/^猪猪管家备份-\d{8}\.json$/),
    filters: [{ extensions: ["json"] }] });
  desktop.open.mockResolvedValue({ canceled: false, filePaths: [json] });
  createTransactionService(db).save(entry("外卖"));
  const restored = await api.backup.restore();
  expect(path.dirname(restored!.safetyCopyPath)).toBe(db.dataDir);
  expect(db.getCounts().transactions).toBe(0);
  const before = readFileSync(db.dbPath);
  writeFileSync(json, '{"data":');
  await expect(api.backup.restore()).rejects.toThrow(/不是有效的 UTF-8 JSON/);
  const malformed = Buffer.from(JSON.stringify(backup.createBackupSnapshot()).replace("成员A", "INVALID_BYTE"), "utf8");
  malformed[malformed.indexOf("INVALID_BYTE")] = 0xff;
  writeFileSync(json, malformed);
  await expect(api.backup.restore()).rejects.toThrow(/不是有效的 UTF-8 JSON/);
  expect(readFileSync(db.dbPath)).toEqual(before);
  expect(desktop.open.mock.lastCall![0]).toMatchObject({ properties: ["openFile"], filters: [{ extensions: ["json"] }] });
  expect(readdirSync(db.dataDir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

it("库存白名单只接受应用窗口，从记账入口入库、分区查询、取用并生成建议", async () => {
  registerLedgerIpc(db, createRecurringService(db), ai, (event) => event === desktop.frame);
  await import("../src/preload/index");
  const [, api] = desktop.expose.mock.lastCall as [string, LedgerApi];
  expect(Object.keys(api.inventory).sort()).toEqual([...ledgerMethods.inventory].sort());
  expect(Object.keys(api.mortgage).sort()).toEqual([...ledgerMethods.mortgage].sort());
  expect(await api.mortgage.listPlans()).toEqual([]);
  expect(api.ai).not.toHaveProperty("completeWithProfile");
  for (const channel of [...ledgerMethods.inventory.map((m) => "inventory:" + m),
    ...ledgerMethods.mortgage.map((m) => "mortgage:" + m), "transactions:saveWithInventory"]) {
    expect(() => desktop.handlers.get(channel)!({})).toThrow(/只接受本地应用/);
  }
  const [zone] = await api.inventory.listZones();
  const [category] = await api.inventory.listFoodCategories();
  const { batches, transaction } = await api.transactions.saveWithInventory({ transaction: entry("买菜"),
    items: [{ name: "土豆", zone_id: zone!.id, food_category_id: category!.id, inbound_date: "2024-02-29", weight_g: 500 }] });
  expect(await api.inventory.listBatches({ zoneId: zone!.id })).toMatchObject([{ id: batches[0]!.id, transaction_id: transaction.id }]);
  await api.inventory.consume(batches[0]!.id, { weight_g: 50 });
  expect(await api.inventory.summary()).toMatchObject({ activeCount: 1, totalActiveWeightG: 450, consumedWeightG: 50 });
  await api.ai.saveProfile(model);
  expect(await api.inventory.generateAiAdvice()).toMatchObject({ markdown: "本月分析与建议", profileName: model.name, itemCount: 1 });
});
