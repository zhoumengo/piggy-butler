import type { ReactNode, Ref } from "react";
import { canAssignItem } from "../shared/catalog";
import { formatCents, parseYuanToCents } from "../shared/money";
import type { EntryFields as Entry, EntryType } from "../shared/types";
import { ColorDot, TypeSwitch, type Catalog } from "./ledgerUi";

export interface EntryForm extends Omit<Entry, "amount_cents"> { amount: string }

export function categoriesFor(catalog: Catalog, type: EntryType, original?: Pick<Entry, "category_id">) {
  return catalog.categories.filter((c) => c.type === type && canAssignItem(c, original?.category_id));
}

export function tagsFor(catalog: Catalog, category: number, original?: Pick<Entry, "subtag_id">) {
  const parent = catalog.categories.find((c) => c.id === category);
  return catalog.subtags.filter((s) => s.category_id === category && canAssignItem(s, original?.subtag_id, parent));
}

function firstClassification(catalog: Catalog, type: EntryType, original?: Entry) {
  const categories = categoriesFor(catalog, type, original);
  const category_id = (categories.find((c) => tagsFor(catalog, c.id, original).length) ?? categories[0])?.id ?? 0;
  return { category_id, subtag_id: tagsFor(catalog, category_id, original)[0]?.id ?? 0 };
}

export function initialEntry(catalog: Catalog, original?: Entry): EntryForm {
  if (original) {
    const { type, category_id, subtag_id, member_id, note } = original;
    return { type, category_id, subtag_id, member_id, note, amount: formatCents(original.amount_cents) };
  }
  return { type: "expense", ...firstClassification(catalog, "expense"), member_id: catalog.members.find((m) => !m.is_archived)?.id ?? 0,
    amount: "", note: "" };
}

export function readEntry({ amount, ...fields }: EntryForm): Entry {
  const amount_cents = parseYuanToCents(amount);
  if (!fields.member_id) throw new Error("请先在设置中添加或恢复一位家庭成员");
  if (!fields.category_id || !fields.subtag_id) throw new Error("请选择大类及其子标签，可在设置中添加或恢复");
  return { ...fields, amount_cents, note: fields.note.trim() };
}

export function EntryFields({ catalog, value, original, onChange, dateField, amountRef, expenseOnly, amountLabel = "金额（元）" }: {
  catalog: Catalog; value: EntryForm; original?: Entry; onChange(value: EntryForm): void; dateField?: ReactNode; amountRef?: Ref<HTMLInputElement>;
  expenseOnly?: boolean; amountLabel?: string;
}) {
  function patch(fields: Partial<EntryForm>) { onChange({ ...value, ...fields }); }
  return <>
    {!expenseOnly && <TypeSwitch value={value.type} onChange={(type) => {
      if (value.type !== type) patch({ type, ...firstClassification(catalog, type, original) });
    }} />}
    <div className="form-grid">
      <label className="field">{amountLabel}<input ref={amountRef} inputMode="decimal" value={value.amount}
        placeholder="0.00" onChange={(e) => patch({ amount: e.target.value })} /></label>
      {dateField}
    </div>
    <EntryAssignments catalog={catalog} value={value} original={original} onChange={patch} />
    <label className="field">备注（选填）<input value={value.note} onChange={(e) => patch({ note: e.target.value })} /></label>
  </>;
}

type Assignments = Pick<Entry, "member_id" | "category_id" | "subtag_id">;

export function EntryAssignments({ catalog, value, original, onChange }: {
  catalog: Catalog; value: Assignments & { type: EntryType }; original?: Entry; onChange(fields: Partial<Assignments>): void;
}) {
  const categories = categoriesFor(catalog, value.type, original);
  const tags = tagsFor(catalog, value.category_id, original);
  const members = catalog.members.filter((m) => canAssignItem(m, original?.member_id));
  return <>
    <fieldset className="field"><legend>家庭成员</legend><div className="pills">
      {members.map((m) => <button type="button" className="pill" key={m.id} aria-pressed={m.id === value.member_id}
        onClick={() => onChange({ member_id: m.id })}><ColorDot color={m.color} />{m.name}{m.is_archived && "（已归档）"}</button>)}
      {!members.length && <span className="muted">请在设置中添加成员</span>}
    </div></fieldset>
    <div className="form-grid">
      <label className="field">大类<select value={value.category_id} onChange={(e) => {
        const category_id = Number(e.target.value);
        onChange({ category_id, subtag_id: tagsFor(catalog, category_id, original)[0]?.id ?? 0 });
      }}>
        {categories.length > 0 && !value.category_id && <option value={0}>请选择大类</option>}
        {!categories.length && <option value={0}>暂无可用大类</option>}
        {categories.map((c) => <option value={c.id} key={c.id}>{c.name}{c.is_archived && "（已归档）"}</option>)}
      </select></label>
      <label className="field">子标签<select value={value.subtag_id} onChange={(e) => onChange({ subtag_id: Number(e.target.value) })}>
        {tags.length > 0 && !value.subtag_id && <option value={0}>请选择子标签</option>}
        {!tags.length && <option value={0}>暂无可用子标签</option>}
        {tags.map((s) => <option value={s.id} key={s.id}>{s.name}{s.is_archived && "（已归档）"}</option>)}
      </select></label>
    </div>
  </>;
}
