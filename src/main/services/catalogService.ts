import type { CategoryInput, FoodCategoryInput, MemberInput, RemovalResult, StorageZoneInput, SubtagInput } from "../../shared/types";
import type { LedgerDatabase } from "../db/database";
import { deleteRow, getRow, requireId, requireInteger, requireName, requireType, saveRow, type Tables } from "./records";

type CatalogTable = "members" | "categories" | "subtags" | "storage_zones" | "food_categories";
const referenceColumn = { members: "member_id", categories: "category_id", subtags: "subtag_id" } as const;
const occurrenceColumn = { members: "member_id", categories: "default_category_id", subtags: "default_subtag_id" } as const;
const nameScope = { members: undefined, categories: "type", subtags: "category_id", storage_zones: undefined, food_categories: undefined } as const;

function catalogItem<T extends { is_archived: number }>({ is_archived, ...fields }: T) {
  return { ...fields, is_archived: Boolean(is_archived) };
}

export function createCatalogService(db: LedgerDatabase) {
  function list<K extends CatalogTable>(table: K, categoryId?: number) {
    const where = categoryId === undefined ? "" : " WHERE category_id = ?";
    return db.query<Tables[K]>(`SELECT * FROM ${table}${where} ORDER BY sort_order, id`,
      categoryId === undefined ? [] : [requireId(categoryId)]).map(catalogItem);
  }

  function hasReferences(table: CatalogTable, id: number): boolean {
    if (table === "storage_zones") {
      return Boolean(db.query(`SELECT EXISTS (SELECT 1 FROM inventory_batches WHERE zone_id = :id)
        OR EXISTS (SELECT 1 FROM inventory_movements WHERE related_zone_id = :id) AS used`, { ":id": id })[0]!.used);
    }
    if (table === "food_categories") return db.query("SELECT 1 FROM inventory_batches WHERE food_category_id = ? LIMIT 1", [id]).length > 0;
    const column = referenceColumn[table];
    const sources = ["transactions", "recurring_templates", "commute_rules"];
    if (table === "members") sources.push("provident_fund_accounts");
    if (table === "categories") sources.push("budgets");
    const checks = sources.map((from) => `EXISTS (SELECT 1 FROM ${from} WHERE ${column} = :id)`);
    checks.push(`EXISTS (SELECT 1 FROM commute_occurrences WHERE ${occurrenceColumn[table]} = :id)`);
    return Boolean(db.query("SELECT " + checks.join(" OR ") + " AS used", { ":id": id })[0]!.used);
  }

  function remove(table: CatalogTable, id: number): RemovalResult {
    const current = getRow(db, table, id);
    if ((table === "members" || table === "storage_zones" || table === "food_categories") && !current.is_archived &&
        !db.query(`SELECT 1 FROM ${table} WHERE is_archived = 0 AND id <> ? LIMIT 1`, [id]).length) {
      const label = { members: "一位可用的家庭成员", storage_zones: "一个可用的存储分区", food_categories: "一个可用的食材小类" };
      throw new Error("必须保留至少" + label[table]);
    }
    const hasChildren = table === "categories" && db.query("SELECT 1 FROM subtags WHERE category_id = ? LIMIT 1", [id]).length > 0;
    if (!hasChildren && !hasReferences(table, id)) {
      deleteRow(db, table, id);
      return "deleted";
    }
    if (table === "storage_zones" || table === "food_categories") {
      saveRow(db, table, { is_archived: 1 }, id);
      return "archived";
    }
    // A parent archive hides its children without losing their individual archive/restore choices.
    db.run(`UPDATE ${table} SET is_archived = 1 WHERE id = :id;
      UPDATE recurring_templates SET is_active = 0, updated_at = :now WHERE ${referenceColumn[table]} = :id AND is_active = 1;
      UPDATE commute_rules SET is_active = 0, updated_at = :now WHERE is_active = 1 AND (${referenceColumn[table]} = :id
        OR id IN (SELECT rule_id FROM commute_occurrences WHERE ${occurrenceColumn[table]} = :id))`,
      { ":id": id, ":now": new Date().toISOString() });
    return "archived";
  }

  function restore<K extends CatalogTable>(table: K, id: number) {
    if (table === "subtags" && getRow(db, "categories", getRow(db, "subtags", id).category_id).is_archived) {
      throw new Error("请先恢复所属大类");
    }
    return catalogItem(saveRow(db, table, { is_archived: 0 }, id));
  }

  function save<K extends CatalogTable>(table: K, input: Pick<MemberInput, "name" | "sort_order">,
    fields: Record<string, string | number>, id?: number) {
    const name = requireName(input.name);
    if (!Number.isSafeInteger(input.sort_order)) throw new Error("排序值必须为整数");
    if ("color" in fields && (typeof fields.color !== "string" || !/^#[\da-f]{6}$/i.test(fields.color))) {
      throw new Error("颜色须为 #RRGGBB 格式");
    }
    const scope = nameScope[table];
    const duplicate = db.query(`SELECT 1 FROM ${table} WHERE name = ? AND id <> ?${scope ? " AND " + scope + " = ?" : ""}`,
      scope ? [name, id ?? 0, fields[scope]!] : [name, id ?? 0]);
    if (duplicate.length) throw new Error("该名称已存在，请使用其他名称");
    return catalogItem(saveRow(db, table, { ...fields, name, sort_order: input.sort_order }, id));
  }

  return {
    inventory: {
      listZones: () => list("storage_zones"),
      saveZone(input: StorageZoneInput, id?: number) {
        if (!["chilled", "frozen", "deep_freeze", "ambient"].includes(input.temp_type)) throw new Error("请选择有效温区");
        return save("storage_zones", input, { temp_type: input.temp_type,
          expiry_warn_days: requireInteger(input.expiry_warn_days, "临期预警天数", 1),
          best_before_warn_days: requireInteger(input.best_before_warn_days, "赏味预警天数", 0) }, id);
      },
      removeZone: (id: number) => remove("storage_zones", id),
      restoreZone: (id: number) => restore("storage_zones", id),
      listFoodCategories: () => list("food_categories"),
      saveFoodCategory: (input: FoodCategoryInput, id?: number) => save("food_categories", input, {}, id),
      removeFoodCategory: (id: number) => remove("food_categories", id),
      restoreFoodCategory: (id: number) => restore("food_categories", id),
    },
    members: {
      list: () => list("members"),
      save: (input: MemberInput, id?: number) => save("members", input, { color: input.color }, id),
      remove: (id: number) => remove("members", id),
      restore: (id: number) => restore("members", id),
    },
    categories: {
      list: () => list("categories"),
      save(input: CategoryInput, id?: number) {
        requireType(input.type);
        if (id !== undefined && getRow(db, "categories", id).type !== input.type && hasReferences("categories", id)) {
          throw new Error("已有引用的大类不能更改收支类型");
        }
        return save("categories", input, { type: input.type, color: input.color }, id);
      },
      remove: (id: number) => remove("categories", id),
      restore: (id: number) => restore("categories", id),
    },
    subtags: {
      list: (categoryId?: number) => list("subtags", categoryId),
      save(input: SubtagInput, id?: number) {
        const old = id === undefined ? undefined : getRow(db, "subtags", id);
        if (old?.category_id !== input.category_id) {
          if (getRow(db, "categories", input.category_id).is_archived) throw new Error("所属大类已归档");
          if (old && hasReferences("subtags", old.id)) throw new Error("已有引用的子标签不能移至其他大类");
        }
        return save("subtags", input, { category_id: input.category_id }, id);
      },
      remove: (id: number) => remove("subtags", id),
      restore: (id: number) => restore("subtags", id),
    },
  };
}
