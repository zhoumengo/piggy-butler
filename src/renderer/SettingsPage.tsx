import { useState } from "react";
import { ArchiveRestore, DatabaseBackup, Download, FolderOpen, ListTree, Plus, UsersRound } from "lucide-react";
import { getPresetRange } from "../shared/date";
import type { AppMeta, Category, DateRange, EntryType, Member, Subtag } from "../shared/types";
import { ColorDot, FormDialog, TypeSwitch, useLedgerAction, type Catalog, type PageProps } from "./ledgerUi";
import { clearStockBadgeSeen } from "./App";
import { AiProfilesPanel } from "./AiProfilesPanel";
import { CsvExportButton } from "./components/CsvExportButton";
import { DateRangeFields } from "./components/TransactionFilters";
import { clearStoredExcludedCategories } from "./pages/DashboardPage";
import palette from "./palette.json";

interface DataProps { meta: AppMeta; onChange(message: string): void; onNotice(message: string): void }

function DataBackupPanel({ meta, onChange, onNotice }: DataProps) {
  const action = useLedgerAction();
  const [range, setRange] = useState<DateRange>(() => getPresetRange("本月"));
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [safetyCopyPath, setSafetyCopyPath] = useState("");
  return <section className="card" aria-label="数据与备份">
    <header className="panel-head"><h2 className="section-title"><DatabaseBackup size={19} />数据与备份</h2></header>
    <div className="panel-body grid gap-6 xl:grid-cols-2">
      <div className="min-w-0">
        <h3>本地存储</h3>
        <dl className="storage-info">
          <dt>数据库文件</dt><dd>{meta.dbPath}</dd>
          <dt>数据目录</dt><dd>{meta.dataDir}</dd>
        </dl>
        <button type="button" className="quiet-button" disabled={action.busy}
          onClick={() => void action.run(() => window.ledgerApi.openDataDir())}><FolderOpen size={16} />打开数据目录</button>
      </div>
      <div className="min-w-0">
        <h3>全量备份与恢复</h3>
        <p className="helper-text">备份包含账单、分类、成员、周期模板、通勤计划与班次、日历覆盖、预算、食材库存及出入库流水、房贷与公积金、家庭画像和 AI 历史报告，自动剔除 API Key。</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className="quiet-button" disabled={action.busy} onClick={() => void action.run(async () => {
            const path = await window.ledgerApi.backup.export();
            if (path) onNotice("全量备份已保存至 " + path);
          })}><Download size={15} />导出全量备份 (.json)</button>
          <button type="button" className="quiet-button" disabled={action.busy} onClick={() => setConfirmRestore(true)}>
            <ArchiveRestore size={15} />从备份恢复 (.json)</button>
        </div>
        {safetyCopyPath && <div role="status" className="success-text mt-3">
          <p>账本已恢复。原账本安全副本保存在 <span className="select-all break-all">{safetyCopyPath}</span></p>
          <p>如已迁移到新电脑，或本机有多组相同配置使用不同密钥，请检查并按需重新填写模型 API Key。</p>
        </div>}
      </div>
    </div>
    {action.error && <p role="alert" className="error-text mx-5">{action.error}</p>}
    <div className="panel-body grid gap-3 border-t border-warm-200">
      <h3>按区间导出 CSV 账单</h3>
      <DateRangeFields range={range} onChange={(fields) => setRange((previous) => ({ ...previous, ...fields }))} />
      <CsvExportButton filter={range} onNotice={onNotice} />
    </div>
    {confirmRestore && <FormDialog title="从备份恢复账本？" danger submitLabel="选择备份并恢复" onClose={() => setConfirmRestore(false)}
      onSubmit={async () => {
        const result = await window.ledgerApi.backup.restore();
        if (!result) return;
        clearStoredExcludedCategories();
        clearStockBadgeSeen();
        setSafetyCopyPath(result.safetyCopyPath);
        onChange("已恢复备份，账本数据已更新");
      }}>
      <p>所选备份将替换当前账本的全部数据。恢复前会自动在数据目录保存一份 ledger.pre-restore 安全副本。</p>
    </FormDialog>}
  </section>;
}

type Kind = keyof Catalog;
type Item = Member | Category | Subtag;
type Target = { kind: Kind; item: Item };
const labels = { members: "成员", categories: "大类", subtags: "子标签" };

function CatalogEditor({ kind, item, catalog, type, parent, onSaved, onClose }: {
  kind: Kind; item?: Item; catalog: Catalog; type: EntryType; parent?: Category;
  onSaved(selection?: { type: EntryType; categoryId: number }): void; onClose(): void;
}) {
  const [name, setName] = useState(item?.name ?? "");
  const [color, setColor] = useState(item && "color" in item ? item.color : palette.coral.DEFAULT);
  const [entryType, setEntryType] = useState(type);
  const [categoryId, setCategoryId] = useState(item && "category_id" in item ? item.category_id : parent?.id);
  return <FormDialog title={(item ? "编辑" : "添加") + labels[kind]} onClose={onClose} onSubmit={async () => {
    if (!name.trim()) throw new Error("名称不能为空");
    const fields = { name, sort_order: item?.sort_order ?? catalog[kind].length };
    if (kind === "members") {
      await window.ledgerApi.members.save({ ...fields, color }, item?.id);
      onSaved();
      return;
    }
    if (kind === "categories") {
      const saved = await window.ledgerApi.categories.save({ ...fields, type: entryType, color }, item?.id);
      onSaved({ type: saved.type, categoryId: saved.id });
      return;
    }
    const selected = catalog.categories.find((c) => c.id === categoryId);
    if (!selected) throw new Error("请选择所属大类");
    await window.ledgerApi.subtags.save({ ...fields, category_id: selected.id }, item?.id);
    onSaved({ type: selected.type, categoryId: selected.id });
  }}>
    <label className="field">名称<input value={name} onChange={(e) => setName(e.target.value)} /></label>
    {kind === "categories" && <label className="field">收支类型<select value={entryType} onChange={(e) => setEntryType(e.target.value as EntryType)}>
      <option value="expense">支出</option><option value="income">收入</option></select></label>}
    {kind === "subtags" ? <label className="field">所属大类<select value={categoryId ?? ""} onChange={(e) => setCategoryId(Number(e.target.value))}>
      {catalog.categories.filter((c) => !c.is_archived || c.id === parent?.id).map((c) => <option value={c.id} key={c.id}>
        {c.type === "expense" ? "支出" : "收入"} · {c.name}{c.is_archived && "（已归档）"}
      </option>)}
    </select></label> : <label className="field">颜色<span className="color-field"><input type="color" value={color}
      onChange={(e) => setColor(e.target.value)} /><span>{color.toUpperCase()}</span></span></label>}
  </FormDialog>;
}

