import {useRef,useState,useEffect} from "preact/hooks"
import type {Queue} from "../application/queue"
import type {Task} from "../application/upload"
import type {Picture,Settings} from "../core/models"
import {dropped} from "../application/images"
import {ProcessingControls,Thumb,type Context} from "./shared"
export function Upload({ctx,queue,add,options,change}: {ctx:Context;queue:Queue<Task,Picture>;add:(files:File[])=>void;options:Settings;change:(s:Settings)=>void}) {
  const {t,instance,registry,run} = ctx
  const zone = useRef<HTMLElement>(null)
  const files = useRef<HTMLInputElement>(null), directory = useRef<HTMLInputElement>(null)
  const [over,setOver] = useState(false)
  const active = useRef(true)
  useEffect(()=>{ active.current=true; return ()=>{active.current=false} },[])
  const jobs = queue.jobs, done = jobs.filter(j=>j.status==="done")
  const size = jobs.reduce((n,j)=>n+j.input.source.size,0)
  const total = size ? jobs.reduce((n,j)=>n+j.progress*j.input.source.size,0)/size : 0
  const status = {waiting:t("Waiting","等待"),uploading:t("Uploading","上传中"),backoff:t("Retrying shortly","等待重试"),done:t("Complete","完成"),failed:t("Failed","失败"),cancelled:t("Cancelled","已取消")}
  function select(el: HTMLInputElement) { add(Array.from(el.files ?? [])); el.value="" }
  return <section ref={zone} tabIndex={0} onPaste={e=>{
    const input=Array.from(e.clipboardData?.files ?? [])
    if (input.length) {e.preventDefault(); e.stopPropagation(); add(input)}
  }}>
    <div class={"drop "+(over?"over":"")} tabIndex={0} onDragOver={e=>{e.preventDefault();e.stopPropagation();setOver(true)}} onDragLeave={()=>setOver(false)}
      onDrop={e=>{e.preventDefault();e.stopPropagation();setOver(false); if(e.dataTransfer) void dropped(e.dataTransfer,x=>ctx.notify(String(x))).then(f=>{if(active.current)add(f)})}}>
      <span class="upload-icon" aria-hidden="true">↑</span>
      <h2>{t("Drop images or a folder","拖入图片或文件夹")}</h2>
      <p>{t("Click here and paste a screenshot with Ctrl / ⌘ + V.","点击此处，按 Ctrl / ⌘ + V 粘贴截图。")}</p>
      <div class="actions"><button class="primary" disabled={!instance} onClick={()=>files.current?.click()}>{t("Choose images","选择图片")}</button>
      <button disabled={!instance} onClick={()=>{if(directory.current && "webkitdirectory" in directory.current)directory.current.click();else files.current?.click()}}>{t("Choose folder","选择目录")}</button></div>
      <input ref={files} hidden type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp" multiple onChange={e=>select(e.currentTarget)}/>
      <input ref={directory} hidden type="file" {...{webkitdirectory:""}} multiple onChange={e=>select(e.currentTarget)}/>
    </div>
    <details class="panel"><summary>{t("Image processing","图片预处理")}</summary><ProcessingControls value={options} change={change} t={t}/></details>
    <div class="section-title"><h2>{t("Upload queue","上传队列")}</h2><span>{done.length} / {jobs.length}</span></div>
    {jobs.length>0 && <><progress value={total} max="1"/><div class="toolbar">
      <button disabled={!done.length} onClick={()=>run(()=>ctx.copy(done.map(j=>j.result!)))}>{t("Copy all successful","复制所有成功项")}</button>
      <button disabled={!jobs.some(j=>j.status==="failed")} onClick={()=>jobs.filter(j=>j.status==="failed").forEach(j=>queue.retry(j))}>{t("Retry failed","重试失败项")}</button>
      <button disabled={!done.length} onClick={()=>queue.clear()}>{t("Clear completed","清除已完成")}</button></div></>}
    {!jobs.length && <p class="empty">{t("The queue is empty.","暂无上传任务。")}</p>}
    {jobs.map(j=>{
      const caps=registry.get(j.input.instance.providerId).capabilities
      return <article class="row" key={j.input.id}>{options.previews && <Thumb file={j.input.source}/>}
        <div class="grow"><strong>{j.input.source.name}</strong><small>{j.input.instance.name} · {status[j.status]}{caps.uploadProgress && j.status==="uploading" && " · "+Math.round(j.progress*100)+"%"}</small>
        {j.error && <small class="error">{j.error}</small>}{j.result && <a target="_blank" rel="noreferrer" href={j.result.url}>{j.result.url}</a>}</div>
        {j.status==="done" ? <button onClick={()=>run(()=>ctx.copy([j.result!]))}>{t("Copy","复制")}</button> :
        ["failed","cancelled"].includes(j.status) ? <button onClick={()=>queue.retry(j)}>{t("Retry","重试")}</button> :
        caps.cancellation && <button onClick={()=>queue.cancel(j)}>{t("Cancel","取消")}</button>}</article>
    })}
  </section>
}
