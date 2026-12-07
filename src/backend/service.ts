import { type Actions } from "../core/bridge"
import { isUUID, type Config, type Picture } from "../core/models"
import { APP_REPO, APP_VERSION, pickLatestStableRelease } from "../core/version"
import {
  Repository,
  checkRevision,
  decode,
  extractIdentity,
  identityDiff,
  readInstanceMeta,
  validateSettings,
  writeInstanceLabels,
  writeInstanceMeta,
  type BackendAPI
} from "../infrastructure/persistence"
import { migrateDataTree, needsMigration } from "../infrastructure/migration"
import { cleanupTemporaryImport, performUpgrade, rollbackUpgrade, scanUpgrades } from "../infrastructure/upgrade"
import { definition } from "../providers/cloudinary/definition"
import { server } from "../providers/cloudinary/server"

declare const api: BackendAPI

const providers = new Map([[definition.id, { definition, server }]])
const allDefinitions = [...providers.values()].map(p => p.definition)
const lookup = (id: string) => providers.get(id)?.definition

function provider(id: string) {
  const p = providers.get(id)
  if (!p) throw Error("Unsupported provider")
  return p
}

function validateSecrets(providerId: string, secrets: Config | undefined, clearSecrets: readonly string[] | undefined) {
  const def = provider(providerId).definition
  const secretFields = def.fields.filter(f => f.secret)
  if (clearSecrets) {
    if (!Array.isArray(clearSecrets) || clearSecrets.some(k => !secretFields.some(f => f.key === k))) {
      throw Error("Invalid secret clear fields")
    }
  }
  if (!secrets) return undefined
  if (Object.keys(secrets).some(k => !secretFields.some(f => f.key === k))) throw Error("Invalid secret fields")
  const out: Config = {}
  for (const f of secretFields) {
    if (!Object.hasOwn(secrets, f.key)) continue
    const v = secrets[f.key]
    if (typeof v !== "string" || v.length > 200 || !new RegExp("^(?:" + f.pattern + ")$").test(v)) {
      throw Error("Invalid " + f.label[0])
    }
    out[f.key] = v
  }
  return out
}

async function checkLatestRelease(schemaVersion: number) {
  let res: Response
  try {
    res = await fetch(`https://api.github.com/repos/${APP_REPO}/releases?per_page=20`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": `trilium-imagehost/${APP_VERSION}` },
      redirect: "follow",
      signal: AbortSignal.timeout(10000)
    })
  } catch {
    throw Error("Unable to reach GitHub Releases API")
  }
  if (!res.ok) throw Error("GitHub Releases API HTTP " + res.status)
  return pickLatestStableRelease(await res.json(), APP_VERSION, schemaVersion)
}

