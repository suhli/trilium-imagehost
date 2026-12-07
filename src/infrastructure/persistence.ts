import { defaults, isUUID, uuid, type Config, type Definition, type Instance, type InstanceIssue, type Picture, type Settings } from "../core/models"
import { DATA_SCHEMA_VERSION } from "../core/version"
import type { Query } from "../core/bridge"
import { computeFingerprint } from "./credentials"

export const LEGACY_PRIMARY_INSTANCE_ID = "00000000-0000-4000-8000-000000000001"

export interface NoteAttribute {
  name: string
  value: string
  type?: string
  markAsDeleted?(): void
}

export interface Note {
  title: string
  noteId: string
  type?: string
  mime?: string
  isDeleted?: boolean
  parents?: Note[]
  getContent(): string
  setContent(s: string): void
  getChildNotes(): Note[]
  getParentNotes?(): Note[]
  getRelationTarget(name: string): Note | null
  setRelation?(name: string, value: string): void
  removeRelation?(name: string, value?: string): void
  getOwnedLabelValue(name: string): string | null
  getOwnedLabels?(name?: string): NoteAttribute[]
  setLabel(name: string, value: string): void
  removeLabel?(name: string): void
  save?(): void
  deleteNote(): void
}

export interface CreateNewNoteParams {
  parentNoteId: string
  title: string
  type: string
  mime?: string
  content: string
}

export interface BackendAPI {
  currentNote: Note
  createDataNote(parent: string, title: string, obj: object): { note: Note }
  createNewNote?(params: CreateNewNoteParams): { note: Note }
  createTextNote?(parent: string, title: string, content: string): { note: Note }
  getNote?(noteId: string): Note | null
  getNotesWithLabel?(name: string, value?: string): Note[]
  transactional<T>(fn: () => T): T
}

export interface InstanceMetaV2 {
  revision: number
  identity: Config
}

export interface ResolvedInstance {
  instance: Instance
  secrets: Config
  identity: Config
  note: Note
  healthy: boolean
}

export function decode<T>(s: string, allowedSchemas: readonly number[] = [DATA_SCHEMA_VERSION]): T {
  const row = JSON.parse(s)
  if (!row || !allowedSchemas.includes(row.schema) || typeof row.value !== "object" || !row.value)
    throw Error("Unsupported ImageHost data schema")
  return row.value
}

export const encode = <T>(value: T, schema = DATA_SCHEMA_VERSION) => ({ schema, value })

export function checkRevision(actual: number, expected: number) {
  if (actual !== expected) throw Error("Changed in another session. Reload and try again.")
}

export function validateSettings(s: Settings) {
  if (!s || Object.keys(s).some(k => !Object.hasOwn(defaults, k)) ||
      !["URL", "Markdown", "HTML", "BBCode"].includes(s.format) || !["auto", "en", "zh"].includes(s.language) ||
      !Number.isInteger(s.concurrency) || s.concurrency < 1 || s.concurrency > 10 ||
      !Number.isInteger(s.maxSide) || s.maxSide < 0 || s.maxSide > 16384 ||
      !Number.isFinite(s.quality) || s.quality < 0.1 || s.quality > 1 ||
      [s.compress, s.webp, s.dedup, s.previews, s.autoCopy].some(v => typeof v !== "boolean")) throw Error("Invalid settings")
}

export function clearLabel(note: Note, name: string) {
  if (typeof note.removeLabel === "function") { note.removeLabel(name); return }
  const owned = note.getOwnedLabels?.(name)
  if (owned?.length) { for (const attr of owned) attr.markAsDeleted?.(); return }
  if (note.getOwnedLabelValue(name) !== null) note.setLabel(name, "")
}

