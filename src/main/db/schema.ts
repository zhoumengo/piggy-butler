import type { Database } from "sql.js";
import { defaultCategories, defaultFoodCategories, defaultMembers, defaultStorageZones } from "../../shared/presets";
import { earliestCommuteDate } from "../../shared/workday";

const id = "INTEGER PRIMARY KEY AUTOINCREMENT";
const flag = (column: string, initial = 0) =>
  `INTEGER NOT NULL DEFAULT ${initial} CHECK (${column} IN (0, 1))`;
const entryType = "TEXT NOT NULL CHECK (type IN ('expense', 'income'))";
const positiveCents = (column: string) =>
  `INTEGER NOT NULL CHECK (typeof(${column}) = 'integer' AND ${column} BETWEEN 1 AND 9007199254740991)`;
const amount = positiveCents("amount_cents");
const yearPattern = "[0-9][0-9][0-9][0-9]";
const calendarMonth = (column: string) =>
  `(${column} GLOB '${yearPattern}-[0-9][0-9]' AND substr(${column}, 1, 4) <> '0000' AND substr(${column}, 6, 2) BETWEEN '01' AND '12')`;
const calendarDate = (column: string) =>
  `(${column} GLOB '${yearPattern}-[0-9][0-9]-[0-9][0-9]' AND substr(${column}, 1, 4) <> '0000' AND date(${column}, '+0 days') IS ${column})`;

// Composite foreign keys also protect historical entries when a parent is edited.
const classificationKeys = `
  FOREIGN KEY (category_id, type) REFERENCES categories(id, type),
  FOREIGN KEY (subtag_id, category_id) REFERENCES subtags(id, category_id)`;

const schemaV1 = `
  CREATE TABLE members (
    id ${id}, name TEXT NOT NULL UNIQUE, color TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0, is_archived ${flag("is_archived")}
  );
  CREATE TABLE categories (
    id ${id}, type ${entryType}, name TEXT NOT NULL, color TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0, is_archived ${flag("is_archived")},
    UNIQUE (type, name), UNIQUE (id, type)
  );
  CREATE TABLE subtags (
    id ${id}, category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, is_archived ${flag("is_archived")},
    UNIQUE (category_id, name), UNIQUE (id, category_id)
  );
  CREATE TABLE recurring_templates (
    id ${id}, name TEXT NOT NULL, type ${entryType}, amount_cents ${amount},
    category_id INTEGER NOT NULL, subtag_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL REFERENCES members(id), note TEXT NOT NULL DEFAULT '',
    day_of_month INTEGER NOT NULL CHECK (typeof(day_of_month) = 'integer' AND day_of_month BETWEEN 1 AND 31),
    auto_generate ${flag("auto_generate", 1)},
    start_month TEXT NOT NULL CHECK ${calendarMonth("start_month")}, is_active ${flag("is_active", 1)},
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    ${classificationKeys}
  );
  CREATE TABLE transactions (
    id ${id}, type ${entryType}, date TEXT NOT NULL CHECK ${calendarDate("date")}, amount_cents ${amount},
    category_id INTEGER NOT NULL, subtag_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL REFERENCES members(id), note TEXT NOT NULL DEFAULT '',
    recurring_template_id INTEGER REFERENCES recurring_templates(id) ON DELETE SET NULL,
    recurring_period TEXT CHECK (recurring_period IS NULL OR ${calendarMonth("recurring_period")}),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    ${classificationKeys}
  );
  CREATE INDEX idx_transactions_date ON transactions(date);
  CREATE INDEX idx_transactions_type_date ON transactions(type, date);
  CREATE INDEX idx_transactions_category_subtag ON transactions(category_id, subtag_id);
  CREATE INDEX idx_transactions_member ON transactions(member_id);
  CREATE UNIQUE INDEX idx_transactions_recurring_period ON transactions(recurring_template_id, recurring_period)
    WHERE recurring_template_id IS NOT NULL AND recurring_period IS NOT NULL;
  CREATE TABLE budgets (
    id ${id}, month TEXT NOT NULL CHECK (month = 'DEFAULT' OR ${calendarMonth("month")}),
    category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE, amount_cents ${amount}
  );
  CREATE UNIQUE INDEX idx_budgets_month_cat ON budgets(month, COALESCE(category_id, 0));
  CREATE TABLE ai_profiles (
    id ${id}, name TEXT NOT NULL,
    provider_preset TEXT NOT NULL CHECK (provider_preset IN ('deepseek','qwen','kimi','openai','siliconflow','ollama','custom')),
    base_url TEXT NOT NULL, model TEXT NOT NULL, api_key_encrypted TEXT NOT NULL DEFAULT '',
    is_active ${flag("is_active")}, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE household_profile (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    members_desc TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '',
    savings_goal TEXT NOT NULL DEFAULT '', extra_context TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
  );
  CREATE TABLE ai_reports (
    id ${id}, title TEXT NOT NULL, start_date TEXT NOT NULL CHECK ${calendarDate("start_date")},
    end_date TEXT NOT NULL CHECK (${calendarDate("end_date")} AND end_date >= start_date),
    member_ids_json TEXT NOT NULL, include_full_details ${flag("include_full_details")},
    profile_name TEXT NOT NULL, model_name TEXT NOT NULL, context_snapshot_json TEXT NOT NULL,
    report_markdown TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE ai_messages (
    id ${id}, report_id INTEGER NOT NULL REFERENCES ai_reports(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')), content TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TRIGGER keep_budget_category_expense BEFORE UPDATE OF type ON categories
  WHEN NEW.type = 'income' AND EXISTS (SELECT 1 FROM budgets WHERE category_id = OLD.id)
  BEGIN SELECT RAISE(ABORT, '预算分类必须为支出'); END;
`;

