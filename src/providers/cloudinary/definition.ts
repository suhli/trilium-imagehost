import type { Config, Definition, Field, UsageMetric, Asset } from "../../core/models"
const fields: Field[] = [
  { key: "cloud", label: ["Cloud name","Cloud 名称"], pattern: "[a-zA-Z0-9_-]{1,100}", identity: true, aliases: ["cloudName"] },
  { key: "apiKey", label: ["API key","API Key"], pattern: "[0-9]{4,32}", aliases: ["key"] },
  { key: "apiSecret", label: ["API secret","API Secret"], pattern: "[^\\r\\n]{0,200}", optional: true, secret: true, placeholder: "Stored in #apiSecret (optional if env set)" },
  { key: "credential", label: ["Credential alias (env fallback)","凭证别名（环境变量回退）"], pattern: "(?:[A-Z][A-Z0-9_]{0,39})?", optional: true, placeholder: "PERSONAL" },
  { key: "folder", label: ["Upload folder","上传目录"], pattern: "(?:[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*)?", optional: true }
]
export const definition: Definition = {
  id: "cloudinary", name: "Cloudinary", fields,
  capabilities: { upload: true, delete: true, list: true, usage: true, uploadProgress: true, cancellation: true },
  validate(cfg: Config) {
    const publicFields = fields.filter(f => !f.secret)
    if (!cfg || Object.keys(cfg).some(k => !publicFields.some(f => f.key === k))) throw Error("Invalid configuration fields")
    for (const f of publicFields) {
      const v = cfg[f.key] ?? ""
      if (typeof v !== "string" || v.length > 180 || !new RegExp("^(?:" + f.pattern + ")$").test(v)) throw Error("Invalid " + f.label[0])
    }
  }
}
export const mimeTypes: Record<string, string> = { jpg:"image/jpeg", jpeg:"image/jpeg", png:"image/png", webp:"image/webp", gif:"image/gif", avif:"image/avif", bmp:"image/bmp" }
export function parseAsset(config: Config, raw: unknown, receipt: boolean): Asset {
  if (!raw || typeof raw !== "object") throw Error("Invalid asset")
  const a = raw as Record<string, unknown>
  const mime = Object.hasOwn(mimeTypes, String(a.format)) && mimeTypes[String(a.format)]
  if (!mime || a.resource_type !== "image" || a.type !== "upload" || typeof a.public_id !== "string" ||
      typeof a.asset_id !== "string" || !/^[a-f0-9]{32}$/.test(a.asset_id) ||
      typeof a.secure_url !== "string" || ![a.width,a.height,a.bytes,a.version].every(v => Number.isSafeInteger(v) && Number(v) > 0))
    throw Error("Unsupported or incomplete image")
  const url = new URL(a.secure_url)
  if (url.origin !== "https://res.cloudinary.com" || !url.pathname.startsWith("/" + config.cloud + "/image/upload/") || url.username || url.password)
    throw Error("Unexpected delivery URL")
  const metadata: Asset["metadata"] = { public_id: a.public_id, asset_id: a.asset_id, resource_type: "image", type: "upload", format: String(a.format), version: Number(a.version) }
  if (receipt) {
    if (typeof a.signature !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(a.signature)) throw Error("Missing upload receipt")
    metadata.signature = a.signature
  }
  return { remoteId: a.public_id, url: url.href, width: Number(a.width), height: Number(a.height), bytes: Number(a.bytes), mime, metadata }
}
export function usageMetrics(data: Record<string, unknown>): UsageMetric[] {
  const result: UsageMetric[] = []
  for (const [id,label,unit] of [["credits","Credits","credits"],["storage","Storage","bytes"],["bandwidth","Bandwidth","bytes"],["transformations","Transformations","operations"]]) {
    const v = data[id] as Record<string, unknown> | undefined
    if (!v || typeof v.usage !== "number" || !Number.isFinite(v.usage)) continue
    result.push({ id,label,unit,used:v.usage, ...(typeof v.limit === "number" && v.limit >= 0 ? {limit:v.limit} : {}) })
  }
  return result
}