export function readLabel(note: Note, key: string, aliases: readonly string[] = []) {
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

export function extractIdentity(config: Config, def: Definition): Config {
  const identity: Config = {}
  for (const f of def.fields) {
    if (f.identity && !f.secret) identity[f.key] = config[f.key] ?? ""
  }
  return identity
}

export function readConfigFromLabels(note: Note, def: Definition): Config {
  const cfg: Config = {}
  for (const f of def.fields) {
    if (f.secret) continue
    cfg[f.key] = readLabel(note, f.key, f.aliases)
  }
  return cfg
}

export function readSecretsFromLabels(note: Note, def: Definition): Config {
  const secrets: Config = {}
  for (const f of def.fields) {
    if (!f.secret) continue
    const val = readLabel(note, f.key, f.aliases)
    if (val) secrets[f.key] = val
  }
  return secrets
}

export function writeInstanceLabels(
  note: Note,
  providerId: string,
  def: Definition,
  config: Config,
  secrets?: Config,
  clearSecrets?: readonly string[]
) {
  note.setLabel("provider", providerId)
  clearLabel(note, "imageHostProvider")
  const clearSet = new Set(clearSecrets ?? [])
  for (const f of def.fields) {
    if (f.secret) {
      if (clearSet.has(f.key)) {
        clearLabel(note, f.key)
        for (const alias of f.aliases ?? []) clearLabel(note, alias)
      } else if (secrets && Object.hasOwn(secrets, f.key)) {
        const val = secrets[f.key]?.trim() ?? ""
        if (val) {
          note.setLabel(f.key, val)
          for (const alias of f.aliases ?? []) clearLabel(note, alias)
        }
      }
      continue
    }
    const val = config[f.key] ?? ""
    if (val) note.setLabel(f.key, val)
    else clearLabel(note, f.key)
    for (const alias of f.aliases ?? []) clearLabel(note, alias)
  }
}

export function uniqueNotes(notes: readonly Note[]): Note[] {
  const seen = new Set<string>()
  const out: Note[] = []
  for (const n of notes) {
    if (!n || n.isDeleted || seen.has(n.noteId)) continue
    seen.add(n.noteId)
    out.push(n)
  }
  return out
}

export function readInstanceMeta(note: Note): InstanceMetaV2 | null {
  try {
    const raw = note.getContent().trim()
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed?.schema === 2 && parsed.value && typeof parsed.value === "object") {
      const rev = Number.isInteger(parsed.value.revision) ? parsed.value.revision : 1
      const identity = parsed.value.identity && typeof parsed.value.identity === "object" ? { ...parsed.value.identity } : {}
      return { revision: rev, identity }
    }
  } catch { /* manual note may have empty or non-JSON content */ }
  return null
}

export function writeInstanceMeta(note: Note, meta: InstanceMetaV2) {
  note.setContent(JSON.stringify(encode(meta, DATA_SCHEMA_VERSION)))
}

export function identityDiff(expected: Config, actual: Config): boolean {
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)])
  for (const k of keys) {
    if ((expected[k] ?? "") !== (actual[k] ?? "")) return true
  }
  return false
}

export class Repository {
  readonly dataRoot: Note
  readonly rootNote: Note | null
  readonly settingsNote: Note
  readonly instances: Note
  readonly history: Note
  readonly schemaVersion: number

  constructor(readonly api: BackendAPI, dataRootOverride?: Note) {
    const root = dataRootOverride ?? api.currentNote.getRelationTarget("imageHostData")
    const schema = Number(root?.getOwnedLabelValue("imageHostSchema"))
    if (!root || (schema !== 1 && schema !== DATA_SCHEMA_VERSION)) {
      throw Error("Missing Data relation or unsupported schema")
    }
    this.dataRoot = root
    this.schemaVersion = schema
    this.rootNote = root.getParentNotes?.()[0] ?? root.parents?.[0] ?? null
    const children = uniqueNotes(root.getChildNotes())
    const role = (key: string) => {
      const matches = children.filter(n => n.getOwnedLabelValue("imageHostRole") === key)
      if (matches.length !== 1) throw Error("Incomplete ImageHost Data tree")
      return matches[0]
    }
    this.settingsNote = role("settings")
    this.instances = role("instances")
    this.history = role("history")
  }

  settings(): Settings {
    const raw = this.settingsNote.getContent().trim()
    if (!raw) return { ...defaults }
    return { ...defaults, ...decode<Partial<Settings>>(raw, [1, DATA_SCHEMA_VERSION]) }
  }

