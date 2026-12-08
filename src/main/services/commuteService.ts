import { localDate } from "../../shared/date";
import { commuteAdjustmentNote } from "../../shared/money";
import type {
  CalendarOverride, CalendarOverrideInput, CommuteAdjustInput, CommuteDayView, CommuteOccurrenceDetail,
  CommuteRule, CommuteRuleInput, Transaction, TransactionInput,
} from "../../shared/types";
import { describeCalendarDay, earliestCommuteDate, enumerateDates, isStatutoryWorkday } from "../../shared/workday";
import type { LedgerDatabase } from "../db/database";
import {
  deleteRow, entryFields, getRow, requireBoolean, requireDate, requireId, requireName, saveRow, validateEntry, type Tables,
} from "./records";
import { createTransactionService, insertTransactions } from "./transactionService";

const detailSelect = `SELECT o.*, r.name AS rule_name, m.name AS member_name, m.color AS member_color,
  ds.name AS default_subtag_name, COALESCE(t.category_id, o.default_category_id) AS category_id,
  COALESCE(t.subtag_id, o.default_subtag_id) AS subtag_id, COALESCE(s.name, ds.name) AS subtag_name,
  COALESCE(t.amount_cents, o.default_amount_cents) AS amount_cents, COALESCE(t.note, o.default_note) AS note
  FROM commute_occurrences o JOIN commute_rules r ON r.id = o.rule_id JOIN members m ON m.id = o.member_id
  JOIN subtags ds ON ds.id = o.default_subtag_id LEFT JOIN transactions t ON t.id = o.transaction_id
  LEFT JOIN subtags s ON s.id = t.subtag_id`;

function readRule({ slot_labels_json, is_active, ...row }: Tables["commute_rules"]): CommuteRule {
  return { ...row, slot_labels: JSON.parse(slot_labels_json), is_active: Boolean(is_active) };
}

