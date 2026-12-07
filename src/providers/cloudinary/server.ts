import type { Config, Picture } from "../../core/models"
import { parseAsset, usageMetrics } from "./definition"
import { resolveSecret } from "../../infrastructure/credentials"
function secret(config: Config, secrets?: Config) {
  const value = resolveSecret(secrets?.apiSecret, config.credential)
  if (!value) throw Error("Credential unavailable in this backend")
  return value
}
export async function signature(fields: Record<string,string>, key: string, alg: "SHA-256" | "SHA-1" = "SHA-256") {
  const data = Object.keys(fields).sort().map(k => k + "=" + fields[k]).join("&") + key
  const hash = await crypto.subtle.digest(alg,new TextEncoder().encode(data))
  return Buffer.from(hash).toString("hex")
}
async function admin(config: Config, secrets: Config | undefined, path: string, params = new URLSearchParams(), method = "GET") {
  const endpoint = new URL("https://api.cloudinary.com/v1_1/" + config.cloud + "/" + path)
  endpoint.search = params.toString()
  const auth = Buffer.from(config.apiKey + ":" + secret(config, secrets)).toString("base64")
  let res: Response
  try {
    res = await fetch(endpoint, { method, headers:{ Authorization:"Basic "+auth }, redirect:"error", signal:AbortSignal.timeout(25000) })
  } catch { throw Error("Management API connection failed") }
  if (!res.ok) throw Error("Management API HTTP " + res.status)
  return res.json()
}
export const server = {
  credential: (c: Config, secrets?: Config) => Boolean(resolveSecret(secrets?.apiSecret, c.credential)),
  async test(c: Config, secrets?: Config) { await admin(c, secrets, "ping") },
  async sign(c: Config, id: string, secrets?: Config) {
    const fields = { public_id:[c.folder,id].filter(Boolean).join("/"), overwrite:"false", timestamp:String(Math.floor(Date.now()/1000)), allowed_formats:"png,jpg,jpeg,webp,gif,avif,bmp" }
    return {...fields, api_key:c.apiKey, signature:await signature(fields,secret(c, secrets))}
  },
  async verify(c: Config, p: Picture, secrets?: Config) {
    const m = p.metadata
    const asset = parseAsset(c,{...m, bytes:p.bytes,width:p.width,height:p.height,secure_url:p.url},true)
    // The response signature authenticates the public ID and version only.
    const sig = String(m.signature)
    if (p.remoteId !== asset.remoteId || p.mime !== asset.mime || p.remoteId.split("/").at(-1) !== p.id ||
        sig !== await signature({public_id:p.remoteId,version:String(m.version)},secret(c, secrets),sig.length===40?"SHA-1":"SHA-256"))
      throw Error("Invalid upload receipt")
    const expected = "/v"+m.version+"/"+p.remoteId+"."+m.format
    if (!new URL(p.url).pathname.endsWith(expected)) throw Error("Unexpected delivery path")
    delete asset.metadata.signature
    return asset
  },
  async list(c: Config, cursor?: string, secrets?: Config) {
    const q = new URLSearchParams({max_results:"50"})
    if (cursor) q.set("next_cursor",cursor)
    if (c.folder) q.set("prefix",c.folder+"/")
    const data = await admin(c, secrets, "resources/image/upload", q)
    const items = []
    for (const row of data.resources) {
      try { items.push(parseAsset(c,row,false)) } catch { /* skip unsupported media */ }
    }
    return {items,next:data.next_cursor as string | undefined}
  },
  async remove(c: Config, p: Picture, secrets?: Config) {
    const q = new URLSearchParams({"public_ids[]":p.remoteId, invalidate:"true"})
    const response = await admin(c, secrets, "resources/image/upload", q, "DELETE")
    if (!["deleted","not_found"].includes(response.deleted?.[p.remoteId])) throw Error("Remote deletion was not acknowledged")
  },
  async usage(c: Config, secrets?: Config) { return usageMetrics(await admin(c, secrets, "usage")) }
}