  saveSettings(s: Settings) {
    this.settingsNote.setContent(JSON.stringify(encode(s, DATA_SCHEMA_VERSION)))
  }

  instanceNotes(): Note[] {
    return uniqueNotes(this.instances.getChildNotes())
  }

  ensureManualInstances(lookup: (id: string) => Definition | undefined) {
    const notes = this.instanceNotes()
    for (const n of notes) {
      const existingId = n.getOwnedLabelValue("imageHostId")?.trim() || ""
      const providerId = readProviderId(n)
      const def = providerId ? lookup(providerId) : undefined
      if (!existingId && def) {
        const config = readConfigFromLabels(n, def)
        try {
          def.validate(config)
          const id = uuid()
          n.setLabel("imageHostId", id)
          if (!readInstanceMeta(n)) {
            writeInstanceMeta(n, { revision: 1, identity: extractIdentity(config, def) })
          }
        } catch {
          // Leave invalid manual note untouched so UI reports specific error
        }
      } else if (existingId && isUUID(existingId) && def && !readInstanceMeta(n)) {
        const config = readConfigFromLabels(n, def)
        try {
          def.validate(config)
          writeInstanceMeta(n, { revision: 1, identity: extractIdentity(config, def) })
        } catch { /* leave until valid */ }
      }
    }
  }

  async allInstances(lookup: (id: string) => Definition | undefined): Promise<ResolvedInstance[]> {
    const notes = this.instanceNotes()
    const idCounts = new Map<string, number>()
    for (const n of notes) {
      const id = n.getOwnedLabelValue("imageHostId")?.trim() || ""
      if (id) idCounts.set(id, (idCounts.get(id) ?? 0) + 1)
    }

    const out: ResolvedInstance[] = []
    for (const n of notes) {
      const rawId = n.getOwnedLabelValue("imageHostId")?.trim() || ""
      const providerId = readProviderId(n)
      const def = providerId ? lookup(providerId) : undefined
      const meta = readInstanceMeta(n)
      const archived = n.getOwnedLabelValue("imageHostArchived") === "true"
      const issues: InstanceIssue[] = []

      if (!rawId || !isUUID(rawId)) {
        issues.push({ code: "MISSING_ID", message: "Missing or invalid #imageHostId UUID on instance note" })
      } else if ((idCounts.get(rawId) ?? 0) > 1) {
        issues.push({
          code: "DUPLICATE_ID",
          message: `Duplicate #imageHostId (${rawId}) shared across multiple notes. Assign a new UUID or remove the duplicate copy.`
        })
      }

      let config: Config = {}
      let secrets: Config = {}
      let identity: Config = meta?.identity ?? {}

      if (!providerId) {
        issues.push({ code: "UNKNOWN_PROVIDER", message: "Missing #provider label" })
      } else if (!def) {
        issues.push({ code: "UNKNOWN_PROVIDER", message: `Unknown provider "${providerId}"` })
      } else {
        config = readConfigFromLabels(n, def)
        secrets = readSecretsFromLabels(n, def)
        try {
          def.validate(config)
        } catch (e) {
          issues.push({ code: "INVALID_CONFIG", message: e instanceof Error ? e.message : "Invalid configuration" })
        }
        const actualIdentity = extractIdentity(config, def)
        if (meta && Object.keys(meta.identity).length > 0 && identityDiff(meta.identity, actualIdentity)) {
          issues.push({
            code: "IDENTITY_MISMATCH",
            message: "Account identity labels changed after creation. Restore the original identity or create a new instance.",
            expectedIdentity: { ...meta.identity },
            actualIdentity
          })
        } else if (!meta) {
          identity = actualIdentity
        }
      }

      const revision = meta?.revision ?? 0
      const hasSecret = Object.values(secrets).some(Boolean)
      const fingerprint = await computeFingerprint({
        noteId: n.noteId,
        title: n.title,
        providerId,
        archived,
        revision,
        config,
        secrets
      })

      const instance: Instance = {
        id: rawId || `note:${n.noteId}`,
        noteId: n.noteId,
        providerId,
        name: n.title,
        config,
        archived,
        revision,
        fingerprint,
        hasSecret,
        ...(issues.length ? { issues } : {})
      }

      out.push({ instance, secrets, identity, note: n, healthy: issues.length === 0 })
    }
    return out
  }