export function migrateToV1(db: Database): void {
  db.run(schemaV1);
  for (const event of ["INSERT", "UPDATE OF category_id"]) {
    db.run(`CREATE TRIGGER check_budget_category_${event === "INSERT" ? "insert" : "update"}
      BEFORE ${event} ON budgets WHEN (SELECT type FROM categories WHERE id = NEW.category_id) = 'income'
      BEGIN SELECT RAISE(ABORT, '预算分类必须为支出'); END;`);
  }
  defaultMembers.forEach(({ name, color }, order) =>
    db.run("INSERT INTO members (name, color, sort_order) VALUES (?, ?, ?)", [name, color, order]));
  defaultCategories.forEach(({ type, name, color, subtags }, order) => {
    db.run("INSERT INTO categories (type, name, color, sort_order) VALUES (?, ?, ?, ?)", [type, name, color, order]);
    const categoryId = db.exec("SELECT last_insert_rowid()")[0]!.values[0]![0]!;
    subtags.forEach((subtag, index) =>
      db.run("INSERT INTO subtags (category_id, name, sort_order) VALUES (?, ?, ?)", [categoryId, subtag, index]));
  });
  const now = new Date().toISOString();
  db.run("INSERT INTO household_profile (id, updated_at) VALUES (1, ?)", [now]);
  db.run("INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?)", [now]);
}

