import { defaults, isUUID, uuid, type Config, type Definition, type Instance, type Settings } from "../core/models"
import { DATA_SCHEMA_VERSION } from "../core/version"
import {
  LEGACY_PRIMARY_INSTANCE_ID,
  clearLabel,
  decode,
  encode,
  extractIdentity,
  identityDiff,
  readConfigFromLabels,
  readInstanceMeta,
  readLabel,
  readProviderId,
  readSecretsFromLabels,
  uniqueNotes,
  writeInstanceLabels,
  writeInstanceMeta,
  type BackendAPI,
  type Note
} from "./persistence"

export interface MigrationReport {
  migrated: boolean
  fromSchema: number
  toSchema: number
  migratedInstances: number
  createdInstanceIds: string[]
  warnings: string[]
  secretMoves: Array<{ instanceId: string; from: "settings" | "root"; field: string }>
}

interface LegacyPrimarySource {
  kind: "settings" | "root"
  note: Note
  providerId: string
  def: Definition
  name: string
  config: Config
  secrets: Config
  identity: Config
  archived: boolean
  revision: number
}

const LEGACY_PRIMARY_LABELS = ["provider", "imageHostProvider", "instanceName", "imageHostRev", "imageHostArchived"]

function normalizeLegacyJsonConfig(raw: Config, def: Definition): Config {
  const cfg: Config = {}
  for (const f of def.fields) {
    if (f.secret) continue
    let val = typeof raw[f.key] === "string" ? raw[f.key].trim() : ""
    if (!val && f.aliases) {
      for (const alias of f.aliases) {
        if (typeof raw[alias] === "string" && raw[alias].trim()) {
          val = raw[alias].trim()
          break
        }
      }
    }
    cfg[f.key] = val
  }
  return cfg
}

function readLegacyPrimarySource(
  note: Note | null,
  kind: "settings" | "root",
  lookup: (id: string) => Definition | undefined
): LegacyPrimarySource | null {
  if (!note) return null
  const providerId = readProviderId(note)
  if (!providerId) return null
  const def = lookup(providerId)
  if (!def) return null
  const config = readConfigFromLabels(note, def)
  def.validate(config)
  const secrets = readSecretsFromLabels(note, def)
  const name = note.getOwnedLabelValue("instanceName")?.trim() || def.name
  const revision = Math.max(1, Number(note.getOwnedLabelValue("imageHostRev")) || 1)
  const archived = note.getOwnedLabelValue("imageHostArchived") === "true"
  return {
    kind,
    note,
    providerId: def.id,
    def,
    name,
    config,
    secrets,
    identity: extractIdentity(config, def),
    archived,
    revision
  }
}

function clearLegacyPrimaryLabels(note: Note, def: Definition) {
  for (const name of LEGACY_PRIMARY_LABELS) clearLabel(note, name)
  for (const f of def.fields) {
    clearLabel(note, f.key)
    for (const alias of f.aliases ?? []) clearLabel(note, alias)
  }
}

function findDataParts(dataRoot: Note) {
  const children = uniqueNotes(dataRoot.getChildNotes())
  const role = (key: string) => {
    const matches = children.filter(n => n.getOwnedLabelValue("imageHostRole") === key)
    if (matches.length !== 1) throw Error("Incomplete ImageHost Data tree")
    return matches[0]
  }
  return {
    settingsNote: role("settings"),
    instancesNote: role("instances"),
    historyNote: role("history")
  }
}

