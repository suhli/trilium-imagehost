import { useEffect,useState } from "preact/hooks"
import type { ComponentChildren } from "preact"
import type { Bridge } from "../core/bridge"
import type { ImageHostProvider, Instance, Picture, Registry, Settings } from "../core/models"
export type Translate = (en: string,zh: string)=>string
export interface Context {
  t: Translate
  call: Bridge
  registry: Registry<ImageHostProvider>
  instances: Instance[]
  settings: Settings
  instance?: Instance
  appVersion: string
  schemaVersion: number
  hasActiveUploads: boolean
  reload: ()=>Promise<void>
  notify: (message: string)=>void
  run: (fn: ()=>Promise<unknown>)=>void
  copy: (pictures: Pick<Picture,"filename"|"url">[])=>Promise<void>
}
export function Field({label,children}: {label:string;children:ComponentChildren}) {
  return <label class="field"><span>{label}</span>{children}</label>
}
export function Toggle({label,checked,onChange}: {label:string;checked:boolean;onChange:(v:boolean)=>void}) {
  return <label class="toggle"><input type="checkbox" checked={checked} onChange={e=>onChange(e.currentTarget.checked)}/>{label}</label>
}
export function Thumb({file}: {file:File}) {
  const [url,setUrl] = useState("")
  useEffect(() => { const u=URL.createObjectURL(file); setUrl(u); return ()=>URL.revokeObjectURL(u) },[file])
  return url ? <img class="thumb" alt="" src={url}/> : null
}
export function ProcessingControls({value,change,t}: {value: Settings;change:(s:Settings)=>void;t:Translate}) {
  return <div class="controls">
    <Toggle label={t("Preview","预览")} checked={value.previews} onChange={v=>change({...value,previews:v})}/>
    <Toggle label={t("Compress","压缩")} checked={value.compress} onChange={v=>change({...value,compress:v})}/>
    <Toggle label="WebP" checked={value.webp} onChange={v=>change({...value,webp:v})}/>
    <Toggle label={t("Deduplicate","内容去重")} checked={value.dedup} onChange={v=>change({...value,dedup:v})}/>
    <Field label={t("Longest edge (px, 0 = original)","最长边（像素，0 为原图）")}><input type="number" min="0" max="16384" value={value.maxSide} onInput={e=>change({...value,maxSide:e.currentTarget.valueAsNumber || 0})}/></Field>
    <Field label={t("Quality","质量")+" · "+Math.round(value.quality*100)+"%"}><input type="range" min="0.1" max="1" step="0.01" value={value.quality} onInput={e=>change({...value,quality:e.currentTarget.valueAsNumber})}/></Field>
  </div>
}