export function migrateToV2(db: Database): void {
  db.run(`
    CREATE TABLE commute_rules (
      id ${id}, name TEXT NOT NULL CHECK (length(trim(name)) > 0),
      type TEXT NOT NULL DEFAULT 'expense' CHECK (type = 'expense'),
      member_id INTEGER NOT NULL REFERENCES members(id), category_id INTEGER NOT NULL, subtag_id INTEGER NOT NULL,
      amount_cents ${amount}, trips_per_day INTEGER NOT NULL CHECK (trips_per_day IN (1, 2)),
      slot_labels_json TEXT NOT NULL CHECK (json_valid(slot_labels_json) AND json_type(slot_labels_json) = 'array'
        AND json_array_length(slot_labels_json) = trips_per_day
        AND json_type(slot_labels_json, '$[0]') = 'text' AND length(trim(json_extract(slot_labels_json, '$[0]'))) > 0
        AND (trips_per_day = 1 OR (json_type(slot_labels_json, '$[1]') = 'text' AND length(trim(json_extract(slot_labels_json, '$[1]'))) > 0))),
      note TEXT NOT NULL DEFAULT '', start_date TEXT NOT NULL CHECK (${calendarDate("start_date")} AND start_date >= '${earliestCommuteDate}'),
      is_active ${flag("is_active", 1)}, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      ${classificationKeys}
    );
    CREATE TABLE commute_occurrences (
      id ${id}, rule_id INTEGER NOT NULL REFERENCES commute_rules(id) ON DELETE CASCADE,
      type TEXT NOT NULL DEFAULT 'expense' CHECK (type = 'expense'), member_id INTEGER NOT NULL REFERENCES members(id),
      date TEXT NOT NULL CHECK ${calendarDate("date")}, trips_per_day INTEGER NOT NULL CHECK (trips_per_day IN (1, 2)),
      slot_index INTEGER NOT NULL CHECK (slot_index IN (0, 1) AND slot_index < trips_per_day),
      slot_label TEXT NOT NULL CHECK (length(trim(slot_label)) > 0),
      status TEXT NOT NULL CHECK (status IN ('auto', 'modified', 'skipped')),
      transaction_id INTEGER UNIQUE REFERENCES transactions(id),
      default_category_id INTEGER NOT NULL, default_subtag_id INTEGER NOT NULL,
      default_amount_cents ${positiveCents("default_amount_cents")}, default_note TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      CHECK ((status = 'skipped') = (transaction_id IS NULL)),
      UNIQUE (rule_id, date, slot_index),
      FOREIGN KEY (default_category_id, type) REFERENCES categories(id, type),
      FOREIGN KEY (default_subtag_id, default_category_id) REFERENCES subtags(id, category_id)
    );
    CREATE INDEX idx_commute_occurrences_date ON commute_occurrences(date);
    CREATE TABLE calendar_overrides (
      date TEXT NOT NULL PRIMARY KEY CHECK ${calendarDate("date")},
      day_type TEXT NOT NULL CHECK (day_type IN ('workday', 'holiday')), note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
    );
  `);
  db.run("INSERT INTO schema_migrations (version, applied_at) VALUES (2, ?)", [new Date().toISOString()]);
}

export function seedInventoryCatalogs(db: Database): void {
  defaultStorageZones.forEach((zone, order) => db.run(`INSERT INTO storage_zones
    (name, temp_type, expiry_warn_days, best_before_warn_days, sort_order) VALUES (?, ?, ?, ?, ?)`,
    [zone.name, zone.temp_type, zone.expiry_warn_days, zone.best_before_warn_days, order]));
  defaultFoodCategories.forEach((name, order) =>
    db.run("INSERT INTO food_categories (name, sort_order) VALUES (?, ?)", [name, order]));
}

