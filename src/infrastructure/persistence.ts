import { defaults, isUUID, type Instance, type Picture, type Settings } from "../core/models"
import type { Query } from "../core/bridge"
export interface Note {
  title: string
  noteId: string
  getContent(): string
  setContent(s: string): void
  getChildNotes(): Note[]
  getRelationTarget(name: string): Note | null
  getOwnedLabelValue(name: string): string | null
  setLabel(name: string,value: string): void
  deleteNote(): void
}
export interface BackendAPI {
  currentNote: Note
  createDataNote(parent: string,title: string,obj: object): {note: Note}
  transactional<T>(fn: () => T): T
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
export class Repository {
  readonly settingsNote: Note
  readonly instances: Note
  readonly history: Note
  constructor(readonly api: BackendAPI) {
    const root = api.currentNote.getRelationTarget("imageHostData")
    if (!root || root.getOwnedLabelValue("imageHostSchema") !== "1") throw Error("Missing Data relation or unsupported schema")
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
  rows() { return this.instances.getChildNotes().map(n => decode<Instance>(n.getContent())) }
  find(parent: Note,id: string) {
    if (!isUUID(id)) throw Error("Invalid record ID")
    return parent.getChildNotes().find(n => n.getOwnedLabelValue("imageHostId") === id)
  }
  instance(id: string, active = true) {
    const n = this.find(this.instances,id)
    if (!n) throw Error("Unknown instance")
    const i = decode<Instance>(n.getContent())
    if (active && i.archived) throw Error("Instance archived")
    return i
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
