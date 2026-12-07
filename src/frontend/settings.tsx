import {useEffect,useState} from "preact/hooks"
import {uuid,type Config,type Instance,type Settings as Preferences,type Format,type UpgradeOverview,type UpgradeResult} from "../core/models"
import type {ReleaseInfo} from "../core/version"
import {Field,Toggle,ProcessingControls,type Context} from "./shared"

export function Settings({ctx}: {ctx:Context}) {
  const {t,call,run,reload,instances,registry,notify,appVersion,schemaVersion,hasActiveUploads} = ctx
  const [edit,setEdit] = useState<Instance|null>(null)
  const [secrets,setSecrets] = useState<Config>({})
  const [clearSecrets,setClearSecrets] = useState<string[]>([])
  const [s,setS] = useState(ctx.settings)
  const [busy,setBusy] = useState(false)
  const [release,setRelease] = useState<ReleaseInfo|null>(null)
  const [releaseErr,setReleaseErr] = useState("")
  const [checkingUpdate,setCheckingUpdate] = useState(false)
  const [overview,setOverview] = useState<UpgradeOverview|null>(null)
  const [selectedTarget,setSelectedTarget] = useState("")
  const [upgradeResult,setUpgradeResult] = useState<UpgradeResult|null>(null)

  const lock = (f:()=>Promise<unknown>) => run(async()=>{setBusy(true);try {await f()} finally {setBusy(false)}})
  const d = edit && registry.all.find(p => p.id === edit.providerId) || null
  const openEdit = (inst: Instance) => { setSecrets({}); setClearSecrets([]); setEdit(inst) }

  const scan = async () => {
    try {
      const info = await call("upgradeScan", null)
      setOverview(info)
      setSelectedTarget(prev =>
        info.candidates.some(c => c.rootNoteId === prev && c.canUpgrade)
          ? prev
          : info.candidates.find(c => c.canUpgrade)?.rootNoteId || ""
      )
    } catch { /* host without scan capability */ }
  }

  useEffect(() => { void scan() }, [])

  const checkUpdates = () => {
    setCheckingUpdate(true); setReleaseErr("")
    call("checkUpdate", null)
      .then(info => setRelease(info))
      .catch(e => setReleaseErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setCheckingUpdate(false))
  }

  const healthyActive = instances.filter(i => !i.archived && !i.issues?.length)
  const providerLabel = (pid: string) => registry.all.find(p => p.id === pid)?.name || (pid || t("Missing provider","缺少服务商"))
  const toggleClearSecret = (key: string, on: boolean) => {
    setClearSecrets(prev => on ? [...new Set([...prev, key])] : prev.filter(k => k !== key))
    if (on) setSecrets(cur => { const next = {...cur}; delete next[key]; return next })
  }

  const restoreIdentity = (inst: Instance, expected: Config) => {
    lock(async () => {
      const restoredCfg = { ...inst.config, ...expected }
      await call("saveInstance", {
        id: inst.id, noteId: inst.noteId, name: inst.name, providerId: inst.providerId,
        config: restoredCfg, revision: inst.revision, fingerprint: inst.fingerprint
      })
      notify(t("Original account identity restored","已恢复原始账号身份"))
      await reload()
    })
  }

  const selectedCandidate = overview?.candidates.find(c => c.rootNoteId === selectedTarget) || null

  return <section>
    <div class="section-title">
      <h2>{t("Provider instances","图床实例")}</h2>
      <div class="actions">
        <button disabled={busy} onClick={()=>lock(reload)}>{t("Reload","刷新")}</button>
        <button onClick={()=>openEdit({id:uuid(),providerId:registry.all[0].id,name:"",config:{},revision:0,archived:false})}>{t("Add instance","添加实例")}</button>
      </div>
    </div>
    <p><small>{t("Each instance is a note under Data/Instances. Labels (#provider, #cloud, #apiKey, #apiSecret, #folder, #credential) are the single source of truth.","每个实例对应 Data/Instances 下的一条笔记，以 Trilium 标签（#provider、#cloud、#apiKey、#apiSecret、#folder、#credential）作为唯一配置数据源。")}</small></p>

    {instances.map(i => {
      const issues = i.issues ?? []
      const healthy = issues.length === 0
      const mismatch = issues.find(x => x.code === "IDENTITY_MISMATCH")
      const canEdit = !i.archived && !issues.some(x => x.code === "DUPLICATE_ID")
      return <div class="row" key={i.noteId || i.id}>
        <div class="grow">
          <strong>{i.name || t("Untitled instance","未命名实例")}</strong>
          <small>{providerLabel(i.providerId)}{i.archived ? " · " + t("Archived","已归档") : ""}{i.hasSecret ? " · #apiSecret" : ""}</small>
          {issues.map((issue, idx) => <small key={idx} class="error">{issue.message}</small>)}
        </div>
        {!i.archived && <div class="actions">
          {mismatch?.expectedIdentity && <button disabled={busy} onClick={()=>restoreIdentity(i, mismatch.expectedIdentity!)}>{t("Restore identity","恢复原账号")}</button>}
          {canEdit && <button onClick={()=>openEdit({...i, providerId: registry.all.some(p=>p.id===i.providerId) ? i.providerId : registry.all[0].id, config:{...i.config}})}>{t("Edit","编辑")}</button>}
          <button disabled={busy || !healthy} onClick={()=>lock(async()=>{
            notify(await call("credential",i.id)?t("Credential configured","凭证已配置"):t("Credential missing on this backend","当前后端未配置凭证"))
          })}>{t("Credential","凭证状态")}</button>
          <button disabled={busy || !healthy} onClick={()=>lock(async()=>{await registry.get(i.providerId).test(i);notify(t("Connected","连接成功"))})}>{t("Test","测试连接")}</button>
          <button disabled={busy} onClick={()=>{if(confirm(t("Archive this instance? Its history and deletion credentials stay linked.","归档此实例？历史记录及远程删除所需的凭证关联将保留。")))lock(async()=>{await call("archive",{id:i.id,noteId:i.noteId,revision:i.revision,fingerprint:i.fingerprint});await reload()})}}>{t("Archive","归档")}</button>
        </div>}
      </div>
    })}

    {edit && d && <form class="panel" onSubmit={e=>{e.preventDefault();lock(async()=>{
      d.validate(edit.config)
      const filledSecrets = Object.fromEntries(Object.entries(secrets).filter(([k,v])=>!clearSecrets.includes(k) && v.trim()!==""))
      await call("saveInstance",{
        id: edit.id.startsWith("note:") ? uuid() : edit.id,
        noteId: edit.noteId,
        name: edit.name,
        providerId: edit.providerId,
        config: edit.config,
        revision: edit.revision,
        fingerprint: edit.fingerprint,
        ...(Object.keys(filledSecrets).length ? { secrets: filledSecrets } : {}),
        ...(clearSecrets.length ? { clearSecrets } : {})
      })
      setEdit(null); setSecrets({}); setClearSecrets([]); await reload()
    })}}>
      <div class="fields">
        <Field label={t("Instance name (note title)","实例名称（笔记标题）")}><input autoFocus required maxLength={100} value={edit.name} onInput={e=>{const v=e.currentTarget.value;setEdit(cur=>cur&&{...cur,name:v})}}/></Field>
        <Field label={t("Provider","服务商")}><select disabled={!!edit.revision} value={edit.providerId} onChange={e=>{const v=e.currentTarget.value;setSecrets({});setClearSecrets([]);setEdit(cur=>cur&&{...cur,providerId:v,config:{}})}}>{registry.all.map(p=><option value={p.id}>{p.name}</option>)}</select></Field>
        {d.fields.map(f => f.secret
          ? <div class="field" key={f.key}>
              <Field label={t(...f.label)}>
                <input type="password" autoComplete="new-password" disabled={clearSecrets.includes(f.key)} placeholder={edit.hasSecret ? t("Stored in #apiSecret · leave blank to keep","已保存于 #apiSecret · 留空保持不变") : t("Optional · leave blank to use env fallback","可选 · 留空改用环境变量回退")} maxLength={200} value={secrets[f.key] || ""} onInput={e=>{const v=e.currentTarget.value;setSecrets(cur=>({...cur,[f.key]:v}))}}/>
              </Field>
              {edit.hasSecret && <Toggle label={t(`Clear stored #${f.key} (fall back to env)`,`清除已保存的 #${f.key}（改用环境变量回退）`)} checked={clearSecrets.includes(f.key)} onChange={v=>toggleClearSecret(f.key,v)}/>}
            </div>
          : <Field key={f.key} label={t(...f.label)}><input required={!f.optional} disabled={!!edit.revision && f.identity && !edit.issues?.some(x=>x.code==="IDENTITY_MISMATCH")} placeholder={f.placeholder} maxLength={180} value={edit.config[f.key] || ""} onInput={e=>{const v=e.currentTarget.value;setEdit(cur=>cur&&{...cur,config:{...cur.config,[f.key]:v}})}}/></Field>
        )}
      </div>
      <div class="actions"><button class="primary" disabled={busy}>{t("Save instance","保存实例")}</button><button type="button" onClick={()=>{setEdit(null);setSecrets({});setClearSecrets([])}}>{t("Cancel","取消")}</button></div>
    </form>}

    <h2>{t("Preferences","偏好设置")}</h2>
    <form class="panel" onSubmit={e=>{e.preventDefault();lock(async()=>{await call("settings",s);await reload();notify(t("Preferences saved","偏好设置已保存"))})}}>
      <div class="fields">
        <Field label={t("Default instance","默认上传实例")}><select value={s.defaultId} onChange={e=>{const v=e.currentTarget.value;setS(cur=>({...cur,defaultId:v}))}}><option value="">{t("Automatic","自动")}</option>{healthyActive.map(i=><option value={i.id}>{i.name}</option>)}</select></Field>
        <Field label={t("Parallel uploads","并发上传数")}><input type="number" required min="1" max="10" value={s.concurrency} onInput={e=>{const v=e.currentTarget.valueAsNumber;setS(cur=>({...cur,concurrency:v}))}}/></Field>
        <Field label={t("Link format","链接格式")}><select value={s.format} onChange={e=>{const v=e.currentTarget.value as Format;setS(cur=>({...cur,format:v}))}}>{["URL","Markdown","HTML","BBCode"].map(v=><option>{v}</option>)}</select></Field>
        <Field label={t("Language","语言")}><select value={s.language} onChange={e=>{const v=e.currentTarget.value as Preferences["language"];setS(cur=>({...cur,language:v}))}}><option value="auto">Auto</option><option value="zh">简体中文</option><option value="en">English</option></select></Field>
      </div>
      <Toggle label={t("Copy links when the queue finishes","队列完成时自动复制链接")} checked={s.autoCopy} onChange={v=>setS(cur=>({...cur,autoCopy:v}))}/>
      <ProcessingControls value={s} change={setS} t={t}/>
      <button class="primary" disabled={busy}>{t("Save preferences","保存偏好")}</button>
    </form>

    <div class="section-title">
      <h2>{t("Upgrade Wizard","应用升级向导")}</h2>
      <button disabled={busy} onClick={()=>lock(scan)}>{t("Scan installations","重新扫描")}</button>
    </div>
    <div class="panel">
      {!overview ? <p><small>{t("Scanning Trilium tree…","正在扫描 Trilium 笔记树…")}</small></p> : <>
        {hasActiveUploads && <p class="error">{t("Uploads are currently active. Wait for them to finish or cancel them before upgrading.","当前存在进行中的上传任务，请等待完成或取消后再执行升级。")}</p>}
        {overview.candidates.length === 0
          ? <p><small>{t("No other ImageHost installation detected in this Trilium database.","当前笔记库中未检测到其他 ImageHost 安装。")}</small></p>
          : <>
              <Field label={t("Target installation to upgrade","选择要升级的已有安装")}>
                <select value={selectedTarget} onChange={e=>setSelectedTarget(e.currentTarget.value)}>
                  <option value="">{t("Select an installation","请选择目标安装")}</option>
                  {overview.candidates.map(c => <option key={c.rootNoteId} value={c.rootNoteId} disabled={!c.canUpgrade}>
                    {c.rootTitle} · v{c.appVersion} (schema v{c.schemaVersion}) · {c.instanceCount} {t("instances","实例")} / {c.historyCount} {t("images","图片")}{c.reason ? " — " + c.reason : ""}
                  </option>)}
                </select>
              </Field>
              {selectedCandidate && <div class="panel">
                <p><strong>{selectedCandidate.rootTitle}</strong>: v{selectedCandidate.appVersion} (schema v{selectedCandidate.schemaVersion}) → v{overview.currentAppVersion} (schema v{overview.currentSchemaVersion})</p>
                <p><small>{t("In-place upgrade will back up the old Runtime & metadata, update Runtime scripts in-place, migrate Data to v2 inside a transaction, and keep the original Dashboard note ID.","原地升级会先备份旧版 Runtime 与元数据，在事务中更新 Runtime 脚本并将数据迁移至 Schema v2，同时保留原有 Dashboard 笔记 ID 与所有配置/历史。")}</small></p>
                <button class="primary" disabled={busy || hasActiveUploads || !selectedCandidate.canUpgrade} onClick={()=>{
                  if (!confirm(t(`Upgrade "${selectedCandidate.rootTitle}" from v${selectedCandidate.appVersion} to v${overview.currentAppVersion}?`,`确认将「${selectedCandidate.rootTitle}」从 v${selectedCandidate.appVersion} 原地升级到 v${overview.currentAppVersion}？`))) return
                  lock(async () => {
                    const res = await call("upgradeRun", { targetRootNoteId: selectedCandidate.rootNoteId })
                    setUpgradeResult(res)
                    notify(t("Upgrade succeeded and verified! Reopen your original Dashboard note.","升级成功并通过校验！请重新打开原安装的 Dashboard 笔记。"))
                    await scan()
                  })
                }}>{t("Run in-place upgrade","执行原地升级")}</button>
              </div>}
            </>
        }
        {upgradeResult && <div class="panel">
          <h3>{t("Upgrade Complete","升级已完成")}</h3>
          <p>{t(`Upgraded v${upgradeResult.fromVersion} (schema v${upgradeResult.fromSchema}) → v${upgradeResult.toVersion} (schema v${upgradeResult.toSchema}). Migrated ${upgradeResult.migratedInstances} instance(s). Backup note ID: ${upgradeResult.backupNoteId}.`,`已从 v${upgradeResult.fromVersion}（Schema v${upgradeResult.fromSchema}）升级至 v${upgradeResult.toVersion}（Schema v${upgradeResult.toSchema}），迁移了 ${upgradeResult.migratedInstances} 个实例。备份笔记 ID：${upgradeResult.backupNoteId}。`)}</p>
          <p><strong>{t("Next step: Reopen your original Dashboard note","下一步：请重新打开原安装的 Dashboard 笔记")}</strong> (<code>{upgradeResult.targetDashboardNoteId}</code>)</p>
          {upgradeResult.warnings.map((w, idx) => <p key={idx} class="error">{w}</p>)}
          {overview.currentRootNoteId && overview.currentRootNoteId !== upgradeResult.targetRootNoteId && <button class="danger" disabled={busy} onClick={()=>{
            if (!confirm(t("Delete this temporary newly-imported ImageHost copy? Your upgraded installation and backup will NOT be touched.","确认清理当前临时导入的新版安装副本？已升级的旧安装和备份不会被删除。"))) return
            lock(async () => {
              await call("upgradeCleanup", { confirmRootNoteId: overview.currentRootNoteId })
              notify(t("Temporary import cleaned up. Open your original Dashboard.","临时导入副本已清理，请切换到原 Dashboard。"))
            })
          }}>{t("Clean up this temporary imported copy","清理当前临时导入的新版子树")}</button>}
        </div>}

        {overview.backups.length > 0 && <details class="panel">
          <summary>{t("Upgrade backups & rollback","升级备份与回滚")} ({overview.backups.length})</summary>
          {overview.backups.map(b => <div class="row" key={b.noteId}>
            <div class="grow"><strong>{b.title}</strong><small>v{b.fromVersion} (schema v{b.fromSchema}) · {b.createdAt}</small></div>
            <button class="danger" disabled={busy || hasActiveUploads} onClick={()=>{
              if (!confirm(t(`Roll back to v${b.fromVersion} (schema v${b.fromSchema}) from this backup?`,`确认从此备份回滚至 v${b.fromVersion}（Schema v${b.fromSchema}）？`))) return
              lock(async () => {
                const res = await call("upgradeRollback", { backupNoteId: b.noteId })
                notify(t(`Rolled back to v${res.restoredVersion} (schema v${res.restoredSchema}). Reopen Dashboard.`,`已回滚至 v${res.restoredVersion}（Schema v${res.restoredSchema}），请重新打开 Dashboard。`))
                await scan()
              })
            }}>{t("Rollback","回滚")}</button>
          </div>)}
        </details>}
      </>}
    </div>

    <div class="section-title">
      <h2>{t("About & Version Check","版本信息与检查更新")}</h2>
      <button disabled={checkingUpdate} onClick={checkUpdates}>{checkingUpdate ? t("Checking…","检查中…") : t("Check for updates","检查更新")}</button>
    </div>
    <div class="panel">
      <p>{t("App version","当前应用版本")}: <strong>v{appVersion}</strong> · {t("Data schema","数据 Schema 版本")}: <strong>v{schemaVersion}</strong></p>
      {releaseErr && <p class="error">{releaseErr}</p>}
      {release && <>
        <p>
          {t("Latest stable release","最新稳定版本")}: <strong>v{release.latestVersion}</strong>
          {" · "}
          {release.updateAvailable
            ? <strong>{t("Update available","发现新版本")}</strong>
            : <span>{t("Up to date","已是最新版本")}</span>}
        </p>
        <div class="actions">
          {release.downloadUrl && <a target="_blank" rel="noreferrer" href={release.downloadUrl}><button type="button" class="primary">{t("Download Release ZIP","下载安装 ZIP")}</button></a>}
          <a target="_blank" rel="noreferrer" href={release.releaseUrl}><button type="button">{t("View Release on GitHub","查看 GitHub Release")}</button></a>
        </div>
        {release.releaseNotes && <details class="panel"><summary>{t("Release notes","更新日志")}</summary><pre>{release.releaseNotes}</pre></details>}
      </>}
    </div>
  </section>
}
