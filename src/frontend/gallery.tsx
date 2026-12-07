import {useState,useEffect,useRef} from "preact/hooks"
import type {Asset,Picture} from "../core/models"
import type {Context} from "./shared"
type Item = Asset & Partial<Omit<Picture,keyof Asset>>
function Preview({item,close,t}: {item:Item;close:()=>void;t:Context["t"]}) {
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{const node=ref.current;node?.showModal();return ()=>node?.close()},[])
  return <dialog ref={ref} onCancel={close}><header><h3>{item.filename || item.remoteId}</h3><button onClick={close}>{t("Close","关闭")}</button></header>
    <img class="preview" src={item.url} alt={item.filename || item.remoteId}/><pre>{JSON.stringify(item,null,2)}</pre></dialog>
}
export function Gallery({ctx}: {ctx:Context}) {
  const {t,instances,call,registry,instance,run,notify}=ctx
  const [remote,mode]=useState(false),[list,layout]=useState(false),[search,query]=useState(""),[filter,selectInstance]=useState(""),[oldest,sort]=useState(false)
  const [offset,page]=useState(0),[cursors,setCursors]=useState<string[]>([]),[next,setNext]=useState(""),[total,count]=useState(0)
  const [items,set]=useState<Item[]>([]),[selection,choose]=useState<string[]>([]),[preview,show]=useState<Item|null>(null)
  const [rev,refresh]=useState(0),[error,fail]=useState(""),[busy,loading]=useState(false),[removing,setRemoving]=useState(false)
  const provider=instance && registry.get(instance.providerId)
  const browsing=Boolean(remote && provider?.capabilities.list)
  useEffect(()=>{
    let live=true
    set([]);choose([]);setNext("");count(0);fail("");loading(true)
    async function load() {
      if (browsing && instance && provider?.list) {
        const p=await provider.list(instance,cursors.at(-1))
        if(live){set(p.items);setNext(p.next || "")}
      } else {
        const p=await call("history",{search,instance:filter,oldest,offset})
        if(live){set(p.items);count(p.total)}
      }
    }
    load().catch(e=>{if(live)fail(String(e))}).finally(()=>{if(live)loading(false)})
    return ()=>{live=false}
  },[browsing,instance?.id,offset,search,filter,oldest,cursors,rev])
  const key=(i:Item)=>i.id || i.remoteId
  const selected=items.filter(i=>selection.includes(key(i)))
  const canRemove=selected.length>0 && selected.every(i=>i.providerId && registry.get(i.providerId).capabilities.delete)
  function remove(both:boolean) {
    if (!confirm(both?t("Permanently delete the selected remote images and their history?","永久删除所选的远程图片及其历史记录？"):t("Remove the selected local history records?","删除所选的本地历史记录？"))) return
    run(async()=>{
      setRemoving(true)
      const errors:string[]=[]
      try {
        for (const i of selected as Picture[]) {
          try {
            if (both) {
              const owner=instances.find(v=>v.id===i.instanceId)
              const remove=registry.get(i.providerId).remove
              if(!owner || !remove) throw Error("Instance unavailable")
              await remove(owner,i)
            } else await call("forget",i.id)
          } catch(e){errors.push(i.filename+" · "+String(e))}
        }
        if(errors.length) notify(errors.join("\n"))
        page(0);refresh(n=>n+1)
      } finally {setRemoving(false)}
    })
  }
  return <section><div class="section-title"><h2>{t("Image gallery","图片库")}</h2><div class="actions">
    {provider?.capabilities.list && <button onClick={()=>{mode(!browsing);setCursors([]);page(0)}}>{browsing?t("Local history","本地历史"):t("Browse remote","浏览远程")}</button>}
    <button onClick={()=>layout(!list)}>{list?t("Grid view","网格视图"):t("List view","列表视图")}</button>
    <button disabled={busy} onClick={()=>refresh(n=>n+1)}>{t("Refresh","刷新")}</button></div></div>
    {!browsing && <div class="toolbar"><input type="search" placeholder={t("Search filenames","搜索文件名")} value={search} onInput={e=>{query(e.currentTarget.value);page(0)}}/>
      <select aria-label={t("Instance filter","实例筛选")} value={filter} onChange={e=>{selectInstance(e.currentTarget.value);page(0)}}><option value="">{t("All instances","所有实例")}</option>{instances.map(i=><option value={i.id}>{i.name}</option>)}</select>
      <button onClick={()=>{sort(!oldest);page(0)}}>{oldest?t("Oldest first","最早优先"):t("Newest first","最新优先")}</button></div>}
    {items.length>0 && <div class="toolbar"><label class="toggle"><input type="checkbox" checked={selection.length===items.length} onChange={e=>choose(e.currentTarget.checked?items.map(key):[])}/>{t("Select page","全选本页")}</label>
      <button disabled={!selected.length} onClick={()=>run(()=>ctx.copy(selected.map(i=>({url:i.url,filename:i.filename || i.remoteId}))))}>{t("Copy","复制")} ({selected.length})</button>
      {!browsing && <button disabled={!selected.length || removing} onClick={()=>remove(false)}>{t("Remove history","删除历史")}</button>}
      {!browsing && canRemove && <button class="danger" disabled={removing} onClick={()=>remove(true)}>{t("Delete remote + history","删除远程图片及历史")}</button>}</div>}
    {busy?<p>{t("Loading…","加载中…")}</p>:error?<p class="error">{error}</p>:!items.length?<p class="empty">{t("No images on this page.","本页没有图片。")}</p>:null}
    <div class={list?"list":"grid"}>{items.map(i=><article key={key(i)} class="asset">
      <button class="image-button" onClick={()=>show(i)} aria-label={t("Preview","预览")+" "+(i.filename || i.remoteId)}><img loading="lazy" src={i.url} alt={i.filename || i.remoteId}/></button>
      <label><input type="checkbox" checked={selection.includes(key(i))} onChange={e=>choose(e.currentTarget.checked?[...selection,key(i)]:selection.filter(id=>id!==key(i)))}/>
      <strong>{i.filename || i.remoteId}</strong></label><small>{i.width} × {i.height} · {Math.ceil(i.bytes/1024)} KB</small></article>)}</div>
    <div class="toolbar"><button disabled={browsing?!cursors.length:offset===0} onClick={()=>browsing?setCursors(cursors.slice(0,-1)):page(offset-40)}>{t("Previous","上一页")}</button>
    <small>{browsing?cursors.length+1:total?(offset+1)+"–"+Math.min(offset+40,total)+" / "+total:"0"}</small>
    <button disabled={browsing?!next:offset+40>=total} onClick={()=>browsing?setCursors([...cursors,next]):page(offset+40)}>{t("Next","下一页")}</button></div>
    {preview && <Preview item={preview} t={t} close={()=>show(null)}/>}</section>
}