export function createCommuteService(db: LedgerDatabase) {
  function listOverrides(): CalendarOverride[] {
    return db.query("SELECT * FROM calendar_overrides ORDER BY date DESC");
  }

  function getOccurrence(id: number): CommuteOccurrenceDetail {
    const [item] = db.query<CommuteOccurrenceDetail>(detailSelect + " WHERE o.id = ?", [requireId(id)]);
    if (!item) throw new Error("通勤班次不存在");
    return item;
  }

  function runAutoGeneration(todayDate = localDate()): Transaction[] {
    requireDate(todayDate);
    const rules = db.query<Tables["commute_rules"]>(`SELECT r.* FROM commute_rules r
      JOIN members m ON m.id = r.member_id JOIN categories c ON c.id = r.category_id JOIN subtags s ON s.id = r.subtag_id
      WHERE r.is_active = 1 AND NOT (m.is_archived OR c.is_archived OR s.is_archived) AND r.start_date <= ?
      ORDER BY r.id`, [todayDate]).map(readRule);
    if (!rules.length) return [];
    const overrides = new Map(listOverrides().map((o) => [o.date, o]));
    const due: { rule: CommuteRule; date: string; trips: number; slot: number; label: string; note: string }[] = [];
    for (const rule of rules) {
      const recorded = new Map<string, boolean[]>();
      for (const row of db.query<Pick<CommuteOccurrenceDetail, "date" | "slot_index" | "trips_per_day">>(
        "SELECT date, slot_index, trips_per_day FROM commute_occurrences WHERE rule_id = ? AND date BETWEEN ? AND ?",
        [rule.id, rule.start_date, todayDate])) {
        // The array length freezes this day's schedule, even after a one-trip rule becomes a two-trip rule.
        const slots = recorded.get(row.date) ?? Array<boolean>(row.trips_per_day).fill(false);
        slots[row.slot_index] = true;
        recorded.set(row.date, slots);
      }
      for (const date of enumerateDates(rule.start_date, todayDate)) {
        if (!isStatutoryWorkday(date, overrides)) continue;
        const slots = recorded.get(date);
        rule.slot_labels.forEach((label, slot) => {
          if (slots && (slot >= slots.length || slots[slot])) return;
          due.push({ rule, date, trips: slots?.length ?? rule.trips_per_day, slot, label, note: label + (rule.note ? " · " + rule.note : "") });
        });
      }
    }
    if (!due.length) return [];
    return db.transaction(() => {
      const transactions = insertTransactions(db, due.map(({ rule, date, note }) => ({
        ...entryFields(rule), date, note, recurring_template_id: null, recurring_period: null,
      })));
      db.writeRows(`INSERT INTO commute_occurrences (rule_id, date, trips_per_day, slot_index, slot_label, member_id, status, transaction_id,
        default_category_id, default_subtag_id, default_amount_cents, default_note, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'auto', ?, ?, ?, ?, ?, ?, ?)`, due.map(({ rule, date, trips, slot, label, note }, i) => {
        const tx = transactions[i]!;
        return [rule.id, date, trips, slot, label, rule.member_id, tx.id, rule.category_id, rule.subtag_id, rule.amount_cents, note, tx.created_at, tx.updated_at];
      }));
      return transactions;
    });
  }

  function writeOccurrence(item: CommuteOccurrenceDetail, input?: CommuteAdjustInput): void {
    const current = item.transaction_id === null ? undefined : getRow(db, "transactions", item.transaction_id);
    const defaults: TransactionInput = { type: "expense", category_id: item.default_category_id, subtag_id: item.default_subtag_id,
      amount_cents: item.default_amount_cents, date: item.date, member_id: item.member_id, note: item.default_note };
    let entry = defaults;
    if (input) {
      if (input.note !== undefined && typeof input.note !== "string") throw new Error("备注必须为文本");
      entry = { ...defaults, date: current?.date ?? item.date, member_id: current?.member_id ?? item.member_id,
        category_id: input.category_id, subtag_id: input.subtag_id, amount_cents: input.amount_cents, note: input.note?.trim() ?? "" };
    }
    // Restoring a historical assignment may legitimately select its archived member or tag again.
    validateEntry(db, entry, input ? current ?? defaults : defaults);
    if (input && !entry.note) {
      const tag = getRow(db, "subtags", entry.subtag_id);
      entry.note = commuteAdjustmentNote(item.slot_label, item.default_subtag_name, item.default_amount_cents, tag.name, entry.amount_cents);
    }
    db.transaction(() => {
      const updated_at = new Date().toISOString();
      const tx = current ? saveRow(db, "transactions", { ...entry, updated_at }, current.id)
        : insertTransactions(db, [{ ...entry, recurring_template_id: null, recurring_period: null }])[0]!;
      saveRow(db, "commute_occurrences", { transaction_id: tx.id, status: input ? "modified" : "auto", updated_at }, item.id);
    });
  }

  return {
    listRules(): CommuteRule[] {
      return db.query<Tables["commute_rules"]>("SELECT * FROM commute_rules ORDER BY id").map(readRule);
    },
    saveRule(input: CommuteRuleInput, id?: number): CommuteRule {
      const name = requireName(input.name);
      requireDate(input.start_date);
      if (input.start_date < earliestCommuteDate) throw new Error("通勤起始日期不能早于 " + earliestCommuteDate);
      if (input.type !== undefined && input.type !== "expense") throw new Error("通勤计划必须为支出");
      if (input.trips_per_day !== 1 && input.trips_per_day !== 2) throw new Error("每天通勤趟数必须为 1 或 2");
      requireBoolean(input.is_active);
      const fields = entryFields({ ...input, type: "expense" });
      const current = id === undefined ? undefined : getRow(db, "commute_rules", id);
      validateEntry(db, fields, input.is_active ? undefined : current);
      const labels = current?.trips_per_day === input.trips_per_day ? current.slot_labels_json :
        JSON.stringify(input.trips_per_day === 1 ? ["日常通勤"] : ["早通勤", "晚通勤"]);
      return db.transaction(() => {
        const now = new Date().toISOString();
        const rule = readRule(saveRow(db, "commute_rules", { ...fields, name, start_date: input.start_date,
          trips_per_day: input.trips_per_day, slot_labels_json: labels, is_active: Number(input.is_active),
          updated_at: now, ...(current ? {} : { created_at: now }) }, id));
        if (rule.is_active) runAutoGeneration();
        return rule;
      });
    },
    setRuleActive(id: number, active: boolean): void {
      requireBoolean(active);
      if (active) validateEntry(db, getRow(db, "commute_rules", id));
      db.transaction(() => {
        saveRow(db, "commute_rules", { is_active: Number(active), updated_at: new Date().toISOString() }, id);
        if (active) runAutoGeneration();
      });
    },
    removeRule: (id: number) => deleteRow(db, "commute_rules", id),
    listOverrides,
    saveOverride({ date, day_type, note = "" }: CalendarOverrideInput): void {
      requireDate(date);
      if (day_type !== "workday" && day_type !== "holiday") throw new Error("请选择工作日或休息日");
      if (typeof note !== "string") throw new Error("备注必须为文本");
      db.transaction(() => {
        db.run(`INSERT INTO calendar_overrides (date, day_type, note, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(date) DO UPDATE SET day_type = excluded.day_type, note = excluded.note, updated_at = excluded.updated_at`,
          [date, day_type, note.trim(), new Date().toISOString()]);
        runAutoGeneration();
      });
    },
    removeOverride(date: string): void {
      requireDate(date);
      db.transaction(() => {
        db.run("DELETE FROM calendar_overrides WHERE date = ?", [date]);
        runAutoGeneration();
      });
    },
    runAutoGeneration,
    listDay(date = localDate()): CommuteDayView {
      requireDate(date);
      const dayInfo = describeCalendarDay(date, db.query<CalendarOverride>("SELECT * FROM calendar_overrides WHERE date = ?", [date]));
      const hasActiveRules = db.query("SELECT 1 FROM commute_rules WHERE is_active = 1 LIMIT 1").length > 0;
      const items = db.query<CommuteOccurrenceDetail>(detailSelect + " WHERE o.date = ? ORDER BY m.sort_order, r.id, o.slot_index", [date]);
      return { date, dayInfo, hasActiveRules, items };
    },
    getOccurrence,
    adjustOccurrence(id: number, input: CommuteAdjustInput): void {
      if (!input) throw new Error("请选择通勤方式并填写实付金额");
      writeOccurrence(getOccurrence(id), input);
    },
    skipOccurrence(id: number): void {
      const item = getRow(db, "commute_occurrences", id);
      if (item.transaction_id !== null) createTransactionService(db).remove(item.transaction_id);
    },
    restoreOccurrence: (id: number) => writeOccurrence(getOccurrence(id)),
  };
}
