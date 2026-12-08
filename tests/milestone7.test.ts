import { mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LedgerDatabase } from "../src/main/db/database";
import { migrateToV1, migrateToV2 } from "../src/main/db/schema";
import { SecretStore } from "../src/main/security/secretStore";
import { createAiService } from "../src/main/services/aiService";
import { createBackupService } from "../src/main/services/backupService";
import { createCommuteService } from "../src/main/services/commuteService";
import { createInventoryService } from "../src/main/services/inventoryService";
import { createTransactionService } from "../src/main/services/transactionService";
import { diffCalendarDays, evaluateBatchFreshness, formatWeightGrams } from "../src/shared/inventory";
import { quickShelfLifeDays } from "../src/shared/presets";
import type { InventoryItemInput, TransactionInput } from "../src/shared/types";

const today = "2026-03-10";
const chilled = { expiry_warn_days: 2, best_before_warn_days: 1 };
const frozen = { expiry_warn_days: 7, best_before_warn_days: 7 };

describe("按分区判断食材新鲜度", () => {
  it.each([
    ["2026-03-08", "2026-03-01", chilled, "expired", 0, "已过期 2 天", -2, -9],
    [today, "2026-03-08", chilled, "expiring", 1, "今日到期", 0, -2],
    ["2026-03-12", today, chilled, "expiring", 1, "剩 2 天到期", 2, 0],
    ["2026-03-15", null, frozen, "expiring", 1, "剩 5 天到期", 5, null],
    ["2026-03-15", null, chilled, "fresh", 3, "新鲜 · 剩 5 天", 5, null],
    ["2026-03-28", "2026-03-07", frozen, "best_before", 2, "已过最佳赏味期 3 天", 18, -3],
    [null, "2026-03-15", frozen, "best_before", 2, "距最佳赏味剩 5 天", null, 5],
    [null, "2026-03-15", chilled, "fresh", 3, "未设到期日", null, 5],
    ["2026-04-24", null, chilled, "fresh", 3, "新鲜 · 剩 45 天", 45, null],
    [null, null, chilled, "fresh", 3, "未设到期日", null, null],
  ] as const)("%s 到期、%s 赏味的 %j 分区", (expiry, best, zone, level, rank, label, daysToExpiry, daysToBestBefore) => {
    expect(evaluateBatchFreshness({ inbound_date: "2026-03-07", expiry_date: expiry, best_before_date: best }, zone, today))
      .toEqual({ storedDays: 3, daysToExpiry, daysToBestBefore, alertLevel: level, urgencyRank: rank, statusLabel: label });
  });

  it("闰日、夏令时切换和两位数年份均按日历相减，未来入库存放天数为零", () => {
    for (const [later, earlier, days] of [["2024-03-01", "2024-02-28", 2], ["2026-03-09", "2026-03-07", 2],
      ["2026-11-02", "2026-10-31", 2], ["0100-01-01", "0099-12-31", 1]] as const) {
      expect(diffCalendarDays(later, earlier)).toBe(days);
    }
    expect(evaluateBatchFreshness({ inbound_date: "2026-04-01", best_before_date: null, expiry_date: null }, chilled, today).storedDays).toBe(0);
    expect(evaluateBatchFreshness({ inbound_date: today }, chilled, today)).toMatchObject(
      { alertLevel: "fresh", daysToExpiry: null, daysToBestBefore: null, statusLabel: "未设到期日" });
    expect(() => diffCalendarDays(today, "2026-02-29")).toThrow();
    expect([0, 500, 1000, 1500, 1001].map(formatWeightGrams)).toEqual(["0g", "500g", "1kg (1000g)", "1.5kg (1500g)", "1.001kg (1001g)"]);
    expect(quickShelfLifeDays).toEqual([3, 7, 14, 30, 90, 180]);
  });
});