export function migrateDataTree(
  api: BackendAPI,
  dataRoot: Note,
  lookup: (id: string) => Definition | undefined,
  rootNoteOverride?: Note | null
): MigrationReport {
  const currentSchema = Number(dataRoot.getOwnedLabelValue("imageHostSchema"))
  if (currentSchema === DATA_SCHEMA_VERSION) {
    return {
      migrated: false,
      fromSchema: DATA_SCHEMA_VERSION,
      toSchema: DATA_SCHEMA_VERSION,
      migratedInstances: 0,
      createdInstanceIds: [],
      warnings: [],
      secretMoves: []
    }
  }
  if (currentSchema !== 1) {
    throw Error(`Unsupported ImageHost data schema version: ${currentSchema || "unknown"}`)
  }

  const rootNote = rootNoteOverride !== undefined ? rootNoteOverride : (dataRoot.getParentNotes?.()[0] ?? dataRoot.parents?.[0] ?? null)
  const { settingsNote, instancesNote } = findDataParts(dataRoot)
  const warnings: string[] = []
  const createdInstanceIds: string[] = []
  const secretMoves: Array<{ instanceId: string; from: "settings" | "root"; field: string }> = []
  let migratedInstances = 0

  // 1. Validate & inspect all existing child notes under Data/Instances BEFORE mutating anything
  const childNotes = uniqueNotes(instancesNote.getChildNotes())
  const existingIds = new Set<string>()
  const childPlans: Array<{
    note: Note
    id: string
    providerId: string
    def: Definition
    name: string
    config: Config
    secrets: Config
    identity: Config
    archived: boolean
    revision: number
  }> = []

  for (const note of childNotes) {
    const labelId = note.getOwnedLabelValue("imageHostId")?.trim() || ""
    let legacyJson: Partial<Instance> | null = null
    const rawContent = note.getContent().trim()
    if (rawContent) {
      const parsed = JSON.parse(rawContent)
      if (parsed?.schema === 2) {
        // Already v2 note (partial/re-entrant migration case)
        if (labelId) existingIds.add(labelId)
        continue
      }
      legacyJson = decode<Partial<Instance>>(rawContent, [1])
    }

    const id = (isUUID(labelId) ? labelId : (typeof legacyJson?.id === "string" && isUUID(legacyJson.id) ? legacyJson.id : uuid()))
    if (existingIds.has(id)) {
      throw Error(`Duplicate legacy Instance ID (${id}) found during migration. Resolve duplicate notes before migrating.`)
    }
    existingIds.add(id)

    const labelProvider = readProviderId(note)
    const jsonProvider = typeof legacyJson?.providerId === "string" ? legacyJson.providerId.trim().toLowerCase() : ""
    if (labelProvider && jsonProvider && labelProvider !== jsonProvider) {
      throw Error(`Conflicting provider on instance "${note.title}" (label=${labelProvider}, json=${jsonProvider}). Migration aborted to prevent mixing accounts.`)
    }
    const providerId = labelProvider || jsonProvider
    const def = lookup(providerId)
    if (!def) {
      throw Error(`Unsupported provider "${providerId || "missing"}" on instance "${note.title}".`)
    }

    const jsonCfg = legacyJson?.config ? normalizeLegacyJsonConfig(legacyJson.config, def) : null
    const labelCfg = readConfigFromLabels(note, def)
    const hasAnyLabelCfg = Object.values(labelCfg).some(Boolean)

    // Detect account identity conflict between JSON and Labels on the same note
    if (jsonCfg && hasAnyLabelCfg) {
      const jsonId = extractIdentity(jsonCfg, def)
      const labelIdObj = extractIdentity(labelCfg, def)
      const hasLabelIdVal = Object.values(labelIdObj).some(Boolean)
      const hasJsonIdVal = Object.values(jsonId).some(Boolean)
      if (hasLabelIdVal && hasJsonIdVal && identityDiff(jsonId, labelIdObj)) {
        throw Error(`Conflicting account identity on instance "${note.title}" between JSON and Labels. Migration aborted to protect credentials and history.`)
      }
    }

    // Merge: explicit label values override JSON values (same-account fields only)
    const mergedCfg: Config = {}
    for (const f of def.fields) {
      if (f.secret) continue
      mergedCfg[f.key] = labelCfg[f.key] || jsonCfg?.[f.key] || ""
    }
    def.validate(mergedCfg)

    const secrets = readSecretsFromLabels(note, def)
    const name = note.title?.trim() || (typeof legacyJson?.name === "string" ? legacyJson.name.trim() : "") || def.name
    const archived = note.getOwnedLabelValue("imageHostArchived") === "true" || Boolean(legacyJson?.archived)
    const revision = Math.max(1, Number(legacyJson?.revision) || 1)
    childPlans.push({
      note,
      id,
      providerId: def.id,
      def,
      name,
      config: mergedCfg,
      secrets,
      identity: extractIdentity(mergedCfg, def),
      archived,
      revision
    })
  }

  // 2. Inspect legacy Primary Instance hashtag sources (Data/Settings & ImageHost root)
  const fromSettings = readLegacyPrimarySource(settingsNote, "settings", lookup)
  const fromRoot = readLegacyPrimarySource(rootNote, "root", lookup)
  const primaryPlans: Array<LegacyPrimarySource & { targetId: string; targetTitle: string }> = []

  if (fromSettings && fromRoot) {
    const sameAccount = fromSettings.providerId === fromRoot.providerId && !identityDiff(fromSettings.identity, fromRoot.identity)
    if (sameAccount) {
      // Same account on both: prefer Data/Settings (v0.1.1 priority) and warn without mixing different secrets
      if (
        fromSettings.secrets.apiSecret &&
        fromRoot.secrets.apiSecret &&
        fromSettings.secrets.apiSecret !== fromRoot.secrets.apiSecret
      ) {
        warnings.push("Both Data/Settings and ImageHost root had #apiSecret for the same account; kept Data/Settings value.")
      }
      const id = existingIds.has(LEGACY_PRIMARY_INSTANCE_ID) ? uuid() : LEGACY_PRIMARY_INSTANCE_ID
      existingIds.add(id)
      primaryPlans.push({ ...fromSettings, targetId: id, targetTitle: fromSettings.name })
    } else {
      // Different accounts! NEVER mix configs or credentials — migrate both as independent instances
      const settingsId = existingIds.has(LEGACY_PRIMARY_INSTANCE_ID) ? uuid() : LEGACY_PRIMARY_INSTANCE_ID
      existingIds.add(settingsId)
      const rootId = uuid()
      existingIds.add(rootId)
      primaryPlans.push({ ...fromSettings, targetId: settingsId, targetTitle: fromSettings.name })
      primaryPlans.push({ ...fromRoot, targetId: rootId, targetTitle: `${fromRoot.name} (from root)` })
      warnings.push("Found different hashtag configs on Data/Settings and ImageHost root; migrated both as separate instances without mixing credentials.")
    }
  } else if (fromSettings) {
    if (!existingIds.has(LEGACY_PRIMARY_INSTANCE_ID)) {
      existingIds.add(LEGACY_PRIMARY_INSTANCE_ID)
      primaryPlans.push({ ...fromSettings, targetId: LEGACY_PRIMARY_INSTANCE_ID, targetTitle: fromSettings.name })
    } else {
      warnings.push("Legacy primary instance ID already exists under Data/Instances; skipped duplicate creation.")
    }
  } else if (fromRoot) {
    if (!existingIds.has(LEGACY_PRIMARY_INSTANCE_ID)) {
      existingIds.add(LEGACY_PRIMARY_INSTANCE_ID)
      primaryPlans.push({ ...fromRoot, targetId: LEGACY_PRIMARY_INSTANCE_ID, targetTitle: fromRoot.name })
    } else {
      warnings.push("Legacy primary instance ID already exists under Data/Instances; skipped duplicate creation.")
    }
  }

  // 3. Apply all mutations atomically
  for (const plan of childPlans) {
    plan.note.setLabel("imageHostId", plan.id)
    writeInstanceLabels(plan.note, plan.providerId, plan.def, plan.config, plan.secrets)
    if (plan.archived) plan.note.setLabel("imageHostArchived", "true")
    else clearLabel(plan.note, "imageHostArchived")
    if (plan.note.title !== plan.name) {
      plan.note.title = plan.name
      plan.note.save?.()
    }
    writeInstanceMeta(plan.note, { revision: plan.revision, identity: plan.identity })
    migratedInstances++
  }

  for (const plan of primaryPlans) {
    const meta = { revision: plan.revision, identity: plan.identity }
    const note = api.createDataNote(instancesNote.noteId, plan.targetTitle, encode(meta, DATA_SCHEMA_VERSION)).note
    note.setLabel("imageHostId", plan.targetId)
    writeInstanceLabels(note, plan.providerId, plan.def, plan.config, plan.secrets)
    if (plan.archived) note.setLabel("imageHostArchived", "true")
    createdInstanceIds.push(plan.targetId)
    for (const key of Object.keys(plan.secrets)) {
      secretMoves.push({ instanceId: plan.targetId, from: plan.kind, field: key })
    }
    migratedInstances++
  }

  if (fromSettings) clearLegacyPrimaryLabels(settingsNote, fromSettings.def)
  if (fromRoot) clearLegacyPrimaryLabels(rootNote!, fromRoot.def)

  // Upgrade Data/Settings JSON to schema v2 (preserving all preferences and defaultId)
  const rawSettings = settingsNote.getContent().trim()
  const mergedSettings: Settings = rawSettings
    ? { ...defaults, ...decode<Partial<Settings>>(rawSettings, [1, DATA_SCHEMA_VERSION]) }
    : { ...defaults }
  settingsNote.setContent(JSON.stringify(encode(mergedSettings, DATA_SCHEMA_VERSION)))

  // Bump Data schema label to v2
  dataRoot.setLabel("imageHostSchema", String(DATA_SCHEMA_VERSION))

  return {
    migrated: true,
    fromSchema: 1,
    toSchema: DATA_SCHEMA_VERSION,
    migratedInstances,
    createdInstanceIds,
    warnings,
    secretMoves
  }
}

export function needsMigration(dataRoot: Note): boolean {
  return Number(dataRoot.getOwnedLabelValue("imageHostSchema")) === 1
}

export function hasLegacyPrimaryHashtags(dataRoot: Note): boolean {
  const rootNote = dataRoot.getParentNotes?.()[0] ?? dataRoot.parents?.[0] ?? null
  const children = uniqueNotes(dataRoot.getChildNotes())
  const settings = children.find(n => n.getOwnedLabelValue("imageHostRole") === "settings") ?? null
  return Boolean(readProviderId(settings) || readProviderId(rootNote))
}
