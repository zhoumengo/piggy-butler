import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LedgerDatabase } from "../src/main/db/database";
import { maskApiKey, SecretStore, type CryptoAdapter } from "../src/main/security/secretStore";
import { clampDayOfMonth, getPresetRange, isValidDate, isValidMonth, localDate } from "../src/shared/date";
import { formatCents, parseYuanToCents } from "../src/shared/money";
import { aiProviderPresets } from "../src/shared/presets";

describe("账本迁移与原子持久化", () => {
  let directory: string;
  let db: LedgerDatabase;
  beforeEach(async () => {
    directory = mkdtempSync(path.join(tmpdir(), "猪猪管家-m1-"));
    db = new LedgerDatabase({ dataDir: directory });
    await db.init();
  });
  afterEach(() => {
    db.close();
    vi.unstubAllEnvs();
    const target = path.resolve(directory);
    if (path.dirname(target) !== path.resolve(tmpdir()) || !path.basename(target).startsWith("猪猪管家-m1-")) {
      throw new Error("测试目录不匹配");
    }
    rmSync(target, { recursive: true, force: true });
  });

  it("创建完整 schema、索引、按序种子和单行家庭画像", () => {
    expect(db.ready).toBe(true);
    expect(db.dbPath).toBe(path.join(directory, "ledger.sqlite"));
    expect(db.query("SELECT version FROM schema_migrations ORDER BY version")).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }]);
    const tables = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
    expect(tables.map((row) => row.name)).toEqual([
      "ai_messages", "ai_profiles", "ai_reports", "budgets", "calendar_overrides", "categories", "commute_occurrences", "commute_rules",
      "food_categories", "household_profile", "inventory_batches", "inventory_movements",
      "members", "mortgage_payments", "mortgage_plans", "mortgage_prepayments", "provident_fund_accounts", "provident_fund_records",
      "recurring_templates", "schema_migrations", "storage_zones", "subtags", "transactions",
    ]);
    expect(db.query("SELECT name FROM sqlite_master WHERE name LIKE 'idx_%' ORDER BY name").map((row) => row.name)).toEqual([
      "idx_budgets_month_cat", "idx_commute_occurrences_date", "idx_fund_contribution_month", "idx_fund_records_account_month",
      "idx_fund_records_mortgage", "idx_inventory_batches_category", "idx_inventory_batches_source",
      "idx_inventory_batches_transaction", "idx_inventory_batches_zone", "idx_inventory_movements_batch", "idx_inventory_movements_date",
      "idx_inventory_movements_zone", "idx_mortgage_payments_transaction", "idx_mortgage_prepayments_month",
      "idx_mortgage_prepayments_transaction", "idx_transactions_category_subtag", "idx_transactions_date", "idx_transactions_member",
      "idx_transactions_recurring_period", "idx_transactions_type_date",
    ]);
    expect(db.getCounts()).toEqual({
      members: 3, categories: 13, subtags: 43, transactions: 0, recurringTemplates: 0, budgets: 0,
      aiProfiles: 0, aiReports: 0, aiMessages: 0,
    });
    expect(db.query("SELECT name, color FROM members ORDER BY sort_order")).toEqual([
      { name: "成员A", color: "#2563EB" }, { name: "成员B", color: "#F59E0B" }, { name: "家庭共用", color: "#10B981" },
    ]);
    expect(db.query("SELECT type, count(*) AS n FROM categories GROUP BY type ORDER BY type")).toEqual([
      { type: "expense", n: 9 }, { type: "income", n: 4 },
    ]);
    expect(db.query(`SELECT c.name FROM subtags s JOIN categories c ON c.id = s.category_id
      WHERE s.name = '红包礼金' ORDER BY c.type`)).toEqual([{ name: "人情往来" }, { name: "其他收入" }]);
    expect(db.query("SELECT * FROM household_profile")).toEqual([
      { id: 1, members_desc: "", city: "", savings_goal: "", extra_context: "", updated_at: expect.stringMatching(/^\d{4}-/) },
    ]);
  });

  it("按环境目录重开，保留用户修改和已清空的种子表", async () => {
    db.run("UPDATE categories SET name = '餐食' WHERE name = '食物'");
    db.run("DELETE FROM members");
    db.close();
    vi.stubEnv("PIGGY_BUTLER_DATA_DIR", directory);
    db = new LedgerDatabase();
    await db.init();
    await db.init();
    expect(db.getCounts()).toMatchObject({ members: 0, categories: 13, subtags: 43 });
    expect(db.query("SELECT name FROM categories WHERE name IN ('餐食', '食物')")).toEqual([{ name: "餐食" }]);
    expect(db.query("SELECT version FROM schema_migrations ORDER BY version")).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }]);
    expect(db.query("SELECT id FROM household_profile")).toEqual([{ id: 1 }]);
  });

  it("临时文件写入失败时保留原有账本，重试后立即能从磁盘读回", async () => {
    const original = readFileSync(db.dbPath);
    const temp = db.dbPath + ".tmp";
    mkdirSync(temp);
    const insert = "INSERT INTO members (name, color) VALUES ('小林', '#14785a')";
    expect(() => db.run(insert)).toThrow();
    expect(readFileSync(db.dbPath)).toEqual(original);
    expect(db.getCounts().members).toBe(3);
    expect(db.query("PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
    rmdirSync(temp);
    db.run(insert);
    expect(existsSync(temp)).toBe(false);
    const reader = new LedgerDatabase({ dataDir: directory });
    try {
      await reader.init();
      expect(reader.query("SELECT name FROM members WHERE name = '小林'")).toEqual([{ name: "小林" }]);
    } finally { reader.close(); }
  });

  it("拒绝只读入口写入和部分失败的多语句写入", () => {
    expect(() => db.query("DELETE FROM members")).toThrow(/readonly/i);
    const duplicate = "INSERT INTO members (name, color) VALUES ('成员B', '#000000')";
    expect(() => db.run("UPDATE members SET name = '已更名' WHERE name = '成员A';" + duplicate)).toThrow(/UNIQUE/);
    expect(() => db.run("UPDATE members SET name = ? WHERE name = '成员A';" + duplicate, ["已更名"])).toThrow(/一条 SQL/);
    expect(() => db.run("UPDATE members SET name = :name WHERE name = '成员A';" + duplicate, { ":name": "已更名" })).toThrow(/UNIQUE/);
    expect(db.query("SELECT name FROM members ORDER BY sort_order").map((row) => row.name)).toEqual(["成员A", "成员B", "家庭共用"]);
    expect(() => db.query("SELECT 1; SELECT 2")).toThrow(/一条 SQL/);
    expect(db.query("SELECT ';' AS value; -- 单条查询")).toEqual([{ value: ";" }]);
  });

  it("具名参数批量写入逐句生效并一起落盘", async () => {
    db.run(`UPDATE members SET name = :newA WHERE name = '成员A';
      UPDATE members SET name = :newB WHERE name = '成员B'`, { ":newA": "阿宁", ":newB": "小林" });
    db.close();
    await db.init();
    expect(db.query("SELECT name FROM members ORDER BY sort_order").map((row) => row.name)).toEqual(["阿宁", "小林", "家庭共用"]);
  });

  it("数据目录离线时拒绝写入并关闭连接", () => {
    unlinkSync(db.dbPath);
    rmdirSync(directory);
    expect(() => db.run("UPDATE members SET name = '小林' WHERE name = '成员A'")).toThrow();
    expect(db.ready).toBe(false);
    expect(existsSync(directory)).toBe(false);
  });

  it("靠数据库约束同时保护流水、模板和已被引用的分类", async () => {
    const fields = "type, amount_cents, category_id, subtag_id, member_id, created_at, updated_at";
    const tx = `INSERT INTO transactions (${fields}, date) VALUES (?, ?, ?, ?, ?, 'now', 'now', ?)`;
    const template = `INSERT INTO recurring_templates (${fields}, name, start_month, day_of_month)
      VALUES (?, ?, ?, ?, ?, 'now', 'now', '房租', '2024-02', ?)`;
    const ids = db.query(`SELECT c.id AS category, s.id AS tag, (SELECT id FROM members WHERE name = '成员A') AS member
      FROM categories c JOIN subtags s ON s.category_id = c.id WHERE s.name = '房租'`)[0]!;
    const other = db.query("SELECT id FROM subtags WHERE name = '外卖'")[0]!.id!;
    const valid = ["expense", 5200, ids.category!, ids.tag!, ids.member!];
    db.run(tx, [...valid, "2024-02-29"]);
    db.run(template, [...valid, 31]);
    expect(db.query("PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
    for (const [sql, last] of [[tx, "2024-02-29"], [template, 31]] as const) {
      expect(() => db.run(sql, ["expense", 100, ids.category!, other, ids.member!, last])).toThrow(/FOREIGN KEY/);
      expect(() => db.run(sql, ["income", 100, ids.category!, ids.tag!, ids.member!, last])).toThrow(/FOREIGN KEY/);
      expect(() => db.run(sql, ["expense", 100, ids.category!, ids.tag!, -1, last])).toThrow(/FOREIGN KEY/);
      expect(() => db.run(sql, ["expense", 1.5, ids.category!, ids.tag!, ids.member!, last])).toThrow(/CHECK/);
    }
    expect(() => db.run(tx, [...valid, "2024-02-30"])).toThrow(/CHECK/);
    expect(() => db.run(template, [...valid, 32])).toThrow(/CHECK/);
    expect(() => db.run("UPDATE categories SET type = 'income' WHERE id = ?", [ids.category!])).toThrow(/FOREIGN KEY/);
    db.close();
    await db.init();
    expect(() => db.run("DELETE FROM members WHERE id = ?", [ids.member!])).toThrow(/FOREIGN KEY/);
    expect(db.getCounts()).toMatchObject({ transactions: 1, recurringTemplates: 1 });
  });

  it("按月份唯一约束总预算及分类预算，区分默认预算和指定月份", () => {
    const insert = "INSERT INTO budgets (month, category_id, amount_cents) VALUES (?, ?, 18000)";
    const food = db.query("SELECT id FROM categories WHERE name = '食物'")[0]!.id!;
    const salary = db.query("SELECT id FROM categories WHERE name = '工资薪金'")[0]!.id!;
    db.run(insert, ["DEFAULT", null]);
    db.run(insert, ["2026-02", null]);
    db.run(insert, ["2026-02", food]);
    for (const category of [null, food]) expect(() => db.run(insert, ["2026-02", category])).toThrow(/UNIQUE/);
    expect(() => db.run(insert, ["2026-02", salary])).toThrow(/支出/);
    expect(() => db.run("UPDATE categories SET type = 'income' WHERE id = ?", [food])).toThrow(/支出/);
    expect(db.getCounts().budgets).toBe(3);
  });

  it("自动账单按模板和月份防重，手动记入可重复且删除模板保留流水", () => {
    db.run(`INSERT INTO recurring_templates (name, type, amount_cents, category_id, subtag_id, member_id,
      day_of_month, start_month, created_at, updated_at) SELECT '餐费', 'expense', 1500, s.category_id, s.id, m.id,
      31, '2024-02', 'now', 'now' FROM subtags s, members m WHERE s.name = '外卖' AND m.name = '成员B'`);
    const record = `INSERT INTO transactions (type, date, amount_cents, category_id, subtag_id, member_id,
      recurring_template_id, recurring_period, created_at, updated_at)
      SELECT type, '2024-02-29', amount_cents, category_id, subtag_id, member_id, id, ?, 'now', 'now' FROM recurring_templates`;
    db.run(record, ["2024-02"]);
    expect(() => db.run(record, ["2024-02"])).toThrow(/UNIQUE/);
    db.run(record, [null]);
    db.run(record, [null]);
    db.run("DELETE FROM recurring_templates");
    expect(db.query("SELECT recurring_template_id, recurring_period FROM transactions ORDER BY id")).toEqual([
      { recurring_template_id: null, recurring_period: "2024-02" },
      { recurring_template_id: null, recurring_period: null }, { recurring_template_id: null, recurring_period: null },
    ]);
  });

  it("遇到更高版本时拒绝打开并原样保留账本文件", async () => {
    db.run("INSERT INTO schema_migrations VALUES (5, 'future')");
    db.close();
    const original = readFileSync(db.dbPath);
    await expect(db.init()).rejects.toThrow("账本版本较新，请升级应用后再打开");
    expect(db.ready).toBe(false);
    expect(readFileSync(db.dbPath)).toEqual(original);
  });
});

describe("整数分与元", () => {
  it.each([
    ["0.01", 1], ["1", 100], ["001.2", 120], ["10.10", 1010],
    ["0.29", 29], ["90071992547409.91", Number.MAX_SAFE_INTEGER],
  ])("精确解析 %s 元", (input, expected) => { expect(parseYuanToCents(input)).toBe(expected); });

  it("拒绝非正数、非法格式和超出安全整数范围的金额", () => {
    for (const input of ["", " ", "0.00", "-1", "+1", "1.", ".1", "1.234", " 1", "1,000", "1e2", "90071992547409.92"]) {
      expect(() => parseYuanToCents(input), input).toThrow(RangeError);
    }
  });
  it("格式化零、负结余和大额整数，拒绝小数分与无穷", () => {
    expect([0, -1, -12345, Number.MAX_SAFE_INTEGER].map(formatCents)).toEqual(["0.00", "-0.01", "-123.45", "90071992547409.91"]);
    for (const cents of [NaN, Infinity, 1.2, Number.MAX_SAFE_INTEGER + 1]) expect(() => formatCents(cents)).toThrow();
  });
});

describe("本地公历日期", () => {
  it("严格校验日期和年月，区分世纪闰年", () => {
    for (const value of ["0001-01-01", "0099-12-31", "2000-02-29", "2024-02-29"]) expect(isValidDate(value), value).toBe(true);
    for (const value of ["0000-01-01", "1900-02-29", "2026-02-30", "2026-04-31", "2026-00-15", "2026-01-00", "2026-1-01", "2026-01-01T00:00Z"]) {
      expect(isValidDate(value), value).toBe(false);
    }
    expect(isValidMonth("2026-12")).toBe(true);
    for (const value of ["2026-00", "2026-13", "2026-2", "2026-01-01"]) expect(isValidMonth(value), value).toBe(false);
    expect(localDate(new Date(2024, 1, 29, 23, 59))).toBe("2024-02-29");
  });
  it("按月末钳制合法扣款日", () => {
    expect(clampDayOfMonth("2026-02", 31)).toBe("2026-02-28");
    expect(clampDayOfMonth("2024-02", 31)).toBe("2024-02-29");
    expect(clampDayOfMonth("2026-04", 31)).toBe("2026-04-30");
    expect(clampDayOfMonth("2026-05", 5)).toBe("2026-05-05");
    for (const value of [0, 1.5, 32]) expect(() => clampDayOfMonth("2026-02", value)).toThrow();
    expect(() => clampDayOfMonth("2026-13", 1)).toThrow();
  });
  it("快捷范围含起止日，近三个月和上月可跨年", () => {
    const today = "2024-01-06";
    expect(getPresetRange("本月", today)).toEqual({ startDate: "2024-01-01", endDate: "2024-01-31" });
    expect(getPresetRange("上月", today)).toEqual({ startDate: "2023-12-01", endDate: "2023-12-31" });
    expect(getPresetRange("近3个月", today)).toEqual({ startDate: "2023-11-01", endDate: "2024-01-31" });
    expect(getPresetRange("今年", today)).toEqual({ startDate: "2024-01-01", endDate: "2024-12-31" });
    expect(getPresetRange("全部", today)).toEqual({});
  });
});

describe("AI 密钥与预设", () => {
  it("通过适配器加密后存 Base64，只向界面描述密钥状态与掩码", () => {
    const sample = "sk-offline-example1234";
    const encrypted = Buffer.from([0xf0, 0xa3, 0x01, 0xc2]);
    const adapter: CryptoAdapter = {
      isEncryptionAvailable: () => true,
      encryptString: (value) => { expect(value).toBe(sample); return encrypted; },
      decryptString: (value) => { expect(value).toEqual(encrypted); return sample; },
    };
    const store = new SecretStore(adapter);
    const encoded = store.encrypt(sample);
    expect(encoded).toBe(encrypted.toString("base64"));
    expect(store.decrypt(encoded)).toBe(sample);
    expect(store.describe(encoded)).toEqual({ hasApiKey: true, apiKeyMask: "sk-****1234" });
    expect(maskApiKey("abc")).toBe("****");
    expect(maskApiKey("sk-1234")).toBe("sk-****");
    const unavailable = new SecretStore({ ...adapter, isEncryptionAvailable: () => false });
    expect(unavailable.encrypt("")).toBe("");
    expect(unavailable.describe("")).toEqual({ hasApiKey: false, apiKeyMask: "" });
    expect(() => unavailable.encrypt(sample)).toThrow(/不可用/);
    expect(() => unavailable.decrypt(encoded)).toThrow(/不可用/);
  });
  it("包含全部七个提供商预设和本机 Ollama 地址", () => {
    expect(aiProviderPresets.map((preset) => preset.id)).toEqual(["deepseek", "qwen", "kimi", "openai", "siliconflow", "ollama", "custom"]);
    expect(aiProviderPresets.find((preset) => preset.id === "ollama")).toMatchObject({ base_url: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" });
  });
});
