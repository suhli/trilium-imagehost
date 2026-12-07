import { TemporaryFailure, type Asset, type ImageHostProvider, type UploadInput } from "../../core/models"
import type { Bridge } from "../../core/bridge"
import { definition, parseAsset } from "./definition"
export class ResourceConflict extends Error {}
export type UploadTransport = (url: string, fields: Record<string,string>, input: UploadInput) => Promise<unknown>
function isConflictMessage(raw: unknown) {
  if (!raw || typeof raw !== "object") return false
  const err = (raw as { error?: { message?: unknown } }).error?.message
  return typeof err === "string" && /already exists|duplicate|conflict/i.test(err)
}
function post(url: string, fields: Record<string,string>, input: UploadInput): Promise<unknown> {
  return new Promise((resolve,reject) => {
    input.signal.throwIfAborted()
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    xhr.open("POST", url)
    xhr.timeout = 300000
    xhr.responseType = "json"
    xhr.upload.onprogress = e => { if (e.lengthComputable) input.progress(e.loaded / e.total) }
    xhr.onloadend = () => input.signal.removeEventListener("abort", abort)
    xhr.onabort = () => reject(new DOMException("Cancelled","AbortError"))
    xhr.onerror = xhr.ontimeout = () => reject(new TemporaryFailure("Upload connection interrupted"))
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve(xhr.response)
      if (xhr.status === 409 || (xhr.status === 400 && isConflictMessage(xhr.response))) {
        return reject(new ResourceConflict("Remote resource already exists"))
      }
      const transient = xhr.status === 420 || xhr.status === 429 || xhr.status === 408 || xhr.status >= 500
      const message = "Upload HTTP " + xhr.status
      reject(transient ? new TemporaryFailure(message) : Error(message))
    }
    const body = new FormData()
    for (const [k,v] of Object.entries(fields)) body.append(k,v)
    body.append("file",input.file)
    input.signal.addEventListener("abort",abort,{once:true})
    xhr.send(body)
  })
}
export function cloudinary(call: Bridge, transport: UploadTransport = post): ImageHostProvider {
  const attempted = new Set<string>()
  async function tryRecover(instanceId: string, input: UploadInput, strict: boolean): Promise<Asset | null> {
    input.signal.throwIfAborted()
    try {
      return await call("recover", { instanceId, id: input.id, bytes: input.file.size, mime: input.file.type })
    } catch (e) {
      if (strict || (e instanceof Error && /conflict/i.test(e.message))) throw e
      return null
    }
  }
  return { ...definition, test: i => call("test",i.id),
    parseResult: (i, raw) => parseAsset(i.config, raw, true),
    async upload(i,input) {
      if (attempted.has(input.id)) {
        const recovered = await tryRecover(i.id, input, false)
        if (recovered) { input.progress(1); return recovered }
      }
      const ticket = await call("sign",{ instanceId:i.id,id:input.id }) as Record<string,string>
      if (!ticket || ticket.api_key !== i.config.apiKey || !/^[a-f0-9]{64}$/.test(ticket.signature) ||
          !/^\d{10}$/.test(ticket.timestamp) || ticket.public_id !== [i.config.folder,input.id].filter(Boolean).join("/") ||
          Object.keys(ticket).sort().join(",") !== "allowed_formats,api_key,overwrite,public_id,signature,timestamp" ||
          ticket.overwrite !== "false" || ticket.allowed_formats !== "png,jpg,jpeg,webp,gif,avif,bmp")
        throw Error("Invalid upload ticket")
      attempted.add(input.id)
      let raw: unknown
      try {
        raw = await transport("https://api.cloudinary.com/v1_1/"+i.config.cloud+"/image/upload",ticket,input)
      } catch (err) {
        if (err instanceof ResourceConflict) {
          const recovered = await tryRecover(i.id, input, true)
          if (recovered) { input.progress(1); return recovered }
          throw err
        }
        if (err instanceof TemporaryFailure && !input.signal.aborted) {
          const recovered = await tryRecover(i.id, input, false)
          if (recovered) { input.progress(1); return recovered }
        }
        throw err
      }
      if (raw && typeof raw === "object" && (raw as Record<string, unknown>).existing === true) {
        const recovered = await tryRecover(i.id, input, true)
        if (recovered) { input.progress(1); return recovered }
        throw Error("Remote resource conflict: existing asset could not be verified")
      }
      const asset = this.parseResult(i,raw)
      if (asset.remoteId !== ticket.public_id) throw Error("Unexpected remote ID")
      return asset
    },
    remove: (_i,p) => call("remove",p.id),
    list: (i,cursor) => call("list",{instanceId:i.id,cursor}), usage: i => call("usage",i.id)
  }
}