  async resolve(id: string, lookup: (id: string) => Definition | undefined, active = true): Promise<ResolvedInstance> {
    if (!isUUID(id)) throw Error("Invalid instance ID")
    const matches = (await this.allInstances(lookup)).filter(r => r.instance.id === id)
    if (!matches.length) throw Error("Unknown instance")
    if (matches.length > 1) throw Error("Duplicate Instance ID detected. Resolve the duplicate note before using this instance.")
    const target = matches[0]
    if (!target.healthy) {
      const first = target.instance.issues?.[0]
      throw Error(first ? first.message : "Instance configuration is invalid")
    }
    if (active && target.instance.archived) throw Error("Instance archived")
    return target
  }

  async resolveByNoteId(noteId: string, lookup: (id: string) => Definition | undefined): Promise<ResolvedInstance | null> {
    const all = await this.allInstances(lookup)
    return all.find(r => r.note.noteId === noteId) ?? null
  }

  createInstanceNote(id: string, title: string, meta: InstanceMetaV2): Note {
    const n = this.api.createDataNote(this.instances.noteId, title, encode(meta, DATA_SCHEMA_VERSION)).note
    n.setLabel("imageHostId", id)
    return n
  }

  find(parent: Note, id: string) {
    if (!isUUID(id)) throw Error("Invalid record ID")
    return uniqueNotes(parent.getChildNotes()).find(n => n.getOwnedLabelValue("imageHostId") === id)
  }

  put(parent: Note, id: string, title: string, obj: object) {
    const old = this.find(parent, id)
    if (old) {
      old.setContent(JSON.stringify(encode(obj, DATA_SCHEMA_VERSION)))
      return old
    }
    const n = this.api.createDataNote(parent.noteId, title, encode(obj, DATA_SCHEMA_VERSION)).note
    n.setLabel("imageHostId", id)
    return n
  }

  saveHistory(p: Picture) {
    const prior = this.find(this.history, p.id)
    if (prior) return decode<Picture>(prior.getContent(), [1, DATA_SCHEMA_VERSION])
    const n = this.put(this.history, p.id, p.filename, p)
    n.setLabel("imageHostInstance", p.instanceId)
    n.setLabel("imageHostTime", p.uploadedAt)
    if (p.hash) n.setLabel("imageHostHash", p.hash)
    return p
  }

  page(q: Query) {
    const search = String(q.search).toLowerCase()
    const rows = uniqueNotes(this.history.getChildNotes()).filter(
      n => (!q.instance || n.getOwnedLabelValue("imageHostInstance") === q.instance) && n.title.toLowerCase().includes(search)
    )
    const stamp = (n: Note) => n.getOwnedLabelValue("imageHostTime") || ""
    rows.sort((a, b) => (stamp(a).localeCompare(stamp(b)) || a.noteId.localeCompare(b.noteId)) * (q.oldest ? 1 : -1))
    const offset = Math.max(0, Math.trunc(q.offset) || 0)
    return {
      total: rows.length,
      items: rows.slice(offset, offset + 40).map(n => decode<Picture>(n.getContent(), [1, DATA_SCHEMA_VERSION]))
    }
  }

  duplicate(instanceId: string, hash: string, recipe: string) {
    if (!/^[0-9a-f]{64}$/.test(hash)) return null
    for (const n of uniqueNotes(this.history.getChildNotes())) {
      if (n.getOwnedLabelValue("imageHostInstance") === instanceId && n.getOwnedLabelValue("imageHostHash") === hash) {
        const p = decode<Picture>(n.getContent(), [1, DATA_SCHEMA_VERSION])
        if (p.recipe === recipe) return p
      }
    }
    return null
  }
}
