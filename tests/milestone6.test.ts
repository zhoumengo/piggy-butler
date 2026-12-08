import { mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LedgerDatabase } from "../src/main/db/database";
import { migrateToV1 } from "../src/main/db/schema";
import { createAnalyticsService } from "../src/main/services/analyticsService";
import { createBackupService } from "../src/main/services/backupService";
import { createCatalogService } from "../src/main/services/catalogService";
import { createCommuteService } from "../src/main/services/commuteService";
import { createTransactionService } from "../src/main/services/transactionService";
import { commuteFare } from "../src/shared/money";
import type { BackupSnapshot, CommuteRuleInput } from "../src/shared/types";
import { describeCalendarDay, enumerateDates, isStatutoryWorkday } from "../src/shared/workday";

describe("离线工作日历", () => {
  it.each([
    [2025, "01-01 01-28/02-04 04-04/04-06 05-01/05-05 05-31/06-02 10-01/10-08", "01-26 02-08 04-27 09-28 10-11"],
    [2026, "01-01/01-03 02-15/02-23 04-04/04-06 05-01/05-05 06-19/06-21 09-25/09-27 10-01/10-07", "01-04 02-14 02-28 05-09 09-20 10-10"],
    [2027, "01-01/01-03 02-05/02-13 04-03/04-05 05-01/05-05 06-09 09-15 10-01/10-07", "01-31 02-14 05-08 09-26 10-09"],
  ] as const)("%i 年逐日对照放假区间、调休与普通周末", (year, breaks, makeup) => {
    const periods = breaks.split(" ").map((s) => s.split("/"));
    const work = makeup.split(" ");
    for (const day = new Date(Date.UTC(year, 0, 1)); day.getUTCFullYear() === year; day.setUTCDate(day.getUTCDate() + 1)) {
      const date = day.toISOString().slice(0, 10);
      const md = date.slice(5);
      const weekend = [0, 6].includes(day.getUTCDay());
      const source = periods.some(([a, b = a]) => a! <= md && md <= b!) ? "holiday" :
        work.includes(md) ? "makeup" : weekend ? "weekend" : "weekday";
      expect(describeCalendarDay(date), date).toMatchObject({ date, source, isWorkday: source === "makeup" || source === "weekday" });
    }
  });

  it("手动覆盖优先；内置年份外按星期；跨闰日、年界和夏令时日期连续", () => {
    expect(isStatutoryWorkday("2026-02-16", [{ date: "2026-02-16", day_type: "workday" }])).toBe(true);
    expect(describeCalendarDay("2027-02-14", [{ date: "2027-02-14", day_type: "holiday" }]))
      .toMatchObject({ source: "override", isWorkday: false, label: "手动休息日" });
    expect(isStatutoryWorkday("2028-01-03")).toBe(true);
    expect(isStatutoryWorkday("2028-01-01")).toBe(false);
    expect(enumerateDates("2024-02-28", "2024-03-01")).toEqual(["2024-02-28", "2024-02-29", "2024-03-01"]);
    expect(enumerateDates("0099-12-31", "0100-01-01")).toEqual(["0099-12-31", "0100-01-01"]);
    expect(enumerateDates("2026-03-07", "2026-03-09")).toEqual(["2026-03-07", "2026-03-08", "2026-03-09"]);
    expect(() => describeCalendarDay("2026-02-29")).toThrow();
  });
});

it("双向金额输入精确到分，支持负补差、零差价并拒绝非正实付与溢出", () => {
  expect(commuteFare(600, "total", "27.80")).toEqual({ total: 2780, difference: 2180 });
  expect(commuteFare(600, "difference", "+21.80")).toEqual({ total: 2780, difference: 2180 });
  expect(commuteFare(600, "difference", "-2")).toEqual({ total: 400, difference: -200 });
  expect(commuteFare(29, "difference", "+0.00")).toEqual({ total: 29, difference: 0 });
  expect(commuteFare(29, "difference", "+0.01")).toEqual({ total: 30, difference: 1 });
  for (const value of ["-6", "-6.01", "1.001", "+", "90071992547409.91"]) {
    expect(() => commuteFare(600, "difference", value), value).toThrow();
  }
});

