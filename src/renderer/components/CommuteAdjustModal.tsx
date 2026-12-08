import { useState } from "react";
import { commuteAdjustmentNote, commuteFare, formatCents, signedDifference } from "../../shared/money";
import type { CommuteOccurrenceDetail } from "../../shared/types";
import { categoriesFor, tagsFor } from "../EntryFields";
import { FormDialog, MemberBadge, type PageProps } from "../ledgerUi";

export function CommuteAdjustModal({ item, catalog, onChange, onClose }: Pick<PageProps, "catalog" | "onChange"> & {
  item: CommuteOccurrenceDetail; onClose(): void;
}) {
  const [category, setCategory] = useState(item.category_id);
  const [tag, setTag] = useState(item.subtag_id);
  const [input, setInput] = useState<{ field: "total" | "difference"; value: string }>({ field: "total", value: formatCents(item.amount_cents) });
  const defaultCents = item.default_amount_cents;
  const [note, setNote] = useState(() => {
    const previous = commuteAdjustmentNote(item.slot_label, item.default_subtag_name, defaultCents, item.subtag_name, item.amount_cents);
    return item.note === previous || item.note === item.default_note ? "" : item.note;
  });
  const tags = tagsFor(catalog, category, item);
  const tagName = tags.find((s) => s.id === tag)?.name;
  let fare: ReturnType<typeof commuteFare> | undefined;
  let amountError = "";
  try { fare = commuteFare(defaultCents, input.field, input.value); }
  catch (error) { amountError = (error as Error).message; }
  const calculatedTotal = fare ? formatCents(fare.total) : "";
  const calculatedDifference = fare ? signedDifference(fare.difference) : "";
  const autoNote = fare && tagName ? commuteAdjustmentNote(item.slot_label, item.default_subtag_name, defaultCents, tagName, fare.total) : "";
  const api = window.ledgerApi.commute;
  const otherActions = [];
  if (item.status !== "auto") otherActions.push({ label: "恢复默认", run: async () => {
    await api.restoreOccurrence(item.id); onChange("已恢复默认通勤");
  } });
  if (item.status !== "skipped") otherActions.push({ label: "跳过本次（请假/居家）", run: async () => {
    await api.skipOccurrence(item.id); onChange("已跳过本次通勤");
  } });
  return <FormDialog title="改通勤" submitLabel="保存变更" onClose={onClose} otherActions={otherActions} onSubmit={async () => {
    if (!fare) throw new Error(amountError);
    if (!tagName) throw new Error("请选择通勤大类与子标签");
    await api.adjustOccurrence(item.id, { category_id: category, subtag_id: tag, amount_cents: fare.total, note });
    onChange("通勤账单已更新");
  }}>
    <div className="flex flex-wrap items-center gap-2"><MemberBadge name={item.member_name} color={item.member_color} />
      <span>{item.date}</span><strong>{item.slot_label}</strong></div>
    <p>原默认：{item.default_subtag_name} ¥{formatCents(defaultCents)}</p>
    <label className="field">支出大类<select value={category} onChange={(e) => {
      const id = Number(e.target.value);
      setCategory(id); setTag(tagsFor(catalog, id, item)[0]?.id ?? 0);
    }}>{categoriesFor(catalog, "expense", item).map((c) =>
      <option key={c.id} value={c.id}>{c.name}{c.is_archived && "（已归档）"}</option>)}</select></label>
    <fieldset className="field"><legend>通勤方式</legend><div className="pills">{tags.map((s) =>
      <button type="button" key={s.id} className="pill" aria-pressed={tag === s.id} onClick={() => setTag(s.id)}>
        {s.name}{s.is_archived && "（已归档）"}</button>)}
      {!tags.length && <span className="muted">此大类暂无可用子标签</span>}</div></fieldset>
    <div className="form-grid">
      <label className="field">实付总金额（元）<input inputMode="decimal" value={input.field === "total" ? input.value : calculatedTotal}
        onChange={(e) => setInput({ field: "total", value: e.target.value })} /></label>
      <label className="field">补差价（元）<input placeholder="+21.80 或 -2" value={input.field === "difference" ? input.value : calculatedDifference}
        onChange={(e) => setInput({ field: "difference", value: e.target.value })} /></label>
    </div>
    <p className="rounded-lg bg-warm-50 px-3 py-2 tabular-nums" aria-live="polite">{fare
      ? `实付 ¥${formatCents(fare.total)} · 差价 ${signedDifference(fare.difference)} 元` : amountError}</p>
    <label className="field">备注（选填）<input value={note} placeholder={autoNote} onChange={(e) => setNote(e.target.value)} /></label>
  </FormDialog>;
}
