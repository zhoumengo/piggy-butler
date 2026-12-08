import { useState } from "react";
import { categoriesFor, EntryAssignments, tagsFor } from "../EntryFields";
import type { Catalog } from "../ledgerUi";

export function useMortgageExpense(catalog: Catalog) {
  const [enabled, setEnabled] = useState(false);
  const [selection, setSelection] = useState(() => {
    const category = categoriesFor(catalog, "expense").find((c) => c.name === "住房");
    const category_id = category?.id ?? 0;
    const tags = tagsFor(catalog, category_id);
    return { category_id, subtag_id: tags.find((s) => s.name === "房贷")?.id ?? 0,
      member_id: catalog.members.find((m) => !m.is_archived && m.name === "家庭共用")?.id ?? 0 };
  });
  function forPosting(available: boolean) {
    if (!enabled || !available) return false;
    if (!selection.category_id || !selection.subtag_id || !selection.member_id) throw new Error("请选择同步支出的成员、大类和子标签");
    return selection;
  }
  return { enabled, setEnabled, selection, setSelection, forPosting };
}

export function MortgageExpenseFields({ catalog, expense, label, available }: {
  catalog: Catalog; expense: ReturnType<typeof useMortgageExpense>; label: string; available: boolean;
}) {
  return <div className="mortgage-expense"><label className="check-label">
    <input type="checkbox" checked={available && expense.enabled} disabled={!available}
      onChange={(e) => expense.setEnabled(e.target.checked)} />{label}</label>
    {available && expense.enabled && <EntryAssignments catalog={catalog} value={{ ...expense.selection, type: "expense" }}
      onChange={(patch) => expense.setSelection({ ...expense.selection, ...patch })} />}
  </div>;
}