describe("通勤账本", () => {
  let db: LedgerDatabase;
  let catalog: ReturnType<typeof createCatalogService>;
  let commute: ReturnType<typeof createCommuteService>;
  let tx: ReturnType<typeof createTransactionService>;
  let backup: ReturnType<typeof createBackupService>;
  function v2Snapshot() {
    const { exportedAt, data: { storage_zones: _z, food_categories: _c, inventory_batches: _b, inventory_movements: _m,
      ...data } } = backup.createBackupSnapshot();
    return { schemaVersion: 2 as const, exportedAt, data };
  }
  const today = "2026-02-14"; // 调休周六，次日至 23 日为春节假期
  const page = { page: 1, pageSize: 50 };
  function tag(name: string) { return catalog.subtags.list().find((s) => s.name === name)!; }
  function rule(overrides: Partial<CommuteRuleInput> = {}): CommuteRuleInput {
    const subway = tag("公共交通");
    return { name: "地铁上下班", member_id: catalog.members.list()[0]!.id, category_id: subway.category_id,
      subtag_id: subway.id, trips_per_day: 2, amount_cents: 600, note: "上班", start_date: today, is_active: true, ...overrides };
  }
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 1, 14, 12));
    db = new LedgerDatabase({ dataDir: mkdtempSync(path.join(tmpdir(), "猪猪管家-m6-")) });
    await db.init();
    catalog = createCatalogService(db);
    commute = createCommuteService(db);
    tx = createTransactionService(db);
    backup = createBackupService(db);
  });
  afterEach(() => {
    vi.useRealTimers();
    db.close();
    const dir = path.resolve(db.dataDir);
    if (path.dirname(dir) !== path.resolve(tmpdir()) || !path.basename(dir).startsWith("猪猪管家-m6-")) throw new Error("测试目录不匹配");
    rmSync(dir, { recursive: true, force: true });
  });

  it("真实 v1 账本迁移落盘失败可重试；逐表保留全部旧行、旧版本时间戳和自增序列", async () => {
    db.close();
    const SQL = await initSqlJs();
    const old = new SQL.Database();
    old.run("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    migrateToV1(old);
    old.run(`UPDATE members SET name = '小陈' WHERE id = 1;
      UPDATE categories SET name = '日常餐费' WHERE id = 1;
      INSERT INTO transactions (id, type, date, amount_cents, category_id, subtag_id, member_id, note, created_at, updated_at)
        VALUES (87, 'expense', '2008-02-29', 10903, 1, 1, 1, '两份，含折扣', 't1', 't2');
      INSERT INTO budgets (month, category_id, amount_cents) VALUES ('DEFAULT', 1, 60000);
      INSERT INTO ai_profiles (name, provider_preset, base_url, model, api_key_encrypted, created_at, updated_at)
        VALUES ('本机配置','custom','https://example.invalid/v1','offline','offline-cipher','t1','t2');
      UPDATE household_profile SET city = '杭州';
      UPDATE sqlite_sequence SET seq = 195 WHERE name = 'transactions';`);
    const tables = old.exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")[0]!.values.map(([name]) => String(name));
    const query = (table: string) => "SELECT * FROM " + table + (table === "schema_migrations" ? " WHERE version = 1" :
      table === "sqlite_sequence" ? " WHERE name NOT IN ('storage_zones','food_categories')" : "") + " ORDER BY rowid";
    const before = tables.map((table) => old.exec(query(table)));
    const bytes = Buffer.from(old.export());
    old.close();
    writeFileSync(db.dbPath, bytes);
    mkdirSync(db.dbPath + ".tmp");
    await expect(db.init()).rejects.toThrow();
    expect(readFileSync(db.dbPath)).toEqual(bytes);
    rmdirSync(db.dbPath + ".tmp");
    await db.init();
    db.close();
    const reopened = new SQL.Database(readFileSync(db.dbPath));
    try {
      expect(tables.map((table) => reopened.exec(query(table)))).toEqual(before);
      expect(reopened.exec("SELECT version FROM schema_migrations ORDER BY version")[0]!.values).toEqual([[1], [2], [3], [4]]);
      expect(reopened.exec("PRAGMA foreign_key_check")).toEqual([]);
    } finally { reopened.close(); }
    await db.init();
    expect(tx.list(page).items[0]).toMatchObject({ id: 87, amount_cents: 10903, category_name: "日常餐费", member_name: "小陈" });
    expect(commute.listDay()).toMatchObject({ hasActiveRules: false, items: [] });
  });

  it("保存与启用即补齐，按成员、规则与班次排序；春节、补班周六和周末分别处理", async () => {
    const second = catalog.members.list()[1]!.id;
    const b = commute.saveRule(rule({ member_id: second, trips_per_day: 1, is_active: false, note: "" }));
    const a = commute.saveRule(rule({ start_date: "2026-02-13" }));
    expect(tx.list(page).total).toBe(4);
    commute.setRuleActive(b.id, true);
    expect(commute.listDay()).toMatchObject({ date: today, hasActiveRules: true, dayInfo: { source: "makeup", isWorkday: true },
      items: [{ rule_id: a.id, slot_index: 0, note: "早通勤 · 上班" }, { rule_id: a.id, slot_index: 1, note: "晚通勤 · 上班" },
        { rule_id: b.id, slot_index: 0, member_id: second, note: "日常通勤" }] });
    const generated = commute.runAutoGeneration("2026-03-01");
    expect([...new Set(generated.map((t) => t.date))]).toEqual(["2026-02-24", "2026-02-25", "2026-02-26", "2026-02-27", "2026-02-28"]);
    expect(generated).toHaveLength(15);
    db.close();
    await db.init();
    const before = readFileSync(db.dbPath);
    expect(commute.runAutoGeneration("2026-03-01")).toEqual([]);
    expect(readFileSync(db.dbPath)).toEqual(before);
    expect(tx.list(page)).toMatchObject({ total: 20, expense_cents: 12000 });
  });

  it("改晚班交通方式后统计立即重分组，重启仍是原流水；快捷恢复和普通账单编辑同步状态", async () => {
    commute.saveRule(rule());
    const evening = commute.listDay().items[1]!;
    const taxi = tag("打车");
    const change = { category_id: taxi.category_id, subtag_id: taxi.id, amount_cents: 2780 };
    commute.adjustOccurrence(evening.id, change);
    db.close();
    await db.init();
    expect(commute.runAutoGeneration()).toEqual([]);
    const row = tx.list(page).items[0]!;
    expect(row).toMatchObject({ ...change, id: evening.transaction_id, subtag_name: "打车", commute: {
      occurrence_id: evening.id, status: "modified", default_subtag_name: "公共交通", default_amount_cents: 600 },
      note: expect.stringMatching(/公共交通 ¥6\.00.*打车 ¥27\.80.*\+21\.80/) });
    const breakdown = () => createAnalyticsService(db).breakdown({ type: "expense", categoryId: taxi.category_id, startDate: today, endDate: today });
    expect(breakdown().map((b) => [b.name, b.amount_cents])).toEqual([["打车", 2780], ["公共交通", 600]]);
    commute.restoreOccurrence(evening.id);
    expect(commute.getOccurrence(evening.id)).toEqual(evening);
    expect(breakdown().map((b) => [b.name, b.amount_cents])).toEqual([["公共交通", 1200]]);
    const original = tx.list(page).items[0]!;
    tx.save({ ...original, ...change, note: "下雨" }, original.id);
    expect(commute.getOccurrence(evening.id)).toMatchObject({ status: "modified", note: "下雨", transaction_id: original.id });
    tx.save(original, original.id);
    expect(tx.list(page).items[0]?.commute?.status).toBe("auto");
    tx.save({ ...original, note: "公司班车" }, original.id);
    expect(tx.list(page).items[0]?.commute?.status).toBe("modified");
    commute.restoreOccurrence(evening.id);
    expect(tx.list(page).items[0]).toMatchObject({ note: "晚通勤 · 上班", commute: { status: "auto" } });
  });

  it("单趟计划改双趟后已生成日期保留原趟数，新工作日按新成员与双趟入账", () => {
    const old = commute.saveRule(rule({ start_date: "2026-02-12", trips_per_day: 1 }));
    const history = tx.list(page);
    expect(history).toMatchObject({ total: 3, expense_cents: 1800 });
    const member = catalog.members.list()[1]!.id;
    commute.saveRule({ ...old, member_id: member, amount_cents: 1300, trips_per_day: 2 }, old.id);
    backup.restoreBackupSnapshot(backup.createBackupSnapshot());
    expect(commute.runAutoGeneration()).toEqual([]);
    expect(tx.list(page)).toEqual(history);
    expect(commute.runAutoGeneration("2026-02-24").map((t) => [t.date, t.member_id, t.amount_cents]))
      .toEqual([["2026-02-24", member, 1300], ["2026-02-24", member, 1300]]);
  });

  it("跳过与明细删除均保留班次，重启不复生；跳过后可按原成员恢复或直接改价", async () => {
    const plan = commute.saveRule(rule());
    const [am, pm] = commute.listDay().items;
    commute.skipOccurrence(am!.id);
    tx.remove(pm!.transaction_id!);
    const changed = { ...plan, member_id: catalog.members.list()[1]!.id, subtag_id: tag("打车").id, amount_cents: 3900 };
    commute.saveRule(changed, plan.id);
    db.close();
    await db.init();
    expect(commute.runAutoGeneration()).toEqual([]);
    expect(tx.list(page).items).toEqual([]);
    expect(commute.listDay().items.map((s) => [s.status, s.transaction_id])).toEqual([["skipped", null], ["skipped", null]]);
    commute.restoreOccurrence(am!.id);
    commute.adjustOccurrence(pm!.id, { category_id: changed.category_id, subtag_id: changed.subtag_id, amount_cents: 400, note: "拼车" });
    const rows = tx.list(page).items;
    expect(rows.map((t) => [t.member_id, t.subtag_name, t.amount_cents, t.note, t.commute?.status])).toEqual([
      [plan.member_id, "打车", 400, "拼车", "modified"], [plan.member_id, "公共交通", 600, "早通勤 · 上班", "auto"],
    ]);
    expect(commute.runAutoGeneration("2026-02-24").map((t) => [t.member_id, t.amount_cents])).toEqual([
      [changed.member_id, 3900], [changed.member_id, 3900],
    ]);
    commute.removeRule(plan.id);
    expect(commute.listDay()).toMatchObject({ hasActiveRules: false, items: [] });
    expect(tx.list(page)).toMatchObject({ total: 4 });
    expect(tx.list(page).items.every((t) => t.commute === undefined)).toBe(true);
  });

  it("覆盖新增、改为休息日与删除均立即生效，已有各状态班次原样保留", () => {
    commute.saveOverride({ date: today, day_type: "holiday" });
    commute.saveRule(rule());
    expect(commute.listDay().items).toEqual([]);
    commute.removeOverride(today);
    expect(commute.listDay().items).toHaveLength(2);
    const holiday = "2026-02-16";
    vi.setSystemTime(new Date(2026, 1, 16, 12));
    commute.saveOverride({ date: holiday, day_type: "workday", note: "轮班" });
    const [am, pm] = commute.listDay().items;
    expect(commute.listDay().dayInfo).toMatchObject({ isWorkday: true, label: "手动工作日" });
    commute.skipOccurrence(am!.id);
    commute.adjustOccurrence(pm!.id, { category_id: pm!.category_id, subtag_id: pm!.subtag_id, amount_cents: 2 });
    const before = commute.listDay().items;
    commute.saveOverride({ date: today, day_type: "holiday" });
    commute.saveOverride({ date: holiday, day_type: "holiday" });
    expect(commute.listDay(today).items.map((s) => s.status)).toEqual(["auto", "auto"]);
    expect(commute.listDay()).toMatchObject({ dayInfo: { isWorkday: false }, items: before });
    commute.removeOverride(holiday);
    expect(commute.listDay()).toMatchObject({ dayInfo: { source: "holiday" }, items: before });
  });

  it.each(["members", "categories", "subtags"] as const)("归档 %s 时暂停引用计划，暂停后可保留已归档归属", (kind) => {
    const plan = commute.saveRule(rule({ start_date: "2026-03-01" }));
    const id = { members: plan.member_id, categories: plan.category_id, subtags: plan.subtag_id }[kind];
    expect(catalog[kind].remove(id)).toBe("archived");
    expect(commute.listRules()[0]?.is_active).toBe(false);
    expect(() => commute.setRuleActive(plan.id, true)).toThrow(/归档/);
    expect(commute.saveRule({ ...plan, is_active: false, note: "暂停" }, plan.id).note).toBe("暂停");
    expect(commute.runAutoGeneration("2026-03-02")).toEqual([]);
  });

  it("计划换分类后，只有已跳过班次引用的旧子标签也可归档并恢复历史默认", () => {
    const plan = commute.saveRule(rule({ trips_per_day: 1 }));
    const item = commute.listDay().items[0]!;
    commute.skipOccurrence(item.id);
    commute.saveRule({ ...plan, subtag_id: tag("打车").id }, plan.id);
    expect(catalog.subtags.remove(plan.subtag_id)).toBe("archived");
    expect(commute.listRules()[0]?.is_active).toBe(false);
    commute.restoreOccurrence(item.id);
    expect(tx.list(page).items[0]).toMatchObject({ subtag_id: plan.subtag_id, amount_cents: 600, commute: { status: "auto" } });
  });

  it("服务与数据库共同拒绝非法日期、金额、收支类型、班次与归属", () => {
    const salary = tag("基本工资");
    const input = rule();
    for (const invalid of [{ start_date: "2026-02-30" }, { start_date: "0001-01-01" }, { amount_cents: 0 },
      { amount_cents: 1.5 }, { trips_per_day: 3 }, { category_id: salary.category_id, subtag_id: salary.id },
      { subtag_id: salary.id }, { member_id: 9999 }]) {
      expect(() => commute.saveRule({ ...input, ...invalid } as CommuteRuleInput)).toThrow();
    }
    const plan = commute.saveRule(input);
    for (const assignment of ["amount_cents = 2.5", "trips_per_day = 0", "start_date = '2026-02-30'", "is_active = 7",
      "type = 'income'", `subtag_id = ${salary.id}`, `category_id = ${salary.category_id}, subtag_id = ${salary.id}`]) {
      expect(() => db.run("UPDATE commute_rules SET " + assignment + " WHERE id = ?", [plan.id])).toThrow();
    }
    const item = commute.listDay().items[0]!;
    expect(() => db.run("UPDATE commute_occurrences SET slot_index = 1 WHERE id = ?", [item.id])).toThrow(/UNIQUE/);
    expect(() => db.run("UPDATE commute_occurrences SET status = 'skipped' WHERE id = ?", [item.id])).toThrow(/CHECK/);
    expect(() => commute.adjustOccurrence(item.id, { category_id: plan.category_id, subtag_id: salary.id, amount_cents: 200 })).toThrow();
    expect(commute.getOccurrence(item.id)).toEqual(item);
  });

  it("流水与班次必须一起落盘；末步失败不会发布部分计划或孤立流水", () => {
    db.run(`CREATE TRIGGER reject_evening BEFORE INSERT ON commute_occurrences WHEN NEW.slot_index = 1
      BEGIN SELECT RAISE(ABORT, '模拟班次写入失败'); END`);
    const before = readFileSync(db.dbPath);
    expect(() => commute.saveRule(rule())).toThrow(/模拟班次/);
    expect(readFileSync(db.dbPath)).toEqual(before);
    expect(commute.listRules()).toEqual([]);
    expect(tx.list(page).items).toEqual([]);
    db.run("DROP TRIGGER reject_evening");
    commute.saveRule(rule());
    expect(commute.listDay().items).toHaveLength(2);
  });

  it("v2 全量往返保留跳过与改价班次、序列及覆盖；v1 恢复后仍可新建通勤", () => {
    const legacy = tx.save({ ...rule(), type: "expense", date: today, amount_cents: 12 });
    const { commute_rules: _r, commute_occurrences: _o, calendar_overrides: _c, ...oldTables } = v2Snapshot().data;
    const v1: BackupSnapshot = { schemaVersion: 1, exportedAt: new Date().toISOString(), data: oldTables };
    commute.saveOverride({ date: today, day_type: "workday", note: "轮班" });
    const plan = commute.saveRule(rule());
    const [am, pm] = commute.listDay().items;
    commute.adjustOccurrence(am!.id, { ...am!, subtag_id: tag("打车").id, amount_cents: 2780 });
    commute.skipOccurrence(pm!.id);
    const snapshot = v2Snapshot();
    commute.removeRule(plan.id);
    backup.restoreBackupSnapshot(JSON.parse(JSON.stringify(snapshot)));
    expect(v2Snapshot().data).toEqual(snapshot.data);
    expect(commute.runAutoGeneration()).toEqual([]);
    const next = commute.saveRule(rule({ trips_per_day: 1 }));
    expect(next.id).toBe(plan.id + 1);
    expect(commute.listDay().items.at(-1)!.id).toBe(pm!.id + 1);
    backup.restoreBackupSnapshot(v1);
    expect(v2Snapshot().data).toEqual({ ...oldTables, commute_rules: [], commute_occurrences: [], calendar_overrides: [] });
    expect(tx.list(page).items[0]).toMatchObject(legacy);
    expect(commute.saveRule(rule()).id).toBe(1);
    expect(tx.list(page).total).toBe(3);
  });

  it("损坏的 v2 快照在替换前拒绝，保持文件和当前班次原样", () => {
    commute.saveRule(rule());
    const original = v2Snapshot();
    const bytes = readFileSync(db.dbPath);
    const corrupt: ((d: typeof original.data) => void)[] = [
      (d) => { Reflect.deleteProperty(d, "calendar_overrides"); },
      (d) => { d.commute_rules[0]!.slot_labels.pop(); },
      (d) => { d.commute_occurrences[0]!.status = "skipped"; },
      (d) => { d.commute_occurrences[0]!.transaction_id = 99999; },
      (d) => { d.commute_occurrences[0]!.default_amount_cents++; },
      (d) => { d.commute_occurrences[0]!.default_subtag_id = tag("外卖").id; },
      (d) => { d.commute_occurrences[1]!.slot_index = 0; },
      (d) => { d.commute_occurrences[0]!.trips_per_day = 1; },
      (d) => { d.commute_occurrences.pop(); },
      (d) => { d.calendar_overrides.push({ date: "2026-02-31", day_type: "workday", note: "", updated_at: original.exportedAt }); },
    ];
    for (const change of corrupt) {
      const copy = structuredClone(original);
      change(copy.data);
      expect(() => backup.restoreBackupSnapshot(copy)).toThrow(/备份无效/);
    }
    expect(v2Snapshot().data).toEqual(original.data);
    expect(readFileSync(db.dbPath)).toEqual(bytes);
  });
});
