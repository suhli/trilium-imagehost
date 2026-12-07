import { type Actions } from "../core/bridge"
import { isUUID, type Config, type Instance, type Picture } from "../core/models"
import { PRIMARY_INSTANCE_ID, Repository, encode, decode, validateSettings, checkRevision, writeInstanceLabels, type BackendAPI } from "../infrastructure/persistence"
import { definition } from "../providers/cloudinary/definition"
import { server } from "../providers/cloudinary/server"
declare const api: BackendAPI
const providers = new Map([[definition.id,{definition,server}]])
const lookup = (id: string) => providers.get(id)?.definition
function provider(id: string) {
  const p = providers.get(id)
  if (!p) throw Error("Unsupported provider")
  return p
}
function validateSecrets(providerId: string, secrets: Config | undefined) {
  if (!secrets) return undefined
  const def = provider(providerId).definition
  const secretFields = def.fields.filter(f => f.secret)
  if (Object.keys(secrets).some(k => !secretFields.some(f => f.key === k))) throw Error("Invalid secret fields")
  const out: Config = {}
  for (const f of secretFields) {
    if (!Object.hasOwn(secrets, f.key)) continue
    const v = secrets[f.key]
    if (typeof v !== "string" || v.length > 200 || !new RegExp("^(?:" + f.pattern + ")$").test(v)) throw Error("Invalid " + f.label[0])
    out[f.key] = v
  }
  return out
}
export async function dispatch<K extends keyof Actions>(action: K,input: Actions[K][0]): Promise<Actions[K][1]> {
  const db = new Repository(api)
  const tx = <T>(fn: () => T) => api.transactional(fn)
  const impl: {[A in keyof Actions]: (v: Actions[A][0]) => Actions[A][1] | Promise<Actions[A][1]>} = {
    state: () => ({settings:db.settings(),instances:db.rows(lookup)}),
    settings: s => tx(() => {
      validateSettings(s)
      checkRevision(db.settings().revision,s.revision)
      if (s.defaultId) db.resolve(s.defaultId, lookup)
      const updated = {...s,revision:s.revision+1}
      db.settingsNote.setContent(JSON.stringify(encode(updated)))
      return updated
    }),
    saveInstance: input => tx(() => {
      const d = provider(input.providerId).definition
      if (!isUUID(input.id) || typeof input.name !== "string" || !input.name.trim() || input.name.length > 100) throw Error("Invalid instance")
      d.validate(input.config)
      const secrets = validateSecrets(d.id, input.secrets)
      const usePrimary = input.id === PRIMARY_INSTANCE_ID || (!db.hashtagHost() && db.instances.getChildNotes().length === 0)
      if (usePrimary) {
        const existing = db.primary(lookup)
        checkRevision(existing?.instance.revision ?? 0, input.revision)
        if (existing && (existing.instance.archived || existing.instance.providerId !== d.id || d.fields.some(f => f.identity && existing.instance.config[f.key] !== input.config[f.key])))
          throw Error("Create a new instance to change accounts")
        const target = existing?.note ?? db.hashtagHost() ?? db.settingsNote
        const nextRev = (existing?.instance.revision ?? 0) + 1
        const name = input.name.trim()
        writeInstanceLabels(target, d.id, name, d, input.config, secrets, true)
        target.setLabel("imageHostRev", String(nextRev))
        target.setLabel("imageHostArchived", "false")
        const saved: Instance = { id: PRIMARY_INSTANCE_ID, providerId: d.id, name, config: input.config, revision: nextRev, archived: false }
        const s = db.settings()
        if (!s.defaultId) db.settingsNote.setContent(JSON.stringify(encode({...s,defaultId:saved.id,revision:s.revision+1})))
        return saved
      }
      const old = db.find(db.instances,input.id)
      const prior = old && db.resolve(input.id, lookup, false).instance
      checkRevision(prior?.revision ?? 0,input.revision)
      if (prior && (prior.archived || prior.providerId !== d.id || d.fields.some(f => f.identity && prior.config[f.key] !== input.config[f.key]))) throw Error("Create a new instance to change accounts")
      const i: Instance = {id:input.id,providerId:d.id,name:input.name.trim(),config:input.config,revision:input.revision+1,archived:false}
      const note = db.put(db.instances,i.id,i.name,i)
      writeInstanceLabels(note, d.id, i.name, d, i.config, secrets, false)
      const s = db.settings()
      if (!s.defaultId) db.settingsNote.setContent(JSON.stringify(encode({...s,defaultId:i.id,revision:s.revision+1})))
      return i
    }),
    archive: ({id,revision}) => tx(() => {
      const resolved = db.resolve(id, lookup)
      checkRevision(resolved.instance.revision,revision)
      if (resolved.primary) {
        resolved.note.setLabel("imageHostArchived", "true")
        resolved.note.setLabel("imageHostRev", String(revision + 1))
      } else {
        db.put(db.instances,id,resolved.instance.name,{...resolved.instance,archived:true,revision:revision+1})
      }
      const s = db.settings()
      if (s.defaultId === id) db.settingsNote.setContent(JSON.stringify(encode({...s,defaultId:db.rows(lookup).find(v => !v.archived)?.id || "",revision:s.revision+1})))
    }),
    test: id => { const r = db.resolve(id, lookup); return provider(r.instance.providerId).server.test(r.instance.config, r.secrets) },
    credential: id => { const r = db.resolve(id, lookup); return provider(r.instance.providerId).server.credential(r.instance.config, r.secrets) },
    sign: ({instanceId,id}) => {
      if (!isUUID(id)) throw Error("Invalid upload ID")
      const r = db.resolve(instanceId, lookup)
      return provider(r.instance.providerId).server.sign(r.instance.config, id, r.secrets)
    },
    remember: async p => {
      if (!p || !isUUID(p.id) || typeof p.filename !== "string" || !p.filename || p.filename.length > 512 ||
          typeof p.recipe !== "string" || p.recipe.length > 200 || !/^(?:[a-f0-9]{64})?$/.test(p.hash)) throw Error("Invalid history record")
      const r = db.resolve(p.instanceId, lookup, false)
      const asset = await provider(r.instance.providerId).server.verify(r.instance.config, p, r.secrets)
      return tx(() => db.saveHistory({...asset,id:p.id,filename:p.filename,hash:p.hash,recipe:p.recipe,uploadedAt:new Date().toISOString(),providerId:r.instance.providerId,instanceId:r.instance.id}))
    },
    history: q => db.page(q),
    duplicate: p => db.duplicate(p.instanceId,p.hash,p.recipe),
    forget: id => tx(() => db.find(db.history,id)?.deleteNote()),
    remove: async id => {
      const n = db.find(db.history,id)
      if (!n) return
      const p = decode<Picture>(n.getContent())
      const r = db.resolve(p.instanceId, lookup, false)
      await provider(r.instance.providerId).server.remove(r.instance.config, p, r.secrets)
      tx(() => db.find(db.history,id)?.deleteNote())
    },
    list: ({instanceId,cursor}) => {
      const r = db.resolve(instanceId, lookup)
      if (cursor && (typeof cursor !== "string" || cursor.length > 2048)) throw Error("Invalid cursor")
      return provider(r.instance.providerId).server.list(r.instance.config, cursor, r.secrets)
    },
    usage: id => { const r = db.resolve(id, lookup); return provider(r.instance.providerId).server.usage(r.instance.config, r.secrets) }
  }
  if (!Object.hasOwn(impl,action)) throw Error("Unknown operation")
  return await impl[action](input)
}
