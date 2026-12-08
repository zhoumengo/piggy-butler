import { useId } from "react";
import { canAssignItem } from "../../shared/catalog";
import { calendarDate, isValidDate } from "../../shared/date";
import { parseYuanToCents } from "../../shared/money";
import { quickShelfLifeDays } from "../../shared/presets";
import type { FoodCategory, InventoryBatch, InventoryItemInput, StorageZone } from "../../shared/types";

export interface InventoryCatalog {
  zones: StorageZone[];
  foodCategories: FoodCategory[];
}
export const emptyInventoryCatalog: InventoryCatalog = { zones: [], foodCategories: [] };

export interface InventoryItemForm {
  name: string;
  zone_id: number;
  food_category_id: number;
  weight: string;
  count: string;
  count_unit: string;
  best_before_date: string;
  expiry_date: string;
  cost: string;
  note: string;
}

const foodBySubtag: Record<string, string> = { 肉类: "肉禽蛋", 水果: "水果", 买菜: "蔬菜", 零食饮料: "零食干货" };

export function newInventoryItem({ zones, foodCategories }: InventoryCatalog, subtag = ""): InventoryItemForm {
  const categories = foodCategories.filter((item) => !item.is_archived);
  return { name: "", zone_id: zones.find((z) => !z.is_archived)?.id ?? 0,
    food_category_id: (categories.find((c) => c.name === foodBySubtag[subtag]) ?? categories[0])?.id ?? 0,
    weight: "", count: "", count_unit: "", best_before_date: "", expiry_date: "", cost: "", note: "" };
}

export function readInventoryItem(form: InventoryItemForm, inbound_date: string) {
  const cost = form.cost.trim();
  let cost_cents: number | null = null;
  if (cost) cost_cents = /^0+(?:\.0{1,2})?$/.test(cost) ? 0 : parseYuanToCents(cost);
  return { name: form.name.trim(), zone_id: form.zone_id, food_category_id: form.food_category_id, inbound_date,
    weight_g: Number(form.weight), count: form.count === "" ? null : Number(form.count), count_unit: form.count_unit,
    best_before_date: form.best_before_date || null, expiry_date: form.expiry_date || null, cost_cents, note: form.note.trim() } satisfies InventoryItemInput;
}

function addShelfDays(base: string, days: number): string {
  if (!isValidDate(base)) return "";
  const date = calendarDate(base);
  date.setUTCDate(date.getUTCDate() + days);
  return date.getUTCFullYear() <= 9999 ? date.toISOString().slice(0, 10) : "";
}

export function ShelfDateField({ label, value, base, days = quickShelfLifeDays, onChange }: {
  label: string; value: string; base: string; days?: readonly number[]; onChange(value: string): void;
}) {
  return <div className="min-w-0">
    <label className="field">{label}<input type="date" min="0001-01-01" max="9999-12-31" value={value}
      onChange={(e) => onChange(e.target.value)} /></label>
    <div className="date-chips" role="group" aria-label={label + "快捷日期"}>{days.map((n) => {
      const date = addShelfDays(base, n);
      return <button type="button" key={n} disabled={!date} title={date} onClick={() => onChange(date)}>+{n}天</button>;
    })}</div>
  </div>;
}

export function InventoryItemFields({ inventory, value, onChange, inboundDate, onDateChange, original }: {
  inventory: InventoryCatalog; value: InventoryItemForm; onChange(patch: Partial<InventoryItemForm>): void;
  inboundDate: string; onDateChange?(date: string): void; original?: InventoryBatch;
}) {
  const unitsId = useId();
  const zones = inventory.zones.filter((z) => canAssignItem(z, original?.zone_id));
  const categories = inventory.foodCategories.filter((c) => canAssignItem(c, original?.food_category_id));
  return <div className="stock-item-fields">
    <div className={onDateChange ? "form-grid" : undefined}>
      <label className="field">品名<input value={value.name} onChange={(e) => onChange({ name: e.target.value })} /></label>
      {onDateChange && <label className="field">入库日期<input type="date" min="0001-01-01" max="9999-12-31"
        value={inboundDate} onChange={(e) => onDateChange(e.target.value)} /></label>}
    </div>
    <div className="form-grid">
      <label className="field">存储分区<select value={value.zone_id} onChange={(e) => onChange({ zone_id: Number(e.target.value) })}>
        {zones.map((z) => <option key={z.id} value={z.id}>{z.name}{z.is_archived && "（已归档）"}</option>)}
      </select></label>
      <label className="field">食材小类<select value={value.food_category_id} onChange={(e) => onChange({ food_category_id: Number(e.target.value) })}>
        {categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.is_archived && "（已归档）"}</option>)}
      </select></label>
    </div>
    <div className="stock-quantity-fields">
      <label className="field">{original ? "初始重量" : "重量"}（g）<input type="number" min="1" step="1" value={value.weight}
        onChange={(e) => onChange({ weight: e.target.value })} /></label>
      <label className="field">{original ? "初始份数" : "份数"}（选填）<input type="number" min="1" step="1" value={value.count}
        onChange={(e) => onChange({ count: e.target.value })} /></label>
      <label className="field">份数单位<input list={unitsId} placeholder="袋 / 盒 / 块" value={value.count_unit}
        onChange={(e) => onChange({ count_unit: e.target.value })} /></label>
      <datalist id={unitsId}>{["袋", "盒", "块", "瓶", "份"].map((unit) => <option key={unit} value={unit} />)}</datalist>
      <label className="field">成本（元）<input inputMode="decimal" placeholder="选填" value={value.cost}
        onChange={(e) => onChange({ cost: e.target.value })} /></label>
    </div>
    <div className="form-grid">
      <ShelfDateField label="最佳赏味期" value={value.best_before_date} base={inboundDate} onChange={(best_before_date) => onChange({ best_before_date })} />
      <ShelfDateField label="保质期" value={value.expiry_date} base={inboundDate} onChange={(expiry_date) => onChange({ expiry_date })} />
    </div>
    <label className="field">食材备注（选填）<input value={value.note} onChange={(e) => onChange({ note: e.target.value })} /></label>
  </div>;
}
