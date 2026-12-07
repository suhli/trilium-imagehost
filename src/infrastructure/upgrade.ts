import type { BackupInfo, Definition, UpgradeCandidate, UpgradeOverview, UpgradeResult } from "../core/models"
import { APP_ID, APP_VERSION, DATA_SCHEMA_VERSION, compareSemver, parseSemver } from "../core/version"
import {
  Repository,
  clearLabel,
  encode,
  readProviderId,
  uniqueNotes,
  type BackendAPI,
  type Note
} from "./persistence"
import { migrateDataTree } from "./migration"

const LOCK_TTL_MS = 5 * 60 * 1000
const BACKUP_ROLE = "upgradeBackup"

interface InstallationNodes {
  root: Note
  dashboard: Note | null
  runtime: Note | null
  html: Note | null
  frontend: Note | null
  backend: Note | null
  data: Note
  appVersion: string
  schemaVersion: number
}

interface BackupManifest {
  schema: 1
  fromVersion: string
  fromSchema: number
  createdAt: string
  targetRootNoteId: string
  targetDataNoteId: string
  htmlNoteId: string
  frontendNoteId: string
  backendNoteId: string
  settingsNoteId: string
  settingsContent: string
  settingsLabels: Record<string, string>
  rootLabels: Record<string, string>
  instanceBackups: Array<{
    noteId: string
    title: string
    content: string
    labels: Record<string, string>
  }>
  createdInstanceIds: string[]
  secretMoves: Array<{ instanceId: string; from: "settings" | "root"; field: string }>
}

function getParent(note: Note | null | undefined): Note | null {
  if (!note) return null
  return note.getParentNotes?.()[0] ?? note.parents?.[0] ?? null
}

function ownLabelsExcludingSecrets(note: Note, secretKeys: ReadonlySet<string>): Record<string, string> {
  const out: Record<string, string> = {}
  const owned = note.getOwnedLabels?.()
  if (owned) {
    for (const attr of owned) {
      if (!secretKeys.has(attr.name)) out[attr.name] = attr.value
    }
  }
  return out
}

function createCodeOrTextNote(api: BackendAPI, parentNoteId: string, title: string, content: string, type = "code", mime = "text/plain"): Note {
  if (typeof api.createNewNote === "function") {
    return api.createNewNote({ parentNoteId, title, type, mime, content }).note
  }
  if (type === "text" && typeof api.createTextNote === "function") {
    return api.createTextNote(parentNoteId, title, content).note
  }
  return api.createDataNote(parentNoteId, title, { raw: content }).note
}

function resolveRuntimeFromRoot(root: Note, data: Note): Omit<InstallationNodes, "root" | "data" | "appVersion" | "schemaVersion"> {
  const children = uniqueNotes(root.getChildNotes())
  const dashboard =
    children.find(n => n.getOwnedLabelValue("imageHostRole") === "dashboard") ??
    children.find(n => n.type === "render") ??
    children.find(n => n.title === "Dashboard") ??
    null
  const runtime =
    children.find(n => n.getOwnedLabelValue("imageHostRole") === "runtime") ??
    children.find(n => n.title === "Runtime") ??
    null

  let html: Note | null = dashboard?.getRelationTarget("renderNote") ?? null
  if (!html && runtime) {
    const rChildren = uniqueNotes(runtime.getChildNotes())
    html = rChildren.find(n => n.getOwnedLabelValue("imageHostRole") === "html") ??
      rChildren.find(n => n.mime === "text/html" || n.title === "HTML") ??
      null
  }

  const htmlChildren = html ? uniqueNotes(html.getChildNotes()) : []
  const frontend =
    htmlChildren.find(n => n.getOwnedLabelValue("imageHostRole") === "frontend") ??
    htmlChildren.find(n => n.mime === "application/javascript;env=frontend" || n.title === "Frontend") ??
    null

  const feChildren = frontend ? uniqueNotes(frontend.getChildNotes()) : []
  const backend =
    feChildren.find(n => n.getOwnedLabelValue("imageHostRole") === "backend") ??
    feChildren.find(n => n.getRelationTarget("imageHostData")?.noteId === data.noteId) ??
    feChildren.find(n => n.mime === "application/javascript;env=backend" || n.title === "ImageHostService") ??
    null

  return { dashboard, runtime, html, frontend, backend }
}

