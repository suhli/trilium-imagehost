import {render} from "preact"
import {useEffect,useMemo,useRef,useState} from "preact/hooks"
import {defaults,uuid,type Registry,type ImageHostProvider,type Picture,type Instance,type Settings as Prefs} from "../core/models"
import type {Bridge} from "../core/bridge"
import {candidate} from "../application/images"
import {Queue} from "../application/queue"
import {uploader,type Task} from "../application/upload"
import {link} from "../application/links"
import {Upload} from "./upload"
import {Gallery} from "./gallery"
import {Usage} from "./usage"
import {Settings} from "./settings"
import type {Context,Translate} from "./shared"
import styles from "./style.css"
import {APP_VERSION,DATA_SCHEMA_VERSION} from "../core/version"
interface Props {call: Bridge;registry:Registry<ImageHostProvider>}
function App({call,registry}:Props) {
  const [settings,setSettings]=useState(defaults),[options,setOptions]=useState(defaults),[instances,setInstances]=useState<Instance[]>([])
  const [appVersion,setAppVersion]=useState(APP_VERSION),[schemaVersion,setSchemaVersion]=useState(DATA_SCHEMA_VERSION),[upgradeHint,setUpgradeHint]=useState(false)
  const [id,select]=useState(""),[tab,open]=useState("upload"),[ready,loaded]=useState(false),[message,notify]=useState(""),[,change]=useState(0)
  const live=useRef(true), root=useRef<HTMLElement>(null)
  const prefs=useRef(settings);prefs.current=settings
  const zh=settings.language==="zh" || settings.language==="auto" && /^zh\b/i.test(document.documentElement.lang || navigator.language)
  const t:Translate=(en,cn)=>zh?cn:en
  const healthyActive=instances.filter(i=>!i.archived && !i.issues?.length)
  const instance=healthyActive.find(i=>i.id===id)
  const copy=async(pictures:Pick<Picture,"filename"|"url">[])=>{
    if(!pictures.length)return
    const value=pictures.map(p=>link(p,prefs.current.format)).join("\n")
    try {await navigator.clipboard.writeText(value)} catch {
      if(!live.current || !root.current) return
      const el=document.createElement("textarea")
      root.current.append(el);el.value=value;el.select()
      try {if(!document.execCommand("copy"))throw Error(t("Copy blocked. Use the link in the queue.","剪贴板权限受限，请从队列中复制链接。"))} finally {el.remove()}
    }
    if(live.current)notify(t("Copied","已复制")+" · "+pictures.length)
  }
  const latestCopy=useRef(copy);latestCopy.current=copy
  const queue=useMemo(()=>new Queue<Task,Picture>(uploader(call,registry),()=>{if(live.current)change(n=>n+1)},results=>{
    if(prefs.current.autoCopy)void latestCopy.current(results).catch(e=>notify(String(e)))
  }),[call,registry])
  const reload=async()=>{
    const state=await call("state",null)
    if(!live.current)return
    setInstances(state.instances);setSettings(state.settings);setOptions(state.settings)
    setAppVersion(state.appVersion || APP_VERSION)
    setSchemaVersion(state.schemaVersion || DATA_SCHEMA_VERSION)
    setUpgradeHint(Boolean(state.upgradeAvailableInTree))
    if(state.migrationWarnings?.length) notify(state.migrationWarnings.join("\n"))
    const usable=state.instances.filter(i=>!i.archived && !i.issues?.length)
    select(old=>usable.some(i=>i.id===old)?old:(usable.some(i=>i.id===state.settings.defaultId)?state.settings.defaultId:usable[0]?.id || ""))
    queue.limit=state.settings.concurrency;queue.pump();loaded(true)
  }
  const run=(f:()=>Promise<unknown>)=>{void f().catch(e=>{if(live.current)notify(String(e))})}
  useEffect(()=>{live.current=true;run(reload);return ()=>{live.current=false;queue.dispose()}},[])
  const hasActiveUploads=queue.jobs.some(j=>j.status==="waiting" || j.status==="uploading" || j.status==="backoff")
  const add=(files:File[])=>{
    if(!instance || !registry.get(instance.providerId).capabilities.upload){notify(t("Configure a valid upload instance first.","请先配置可用的上传实例。"));return}
    if(options.maxSide<0 || options.maxSide>16384){notify(t("Invalid maximum resolution.","最大分辨率无效。"));return}
    const valid=files.filter(candidate)
    if(files.length!==valid.length) notify(t("Skipped unsupported files","已跳过不支持的文件")+" · "+(files.length-valid.length))
    queue.add(valid.map(source=>({source,id:uuid(),instance,options:{...options}})))
  }
  const ctx:Context={call,registry,settings,instances,instance,appVersion,schemaVersion,hasActiveUploads,t,notify,reload,run,copy}
  return <main ref={root}><header class="brand"><div class="brandmark" aria-hidden="true">▧</div><h1>Trilium ImageHost</h1><span class="grow"/>
    {ready && tab!=="settings" && <select aria-label={t("Active instance","当前实例")} value={id} onChange={e=>select(e.currentTarget.value)}>{!instance && <option>{t("No instance","暂无实例")}</option>}{healthyActive.map(i=><option value={i.id}>{i.name}</option>)}</select>}</header>
    <nav>{[["upload",t("Upload","上传")],["gallery",t("Gallery","图片库")],["usage",t("Usage","用量")],["settings",t("Settings","设置")]].map(([key,title])=><button aria-current={tab===key?"page":undefined} onClick={()=>open(key)}>{title}</button>)}</nav>
    {message && <aside role="status"><span>{message}</span><button aria-label={t("Dismiss","关闭")} onClick={()=>notify("")}>×</button></aside>}
    {ready && upgradeHint && tab!=="settings" && <div class="panel"><p>{t("An existing ImageHost installation was detected. Use the Upgrade Wizard to upgrade in-place and preserve your data.","检测到已有旧版 ImageHost 安装。可使用应用内升级向导原地升级并保留所有配置与历史数据。")}</p><button class="primary" onClick={()=>open("settings")}>{t("Open Upgrade Wizard","打开升级向导")}</button></div>}
    {!ready?<p>{t("Loading ImageHost…","正在加载 ImageHost…")} <button onClick={()=>run(reload)}>{t("Reload","重新加载")}</button></p>:<>
    {!instance && tab!=="settings" && !upgradeHint && <p class="panel">{t("Connect your first image host to upload images.","添加第一个图床实例即可上传图片。")} <button onClick={()=>open("settings")}>{t("Open settings","打开设置")}</button></p>}
    {tab==="upload" && <Upload ctx={ctx} queue={queue} add={add} options={options} change={(s:Prefs)=>setOptions(s)}/>}
    {tab==="gallery" && <Gallery ctx={ctx} key={id}/>}
    {tab==="usage" && <Usage ctx={ctx}/>}
    {tab==="settings" && <Settings ctx={ctx} key={settings.revision}/>}</>}</main>
}
export function mount(host:HTMLElement,props:Props) {
  const shadow=host.attachShadow({mode:"open"})
  const style=document.createElement("style");style.textContent=styles
  const node=document.createElement("div");shadow.append(style,node)
  render(<App {...props}/>,node)
  return ()=>{render(null,node);shadow.replaceChildren()}
}
