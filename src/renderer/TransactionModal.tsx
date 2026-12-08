import { useRef, useState } from "react";
import { Plus, Refrigerator, Trash2 } from "lucide-react";
import { isValidDate, localDate } from "../shared/date";
import type { TransactionDetail } from "../shared/types";
import { EntryFields, initialEntry, readEntry } from "./EntryFields";
import { FormDialog, LoadState, type Catalog, type LedgerLoad } from "./ledgerUi";
import { emptyInventoryCatalog, InventoryItemFields, newInventoryItem, readInventoryItem, type InventoryCatalog, type InventoryItemForm } from "./components/InventoryItemFields";

export function TransactionModal({ catalog, inventory, transaction, onSave, onClose, onRetry }: {
  catalog: Catalog; inventory: LedgerLoad<InventoryCatalog>; transaction?: TransactionDetail; onSave(message: string): void; onClose(): void; onRetry(): void;
}) {
  const [entry, setEntry] = useState(() => initialEntry(catalog, transaction));
  const [date, setDate] = useState(() => transaction?.date ?? localDate());
  const [keepOpen, setKeepOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const amount = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<{ id: number; changes: Partial<InventoryItemForm> }[]>([]);
  const nextId = useRef(1);
  const canLink = !transaction && entry.type === "expense";
  const linked = canLink && items.length > 0;
  const isFood = catalog.categories.some((c) => c.id === entry.category_id && c.name === "食物");
  const stockCatalog = inventory.data ?? emptyInventoryCatalog;
  const catalogReady = inventory.data && !inventory.loading && !inventory.error;
  const defaults = newInventoryItem(stockCatalog, catalog.subtags.find((s) => s.id === entry.subtag_id)?.name);
  // Only the original row follows the bill's defaults. Explicit edits and additional rows keep their own values.
  const rows = items.map(({ id, changes }) => ({ id, value: {
    ...defaults, ...(id === 0 && { name: entry.note, cost: entry.amount }), ...changes,
  } }));

  return <FormDialog title={transaction ? "编辑账单" : "记一笔"} submitLabel="保存账单" keepOpen={keepOpen} wide={linked} onClose={onClose}
    onSubmit={async () => {
      setNotice("");
      if (!isValidDate(date)) throw new Error("请选择有效的记账日期");
      const bill = { ...readEntry(entry), date };
      if (linked) {
        if (!catalogReady) throw new Error("请等食材目录读取成功后再保存联动账单");
        await window.ledgerApi.transactions.saveWithInventory({ transaction: bill, items: rows.map((row) => readInventoryItem(row.value, date)) });
        onSave("账单已记入，" + rows.length + " 件食材已入库");
      } else {
        await window.ledgerApi.transactions.save(bill, transaction?.id);
        onSave(transaction ? "账单已更新" : "账单已记入");
      }
      if (keepOpen) {
        setEntry({ ...entry, amount: "", note: "" });
        setItems(linked ? [{ id: 0, changes: {} }] : []);
        setNotice("上一笔已保存，可以继续记账。");
        requestAnimationFrame(() => amount.current?.focus());
      }
    }}>
    <EntryFields catalog={catalog} value={entry} original={transaction} expenseOnly={Boolean(transaction?.commute)} onChange={(next) => {
      setEntry(next);
      if (next.type !== entry.type) setItems([]);
    }} amountRef={amount}
      dateField={<label className="field">记账日期<input type="date" min="0001-01-01" max="9999-12-31" value={date}
        onChange={(e) => setDate(e.target.value)} /></label>} />
    {canLink && <div className="stock-link">
      <div className="flex flex-wrap items-center gap-3">
        <label className="check-label mt-0"><input type="checkbox" checked={linked} disabled={!linked && !catalogReady}
          onChange={(e) => setItems(e.target.checked ? [{ id: 0, changes: {} }] : [])} />同时入库到食材库</label>
        {isFood && <span className="filter-chip active"><Refrigerator size={13} />可登记保质期</span>}
      </div>
      <LoadState {...inventory} error={inventory.error && "食材目录读取失败。" + inventory.error} onRetry={onRetry} />
      {linked && <div className="mt-4 space-y-3">
        {rows.map(({ id, value }, index) => <fieldset className="stock-linked-row" key={id}>
          <legend>食材 {index + 1}</legend>
          {rows.length > 1 && <button type="button" className="stock-remove" aria-label={"移除食材 " + (index + 1)}
            onClick={() => setItems((previous) => previous.filter((item) => item.id !== id))}><Trash2 size={15} />移除</button>}
          <InventoryItemFields inventory={stockCatalog} value={value} inboundDate={date} onChange={(patch) =>
            setItems((previous) => previous.map((item) => item.id === id ? { ...item, changes: { ...item.changes, ...patch } } : item))} />
        </fieldset>)}
        <button type="button" className="quiet-button" onClick={() => {
          const row = { id: nextId.current++, changes: { ...defaults } };
          setItems((previous) => [...previous, row]);
        }}><Plus size={15} />再加一样食材</button>
      </div>}
    </div>}
    {!transaction && <label className="check-label"><input type="checkbox" checked={keepOpen}
      onChange={(e) => setKeepOpen(e.target.checked)} />保存并继续记一笔</label>}
    {notice && <p role="status" className="success-text">{notice}</p>}
  </FormDialog>;
}
