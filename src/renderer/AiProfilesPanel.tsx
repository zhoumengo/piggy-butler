import { useCallback, useState } from "react";
import { KeyRound, Plus, Radio, Sparkles } from "lucide-react";
import { aiProviderPresets } from "../shared/presets";
import type { AiProfile, ProviderPreset } from "../shared/types";
import { FormDialog, LoadState, useLedgerAction, useLedgerData, type PageProps } from "./ledgerUi";

function ProfileEditor({ profile, onlyDefault, onClose, onChange }: {
  profile?: AiProfile; onlyDefault: boolean; onClose(): void; onChange(message: string): void;
}) {
  const first = aiProviderPresets[0];
  const [preset, setPreset] = useState<ProviderPreset>(profile?.provider_preset ?? first.id);
  const [name, setName] = useState(profile?.name ?? first.name);
  const [baseUrl, setBaseUrl] = useState(profile?.base_url ?? first.base_url);
  const [model, setModel] = useState(profile?.model ?? first.model);
  const [key, setKey] = useState("");
  const [clear, setClear] = useState(false);
  const [active, setActive] = useState(onlyDefault || Boolean(profile?.is_active));
  function choosePreset(id: string) {
    const next = aiProviderPresets.find((p) => p.id === id)!;
    if (!name.trim() || name === aiProviderPresets.find((p) => p.id === preset)?.name) setName(next.name);
    setPreset(next.id);
    setBaseUrl(next.base_url);
    setModel(next.model);
  }
  return <FormDialog title={profile ? "编辑模型配置" : "添加模型配置"} onClose={onClose} onSubmit={async () => {
    await window.ledgerApi.ai.saveProfile({ name, provider_preset: preset, base_url: baseUrl, model,
      apiKey: clear ? "" : key || undefined, is_active: active }, profile?.id);
    onChange("模型配置已保存");
  }}>
    <div className="form-grid">
      <label className="field">服务预设<select value={preset} onChange={(e) => choosePreset(e.target.value)}>
        {aiProviderPresets.map((p) => <option value={p.id} key={p.id}>{p.name}</option>)}</select></label>
      <label className="field">配置名称<input value={name} onChange={(e) => setName(e.target.value)} /></label>
    </div>
    <label className="field">Base URL<input type="url" spellCheck={false} placeholder="https://…/v1"
      value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} /></label>
    <label className="field">模型名称<input spellCheck={false} value={model} onChange={(e) => setModel(e.target.value)} /></label>
    <label className="field">API Key<input type="password" autoComplete="new-password" disabled={clear} value={key}
      placeholder={profile?.hasApiKey ? "留空保留已保存的密钥" : "本地免认证服务可留空"} onChange={(e) => setKey(e.target.value)} /></label>
    {profile?.hasApiKey && <label className="check-label"><input type="checkbox" checked={clear}
      onChange={(e) => setClear(e.target.checked)} />清除已保存的密钥 {profile.apiKeyMask}</label>}
    <div><label className="check-label"><input type="checkbox" checked={active} disabled={onlyDefault}
      onChange={(e) => setActive(e.target.checked)} />设为默认模型</label>
      {onlyDefault && <p className="helper-text">首组配置会自动成为默认模型。</p>}</div>
  </FormDialog>;
}

function ProfileCard({ profile, onChange, onEdit, onDelete }: {
  profile: AiProfile; onChange(message: string): void; onEdit(): void; onDelete(): void;
}) {
  const test = useLedgerAction();
  const activate = useLedgerAction();
  const [connected, setConnected] = useState(false);
  return <article className="template-row">
    <div className="template-main"><div className="flex flex-wrap items-center gap-2">
      <h3>{profile.name}</h3>{profile.is_active && <span className="filter-chip active">默认</span>}</div>
      <div className="template-detail"><span>{aiProviderPresets.find((p) => p.id === profile.provider_preset)?.name}</span>
        <span className="badge">{profile.model}</span><span className="inline-flex items-center gap-1"><KeyRound size={13} />
          {profile.hasApiKey ? "已加密保存 " + profile.apiKeyMask : "未设置"}</span></div>
      <p className="mt-1.5 break-all text-xs text-warm-500">{profile.base_url}</p>
      {test.busy && <p className="helper-text" role="status">正在等待模型回复…</p>}
      {connected && <p className="success-text" role="status">连接成功，模型已回复。</p>}
      {(test.error || activate.error) && <p className="error-text" role="alert">{test.error || activate.error}</p>}
    </div>
    <div className="row-actions">
      {!profile.is_active && <button className="text-button" disabled={activate.busy} onClick={() => void activate.run(async () => {
        await window.ledgerApi.ai.setActiveProfile(profile.id); onChange("默认模型已切换");
      })}>设为默认</button>}
      <button className="quiet-button" disabled={test.busy} onClick={() => void test.run(async () => {
        setConnected(false); await window.ledgerApi.ai.testConnection(profile.id); setConnected(true);
      })}><Radio size={15} />{test.busy ? "测试中…" : "测试连接"}</button>
      <button className="text-button" onClick={onEdit}>编辑</button>
      <button className="delete-link" onClick={onDelete}>删除</button>
    </div>
  </article>;
}

export function AiProfilesPanel({ revision, onChange }: Pick<PageProps, "revision" | "onChange">) {
  const load = useLedgerData(useCallback(() => window.ledgerApi.ai.listProfiles(), [revision]));
  const [editing, setEditing] = useState<AiProfile | "new">();
  const [deleting, setDeleting] = useState<AiProfile>();
  return <section className="card" aria-label="大模型 API 配置">
    <header className="panel-head"><h2 className="section-title"><Sparkles size={19} />大模型 API 配置</h2>
      <button className="quiet-button" disabled={!load.data || load.loading} onClick={() => setEditing("new")}><Plus size={15} />添加配置</button></header>
    <LoadState {...load} onRetry={() => onChange()} />
    {load.data?.map((p) => <ProfileCard key={p.id + "-" + p.updated_at} profile={p} onChange={onChange}
      onEdit={() => setEditing(p)} onDelete={() => setDeleting(p)} />)}
    {load.data?.length === 0 && <p className="empty-line">添加模型配置后，即可生成家庭财务报告并继续追问。</p>}
    {editing && <ProfileEditor profile={editing === "new" ? undefined : editing}
      onlyDefault={editing === "new" ? !load.data?.length : load.data?.length === 1}
      onClose={() => setEditing(undefined)} onChange={onChange} />}
    {deleting && <FormDialog title="删除模型配置？" danger submitLabel="确认删除" onClose={() => setDeleting(undefined)}
      onSubmit={async () => { await window.ledgerApi.ai.removeProfile(deleting.id); onChange("模型配置已删除"); }}>
      <p>删除「{deleting.name}」及其本地密钥？历史报告仍可在 AI 财务顾问中查看。</p>
    </FormDialog>}
  </section>;
}
