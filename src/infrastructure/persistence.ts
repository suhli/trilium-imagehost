import { defaults, isUUID, type Config, type Definition, type Instance, type Picture, type Settings } from "../core/models"
import type { Query } from "../core/bridge"
export const PRIMARY_INSTANCE_ID = "00000000-0000-4000-8000-000000000001"
export interface NoteAttribute {
  name: string
  value: string
  markAsDeleted?(): void
}
export interface Note {
  title: string
  noteId: string
  parents?: Note[]
  getContent(): string
  setContent(s: string): void
  getChildNotes(): Note[]
  getParentNotes?(): Note[]
  getRelationTarget(name: string): Note | null
  getOwnedLabelValue(name: string): string | null
  getOwnedLabels?(name?: string): NoteAttribute[]
  setLabel(name: string,value: string): void
  removeLabel?(name: string): void
  deleteNote(): void
}
export interface BackendAPI {
  currentNote: Note
  createDataNote(parent: string,title: string,obj: object): {note: Note}
  transactional<T>(fn: () => T): T
}
export interface ResolvedInstance {
  instance: Instance
  secrets: Config
  note: Note
  primary: boolean
}
export function decode<T>(s: string): T {
  const row = JSON.parse(s)
  if (row.schema !== 1 || typeof row.value !== "object" || !row.value) throw Error("Unsupported ImageHost data schema")
  return row.value
}
export const encode = <T>(value: T) => ({ schema:1,value })
export function checkRevision(actual: number, expected: number) {
  if (actual !== expected) throw Error("Changed in another session. Reload and try again.")
}
export function validateSettings(s: Settings) {
  if (!s || Object.keys(s).some(k => !Object.hasOwn(defaults,k)) ||
      !["URL","Markdown","HTML","BBCode"].includes(s.format) || !["auto","en","zh"].includes(s.language) ||
      !Number.isInteger(s.concurrency) || s.concurrency < 1 || s.concurrency > 10 ||
      !Number.isInteger(s.maxSide) || s.maxSide < 0 || s.maxSide > 16384 ||
      !Number.isFinite(s.quality) || s.quality < 0.1 || s.quality > 1 ||
      [s.compress,s.webp,s.dedup,s.previews,s.autoCopy].some(v => typeof v !== "boolean")) throw Error("Invalid settings")
}
function clearLabel(note: Note, name: string) {
  if (typeof note.removeLabel === "function") { note.removeLabel(name); return }
  const owned = note.getOwnedLabels?.(name)
  if (owned?.length) { for (const attr of owned) attr.markAsDeleted?.(); return }
  if (note.getOwnedLabelValue(name) !== null) note.setLabel(name, "")
}
function readLabel(note: Note, key: string, aliases: readonly string[] = []) {
  for (const name of [key, ...aliases]) {
    const value = note.getOwnedLabelValue(name)
    if (value !== null && value.trim() !== "") return value.trim()
  }
  return ""
}
export function readProviderId(note: Note | null | undefined) {
  if (!note) return ""
  return readLabel(note, "provider", ["imageHostProvider"]).toLowerCase()
}
function normalizeConfig(raw: Config, def: Definition): Config {
  const out: Config = {}
  for (const f of def.fields) {
    if (f.secret) continue
    let val = typeof raw[f.key] === "string" ? raw[f.key] : ""
    if (!val && f.aliases) {
      for (const a of f.aliases) if (typeof raw[a] === "string" && raw[a]) { val = raw[a]; break }
    }
    out[f.key] = val
  }
  return out
}
function readSecretsFromNote(note: Note, def: Definition, fallback?: Note | null): Config {
  const secrets: Config = {}
  for (const f of def.fields) {
    if (!f.secret) continue
    const val = readLabel(note, f.key, f.aliases) || (fallback ? readLabel(fallback, f.key, f.aliases) : "")
    if (val) secrets[f.key] = val
  }
  return secrets
}
function readConfigFromNote(note: Note, def: Definition, base: Config = {}): Config {
  const cfg = normalizeConfig(base, def)
  for (const f of def.fields) {
    if (f.secret) continue
    const fromLabel = readLabel(note, f.key, f.aliases)
    if (fromLabel) cfg[f.key] = fromLabel
  }
  return cfg
}
export function writeInstanceLabels(note: Note, providerId: string, name: string, def: Definition, config: Config, secrets?: Config, writeName = false) {
  note.setLabel("provider", providerId)
  if (writeName) note.setLabel("instanceName", name)
  for (const f of def.fields) {
    if (f.secret) {
      if (secrets && Object.hasOwn(secrets, f.key)) {
        const val = secrets[f.key]?.trim() ?? ""
        if (val) note.setLabel(f.key, val)
      }
      continue
    }
    const val = config[f.key] ?? ""
    if (val) note.setLabel(f.key, val)
    else clearLabel(note, f.key)
    for (const alias of f.aliases ?? []) clearLabel(note, alias)
  }
}
export class Repository {
  readonly dataRoot: Note
  readonly rootNote: Note | null
  readonly settingsNote: Note
  readonly instances: Note
  readonly history: Note
  constructor(readonly api: BackendAPI) {
    const root = api.currentNote.getRelationTarget("imageHostData")
    if (!root || root.getOwnedLabelValue("imageHostSchema") !== "1") throw Error("Missing Data relation or unsupported schema")
    this.dataRoot = root
    this.rootNote = root.getParentNotes?.()[0] ?? root.parents?.[0] ?? null
    const children = root.getChildNotes()
    const role = (key: string) => {
      const matches = children.filter(n => n.getOwnedLabelValue("imageHostRole") === key)
      if (matches.length !== 1) throw Error("Incomplete ImageHost Data tree")
      return matches[0]
    }
    this.settingsNote = role("settings")
    this.instances = role("instances")
    this.history = role("history")
  }
  settings() {
    // Missing v1 optional fields take their original defaults on read.
    return {...defaults,...decode<Partial<Settings>>(this.settingsNote.getContent())}
  }
  hashtagHost(): Note | null {
    if (readProviderId(this.settingsNote)) return this.settingsNote
    if (readProviderId(this.rootNote)) return this.rootNote
    return null
  }
  primary(lookup: (id: string) => Definition | undefined): ResolvedInstance | null {
    const host = this.hashtagHost()
    if (!host) return null
    const providerId = readProviderId(host)
    const def = lookup(providerId)
    if (!def) return null
    const config = readConfigFromNote(host, def)
    try { def.validate(config) } catch { return null }
    const other = host === this.settingsNote ? this.rootNote : this.settingsNote
    const name = host.getOwnedLabelValue("instanceName")?.trim() || def.name
    const revision = Math.max(1, Number(host.getOwnedLabelValue("imageHostRev")) || 1)
    const archived = host.getOwnedLabelValue("imageHostArchived") === "true"
    const instance: Instance = { id: PRIMARY_INSTANCE_ID, providerId: def.id, name, config, archived, revision }
    return { instance, secrets: readSecretsFromNote(host, def, other), note: host, primary: true }
  }
  allInstances(lookup: (id: string) => Definition | undefined): ResolvedInstance[] {
    const out: ResolvedInstance[] = []
    const primary = this.primary(lookup)
    if (primary) out.push(primary)
    for (const n of this.instances.getChildNotes()) {
      const raw = decode<Instance>(n.getContent())
      const providerId = readProviderId(n) || raw.providerId
      const def = lookup(providerId)
      const config = def ? readConfigFromNote(n, def, raw.config) : raw.config
      const secrets = def ? readSecretsFromNote(n, def) : {}
      out.push({ instance: { ...raw, providerId: def?.id ?? providerId, config }, secrets, note: n, primary: false })
    }
    return out
  }
  rows(lookup: (id: string) => Definition | undefined) {
    return this.allInstances(lookup).map(r => r.instance)
  }
  find(parent: Note,id: string) {
    if (!isUUID(id)) throw Error("Invalid record ID")
    return parent.getChildNotes().find(n => n.getOwnedLabelValue("imageHostId") === id)
  }
  resolve(id: string, lookup: (id: string) => Definition | undefined, active = true): ResolvedInstance {
    if (!isUUID(id)) throw Error("Invalid record ID")
    if (id === PRIMARY_INSTANCE_ID) {
      const p = this.primary(lookup)
      if (!p) throw Error("Unknown instance")
      if (active && p.instance.archived) throw Error("Instance archived")
      return p
    }
    const n = this.find(this.instances, id)
    if (!n) throw Error("Unknown instance")
    const raw = decode<Instance>(n.getContent())
    const providerId = readProviderId(n) || raw.providerId
    const def = lookup(providerId)
    const config = def ? readConfigFromNote(n, def, raw.config) : raw.config
    const secrets = def ? readSecretsFromNote(n, def) : {}
    const instance: Instance = { ...raw, providerId: def?.id ?? providerId, config }
    if (active && instance.archived) throw Error("Instance archived")
    return { instance, secrets, note: n, primary: false }
  }
  put(parent: Note, id: string, title: string, obj: object) {
    const old = this.find(parent,id)
    if (old) { old.setContent(JSON.stringify(encode(obj))); return old }
    const n = this.api.createDataNote(parent.noteId,title,encode(obj)).note
    n.setLabel("imageHostId",id)
    return n
  }
  saveHistory(p: Picture) {
    const prior = this.find(this.history,p.id)
    if (prior) return decode<Picture>(prior.getContent())
    const n = this.put(this.history,p.id,p.filename,p)
    n.setLabel("imageHostInstance",p.instanceId)
    n.setLabel("imageHostTime",p.uploadedAt)
    if (p.hash) n.setLabel("imageHostHash",p.hash)
    return p
  }
  page(q: Query) {
    const search = String(q.search).toLowerCase()
    const rows = this.history.getChildNotes().filter(n => (!q.instance || n.getOwnedLabelValue("imageHostInstance") === q.instance) && n.title.toLowerCase().includes(search))
    const stamp = (n: Note) => n.getOwnedLabelValue("imageHostTime") || ""
    rows.sort((a,b) => (stamp(a).localeCompare(stamp(b)) || a.noteId.localeCompare(b.noteId)) * (q.oldest ? 1 : -1))
    const offset = Math.max(0,Math.trunc(q.offset) || 0)
    return {total:rows.length,items:rows.slice(offset,offset+40).map(n => decode<Picture>(n.getContent()))}
  }
  duplicate(instanceId: string,hash: string,recipe: string) {
    if (!/^[0-9a-f]{64}$/.test(hash)) return null
    for (const n of this.history.getChildNotes()) {
      if (n.getOwnedLabelValue("imageHostInstance") === instanceId && n.getOwnedLabelValue("imageHostHash") === hash) {
        const p = decode<Picture>(n.getContent())
        if (p.recipe === recipe) return p
      }
    }
    return null
  }
}
