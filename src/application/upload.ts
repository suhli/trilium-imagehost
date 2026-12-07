import { type Instance, type ImageHostProvider, type Processing, type Picture, type Registry } from "../core/models"
import type { Bridge } from "../core/bridge"
import type { Job } from "./queue"
import { prepare } from "./images"
export interface Task {
  id: string
  source: File
  instance: Instance
  options: Processing
  prepared?: Awaited<ReturnType<typeof prepare>>
  receipt?: Picture
}
export function uploader(call: Bridge, registry: Registry<ImageHostProvider>) {
  const pending = new Map<string,Promise<Picture>>()
  return async (job: Job<Task,Picture>, progress: (v: number)=>void) => {
    const t = job.input, signal = job.controller.signal
    if (t.receipt) return call("remember",t.receipt)
    const prepared = t.prepared ??= await prepare(t.source,t.options,signal)
    const {file,hash,recipe} = prepared
    signal.throwIfAborted()
    const key = JSON.stringify([t.instance.id,hash,recipe])
    const upload = async () => {
      if (hash) {
        const found = await call("duplicate",{instanceId:t.instance.id,hash,recipe})
        if (found) return found
      }
      signal.throwIfAborted()
      const asset = await registry.get(t.instance.providerId).upload(t.instance,{id:t.id,file,signal,progress})
      t.receipt = {...asset,id:t.id,instanceId:t.instance.id,providerId:t.instance.providerId,filename:t.source.name,uploadedAt:new Date().toISOString(),hash,recipe}
      return call("remember",t.receipt)
    }
    while (hash && pending.has(key)) {
      try { const result = await pending.get(key)!; signal.throwIfAborted(); return result }
      catch { signal.throwIfAborted() }
    }
    const promise = upload()
    if (hash) pending.set(key,promise)
    try { return await promise } finally { if (hash) pending.delete(key) }
  }
}
