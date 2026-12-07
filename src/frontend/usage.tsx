import {useState,useEffect} from "preact/hooks"
import type {UsageMetric} from "../core/models"
import type {Context} from "./shared"
export function Usage({ctx}: {ctx:Context}) {
  const {instance,t,registry} = ctx
  const [revision,refresh]=useState(0), [metrics,set]=useState<UsageMetric[]>([]), [updated,time]=useState(""),[error,fail]=useState(""),[busy,loading]=useState(false)
  const provider=instance && registry.get(instance.providerId)
  useEffect(()=>{
    let live=true
    set([]);time("");fail("");loading(false)
    if(instance && provider?.capabilities.usage && provider.usage) {
      loading(true)
      provider.usage(instance).then(m=>{if(live){set(m);time(new Date().toLocaleString())}}).catch(e=>{if(live)fail(String(e))}).finally(()=>{if(live)loading(false)})
    }
    return ()=>{live=false}
  },[instance?.id,revision])
  const num=(v:number)=>v.toLocaleString(undefined,{maximumFractionDigits:3})
  return <section><div class="section-title"><h2>{t("Account usage","账号用量")}</h2>{provider?.capabilities.usage && <button disabled={busy} onClick={()=>refresh(revision+1)}>{t("Refresh","刷新")}</button>}</div>
    <p>{!provider?.capabilities.usage?t("Usage unavailable for this instance.","此实例不支持用量查询。"):busy?t("Loading…","加载中…"):error || (updated && t("Updated ","更新时间 ")+updated)}</p>
    <div class="grid">{metrics.map(m=><article class="panel" key={m.id}><h3>{m.label}</h3><strong>{num(m.used)} {m.unit}</strong>
      {m.limit!==undefined && <><progress max={m.limit || 1} value={m.used}/><small>{t("Remaining","剩余")} {num(Math.max(0,m.limit-m.used))} / {num(m.limit)} {m.unit}</small></>}
      {m.resetAt && <small>{t("Resets","重置时间")} {m.resetAt}</small>}{m.description && <p>{m.description}</p>}</article>)}</div>
    {updated && !metrics.length && <p>{t("No metrics returned.","服务商未返回用量指标。")}</p>}</section>
}