function detectVersion(root: Note, runtime: Note | null, backend: Note | null, data: Note): string {
  for (const n of [backend, runtime, root]) {
    const v = n?.getOwnedLabelValue("imageHostVersion")?.trim()
    if (v && parseSemver(v)) return v
  }
  const schema = Number(data.getOwnedLabelValue("imageHostSchema"))
  if (schema === 1) {
    const children = uniqueNotes(data.getChildNotes())
    const settings = children.find(n => n.getOwnedLabelValue("imageHostRole") === "settings")
    if (readProviderId(settings) || readProviderId(root)) return "0.1.1"
    return "0.1.0"
  }
  return "0.0.0"
}

function inspectInstallation(data: Note): InstallationNodes | null {
  if (!data || data.isDeleted) return null
  if (data.getOwnedLabelValue("imageHostRole") === BACKUP_ROLE) return null
  const schemaVersion = Number(data.getOwnedLabelValue("imageHostSchema"))
  if (!Number.isInteger(schemaVersion) || schemaVersion < 1) return null
  const root = getParent(data)
  if (!root || root.isDeleted) return null
  const parts = resolveRuntimeFromRoot(root, data)
  const appVersion = detectVersion(root, parts.runtime, parts.backend, data)
  return { root, data, appVersion, schemaVersion, ...parts }
}

export function locateCurrentInstallation(api: BackendAPI): InstallationNodes {
  const backend = api.currentNote
  const data = backend.getRelationTarget("imageHostData")
  if (!data) throw Error("Current backend script is missing imageHostData relation")
  const frontend = getParent(backend)
  const html = getParent(frontend)
  const runtime = getParent(html)
  const root = getParent(runtime) ?? getParent(data)
  if (!root) throw Error("Unable to locate current ImageHost root note")
  const parts = resolveRuntimeFromRoot(root, data)
  return {
    root,
    data,
    dashboard: parts.dashboard,
    runtime: runtime ?? parts.runtime,
    html: html ?? parts.html,
    frontend: frontend ?? parts.frontend,
    backend,
    appVersion: APP_VERSION,
    schemaVersion: Number(data.getOwnedLabelValue("imageHostSchema")) || DATA_SCHEMA_VERSION
  }
}