export function SettingsPage({ catalog, meta, revision, onChange, onNotice }: PageProps & Pick<DataProps, "meta" | "onNotice">) {
  const [type, setType] = useState<EntryType>("expense");
  const [categoryId, setCategoryId] = useState<number>();
  const [editing, setEditing] = useState<{ kind: Kind; item?: Item }>();
  const [deleting, setDeleting] = useState<Target>();
  const action = useLedgerAction();
  const categories = catalog.categories.filter((c) => c.type === type);
  const selected = categories.find((c) => c.id === categoryId) ?? categories[0];
  const tags = catalog.subtags.filter((s) => s.category_id === selected?.id);

  function actions(kind: Kind, item: Item) {
    return <div className="row-actions">
      {item.is_archived && <span className="archive-badge">已归档</span>}
      <button className="text-button" onClick={() => setEditing({ kind, item })}>编辑</button>
      {item.is_archived ? <button className="text-button" disabled={action.busy}
        onClick={() => void action.run(async () => {
          await window.ledgerApi[kind].restore(item.id);
          onChange(labels[kind] + "已恢复");
        })}><ArchiveRestore size={14} />恢复</button>
        : <button className="delete-link" onClick={() => setDeleting({ kind, item })}>删除</button>}
    </div>;
  }
  return <div className="page-stack">
    <AiProfilesPanel revision={revision} onChange={onChange} />
    {action.error && <p role="alert" className="error-text">{action.error}</p>}
    <section className="card">
      <header className="panel-head"><h2 className="section-title"><UsersRound size={19} />家庭成员管理</h2>
        <button className="quiet-button" onClick={() => setEditing({ kind: "members" })}><Plus size={15} />添加成员</button></header>
      {catalog.members.map((m) => <div className="management-row" key={m.id}>
        <strong className="catalog-name"><ColorDot color={m.color} />{m.name}</strong>{actions("members", m)}
      </div>)}
    </section>
    <section className="card">
      <header className="panel-head"><h2 className="section-title"><ListTree size={19} />收支分类与子标签管理</h2>
        <TypeSwitch value={type} onChange={(value) => { setType(value); setCategoryId(undefined); }} /></header>
      <div className="catalog-grid">
        <div className="catalog-pane"><div className="catalog-heading"><h3>大类</h3>
          <button className="text-button" onClick={() => setEditing({ kind: "categories" })}><Plus size={14} />添加大类</button></div>
          <div className="catalog-list">{categories.map((c) => <div className="catalog-row" key={c.id} data-selected={c.id === selected?.id}>
            <button className="catalog-name" aria-pressed={c.id === selected?.id} onClick={() => setCategoryId(c.id)}><ColorDot color={c.color} />{c.name}</button>
            {actions("categories", c)}
          </div>)}{!categories.length && <p className="empty-line">暂无大类</p>}</div>
        </div>
        <div className="catalog-pane"><div className="catalog-heading"><h3>{selected ? selected.name + " · 子标签" : "子标签"}</h3>
          <button className="text-button" disabled={!selected || selected.is_archived}
            onClick={() => setEditing({ kind: "subtags" })}><Plus size={14} />添加子标签</button></div>
          {selected?.is_archived && <p className="helper-text px-3">恢复所属大类后，其可用子标签会重新出现在记账选项中。</p>}
          <div className="catalog-list">{tags.map((s) => <div className="catalog-row" key={s.id}>
            <span>{s.name}</span>{actions("subtags", s)}
          </div>)}{!tags.length && <p className="empty-line">暂无子标签</p>}</div>
        </div>
      </div>
    </section>
    <DataBackupPanel meta={meta} onChange={onChange} onNotice={onNotice} />
    {editing && <CatalogEditor {...editing} catalog={catalog} type={type} parent={selected} onClose={() => setEditing(undefined)}
      onSaved={(selection) => {
        if (selection) { setType(selection.type); setCategoryId(selection.categoryId); }
        onChange(labels[editing.kind] + "已保存");
      }} />}
    {deleting && <FormDialog title={"删除" + labels[deleting.kind] + "？"} submitLabel="确认移除" danger onClose={() => setDeleting(undefined)}
      onSubmit={async () => {
        const result = await window.ledgerApi[deleting.kind].remove(deleting.item.id);
        onChange("「" + deleting.item.name + "」" + (result === "deleted" ? "已删除" : "已归档，历史记录已保留"));
      }}>
      <p>移除「{deleting.item.name}」时，已被引用的项目会归档，关联周期模板和通勤计划会暂停。</p>
      {deleting.kind === "categories" && <p className="helper-text">含有子标签的大类也会归档。</p>}
    </FormDialog>}
  </div>;
}
