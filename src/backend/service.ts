import { type Actions } from "../core/bridge"
import { isUUID, type Instance, type Picture } from "../core/models"
import { Repository, encode, decode, validateSettings, checkRevision, type BackendAPI } from "../infrastructure/persistence"
import { definition } from "../providers/cloudinary/definition"
import { server } from "../providers/cloudinary/server"
declare const api: BackendAPI
const providers = new Map([[definition.id,{definition,server}]])
function provider(id: string) {
  const p = providers.get(id)
  if (!p) throw Error("Unsupported provider")
  return p
}
export async function dispatch<K extends keyof Actions>(action: K,input: Actions[K][0]): Promise<Actions[K][1]> {
  const db = new Repository(api)
  const tx = <T>(fn: () => T) => api.transactional(fn)
  const impl: {[A in keyof Actions]: (v: Actions[A][0]) => Actions[A][1] | Promise<Actions[A][1]>} = {
    state: () => ({settings:db.settings(),instances:db.rows()}),
    settings: s => tx(() => {
      validateSettings(s)
      checkRevision(db.settings().revision,s.revision)
      if (s.defaultId) db.instance(s.defaultId)
      const updated = {...s,revision:s.revision+1}
      db.settingsNote.setContent(JSON.stringify(encode(updated)))
      return updated
    }),
    saveInstance: input => tx(() => {
      const d = provider(input.providerId).definition
      if (!isUUID(input.id) || typeof input.name !== "string" || !input.name.trim() || input.name.length > 100) throw Error("Invalid instance")
      d.validate(input.config)
      const old = db.find(db.instances,input.id)
      const prior = old && decode<Instance>(old.getContent())
      checkRevision(prior?.revision ?? 0,input.revision)
      if (prior && (prior.archived || prior.providerId !== d.id || d.fields.some(f => f.identity && prior.config[f.key] !== input.config[f.key]))) throw Error("Create a new instance to change accounts")
      const i = {id:input.id,providerId:d.id,name:input.name.trim(),config:input.config,revision:input.revision+1,archived:false}
      db.put(db.instances,i.id,i.name,i)
      const s = db.settings()
      if (!s.defaultId) db.settingsNote.setContent(JSON.stringify(encode({...s,defaultId:i.id,revision:s.revision+1})))
      return i
    }),
    archive: ({id,revision}) => tx(() => {
      const i = db.instance(id)
      checkRevision(i.revision,revision)
      db.put(db.instances,id,i.name,{...i,archived:true,revision:revision+1})
      const s = db.settings()
      if (s.defaultId === id) db.settingsNote.setContent(JSON.stringify(encode({...s,defaultId:db.rows().find(v => !v.archived)?.id || "",revision:s.revision+1})))
    }),
    test: id => { const i = db.instance(id); return provider(i.providerId).server.test(i.config) },
    credential: id => { const i = db.instance(id); return provider(i.providerId).server.credential(i.config) },
    sign: ({instanceId,id}) => {
      if (!isUUID(id)) throw Error("Invalid upload ID")
      const i = db.instance(instanceId)
      return provider(i.providerId).server.sign(i.config,id)
    },
    remember: async p => {
      if (!p || !isUUID(p.id) || typeof p.filename !== "string" || !p.filename || p.filename.length > 512 ||
          typeof p.recipe !== "string" || p.recipe.length > 200 || !/^(?:[a-f0-9]{64})?$/.test(p.hash)) throw Error("Invalid history record")
      const i = db.instance(p.instanceId,false)
      const asset = await provider(i.providerId).server.verify(i.config,p)
      return tx(() => db.saveHistory({...asset,id:p.id,filename:p.filename,hash:p.hash,recipe:p.recipe,uploadedAt:new Date().toISOString(),providerId:i.providerId,instanceId:i.id}))
    },
    history: q => db.page(q),
    duplicate: p => db.duplicate(p.instanceId,p.hash,p.recipe),
    forget: id => tx(() => db.find(db.history,id)?.deleteNote()),
    remove: async id => {
      const n = db.find(db.history,id)
      if (!n) return
      const p = decode<Picture>(n.getContent())
      const i = db.instance(p.instanceId,false)
      await provider(i.providerId).server.remove(i.config,p)
      tx(() => db.find(db.history,id)?.deleteNote())
    },
    list: ({instanceId,cursor}) => {
      const i = db.instance(instanceId)
      if (cursor && (typeof cursor !== "string" || cursor.length > 2048)) throw Error("Invalid cursor")
      return provider(i.providerId).server.list(i.config,cursor)
    },
    usage: id => { const i = db.instance(id); return provider(i.providerId).server.usage(i.config) }
  }
  if (!Object.hasOwn(impl,action)) throw Error("Unknown operation")
  return await impl[action](input)
}