export async function dispatch<K extends keyof Actions>(action: K, input: Actions[K][0]): Promise<Actions[K][1]> {
  const tx = <T>(fn: () => T) => api.transactional(fn)
  let db = new Repository(api)

  const ensureReady = () => {
    let migrationWarnings: string[] = []
    if (needsMigration(db.dataRoot)) {
      const report = tx(() => migrateDataTree(api, db.dataRoot, lookup, db.rootNote))
      migrationWarnings = report.warnings
      db = new Repository(api)
    }
    const needsInit = db.instanceNotes().some(n => {
      const id = n.getOwnedLabelValue("imageHostId")?.trim()
      return !id || !readInstanceMeta(n)
    })
    if (needsInit) tx(() => db.ensureManualInstances(lookup))
    return migrationWarnings
  }

  const impl: { [A in keyof Actions]: (v: Actions[A][0]) => Actions[A][1] | Promise<Actions[A][1]> } = {
    state: async () => {
      const migrationWarnings = ensureReady()
      const resolved = await db.allInstances(lookup)
      let upgradeAvailableInTree = false
      try {
        const overview = scanUpgrades(api)
        upgradeAvailableInTree = overview.isFreshImport && overview.candidates.some(c => c.canUpgrade)
      } catch { /* ignore if host lacks getNotesWithLabel */ }
      return {
        settings: db.settings(),
        instances: resolved.map(r => r.instance),
        appVersion: APP_VERSION,
        schemaVersion: db.schemaVersion,
        ...(migrationWarnings.length ? { migrationWarnings } : {}),
        ...(upgradeAvailableInTree ? { upgradeAvailableInTree } : {})
      }
    },

    settings: async s => {
      ensureReady()
      validateSettings(s)
      if (s.defaultId) await db.resolve(s.defaultId, lookup)
      return tx(() => {
        checkRevision(db.settings().revision, s.revision)
        const updated = { ...s, revision: s.revision + 1 }
        db.saveSettings(updated)
        return updated
      })
    },

    saveInstance: async input => {
      ensureReady()
      const d = provider(input.providerId).definition
      if (!isUUID(input.id) || typeof input.name !== "string" || !input.name.trim() || input.name.length > 100) {
        throw Error("Invalid instance")
      }
      d.validate(input.config)
      const secrets = validateSecrets(d.id, input.secrets, input.clearSecrets)
      const all = await db.allInstances(lookup)
      const existing = input.noteId
        ? all.find(r => r.note.noteId === input.noteId) ?? null
        : all.find(r => r.instance.id === input.id) ?? null

      if (!existing && all.some(r => r.instance.id === input.id)) {
        throw Error("Duplicate Instance ID")
      }

      if (existing) {
        if (existing.instance.issues?.some(i => i.code === "DUPLICATE_ID")) {
          throw Error("Duplicate Instance ID detected; resolve the duplicate note in Trilium before saving.")
        }
        if (input.fingerprint && existing.instance.fingerprint !== input.fingerprint) {
          throw Error("Instance configuration changed externally in Trilium or another session. Reload and try again.")
        }
        checkRevision(existing.instance.revision, input.revision)
        if (existing.instance.archived) throw Error("Instance archived")
        const persistedMeta = readInstanceMeta(existing.note)
        const nextIdentity = extractIdentity(input.config, d)
        if (persistedMeta && Object.keys(persistedMeta.identity).length > 0 && identityDiff(persistedMeta.identity, nextIdentity)) {
          throw Error("Create a new instance to change accounts, or restore the original account identity.")
        }
        const boundIdentity = persistedMeta && Object.keys(persistedMeta.identity).length > 0 ? persistedMeta.identity : nextIdentity
        const nextRev = existing.instance.revision + 1
        const name = input.name.trim()
        tx(() => {
          existing.note.setLabel("imageHostId", existing.instance.id.startsWith("note:") ? input.id : existing.instance.id)
          writeInstanceLabels(existing.note, d.id, d, input.config, secrets, input.clearSecrets)
          if (existing.note.title !== name) {
            existing.note.title = name
            existing.note.save?.()
          }
          writeInstanceMeta(existing.note, { revision: nextRev, identity: boundIdentity })
        })
        const refreshed = await db.resolveByNoteId(existing.note.noteId, lookup)
        if (!refreshed) throw Error("Failed to read updated instance")
        return refreshed.instance
      }

      const name = input.name.trim()
      const identity = extractIdentity(input.config, d)
      const createdNote = tx(() => {
        const note = db.createInstanceNote(input.id, name, { revision: 1, identity })
        writeInstanceLabels(note, d.id, d, input.config, secrets, input.clearSecrets)
        const s = db.settings()
        if (!s.defaultId) db.saveSettings({ ...s, defaultId: input.id, revision: s.revision + 1 })
        return note
      })
      const refreshed = await db.resolveByNoteId(createdNote.noteId, lookup)
      if (!refreshed) throw Error("Failed to read created instance")
      return refreshed.instance
    },

    archive: async ({ id, noteId, revision, fingerprint }) => {
      ensureReady()
      const all = await db.allInstances(lookup)
      const resolved = noteId
        ? all.find(r => r.note.noteId === noteId)
        : all.find(r => r.instance.id === id)
      if (!resolved) throw Error("Unknown instance")
      if (resolved.instance.archived) throw Error("Instance archived")
      if (fingerprint && resolved.instance.fingerprint !== fingerprint) {
        throw Error("Instance configuration changed externally in Trilium or another session. Reload and try again.")
      }
      checkRevision(resolved.instance.revision, revision)
      const nextHealthyDefault = all.find(r => r.note.noteId !== resolved.note.noteId && !r.instance.archived && r.healthy)?.instance.id || ""
      tx(() => {
        resolved.note.setLabel("imageHostArchived", "true")
        writeInstanceMeta(resolved.note, { revision: revision + 1, identity: resolved.identity })
        const s = db.settings()
        if (s.defaultId === resolved.instance.id) {
          db.saveSettings({ ...s, defaultId: nextHealthyDefault, revision: s.revision + 1 })
        }
      })
    },

    test: async id => {
      ensureReady()
      const r = await db.resolve(id, lookup)
      return provider(r.instance.providerId).server.test(r.instance.config, r.secrets)
    },

    credential: async id => {
      ensureReady()
      const r = await db.resolve(id, lookup)
      return provider(r.instance.providerId).server.credential(r.instance.config, r.secrets)
    },

    sign: async ({ instanceId, id }) => {
      ensureReady()
      if (!isUUID(id)) throw Error("Invalid upload ID")
      const r = await db.resolve(instanceId, lookup)
      return provider(r.instance.providerId).server.sign(r.instance.config, id, r.secrets)
    },

    recover: async req => {
      ensureReady()
      if (!isUUID(req.id)) throw Error("Invalid upload ID")
      const r = await db.resolve(req.instanceId, lookup)
      return provider(r.instance.providerId).server.recover(r.instance.config, req, r.secrets)
    },

    remember: async p => {
      ensureReady()
      if (!p || !isUUID(p.id) || typeof p.filename !== "string" || !p.filename || p.filename.length > 512 ||
          typeof p.recipe !== "string" || p.recipe.length > 200 || !/^(?:[a-f0-9]{64})?$/.test(p.hash)) {
        throw Error("Invalid history record")
      }
      const r = await db.resolve(p.instanceId, lookup, false)
      const asset = await provider(r.instance.providerId).server.verify(r.instance.config, p, r.secrets)
      return tx(() =>
        db.saveHistory({
          ...asset,
          id: p.id,
          filename: p.filename,
          hash: p.hash,
          recipe: p.recipe,
          uploadedAt: new Date().toISOString(),
          providerId: r.instance.providerId,
          instanceId: r.instance.id
        })
      )
    },

    history: q => {
      ensureReady()
      return db.page(q)
    },

    duplicate: async p => {
      ensureReady()
      await db.resolve(p.instanceId, lookup)
      return db.duplicate(p.instanceId, p.hash, p.recipe)
    },

    forget: id => {
      ensureReady()
      tx(() => db.find(db.history, id)?.deleteNote())
    },

    remove: async id => {
      ensureReady()
      const n = db.find(db.history, id)
      if (!n) return
      const p = decode<Picture>(n.getContent(), [1, 2])
      const r = await db.resolve(p.instanceId, lookup, false)
      await provider(r.instance.providerId).server.remove(r.instance.config, p, r.secrets)
      tx(() => db.find(db.history, id)?.deleteNote())
    },

    list: async ({ instanceId, cursor }) => {
      ensureReady()
      const r = await db.resolve(instanceId, lookup)
      if (cursor && (typeof cursor !== "string" || cursor.length > 2048)) throw Error("Invalid cursor")
      return provider(r.instance.providerId).server.list(r.instance.config, cursor, r.secrets)
    },

    usage: async id => {
      ensureReady()
      const r = await db.resolve(id, lookup)
      return provider(r.instance.providerId).server.usage(r.instance.config, r.secrets)
    },

    checkUpdate: () => checkLatestRelease(db.schemaVersion),

    upgradeScan: () => scanUpgrades(api),

    upgradeRun: ({ targetRootNoteId }) => performUpgrade(api, targetRootNoteId, lookup, allDefinitions),

    upgradeRollback: ({ backupNoteId }) => rollbackUpgrade(api, backupNoteId),

    upgradeCleanup: ({ confirmRootNoteId }) => cleanupTemporaryImport(api, confirmRootNoteId)
  }

  if (!Object.hasOwn(impl, action)) throw Error("Unknown operation")
  return await impl[action](input)
}