describe("v3 食材与账本", () => {
  let db: LedgerDatabase;
  let stock: ReturnType<typeof createInventoryService>;
  let ledger: ReturnType<typeof createTransactionService>;
  let backup: ReturnType<typeof createBackupService>;
  const expense: TransactionInput = { type: "expense", member_id: 1, category_id: 1, subtag_id: 2,
    date: today, note: "周末买菜", amount_cents: 2500 };
  function item(overrides: Partial<InventoryItemInput> = {}): InventoryItemInput {
    return { name: "鸡腿", zone_id: 3, food_category_id: 1, inbound_date: "2026-03-01", weight_g: 1000, ...overrides };
  }
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 2, 10, 12));
    db = new LedgerDatabase({ dataDir: mkdtempSync(path.join(tmpdir(), "猪猪管家-m7-")) });
    await db.init();
    stock = createInventoryService(db);
    ledger = createTransactionService(db);
    backup = createBackupService(db);
  });
  afterEach(() => {
    vi.useRealTimers();
    db.close();
    const dir = path.resolve(db.dataDir);
    if (path.dirname(dir) !== path.resolve(tmpdir()) || !path.basename(dir).startsWith("猪猪管家-m7-")) throw new Error("测试目录不匹配");
    rmSync(dir, { recursive: true, force: true });
  });

  it("真实 v2 文件失败后原字节可重试，迁移逐行保留全部旧表、时间戳及高于现有编号的序列", async () => {
    db.close();
    const SQL = await initSqlJs();
    const old = new SQL.Database();
    old.run("PRAGMA foreign_keys = ON; CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    migrateToV1(old);
    migrateToV2(old);
    old.run(`UPDATE members SET name='奶奶' WHERE id=1;
      UPDATE household_profile SET city='杭州', extra_context='三代同堂' WHERE id=1;
      INSERT INTO recurring_templates (id,name,type,amount_cents,category_id,subtag_id,member_id,day_of_month,start_month,created_at,updated_at)
        VALUES (8,'订餐','expense',1600,1,2,1,15,'2025-11','t1','t2');
      INSERT INTO transactions (id,type,date,amount_cents,category_id,subtag_id,member_id,note,created_at,updated_at)
        VALUES (42,'expense','2026-03-10',780,1,2,1,'工作日交通','t1','t2');
      INSERT INTO budgets (id,month,category_id,amount_cents) VALUES (21,'DEFAULT',1,61000);
      INSERT INTO commute_rules (id,name,member_id,category_id,subtag_id,amount_cents,trips_per_day,slot_labels_json,start_date,created_at,updated_at)
        VALUES (5,'早车',1,1,2,780,1,'["早班"]','2026-03-10','t1','t2');
      INSERT INTO commute_occurrences (id,rule_id,member_id,date,trips_per_day,slot_index,slot_label,status,transaction_id,
        default_category_id,default_subtag_id,default_amount_cents,default_note,created_at,updated_at)
        VALUES (31,5,1,'2026-03-10',1,0,'早班','auto',42,1,2,780,'工作日交通','t1','t2');
      INSERT INTO calendar_overrides VALUES ('2026-03-10','workday','轮班','t1');
      INSERT INTO ai_profiles (id,name,provider_preset,base_url,model,api_key_encrypted,created_at,updated_at)
        VALUES (3,'本机','custom','https://example.invalid/v1','offline','offline-cipher','t1','t2');
      INSERT INTO ai_reports (id,title,start_date,end_date,member_ids_json,include_full_details,profile_name,model_name,
        context_snapshot_json,report_markdown,created_at) VALUES (17,'旧报告','2025-11-01','2025-11-30','[1]',0,
        '本机','offline','{"legacy":"保存原文"}','## 十一月报告','t1');
      INSERT INTO ai_messages (report_id,role,content,created_at) VALUES (17,'user','回顾上个月','t1');
      UPDATE sqlite_sequence SET seq = seq + 100;`);
    const tables = old.exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")[0]!.values.map(([n]) => String(n));
    const selects = tables.map((table) => "SELECT rowid, * FROM " + table +
      (table === "schema_migrations" ? " WHERE version <= 2" : table === "sqlite_sequence" ? " WHERE name NOT IN ('storage_zones','food_categories')" : "") +
      " ORDER BY rowid");
    const before = selects.map((sql) => old.exec(sql));
    const bytes = Buffer.from(old.export());
    old.close();
    writeFileSync(db.dbPath, bytes);
    mkdirSync(db.dbPath + ".tmp");
    await expect(db.init()).rejects.toThrow();
    expect(readFileSync(db.dbPath)).toEqual(bytes);
    rmdirSync(db.dbPath + ".tmp");
    await db.init();
    db.close();
    const migrated = readFileSync(db.dbPath);
    const disk = new SQL.Database(migrated);
    try {
      expect(selects.map((sql) => disk.exec(sql))).toEqual(before);
      expect(disk.exec("SELECT version FROM schema_migrations ORDER BY version")[0]!.values).toEqual([[1], [2], [3], [4]]);
      expect(disk.exec("PRAGMA foreign_key_check")).toEqual([]);
    } finally { disk.close(); }
    await db.init();
    expect(readFileSync(db.dbPath)).toEqual(migrated);
    expect(stock.listZones().map((z) => [z.name, z.temp_type, z.expiry_warn_days, z.best_before_warn_days])).toEqual([
      ["冰箱冷藏", "chilled", 2, 1], ["冰箱冷冻", "frozen", 7, 7], ["冰柜", "deep_freeze", 14, 14], ["常温保存", "ambient", 7, 7],
    ]);
    expect(stock.listFoodCategories().map((c) => c.name)).toEqual(
      ["肉禽蛋", "海鲜水产", "蔬菜", "水果", "速冻半成品", "奶制品饮料", "零食干货", "熟食剩菜", "调味料", "其他"]);
    expect(ledger.save(expense).id).toBe(143);
  });

  it("分区与小类可排序、改名和恢复；仅有流水引用的旧分区也保留，最后一个可用项受保护", () => {
    const zone = stock.saveZone({ name: "冰柜1层", temp_type: "deep_freeze", expiry_warn_days: 10, best_before_warn_days: 0, sort_order: -1 });
    const food = stock.saveFoodCategory({ name: "豆制品", sort_order: -1 });
    expect(stock.listZones()[0]).toEqual(zone);
    expect(stock.listFoodCategories()[0]).toEqual(food);
    expect(stock.saveZone({ ...zone, name: "冰柜上层" }, zone.id).name).toBe("冰柜上层");
    expect(stock.saveFoodCategory({ ...food, name: "豆品" }, food.id).name).toBe("豆品");
    expect(() => stock.saveZone({ ...zone, expiry_warn_days: 0 }, zone.id)).toThrow();
    expect(() => stock.saveFoodCategory({ ...food, name: "蔬菜" }, food.id)).toThrow(/已存在/);
    const batch = stock.inbound(item({ zone_id: zone.id, food_category_id: food.id }));
    stock.transfer(batch.id, { target_zone_id: 1, weight_g: 1000 });
    expect(stock.removeZone(zone.id)).toBe("archived");
    expect(() => stock.transfer(batch.id, { target_zone_id: zone.id, weight_g: 10 })).toThrow(/归档/);
    expect(stock.removeFoodCategory(food.id)).toBe("archived");
    expect(() => stock.inbound(item({ food_category_id: food.id }))).toThrow(/归档/);
    expect(stock.updateBatch(batch.id, { note: "保留旧小类" }).food_category_id).toBe(food.id);
    expect(stock.restoreZone(zone.id).is_archived).toBe(false);
    expect(stock.restoreFoodCategory(food.id).is_archived).toBe(false);
    for (const z of stock.listZones().filter((z) => z.id !== 1)) expect(stock.removeZone(z.id)).toBe(z.id === zone.id ? "archived" : "deleted");
    for (const c of stock.listFoodCategories().filter((c) => c.id !== food.id)) expect(stock.removeFoodCategory(c.id)).toBe("deleted");
    expect(() => stock.removeZone(1)).toThrow(/至少/);
    stock.removeBatch(batch.id);
    expect(() => stock.removeFoodCategory(food.id)).toThrow(/至少/);
  });

  it("联动入库在同一次提交保存账单与每一件食材；第二项无效及最后一条流水失败均完整回滚", async () => {
    const standalone = stock.inbound(item());
    expect(standalone.transaction_id).toBeNull();
    const recorded = stock.inbound({ ...item({ cost_cents: 1900, note: "买菜" }),
      recordExpense: { category_id: 1, subtag_id: 2, member_id: 1 } });
    expect(backup.createBackupSnapshot().data.transactions).toMatchObject([
      { id: recorded.transaction_id, date: recorded.inbound_date, amount_cents: 1900, note: "买菜" }]);
    const { transaction, batches } = ledger.saveWithInventory({ transaction: expense,
      items: [item({ cost_cents: 1600 }), item({ name: "菠菜", zone_id: 1, food_category_id: 3, cost_cents: 900 })] });
    db.close();
    await db.init();
    expect(batches.map((b) => b.transaction_id)).toEqual([transaction.id, transaction.id]);
    expect(stock.listBatches().filter((b) => b.transaction_id === transaction.id).map((b) => b.name)).toEqual(["鸡腿", "菠菜"]);
    expect(stock.listMovements().map((m) => [m.action, m.weight_delta_g])).toEqual(Array(4).fill(["inbound", 1000]));
    const before = readFileSync(db.dbPath);
    for (const invalid of [{ zone_id: 999 }, { food_category_id: 999 }, { weight_g: 0 }, { weight_g: 1.5 }, { count: -1 },
      { cost_cents: -1 }, { cost_cents: 0.5 }, { inbound_date: "2026-02-29" }, { expiry_date: "2026-04-31" },
      { best_before_date: "2026-03-12", expiry_date: today }]) {
      expect(() => ledger.saveWithInventory({ transaction: expense, items: [item(), item(invalid)] })).toThrow();
    }
    expect(() => ledger.saveWithInventory({ transaction: expense, items: [] })).toThrow(/至少/);
    expect(() => ledger.saveWithInventory({ transaction: { ...expense, type: "income" }, items: [item()] })).toThrow(/支出/);
    expect(() => stock.inbound({ ...item(), recordExpense: { ...expense, subtag_id: 42, type: "expense" } })).toThrow();
    expect(readFileSync(db.dbPath)).toEqual(before);
    db.run(`CREATE TRIGGER fail_inbound BEFORE INSERT ON inventory_movements WHEN NEW.action='inbound'
      BEGIN SELECT RAISE(ABORT, '模拟入库流水失败'); END`);
    const bytes = readFileSync(db.dbPath);
    expect(() => stock.inbound({ ...item(), recordExpense: { ...expense, type: "expense" } })).toThrow(/模拟入库/);
    expect(readFileSync(db.dbPath)).toEqual(bytes);
    expect(db.getCounts().transactions).toBe(2);
    expect(stock.listBatches()).toHaveLength(4);
    stock.removeBatch(batches[0]!.id);
    expect(stock.listMovements({ batchId: batches[0]!.id })).toEqual([]);
    expect(ledger.list({ page: 1, pageSize: 10 }).total).toBe(2);
    ledger.remove(transaction.id);
    expect(stock.listBatches().find((b) => b.id === batches[1]!.id)?.transaction_id).toBeNull();
  });

  it("按在库状态、组合筛选与四种排序查询，汇总分区重量和红橙件数", () => {
    const expired = stock.inbound(item({ name: "牛奶", zone_id: 1, food_category_id: 6, expiry_date: "2026-03-08", note: "早餐", weight_g: 200 }));
    const orange = stock.inbound(item({ expiry_date: "2026-03-20", weight_g: 300, inbound_date: "2026-02-10" }));
    const yellow = stock.inbound(item({ best_before_date: today, weight_g: 400, inbound_date: "2026-03-04" }));
    const green = stock.inbound(item({ zone_id: 1, expiry_date: "2026-03-20", inbound_date: "2026-02-28" }));
    const gone = stock.inbound(item({ expiry_date: "2026-03-01" }));
    stock.discard(gone.id, { discardAll: true });
    expect(stock.listBatches().map((b) => b.id)).toEqual([expired.id, orange.id, yellow.id, green.id]);
    expect(stock.listBatches({ sortBy: "stored_days" }).map((b) => b.id)).toEqual([orange.id, green.id, expired.id, yellow.id]);
    expect(stock.listBatches({ sortBy: "remaining_weight" }).map((b) => b.id)).toEqual([green.id, yellow.id, orange.id, expired.id]);
    expect(stock.listBatches({ sortBy: "inbound_date" }).map((b) => b.id)).toEqual([yellow.id, expired.id, green.id, orange.id]);
    const query = { zoneId: 1, foodCategoryId: 6, keyword: "早餐", alertLevel: "expired" as const };
    expect(stock.listBatches(query)).toMatchObject([{ id: expired.id, food_category_name: "奶制品饮料", zone_name: "冰箱冷藏", temp_type: "chilled" }]);
    expect(stock.listBatches({ ...query, foodCategoryId: 1 })).toEqual([]);
    expect(stock.listBatches({ status: "discarded" }).map((b) => b.id)).toEqual([gone.id]);
    expect(stock.listBatches({ status: "all" })).toHaveLength(5);
    expect(stock.summary()).toMatchObject({ activeCount: 4, totalActiveWeightG: 1900, urgentCount: 2,
      alertCounts: { expired: 1, expiring: 1, best_before: 1, fresh: 1 },
      zones: [{ zoneId: 1, activeCount: 2, totalWeightG: 1200 }, { zoneId: 2, activeCount: 0, totalWeightG: 0 },
        { zoneId: 3, activeCount: 2, totalWeightG: 700 }, { zoneId: 4, activeCount: 0, totalWeightG: 0 }] });
    expect(stock.summary("2026-03-21").urgentCount).toBe(3);
  });

  it("部分取用按克与份扣减，结清不能重复取；窗口含首尾，丢弃当时的分摊成本可追溯", () => {
    const batch = stock.inbound(item({ count: 5, count_unit: "袋", cost_cents: 1003, inbound_date: "2026-01-01" }));
    expect(stock.consume(batch.id, { weight_g: 200, count: 1, date: "2026-02-08" }))
      .toMatchObject({ remaining_weight_g: 800, remaining_count: 4, status: "active", closed_at: null });
    expect(() => stock.consume(batch.id, { weight_g: 10, count: 5 })).toThrow();
    expect(() => stock.discard(batch.id, { weight_g: 801 })).toThrow();
    stock.consume(batch.id, { weight_g: 150, date: "2026-02-09" });
    stock.discard(batch.id, { weight_g: 250, count: 1, date: today, note: "失温" });
    expect(stock.listMovements({ batchId: batch.id, limit: 1 })).toMatchObject([
      { action: "discard", weight_delta_g: -250, count_delta: -1, waste_cost_cents: 251, note: "失温" }]);
    stock.updateBatch(batch.id, { cost_cents: 500 });
    expect(stock.consume(batch.id, { consumeAll: true, date: "2026-03-11" }))
      .toMatchObject({ remaining_count: 0, remaining_weight_g: 0, status: "consumed", closed_at: expect.any(String) });
    expect(stock.listMovements({ batchId: batch.id, limit: 1 })).toMatchObject([{ action: "consume", weight_delta_g: -400, count_delta: -3 }]);
    expect(() => stock.consume(batch.id, { consumeAll: true })).toThrow(/已结清/);
    expect(stock.listBatches({ status: "consumed" }).map((b) => b.id)).toEqual([batch.id]);
    const unknown = stock.inbound(item({ weight_g: 75 }));
    expect(stock.discard(unknown.id, { discardAll: true })).toMatchObject({ status: "discarded", closed_at: expect.any(String) });
    expect(stock.summary(today)).toMatchObject({ activeCount: 0, consumedWeightG: 150, discardedWeightG: 325, estimatedWasteCents: 251 });
    expect(stock.summary("2026-03-11")).toMatchObject({ consumedWeightG: 400, discardedWeightG: 325, estimatedWasteCents: 251 });
  });

  it("整批移库保留身份，拆分继承入库日期和账单；多次移库及源批次取用后按克分摊成本", () => {
    const batch = stock.inbound({ ...item({ weight_g: 1200, count: 6, count_unit: "袋", cost_cents: 1203,
      best_before_date: "2026-04-10", expiry_date: "2026-05-01" }), recordExpense: { category_id: 1, subtag_id: 2, member_id: 1 } });
    stock.discard(batch.id, { weight_g: 200, count: 1 });
    const whole = stock.transfer(batch.id, { target_zone_id: 2, weight_g: 1000, best_before_date: "2026-04-11", expiry_date: "2026-05-02" });
    expect(whole).toMatchObject({ id: batch.id, zone_id: 2, remaining_count: 5, cost_cents: 1203,
      best_before_date: "2026-04-11", expiry_date: "2026-05-02" });
    expect(stock.listMovements({ batchId: batch.id, limit: 2 })).toMatchObject([
      { action: "transfer_in", related_zone_id: 3, weight_delta_g: 1000, count_delta: 5 },
      { action: "transfer_out", related_zone_id: 2, weight_delta_g: -1000, count_delta: -5 }]);
    expect(() => stock.transfer(batch.id, { target_zone_id: 2, weight_g: 10 })).toThrow(/不同/);
    expect(() => stock.transfer(batch.id, { target_zone_id: 1, weight_g: 10, expiry_date: today })).toThrow(/赏味/);
    const child = stock.transfer(batch.id, { target_zone_id: 1, weight_g: 400, count: 2,
      best_before_date: null, expiry_date: "2026-03-12", note: "解冻" });
    expect(child).toMatchObject({ source_batch_id: batch.id, zone_id: 1, initial_weight_g: 400, remaining_weight_g: 400,
      initial_count: 2, remaining_count: 2, count_unit: "袋", food_category_id: 1, cost_cents: 401, inbound_date: batch.inbound_date,
      transaction_id: batch.transaction_id, best_before_date: null, expiry_date: "2026-03-12" });
    expect(stock.listMovements({ limit: 2 })).toMatchObject([
      { action: "transfer_in", batch_id: child.id, related_batch_id: batch.id, related_zone_id: 2, count_delta: 2, weight_delta_g: 400 },
      { action: "transfer_out", batch_id: batch.id, related_batch_id: child.id, related_zone_id: 1, count_delta: -2, weight_delta_g: -400 }]);
    stock.consume(batch.id, { weight_g: 200, count: 1 });
    const other = stock.transfer(batch.id, { target_zone_id: 4, weight_g: 200, count: 1 });
    expect(other.cost_cents).toBe(201);
    const parent = stock.listBatches().find((b) => b.id === batch.id)!;
    expect(parent).toMatchObject({ initial_weight_g: 600, remaining_weight_g: 200, remaining_count: 1, cost_cents: 601 });
    expect(stock.listMovements({ batchId: batch.id }).find((m) => m.action === "inbound")?.weight_delta_g).toBe(1200);
    expect(parent.cost_cents! + child.cost_cents! + other.cost_cents!).toBe(1203);
    stock.removeBatch(child.id);
    stock.discard(batch.id, { discardAll: true });
    expect(stock.summary()).toMatchObject({ consumedWeightG: 200, discardedWeightG: 400, estimatedWasteCents: 401 });
    stock.removeBatch(batch.id);
    expect(stock.listBatches()).toMatchObject([{ id: other.id, source_batch_id: null, transaction_id: batch.transaction_id }]);
    expect(stock.listMovements({ batchId: other.id })).toMatchObject([{ action: "transfer_in", related_batch_id: null }]);
    expect(db.getCounts().transactions).toBe(1);
  });

  it("移入流水写入失败时整批和拆分都回滚；大整数克重乘以成本仍然精确到分", () => {
    const batch = stock.inbound(item({ weight_g: 3, cost_cents: Number.MAX_SAFE_INTEGER }));
    db.run(`CREATE TRIGGER fail_transfer BEFORE INSERT ON inventory_movements WHEN NEW.action='transfer_in'
      BEGIN SELECT RAISE(ABORT, '模拟目标流水失败'); END`);
    const before = readFileSync(db.dbPath);
    for (const weight_g of [3, 2]) {
      expect(() => stock.transfer(batch.id, { weight_g, target_zone_id: 1 })).toThrow(/模拟目标流水/);
      expect(readFileSync(db.dbPath)).toEqual(before);
      expect(stock.listBatches()).toMatchObject([batch]);
      expect(stock.listMovements()).toMatchObject([{ action: "inbound" }]);
    }
    db.run("DROP TRIGGER fail_transfer");
    const child = stock.transfer(batch.id, { weight_g: 2, target_zone_id: 1 });
    expect(child.cost_cents).toBe(6004799503160661);
    stock.discard(child.id, { discardAll: true });
    expect(stock.summary().estimatedWasteCents).toBe(6004799503160661);
  });

  it("资料更正写调整流水，只有移库才写双向记录；数据库独立约束同样拒绝无效数据", () => {
    const batch = stock.inbound(item({ cost_cents: 0, best_before_date: "2026-03-15" }));
    const fields = { name: "青菜", zone_id: 1, food_category_id: 3, inbound_date: today, best_before_date: null,
      expiry_date: "2026-03-12", initial_weight_g: 1200, remaining_weight_g: 900, initial_count: 3, remaining_count: 2,
      count_unit: "把", cost_cents: 300, note: "重新称重" };
    expect(stock.updateBatch(batch.id, fields)).toMatchObject(fields);
    expect(stock.listMovements({ batchId: batch.id }).map((m) => [m.action, m.weight_delta_g])).toEqual([
      ["adjust", -100], ["transfer_in", 1000], ["transfer_out", -1000], ["inbound", 1000]]);
    expect(stock.updateBatch(batch.id, { name: "小青菜", count_unit: undefined, cost_cents: undefined, note: undefined }))
      .toMatchObject({ name: "小青菜", count_unit: "把", cost_cents: 300, note: "重新称重" });
    stock.updateBatch(batch.id, { name: "小青菜", cost_cents: null });
    expect(stock.listMovements()).toHaveLength(4);
    expect(() => stock.updateBatch(batch.id, { initial_count: 1 })).toThrow();
    expect(() => stock.updateBatch(batch.id, { remaining_weight_g: 1201 })).toThrow();
    for (const changes of ["initial_weight_g=1.5", "remaining_weight_g=-1", "cost_cents=-1", "expiry_date='2026-02-30'",
      "best_before_date='2026-03-13'", "remaining_count=4", "status='discarded'", "source_batch_id=id"]) {
      expect(() => db.run("UPDATE inventory_batches SET " + changes + " WHERE id=?", [batch.id]), changes).toThrow(/CHECK/);
    }
    expect(() => db.run("UPDATE inventory_batches SET zone_id=999 WHERE id=?", [batch.id])).toThrow(/FOREIGN KEY/);
    expect(() => db.run("UPDATE storage_zones SET expiry_warn_days=0 WHERE id=1")).toThrow(/CHECK/);
    expect(() => db.run("UPDATE inventory_movements SET weight_delta_g=-1 WHERE action='inbound'")).toThrow(/CHECK/);
  });

  it("AI 仅收到按紧迫度排序的在库清单、家庭画像与近 30 天元金额；支持指定模型并屏蔽回显密钥", async () => {
    const key = "offline-inventory-test-key";
    const secrets = new SecretStore({ isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s).reverse(), decryptString: (b) => Buffer.from(b).reverse().toString() });
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ choices: [{ message: { content: "## 今晚菜单" } }] }));
    const ai = createAiService(db, secrets, fetchMock);
    stock = createInventoryService(db, ai);
    await expect(stock.generateAiAdvice()).rejects.toThrow(/默认模型/);
    const profile = ai.saveProfile({ name: "厨房模型", provider_preset: "custom", base_url: "https://example.invalid/v1",
      model: "offline", apiKey: key, is_active: true });
    const alternate = ai.saveProfile({ ...profile, name: "备用模型", model: "offline-2", is_active: false });
    ai.saveHousehold({ members_desc: "三口之家", city: "苏州", savings_goal: "减少浪费", extra_context: "有一名素食者" });
    const stale = stock.inbound(item({ name: "已吃完", inbound_date: "2026-02-01", cost_cents: 3300 }));
    stock.consume(stale.id, { weight_g: 900, date: "2026-02-08" });
    stock.discard(stale.id, { discardAll: true });
    stock.inbound(item({ name: "大米" }));
    const near = stock.inbound(item({ name: "牛奶", zone_id: 1, expiry_date: "2026-03-12", cost_cents: 1234 }));
    stock.consume(near.id, { weight_g: 100 });
    stock.inbound(item({ name: "面包", best_before_date: today }));
    stock.inbound(item({ name: "鸡蛋", expiry_date: "2026-03-09" }));
    const result = await stock.generateAiAdvice();
    expect(result).toEqual({ markdown: "## 今晚菜单", profileName: profile.name, modelName: profile.model,
      generatedAt: new Date().toISOString(), itemCount: 4, urgentCount: 2 });
    const [url, init] = fetchMock.mock.lastCall!;
    expect(url).toBe("https://example.invalid/v1/chat/completions");
    expect(new Headers(init!.headers).get("Authorization")).toBe("Bearer " + key);
    const body = JSON.parse(String(init!.body));
    const prompt = JSON.parse(body.messages[1].content);
    expect(prompt.items.map((b: { name: string }) => b.name)).toEqual(["鸡蛋", "牛奶", "面包", "大米"]);
    expect(prompt.items[1]).toMatchObject({ remainingWeightG: 900, zone: "冰箱冷藏", storedDays: 9, daysToExpiry: 2,
      daysToBestBefore: null, costYuan: "12.34 元" });
    expect(prompt).toMatchObject({ household: { members_desc: "三口之家", extra_context: "有一名素食者" },
      last30Days: { consumedWeightG: 100, discardedWeightG: 100, estimatedWasteYuan: "3.30 元" } });
    const visible = JSON.stringify([body, result, backup.createBackupSnapshot()]);
    for (const secret of [key, secrets.encrypt(key), "api_key_encrypted"]) expect(visible).not.toContain(secret);
    expect(await stock.generateAiAdvice(alternate.id, "2026-03-01")).toMatchObject({ profileName: "备用模型", modelName: "offline-2", urgentCount: 1 });
    fetchMock.mockResolvedValueOnce(new Response(key, { status: 401, statusText: key }));
    await expect(stock.generateAiAdvice()).rejects.toThrow(/^模型服务返回 HTTP 401，认证失败，请检查 API Key 和模型访问权限$/);
    fetchMock.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: key } }] }));
    await expect(stock.generateAiAdvice()).rejects.toThrow(/^模型回复包含认证信息，已丢弃本次回复$/);
    const pending: { respond?: (value: Response) => void } = {};
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { pending.respond = resolve; }));
    const waiting = expect(stock.generateAiAdvice()).rejects.toThrow(/已从备份恢复/);
    backup.restoreBackupSnapshot(backup.createBackupSnapshot());
    pending.respond!(Response.json({ choices: [{ message: { content: "旧库存建议" } }] }));
    await waiting;
  });

  it("v3 完整往返可重排父子批次，保留已归档引用、库存流水、原账单和丢弃估值；损坏快照不替换账本", async () => {
    const parent = stock.inbound({ ...item({ cost_cents: 1501, count: 5, count_unit: "份" }), recordExpense: { category_id: 1, subtag_id: 2, member_id: 1 } });
    const child = stock.transfer(parent.id, { target_zone_id: 1, weight_g: 400, count: 2, best_before_date: today });
    stock.discard(child.id, { discardAll: true });
    stock.removeZone(3);
    const snapshot = backup.createBackupSnapshot();
    expect(snapshot.schemaVersion).toBe(4);
    expect(snapshot.data.inventory_movements).toHaveLength(4);
    const reordered = structuredClone(snapshot);
    reordered.data.inventory_batches.reverse();
    Object.assign(reordered.data.storage_zones[0]!, { apiKey: "offline-injected" });
    stock.removeBatch(parent.id);
    ledger.remove(parent.transaction_id!);
    const beforeRestore = readFileSync(db.dbPath);
    const { safetyCopyPath } = backup.restoreBackupSnapshot(JSON.parse(JSON.stringify(reordered)));
    expect(readFileSync(safetyCopyPath)).toEqual(beforeRestore);
    db.close();
    await db.init();
    expect(backup.createBackupSnapshot().data).toEqual(snapshot.data);
    expect(stock.summary()).toMatchObject({ discardedWeightG: 400, estimatedWasteCents: 600, totalActiveWeightG: 600 });
    const corruptions: ((d: typeof snapshot.data) => void)[] = [
      (d) => { Reflect.deleteProperty(d, "inventory_batches"); },
      (d) => { d.food_categories.forEach((c) => { c.is_archived = true; }); },
      (d) => { d.inventory_batches[1]!.source_batch_id = 999; },
      (d) => { d.inventory_movements[0]!.related_zone_id = 999; },
      (d) => { d.inventory_batches[0]!.expiry_date = "2026-02-30"; },
      (d) => { d.inventory_batches[1]!.remaining_weight_g = 1; },
      (d) => { d.inventory_movements[0]!.weight_delta_g = 0; },
      (d) => { d.inventory_movements = d.inventory_movements.filter((m) => m.action !== "discard"); },
      (d) => { d.inventory_movements.find((m) => m.action === "discard")!.count_delta = -1; },
    ];
    const bytes = readFileSync(db.dbPath);
    for (const corrupt of corruptions) {
      const broken = structuredClone(snapshot);
      corrupt(broken.data);
      expect(() => backup.restoreBackupSnapshot(broken)).toThrow(/备份无效/);
    }
    expect(readFileSync(db.dbPath)).toEqual(bytes);
    expect(backup.createBackupSnapshot().data).toEqual(snapshot.data);
  });

  it.each([1, 2] as const)("恢复 v%i 清空所有旧库存，自定义目录重置为可立即入库的默认项", (version) => {
    const stored = ledger.save(expense);
    createCommuteService(db).saveOverride({ date: today, day_type: "holiday", note: "家休" });
    const { storage_zones, food_categories, inventory_batches: _b, inventory_movements: _m, ...v2 } = backup.createBackupSnapshot().data;
    const { commute_rules: _r, commute_occurrences: _o, calendar_overrides: _a, ...v1 } = v2;
    const custom = stock.saveZone({ ...stock.listZones()[0]!, name: "冰柜下层" });
    stock.saveFoodCategory({ name: "自制点心", sort_order: -2 });
    stock.inbound(item({ zone_id: custom.id }));
    stock.removeZone(2);
    stock.removeFoodCategory(6);
    backup.restoreBackupSnapshot({ schemaVersion: version, exportedAt: new Date().toISOString(), data: version === 1 ? v1 : v2 });
    expect(stock.listZones()).toEqual(storage_zones);
    expect(stock.listFoodCategories()).toEqual(food_categories);
    expect(stock.listBatches({ status: "all" })).toEqual([]);
    expect(stock.listMovements()).toEqual([]);
    expect(backup.createBackupSnapshot().data).toMatchObject({ transactions: [stored], calendar_overrides: version === 1 ? [] : v2.calendar_overrides });
    expect(stock.inbound(item())).toMatchObject({ id: 1, zone_id: 3, food_category_id: 1 });
    expect(db.query("PRAGMA foreign_key_check")).toEqual([]);
  });
});