export function migrateToV3(db: Database): void {
  const intRange = (column: string, minimum = 0) =>
    `(typeof(${column}) = 'integer' AND ${column} BETWEEN ${minimum} AND 9007199254740991)`;
  const sort = `INTEGER NOT NULL DEFAULT 0 CHECK ${intRange("sort_order", -Number.MAX_SAFE_INTEGER)}`;
  const name = "TEXT NOT NULL CHECK (length(trim(name)) > 0)";
  db.run(`
    CREATE TABLE storage_zones (
      id ${id}, name ${name} UNIQUE,
      temp_type TEXT NOT NULL CHECK (temp_type IN ('chilled','frozen','deep_freeze','ambient')),
      expiry_warn_days INTEGER NOT NULL CHECK ${intRange("expiry_warn_days", 1)},
      best_before_warn_days INTEGER NOT NULL CHECK ${intRange("best_before_warn_days")},
      sort_order ${sort}, is_archived ${flag("is_archived")}
    );
    CREATE TABLE food_categories (
      id ${id}, name ${name} UNIQUE, sort_order ${sort}, is_archived ${flag("is_archived")}
    );
    CREATE TABLE inventory_batches (
      id ${id}, name ${name}, zone_id INTEGER NOT NULL REFERENCES storage_zones(id),
      food_category_id INTEGER NOT NULL REFERENCES food_categories(id),
      inbound_date TEXT NOT NULL CHECK ${calendarDate("inbound_date")},
      initial_weight_g INTEGER NOT NULL CHECK ${intRange("initial_weight_g", 1)},
      remaining_weight_g INTEGER NOT NULL CHECK (${intRange("remaining_weight_g")} AND remaining_weight_g <= initial_weight_g),
      initial_count INTEGER CHECK (initial_count IS NULL OR ${intRange("initial_count", 1)}),
      remaining_count INTEGER CHECK (remaining_count IS NULL OR (${intRange("remaining_count")} AND remaining_count <= initial_count)),
      count_unit TEXT NOT NULL DEFAULT '',
      best_before_date TEXT CHECK (best_before_date IS NULL OR ${calendarDate("best_before_date")}),
      expiry_date TEXT CHECK (expiry_date IS NULL OR ${calendarDate("expiry_date")}),
      cost_cents INTEGER CHECK (cost_cents IS NULL OR ${intRange("cost_cents")}),
      transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
      source_batch_id INTEGER REFERENCES inventory_batches(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','consumed','discarded')),
      note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, closed_at TEXT,
      CHECK (best_before_date <= expiry_date), CHECK (source_batch_id <> id),
      CHECK ((initial_count IS NULL) = (remaining_count IS NULL)),
      CHECK ((status = 'active') = (remaining_weight_g > 0) AND (status = 'active') = (closed_at IS NULL)),
      CHECK (remaining_weight_g > 0 OR remaining_count IS NULL OR remaining_count = 0)
    );
    CREATE INDEX idx_inventory_batches_zone ON inventory_batches(zone_id, status);
    CREATE INDEX idx_inventory_batches_category ON inventory_batches(food_category_id, status);
    CREATE INDEX idx_inventory_batches_transaction ON inventory_batches(transaction_id);
    CREATE INDEX idx_inventory_batches_source ON inventory_batches(source_batch_id);
    CREATE TABLE inventory_movements (
      id ${id}, batch_id INTEGER NOT NULL REFERENCES inventory_batches(id) ON DELETE CASCADE,
      action TEXT NOT NULL CHECK (action IN ('inbound','consume','discard','transfer_out','transfer_in','adjust')),
      date TEXT NOT NULL CHECK ${calendarDate("date")},
      weight_delta_g INTEGER NOT NULL CHECK ${intRange("weight_delta_g", -Number.MAX_SAFE_INTEGER)},
      count_delta INTEGER CHECK (count_delta IS NULL OR ${intRange("count_delta", -Number.MAX_SAFE_INTEGER)}),
      related_zone_id INTEGER REFERENCES storage_zones(id),
      related_batch_id INTEGER REFERENCES inventory_batches(id) ON DELETE SET NULL,
      waste_cost_cents INTEGER CHECK (waste_cost_cents IS NULL OR (action = 'discard' AND ${intRange("waste_cost_cents")})),
      note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
      CHECK (action = 'adjust' OR
        (action IN ('inbound','transfer_in') AND weight_delta_g > 0 AND COALESCE(count_delta, 0) >= 0) OR
        (action IN ('consume','discard','transfer_out') AND weight_delta_g < 0 AND COALESCE(count_delta, 0) <= 0))
    );
    CREATE INDEX idx_inventory_movements_batch ON inventory_movements(batch_id, date, id);
    CREATE INDEX idx_inventory_movements_date ON inventory_movements(date, id);
    CREATE INDEX idx_inventory_movements_zone ON inventory_movements(related_zone_id);
  `);
  seedInventoryCatalogs(db);
  db.run("INSERT INTO schema_migrations (version, applied_at) VALUES (3, ?)", [new Date().toISOString()]);
}

