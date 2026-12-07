import {useState} from "preact/hooks"
import {uuid,type Config,type Instance,type Settings as Preferences,type Format} from "../core/models"
import {Field,Toggle,ProcessingControls,type Context} from "./shared"
export function Settings({ctx}: {ctx:Context}) {
  const {t,call,run,reload,instances,registry,notify} = ctx
  const [edit,setEdit] = useState<Instance|null>(null)
  const [secrets,setSecrets] = useState<Config>({})
  const [s,setS] = useState(ctx.settings)
  const [busy,setBusy] = useState(false)
  const lock = (f:()=>Promise<unknown>) => run(async()=>{setBusy(true);try {await f()} finally {setBusy(false)}})
  const d = edit && registry.get(edit.providerId)
  const openEdit = (inst: Instance) => { setSecrets({}); setEdit(inst) }
  return <section><div class="section-title"><h2>{t("Provider instances","图床实例")}</h2><button onClick={()=>openEdit({id:uuid(),providerId:registry.all[0].id,name:"",config:{},revision:0,archived:false})}>{t("Add instance","添加实例")}</button></div>
    <p><small>{t("Primary instance labels (#provider, #cloud, #apiKey, #apiSecret, #folder, #credential) sync two-way with Data/Settings (or ImageHost root).","主实例配置与 Data/Settings（或 ImageHost 根笔记）的 #provider、#cloud、#apiKey、#apiSecret、#folder、#credential 标签双向同步。")}</small></p>
    {instances.map(i=><div class="row" key={i.id}><div class="grow"><strong>{i.name}</strong><small>{registry.get(i.providerId).name}{i.archived?" · "+t("Archived","已归档"):""}</small></div>
      {!i.archived && <div class="actions"><button onClick={()=>openEdit({...i,config:{...i.config}})}>{t("Edit","编辑")}</button><button disabled={busy} onClick={()=>lock(async()=>{
        notify(await call("credential",i.id)?t("Credential configured","凭证已配置"):t("Credential missing on this backend","当前后端未配置凭证"))
      })}>{t("Credential","凭证状态")}</button><button disabled={busy} onClick={()=>lock(async()=>{await registry.get(i.providerId).test(i);notify(t("Connected","连接成功"))})}>{t("Test","测试连接")}</button>
      <button disabled={busy} onClick={()=>{if(confirm(t("Archive this instance? Its history and deletion credentials stay linked.","归档此实例？历史记录及远程删除所需的凭证关联将保留。")))lock(async()=>{await call("archive",i);await reload()})}}>{t("Archive","归档")}</button></div>}</div>)}
    {edit && d && <form class="panel" onSubmit={e=>{e.preventDefault();lock(async()=>{
      d.validate(edit.config)
      const filledSecrets = Object.fromEntries(Object.entries(secrets).filter(([,v])=>v.trim()!==""))
      await call("saveInstance",{...edit,...(Object.keys(filledSecrets).length?{secrets:filledSecrets}:{})})
      setEdit(null);setSecrets({});await reload()
    })}}>
      <div class="fields"><Field label={t("Instance name","实例名称")}><input autoFocus required maxLength={100} value={edit.name} onInput={e=>{const v=e.currentTarget.value;setEdit(cur=>cur&&{...cur,name:v})}}/></Field>
      <Field label={t("Provider","服务商")}><select disabled={!!edit.revision} value={edit.providerId} onChange={e=>{const v=e.currentTarget.value;setSecrets({});setEdit(cur=>cur&&{...cur,providerId:v,config:{}})}}>{registry.all.map(p=><option value={p.id}>{p.name}</option>)}</select></Field>
      {d.fields.map(f=>f.secret
        ? <Field key={f.key} label={t(...f.label)}><input type="password" autoComplete="new-password" placeholder={t("Leave blank to keep existing or use env","留空保持现有值或使用环境变量")} maxLength={200} value={secrets[f.key] || ""} onInput={e=>{const v=e.currentTarget.value;setSecrets(cur=>({...cur,[f.key]:v}))}}/></Field>
        : <Field key={f.key} label={t(...f.label)}><input required={!f.optional} disabled={!!edit.revision && f.identity} placeholder={f.placeholder} maxLength={180} value={edit.config[f.key] || ""} onInput={e=>{const v=e.currentTarget.value;setEdit(cur=>cur&&{...cur,config:{...cur.config,[f.key]:v}})}}/></Field>
      )}</div>
      <div class="actions"><button class="primary" disabled={busy}>{t("Save instance","保存实例")}</button><button type="button" onClick={()=>{setEdit(null);setSecrets({})}}>{t("Cancel","取消")}</button></div></form>}
    <h2>{t("Preferences","偏好设置")}</h2><form class="panel" onSubmit={e=>{e.preventDefault();lock(async()=>{await call("settings",s);await reload();notify(t("Preferences saved","偏好设置已保存"))})}}>
    <div class="fields"><Field label={t("Default instance","默认上传实例")}><select value={s.defaultId} onChange={e=>{const v=e.currentTarget.value;setS(cur=>({...cur,defaultId:v}))}}><option value="">{t("Automatic","自动")}</option>{instances.filter(i=>!i.archived).map(i=><option value={i.id}>{i.name}</option>)}</select></Field>
    <Field label={t("Parallel uploads","并发上传数")}><input type="number" required min="1" max="10" value={s.concurrency} onInput={e=>{const v=e.currentTarget.valueAsNumber;setS(cur=>({...cur,concurrency:v}))}}/></Field>
    <Field label={t("Link format","链接格式")}><select value={s.format} onChange={e=>{const v=e.currentTarget.value as Format;setS(cur=>({...cur,format:v}))}}>{["URL","Markdown","HTML","BBCode"].map(v=><option>{v}</option>)}</select></Field>
    <Field label={t("Language","语言")}><select value={s.language} onChange={e=>{const v=e.currentTarget.value as Preferences["language"];setS(cur=>({...cur,language:v}))}}><option value="auto">Auto</option><option value="zh">简体中文</option><option value="en">English</option></select></Field></div>
    <Toggle label={t("Copy links when the queue finishes","队列完成时自动复制链接")} checked={s.autoCopy} onChange={v=>setS(cur=>({...cur,autoCopy:v}))}/>
    <ProcessingControls value={s} change={setS} t={t}/><button class="primary" disabled={busy}>{t("Save preferences","保存偏好")}</button></form>
  </section>
}