function listBackups(api: BackendAPI): BackupInfo[] {
  const notes = uniqueNotes(api.getNotesWithLabel?.("imageHostRole", BACKUP_ROLE) ?? [])
  const out: BackupInfo[] = []
  for (const n of notes) {
    try {
      const raw = n.getContent().trim()
      if (!raw) continue
      const m = JSON.parse(raw) as BackupManifest
      if (m.schema !== 1 || !m.targetRootNoteId) continue
      out.push({
        noteId: n.noteId,
        title: n.title,
        fromVersion: m.fromVersion,
        fromSchema: m.fromSchema,
        createdAt: m.createdAt,
        targetRootNoteId: m.targetRootNoteId
      })
    } catch { /* skip malformed backup */ }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function scanUpgrades(api: BackendAPI): UpgradeOverview {
  const current = locateCurrentInstallation(api)
  const dataNotes = uniqueNotes(api.getNotesWithLabel?.("imageHostSchema") ?? [])
  const candidates: UpgradeCandidate[] = []

  for (const data of dataNotes) {
    if (data.noteId === current.data.noteId) continue
    const inst = inspectInstallation(data)
    if (!inst || inst.root.noteId === current.root.noteId) continue

    const children = uniqueNotes(data.getChildNotes())
    const instancesFolder = children.find(n => n.getOwnedLabelValue("imageHostRole") === "instances")
    const historyFolder = children.find(n => n.getOwnedLabelValue("imageHostRole") === "history")
    const settingsNote = children.find(n => n.getOwnedLabelValue("imageHostRole") === "settings")
    const hasLegacyPrimary = Boolean(readProviderId(settingsNote) || readProviderId(inst.root))
    const instanceCount = (instancesFolder ? uniqueNotes(instancesFolder.getChildNotes()).length : 0) + (hasLegacyPrimary ? 1 : 0)
    const historyCount = historyFolder ? uniqueNotes(historyFolder.getChildNotes()).length : 0

    let canUpgrade = true
    let reason: string | undefined
    if (!inst.dashboard || !inst.html || !inst.frontend || !inst.backend) {
      canUpgrade = false
      reason = "Incomplete Runtime note tree (Dashboard/HTML/Frontend/ImageHostService missing)"
    } else if (inst.schemaVersion > DATA_SCHEMA_VERSION) {
      canUpgrade = false
      reason = `Target schema v${inst.schemaVersion} is newer than v${DATA_SCHEMA_VERSION}; downgrade is blocked`
    } else if (compareSemver(inst.appVersion, APP_VERSION) > 0) {
      canUpgrade = false
      reason = `Target version v${inst.appVersion} is newer than v${APP_VERSION}; automatic downgrade is blocked`
    } else if (compareSemver(inst.appVersion, APP_VERSION) === 0 && inst.schemaVersion === DATA_SCHEMA_VERSION) {
      canUpgrade = false
      reason = `Already at v${APP_VERSION} (schema v${DATA_SCHEMA_VERSION})`
    }

    candidates.push({
      rootNoteId: inst.root.noteId,
      rootTitle: inst.root.title,
      dashboardNoteId: inst.dashboard?.noteId ?? "",
      runtimeNoteId: inst.runtime?.noteId ?? "",
      dataNoteId: inst.data.noteId,
      appVersion: inst.appVersion,
      schemaVersion: inst.schemaVersion,
      instanceCount,
      historyCount,
      canUpgrade,
      ...(reason ? { reason } : {})
    })
  }

  const curChildren = uniqueNotes(current.data.getChildNotes())
  const curInstances = curChildren.find(n => n.getOwnedLabelValue("imageHostRole") === "instances")
  const curHistory = curChildren.find(n => n.getOwnedLabelValue("imageHostRole") === "history")
  const isFreshImport =
    (curInstances ? uniqueNotes(curInstances.getChildNotes()).length : 0) === 0 &&
    (curHistory ? uniqueNotes(curHistory.getChildNotes()).length : 0) === 0 &&
    candidates.some(c => c.canUpgrade)

  return {
    currentAppVersion: APP_VERSION,
    currentSchemaVersion: current.schemaVersion,
    currentRootNoteId: current.root.noteId,
    currentDashboardNoteId: current.dashboard?.noteId ?? "",
    currentDataNoteId: current.data.noteId,
    isFreshImport,
    candidates,
    backups: listBackups(api)
  }
}

function acquireUpgradeLock(dataNote: Note, lockId: string) {
  const existing = dataNote.getOwnedLabelValue("imageHostUpgradeLock")
  if (existing) {
    const parts = existing.split(":")
    const ts = Number(parts[1])
    if (Number.isFinite(ts) && Date.now() - ts < LOCK_TTL_MS && parts[0] !== lockId) {
      throw Error("Another client is currently upgrading this installation. Wait a few minutes or retry later.")
    }
  }
  dataNote.setLabel("imageHostUpgradeLock", `${lockId}:${Date.now()}`)
}

function releaseUpgradeLock(dataNote: Note) {
  clearLabel(dataNote, "imageHostUpgradeLock")
}

function stampInstallationLabels(target: InstallationNodes, version: string) {
  target.root.setLabel("imageHostApp", APP_ID)
  target.root.setLabel("imageHostVersion", version)
  target.root.setLabel("imageHostRole", "app")
  if (target.dashboard) {
    target.dashboard.setLabel("imageHostApp", APP_ID)
    target.dashboard.setLabel("imageHostRole", "dashboard")
  }
  if (target.runtime) {
    target.runtime.setLabel("imageHostApp", APP_ID)
    target.runtime.setLabel("imageHostVersion", version)
    target.runtime.setLabel("imageHostRole", "runtime")
  }
  if (target.html) target.html.setLabel("imageHostRole", "html")
  if (target.frontend) {
    target.frontend.setLabel("imageHostRole", "frontend")
    target.frontend.setLabel("imageHostVersion", version)
  }
  if (target.backend) {
    target.backend.setLabel("imageHostRole", "backend")
    target.backend.setLabel("imageHostVersion", version)
  }
  target.data.setLabel("imageHostApp", APP_ID)
  target.data.setLabel("imageHostRole", "data")
}

export function performUpgrade(
  api: BackendAPI,
  targetRootNoteId: string,
  lookup: (id: string) => Definition | undefined,
  allDefinitions: readonly Definition[]
): UpgradeResult {
  const current = locateCurrentInstallation(api)
  if (!current.html || !current.frontend || !current.backend) {
    throw Error("Current imported package is incomplete and cannot perform upgrade")
  }
  if (targetRootNoteId === current.root.noteId) {
    throw Error("Cannot upgrade the currently running imported package onto itself")
  }

  const targetData = uniqueNotes(api.getNotesWithLabel?.("imageHostSchema") ?? []).find(
    d => getParent(d)?.noteId === targetRootNoteId
  )
  if (!targetData) throw Error("Target installation Data note not found")
  const target = inspectInstallation(targetData)
  if (!target || !target.dashboard || !target.html || !target.frontend || !target.backend) {
    throw Error("Target installation is incomplete")
  }
  if (target.schemaVersion > DATA_SCHEMA_VERSION || compareSemver(target.appVersion, APP_VERSION) > 0) {
    throw Error("Downgrade is not permitted")
  }
  if (compareSemver(target.appVersion, APP_VERSION) === 0 && target.schemaVersion === DATA_SCHEMA_VERSION) {
    throw Error(`Target installation is already at v${APP_VERSION}`)
  }

  const secretKeys = new Set<string>()
  for (const def of allDefinitions) {
    for (const f of def.fields) {
      if (f.secret) {
        secretKeys.add(f.key)
        for (const a of f.aliases ?? []) secretKeys.add(a)
      }
    }
  }

  const lockId = crypto.randomUUID()
  const newHtmlCode = current.html.getContent()
  const newFrontendCode = current.frontend.getContent()
  const newBackendCode = current.backend.getContent()

  return api.transactional(() => {
    acquireUpgradeLock(target.data, lockId)
    try {
      const dataChildren = uniqueNotes(target.data.getChildNotes())
      const settingsNote = dataChildren.find(n => n.getOwnedLabelValue("imageHostRole") === "settings")
      const instancesFolder = dataChildren.find(n => n.getOwnedLabelValue("imageHostRole") === "instances")
      if (!settingsNote || !instancesFolder) throw Error("Incomplete target Data subtree")

      const createdAt = new Date().toISOString()
      const stamp = createdAt.slice(0, 19).replace("T", " ")
      const backupTitle = `Upgrade Backup (v${target.appVersion} -> v${APP_VERSION}) ${stamp}`

      // Capture pre-upgrade non-secret metadata before migration
      const instanceBackups = uniqueNotes(instancesFolder.getChildNotes()).map(n => ({
        noteId: n.noteId,
        title: n.title,
        content: n.getContent(),
        labels: ownLabelsExcludingSecrets(n, secretKeys)
      }))
      const settingsContentBefore = settingsNote.getContent()
      const settingsLabelsBefore = ownLabelsExcludingSecrets(settingsNote, secretKeys)
      const rootLabelsBefore = ownLabelsExcludingSecrets(target.root, secretKeys)

      // 1. Create backup container under target root (never stores plaintext secrets)
      const backupRoot = api.createDataNote(target.root.noteId, backupTitle, {}).note
      backupRoot.setLabel("imageHostRole", BACKUP_ROLE)
      backupRoot.setLabel("imageHostApp", APP_ID)
      backupRoot.setLabel("imageHostBackupVersion", target.appVersion)
      backupRoot.setLabel("imageHostBackupSchema", String(target.schemaVersion))

      // Store pre-upgrade Runtime scripts as non-executable text/plain notes for safe 1-click rollback
      const htmlBak = createCodeOrTextNote(api, backupRoot.noteId, "HTML.bak", target.html!.getContent())
      htmlBak.setLabel("imageHostBackupRole", "html")
      const feBak = createCodeOrTextNote(api, backupRoot.noteId, "Frontend.bak", target.frontend!.getContent())
      feBak.setLabel("imageHostBackupRole", "frontend")
      const beBak = createCodeOrTextNote(api, backupRoot.noteId, "ImageHostService.bak", target.backend!.getContent())
      beBak.setLabel("imageHostBackupRole", "backend")

      // 2. Migrate Data subtree (v1 -> v2) atomically inside this transaction
      const migration = migrateDataTree(api, target.data, lookup, target.root)

      // 3. Persist backup manifest (recording secret move locations without duplicating secret values)
      const manifest: BackupManifest = {
        schema: 1,
        fromVersion: target.appVersion,
        fromSchema: target.schemaVersion,
        createdAt,
        targetRootNoteId: target.root.noteId,
        targetDataNoteId: target.data.noteId,
        htmlNoteId: target.html!.noteId,
        frontendNoteId: target.frontend!.noteId,
        backendNoteId: target.backend!.noteId,
        settingsNoteId: settingsNote.noteId,
        settingsContent: settingsContentBefore,
        settingsLabels: settingsLabelsBefore,
        rootLabels: rootLabelsBefore,
        instanceBackups,
        createdInstanceIds: migration.createdInstanceIds,
        secretMoves: migration.secretMoves
      }
      backupRoot.setContent(JSON.stringify(manifest, null, 2))

      // 4. Update Runtime scripts in-place (preserving Dashboard Note ID & Data subtree)
      target.html!.setContent(newHtmlCode)
      target.frontend!.setContent(newFrontendCode)
      target.backend!.setContent(newBackendCode)
      target.dashboard!.setRelation?.("renderNote", target.html!.noteId)
      target.backend!.setRelation?.("imageHostData", target.data.noteId)
      stampInstallationLabels(target, APP_VERSION)

      // 5. Post-upgrade verification inside transaction (any failure rolls back cleanly!)
      if (target.html!.getContent() !== newHtmlCode ||
          target.frontend!.getContent() !== newFrontendCode ||
          target.backend!.getContent() !== newBackendCode) {
        throw Error("Post-upgrade script verification failed")
      }
      if (target.dashboard!.getRelationTarget("renderNote")?.noteId !== target.html!.noteId ||
          target.backend!.getRelationTarget("imageHostData")?.noteId !== target.data.noteId) {
        throw Error("Post-upgrade relation verification failed")
      }
      const verifyRepo = new Repository(api, target.data)
      if (verifyRepo.schemaVersion !== DATA_SCHEMA_VERSION) {
        throw Error("Post-upgrade schema verification failed")
      }
      verifyRepo.settings()

      target.data.setLabel("imageHostLastUpgrade", createdAt)
      target.data.setLabel("imageHostLastBackup", backupRoot.noteId)
      releaseUpgradeLock(target.data)

      return {
        targetRootNoteId: target.root.noteId,
        targetDashboardNoteId: target.dashboard!.noteId,
        targetDataNoteId: target.data.noteId,
        fromVersion: target.appVersion,
        toVersion: APP_VERSION,
        fromSchema: target.schemaVersion,
        toSchema: DATA_SCHEMA_VERSION,
        backupNoteId: backupRoot.noteId,
        migratedInstances: migration.migratedInstances,
        warnings: migration.warnings,
        verified: true
      }
    } catch (e) {
      releaseUpgradeLock(target.data)
      throw e
    }
  })
}

export function rollbackUpgrade(api: BackendAPI, backupNoteId: string): { restoredVersion: string; restoredSchema: number } {
  const backupRoot =
    api.getNote?.(backupNoteId) ??
    uniqueNotes(api.getNotesWithLabel?.("imageHostRole", BACKUP_ROLE) ?? []).find(n => n.noteId === backupNoteId) ??
    null
  if (!backupRoot || backupRoot.isDeleted || backupRoot.getOwnedLabelValue("imageHostRole") !== BACKUP_ROLE) {
    throw Error("Backup note not found")
  }
  const manifest = JSON.parse(backupRoot.getContent()) as BackupManifest
  if (manifest.schema !== 1) throw Error("Unsupported backup manifest")

  const getNote = (id: string) => {
    const n = api.getNote?.(id)
    if (!n || n.isDeleted) throw Error(`Target note ${id} no longer exists; cannot roll back`)
    return n
  }

  const backupChildren = uniqueNotes(backupRoot.getChildNotes())
  const htmlBak = backupChildren.find(n => n.getOwnedLabelValue("imageHostBackupRole") === "html")
  const feBak = backupChildren.find(n => n.getOwnedLabelValue("imageHostBackupRole") === "frontend")
  const beBak = backupChildren.find(n => n.getOwnedLabelValue("imageHostBackupRole") === "backend")
  if (!htmlBak || !feBak || !beBak) throw Error("Backup runtime scripts are incomplete")

  return api.transactional(() => {
    const targetRoot = getNote(manifest.targetRootNoteId)
    const targetData = getNote(manifest.targetDataNoteId)
    const htmlNote = getNote(manifest.htmlNoteId)
    const feNote = getNote(manifest.frontendNoteId)
    const beNote = getNote(manifest.backendNoteId)
    const settingsNote = getNote(manifest.settingsNoteId)
    const instancesFolder = uniqueNotes(targetData.getChildNotes()).find(n => n.getOwnedLabelValue("imageHostRole") === "instances")

    // 1. Restore Runtime scripts
    htmlNote.setContent(htmlBak.getContent())
    feNote.setContent(feBak.getContent())
    beNote.setContent(beBak.getContent())
    if (parseSemver(manifest.fromVersion)) {
      targetRoot.setLabel("imageHostVersion", manifest.fromVersion)
      beNote.setLabel("imageHostVersion", manifest.fromVersion)
      feNote.setLabel("imageHostVersion", manifest.fromVersion)
    }

    // 2. Restore secrets moved from Data/Settings or ImageHost root back to their original note
    if (instancesFolder && manifest.secretMoves.length) {
      const childById = new Map<string, Note>()
      for (const n of uniqueNotes(instancesFolder.getChildNotes())) {
        const id = n.getOwnedLabelValue("imageHostId")
        if (id) childById.set(id, n)
      }
      for (const move of manifest.secretMoves) {
        const src = childById.get(move.instanceId)
        const val = src?.getOwnedLabelValue(move.field)
        if (val) {
          const dest = move.from === "settings" ? settingsNote : targetRoot
          dest.setLabel(move.field, val)
        }
      }
    }

    // 3. Delete child instance notes newly created during migration (only after secrets were restored!)
    if (instancesFolder && manifest.createdInstanceIds.length) {
      const created = new Set(manifest.createdInstanceIds)
      for (const n of uniqueNotes(instancesFolder.getChildNotes())) {
        const id = n.getOwnedLabelValue("imageHostId")
        if (id && created.has(id)) n.deleteNote()
      }
    }

    // 4. Restore pre-existing instance notes' JSON content & non-secret labels
    for (const snap of manifest.instanceBackups) {
      const n = api.getNote?.(snap.noteId)
      if (!n || n.isDeleted) continue
      n.setContent(snap.content)
      if (n.title !== snap.title) { n.title = snap.title; n.save?.() }
      for (const [k, v] of Object.entries(snap.labels)) n.setLabel(k, v)
    }

    // 5. Restore Settings content, non-secret labels, root non-secret labels, and original schema version
    settingsNote.setContent(manifest.settingsContent)
    for (const [k, v] of Object.entries(manifest.settingsLabels)) settingsNote.setLabel(k, v)
    for (const [k, v] of Object.entries(manifest.rootLabels)) targetRoot.setLabel(k, v)
    targetData.setLabel("imageHostSchema", String(manifest.fromSchema))

    return { restoredVersion: manifest.fromVersion, restoredSchema: manifest.fromSchema }
  })
}

export function cleanupTemporaryImport(api: BackendAPI, confirmRootNoteId: string) {
  const current = locateCurrentInstallation(api)
  if (confirmRootNoteId !== current.root.noteId) {
    throw Error("Confirmation ID does not match the current temporary import")
  }
  // Never allow deleting an installation that still holds history or backups
  const children = uniqueNotes(current.data.getChildNotes())
  const historyFolder = children.find(n => n.getOwnedLabelValue("imageHostRole") === "history")
  if (historyFolder && uniqueNotes(historyFolder.getChildNotes()).length > 0) {
    throw Error("Refusing to delete an installation that contains upload history")
  }
  const hasBackups = uniqueNotes(current.root.getChildNotes()).some(n => n.getOwnedLabelValue("imageHostRole") === BACKUP_ROLE)
  if (hasBackups) {
    throw Error("Refusing to delete an installation that contains upgrade backups")
  }
  api.transactional(() => {
    current.root.deleteNote()
  })
}