export function migrateToV4(db: Database): void {
  const cents = (column: string, min = 0, max = Number.MAX_SAFE_INTEGER) =>
    `INTEGER NOT NULL CHECK (typeof(${column}) = 'integer' AND ${column} BETWEEN ${min} AND ${max})`;
  const month = `TEXT NOT NULL CHECK ${calendarMonth("month")}`;
  const tx = "INTEGER REFERENCES transactions(id) ON DELETE SET NULL";
  const mortgage = "INTEGER NOT NULL REFERENCES mortgage_plans(id) ON DELETE CASCADE";
  db.run(`
    CREATE TABLE provident_fund_accounts (
      id ${id}, member_id INTEGER NOT NULL UNIQUE REFERENCES members(id),
      balance_cents ${cents("balance_cents")}, monthly_contribution_cents ${cents("monthly_contribution_cents")},
      personal_contribution_cents ${cents("personal_contribution_cents")}, company_contribution_cents ${cents("company_contribution_cents")},
      note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL,
      CHECK (personal_contribution_cents + company_contribution_cents IN (0, monthly_contribution_cents))
    );
    CREATE TABLE mortgage_plans (
      id ${id}, name TEXT NOT NULL CHECK (length(trim(name)) > 0),
      mode TEXT NOT NULL CHECK (mode IN ('plan','active','paid_off')),
      loan_type TEXT NOT NULL CHECK (loan_type IN ('fund','commercial','combo')),
      house_price_cents ${cents("house_price_cents")}, down_payment_cents ${cents("down_payment_cents")},
      fund_principal_cents ${cents("fund_principal_cents")}, fund_rate_milli_pct ${cents("fund_rate_milli_pct", 0, 30000)},
      fund_term_months ${cents("fund_term_months", 0, 9999 * 12)}, commercial_principal_cents ${cents("commercial_principal_cents")},
      commercial_rate_milli_pct ${cents("commercial_rate_milli_pct", 0, 30000)}, commercial_term_months ${cents("commercial_term_months", 0, 9999 * 12)},
      repayment_method TEXT NOT NULL CHECK (repayment_method IN ('equal_installment','equal_principal')),
      start_month TEXT CHECK (start_month IS NULL OR ${calendarMonth("start_month")}),
      use_fund_balance_offset ${flag("use_fund_balance_offset")}, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      CHECK (mode = 'plan' OR start_month IS NOT NULL), CHECK (house_price_cents = 0 OR down_payment_cents <= house_price_cents),
      CHECK ((fund_principal_cents > 0) = (loan_type <> 'commercial') AND (fund_term_months > 0) = (fund_principal_cents > 0)),
      CHECK ((commercial_principal_cents > 0) = (loan_type <> 'fund') AND (commercial_term_months > 0) = (commercial_principal_cents > 0)),
      CHECK (fund_principal_cents + commercial_principal_cents <= 9007199254740991)
    );
    CREATE TABLE provident_fund_records (
      id ${id}, account_id INTEGER NOT NULL REFERENCES provident_fund_accounts(id) ON DELETE CASCADE, month ${month},
      record_type TEXT NOT NULL CHECK (record_type IN ('contribution','mortgage_offset','prepayment_offset','withdraw','adjust')),
      amount_cents ${cents("amount_cents", -Number.MAX_SAFE_INTEGER)}, balance_after_cents ${cents("balance_after_cents")},
      related_mortgage_id INTEGER REFERENCES mortgage_plans(id) ON DELETE SET NULL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
      CHECK ((record_type = 'contribution' AND amount_cents >= 0) OR (record_type = 'adjust' AND amount_cents <> 0)
        OR (record_type IN ('mortgage_offset','prepayment_offset','withdraw') AND amount_cents < 0))
    );
    CREATE UNIQUE INDEX idx_fund_contribution_month ON provident_fund_records(account_id, month) WHERE record_type = 'contribution';
    CREATE INDEX idx_fund_records_account_month ON provident_fund_records(account_id, month, id);
    CREATE INDEX idx_fund_records_mortgage ON provident_fund_records(related_mortgage_id);
    CREATE TABLE mortgage_payments (
      id ${id}, mortgage_id ${mortgage}, month ${month}, total_payment_cents ${cents("total_payment_cents")},
      principal_cents ${cents("principal_cents")}, interest_cents ${cents("interest_cents")},
      fund_offset_cents ${cents("fund_offset_cents")}, cash_paid_cents ${cents("cash_paid_cents")},
      transaction_id ${tx}, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, UNIQUE (mortgage_id, month),
      CHECK (principal_cents + interest_cents = total_payment_cents AND fund_offset_cents + cash_paid_cents = total_payment_cents)
    );
    CREATE INDEX idx_mortgage_payments_transaction ON mortgage_payments(transaction_id);
    CREATE TABLE mortgage_prepayments (
      id ${id}, mortgage_id ${mortgage}, month ${month}, loan_leg TEXT NOT NULL CHECK (loan_leg IN ('fund','commercial')),
      amount_cents ${amount}, strategy TEXT NOT NULL CHECK (strategy IN ('shorten_term','reduce_payment')),
      funding_source TEXT NOT NULL CHECK (funding_source IN ('provident_fund','cash')),
      after_monthly_payment ${flag("after_monthly_payment")}, transaction_id ${tx}, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
      CHECK (funding_source = 'cash' OR transaction_id IS NULL)
    );
    CREATE INDEX idx_mortgage_prepayments_month ON mortgage_prepayments(mortgage_id, month, id);
    CREATE INDEX idx_mortgage_prepayments_transaction ON mortgage_prepayments(transaction_id);
  `);
  db.run("INSERT INTO schema_migrations (version, applied_at) VALUES (4, ?)", [new Date().toISOString()]);
}
