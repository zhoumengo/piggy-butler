import { useState } from "react";
import { Plus } from "lucide-react";
import { defaultStorageZones } from "../../shared/presets";
import type { FoodCategory, StorageTempType, StorageZone } from "../../shared/types";
import { FormDialog, LedgerDialog, useLedgerAction } from "../ledgerUi";
import type { InventoryCatalog } from "./InventoryItemFields";

type Kind = keyof InventoryCatalog;
type Target = { kind: "zones"; item?: StorageZone } | { kind: "foodCategories"; item?: FoodCategory };
const kindLabels = { zones: "存储分区", foodCategories: "食材小类" };
const tempLabels: Record<StorageTempType, string> = { chilled: "冷藏", frozen: "冷冻", deep_freeze: "冰柜", ambient: "常温" };

function CatalogEditor({ target, nextOrder, onClose, onChange }: {
  target: Target; nextOrder: number; onClose(): void; onChange(message: string): void;
}) {
  const { kind, item } = target;
  const zone = target.kind === "zones" ? target.item : undefined;
  const [name, setName] = useState(item?.name ?? "");
  const [order, setOrder] = useState(String(item?.sort_order ?? nextOrder));
  const [temp, setTemp] = useState<StorageTempType>(zone?.temp_type ?? "chilled");
  const preset = defaultStorageZones.find((z) => z.temp_type === temp)!;
  const [expiryOverride, setExpiryOverride] = useState(zone?.expiry_warn_days.toString());
  const [bestOverride, setBestOverride] = useState(zone?.best_before_warn_days.toString());
  const expiryDays = expiryOverride ?? String(preset.expiry_warn_days);
  const bestDays = bestOverride ?? String(preset.best_before_warn_days);
  return <FormDialog title={(item ? "编辑" : "添加") + kindLabels[kind]} onClose={onClose} onSubmit={async () => {
    if (!order) throw new Error("请填写排序值");
    const fields = { name, sort_order: Number(order) };
    const api = window.ledgerApi.inventory;
    if (kind === "zones") {
      if (!expiryDays || !bestDays) throw new Error("请填写两项预警天数");
      await api.saveZone({ ...fields, temp_type: temp, expiry_warn_days: Number(expiryDays), best_before_warn_days: Number(bestDays) }, item?.id);
    } else {
      await api.saveFoodCategory(fields, item?.id);
    }
    onChange(kindLabels[kind] + "已保存");
  }}>
    <label className="field">名称<input value={name} onChange={(e) => setName(e.target.value)} /></label>
    <div className="form-grid">
      {kind === "zones" && <label className="field">温区类型<select value={temp} onChange={(e) => setTemp(e.target.value as StorageTempType)}>
        {defaultStorageZones.map((z) => <option key={z.temp_type} value={z.temp_type}>{tempLabels[z.temp_type]}</option>)}</select></label>}
      <label className="field">排序值<input type="number" step="1" value={order} onChange={(e) => setOrder(e.target.value)} /></label>
    </div>
    {kind === "zones" && <div className="form-grid">
      <label className="field">保质期提前预警（天）<input type="number" min="1" value={expiryDays} onChange={(e) => setExpiryOverride(e.target.value)} /></label>
      <label className="field">赏味期提前预警（天）<input type="number" min="0" value={bestDays} onChange={(e) => setBestOverride(e.target.value)} /></label>
    </div>}
  </FormDialog>;
}

export function InventoryCatalogDialog({ inventory, stale, onClose, onChange }: {
  inventory: InventoryCatalog; stale: boolean; onClose(): void; onChange(message: string): void;
}) {
  const [kind, setKind] = useState<Kind>("zones");
  const [editing, setEditing] = useState<Target>();
  const [removing, setRemoving] = useState<FoodCategory>();
  const action = useLedgerAction();
  const api = window.ledgerApi.inventory;
  const locked = action.busy || stale;
  function actions(item: FoodCategory, edit: () => void) {
    return <div className="row-actions">
      {item.is_archived && <span className="archive-badge">已归档</span>}
      <button type="button" className="text-button" disabled={locked} onClick={edit}>编辑</button>
      {item.is_archived ? <button type="button" className="text-button" disabled={locked} onClick={() => void action.run(async () => {
        if (kind === "zones") await api.restoreZone(item.id);
        else await api.restoreFoodCategory(item.id);
        onChange(item.name + "已恢复");
      })}>恢复</button> : <button type="button" className="delete-link" disabled={locked} onClick={() => setRemoving(item)}>移除</button>}
    </div>;
  }
  return <>
    <LedgerDialog title="分区与品类管理" wide onClose={onClose} busy={action.busy}>
      <div className="dialog-body">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="segmented" role="group" aria-label="管理类型">
            {(["zones", "foodCategories"] as const).map((k) => <button type="button" key={k} aria-pressed={kind === k}
              onClick={() => setKind(k)}>{kindLabels[k]}</button>)}
          </div>
          <button type="button" className="quiet-button" disabled={locked}
            onClick={() => setEditing({ kind })}><Plus size={15} />添加{kindLabels[kind]}</button>
        </div>
        {action.error && <p role="alert" className="error-text">{action.error}</p>}
        <ul className="stock-catalog-list">
          {kind === "zones" ? inventory.zones.map((z) => <li key={z.id}>
            <div><strong>{z.name}</strong><p className="chart-caption">{tempLabels[z.temp_type]} · 保质期提前 {z.expiry_warn_days} 天
              · 赏味期提前 {z.best_before_warn_days} 天 · 排序 {z.sort_order}</p></div>
            {actions(z, () => setEditing({ kind, item: z }))}
          </li>) : inventory.foodCategories.map((c) => <li key={c.id}>
            <div><strong>{c.name}</strong><p className="chart-caption">排序 {c.sort_order}</p></div>
            {actions(c, () => setEditing({ kind, item: c }))}
          </li>)}
        </ul>
      </div>
    </LedgerDialog>
    {editing && <CatalogEditor target={editing} nextOrder={(inventory[editing.kind].at(-1)?.sort_order ?? -1) + 1}
      onClose={() => setEditing(undefined)} onChange={onChange} />}
    {removing && <FormDialog title={"移除" + kindLabels[kind] + "？"} submitLabel="确认移除" danger onClose={() => setRemoving(undefined)}
      onSubmit={async () => {
        const result = kind === "zones" ? await api.removeZone(removing.id) : await api.removeFoodCategory(removing.id);
        onChange(removing.name + (result === "archived" ? "已归档" : "已删除"));
      }}>
      <p>移除「{removing.name}」？有库存记录引用时会归档，可在此恢复。未使用的{kindLabels[kind]}将被删除。</p>
    </FormDialog>}
  </>;
}
