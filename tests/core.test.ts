import test from "node:test"
import assert from "node:assert/strict"
import { setTimeout as wait } from "node:timers/promises"
import { Registry, TemporaryFailure, defaults, type Picture } from "../src/core/models"
import { compareSemver, pickLatestStableRelease } from "../src/core/version"
import { definition, usageMetrics, parseAsset } from "../src/providers/cloudinary/definition"
import { cloudinary, ResourceConflict } from "../src/providers/cloudinary/client"
import { server, signature } from "../src/providers/cloudinary/server"
import { Queue } from "../src/application/queue"
import {
  LEGACY_PRIMARY_INSTANCE_ID,
  Repository,
  encode,
  decode,
  type BackendAPI,
  type Note
} from "../src/infrastructure/persistence"
import { migrateDataTree } from "../src/infrastructure/migration"
import { performUpgrade, rollbackUpgrade, scanUpgrades, cleanupTemporaryImport } from "../src/infrastructure/upgrade"
import type { Actions, Bridge } from "../src/core/bridge"

// In-memory mock of TriliumNext v0.108.0 BNote + BackendAPI (including transactional rollback!)
function createMockTrilium() {
  interface RawNote {
    noteId: string
    title: string
    type: string
    mime: string
    content: string
    isDeleted: boolean
    parentIds: string[]
    childIds: string[]
    labels: Map<string, string>
    relations: Map<string, string>
  }
  const store = new Map<string, RawNote>()

  function wrap(id: string): Note {
    const raw = () => store.get(id)!
    const n: Note = {
      get noteId() { return id },
      get title() { return raw().title },
      set title(v: string) { raw().title = v },
      get type() { return raw().type },
      get mime() { return raw().mime },
      get isDeleted() { return raw().isDeleted },
      get parents() { return raw().parentIds.map(pid => wrap(pid)).filter(p => !p.isDeleted) },
      getContent: () => raw().content,
      setContent: s => { raw().content = s },
      getChildNotes: () => raw().childIds.map(cid => wrap(cid)).filter(c => !c.isDeleted),
      getParentNotes: () => raw().parentIds.map(pid => wrap(pid)).filter(p => !p.isDeleted),
      getRelationTarget: name => {
        const tid = raw().relations.get(name)
        return tid && store.has(tid) && !store.get(tid)!.isDeleted ? wrap(tid) : null
      },
      setRelation: (name, value) => { raw().relations.set(name, value) },
      removeRelation: name => { raw().relations.delete(name) },
      getOwnedLabelValue: name => raw().labels.has(name) ? raw().labels.get(name)! : null,
      getOwnedLabels: name => [...raw().labels.entries()]
        .filter(([k]) => !name || k === name)
        .map(([k, v]) => ({ name: k, value: v, markAsDeleted: () => { raw().labels.delete(k) } })),
      setLabel: (k, v) => { raw().labels.set(k, v) },
      removeLabel: k => { raw().labels.delete(k) },
      save: () => {},
      deleteNote: () => { raw().isDeleted = true }
    }
    return n
  }

  function addNote(parentId: string | null, title: string, opts: { type?: string; mime?: string; content?: string } = {}): Note {
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 12)
    store.set(id, {
      noteId: id,
      title,
      type: opts.type ?? "text",
      mime: opts.mime ?? "text/html",
      content: opts.content ?? "",
      isDeleted: false,
      parentIds: parentId ? [parentId] : [],
      childIds: [],
      labels: new Map(),
      relations: new Map()
    })
    if (parentId) store.get(parentId)!.childIds.push(id)
    return wrap(id)
  }

  function snapshot() {
    const snap = new Map<string, RawNote>()
    for (const [k, v] of store.entries()) {
      snap.set(k, {
        ...v,
        parentIds: [...v.parentIds],
        childIds: [...v.childIds],
        labels: new Map(v.labels),
        relations: new Map(v.relations)
      })
    }
    return snap
  }

  function restore(snap: Map<string, RawNote>) {
    store.clear()
    for (const [k, v] of snap.entries()) store.set(k, v)
  }

  function makeApi(currentNoteId: string): BackendAPI {
    return {
      currentNote: wrap(currentNoteId),
      createDataNote(parent, title, obj) {
        return { note: addNote(parent, title, { type: "code", mime: "application/json", content: JSON.stringify(obj) }) }
      },
      createNewNote({ parentNoteId, title, type, mime, content }) {
        return { note: addNote(parentNoteId, title, { type, mime: mime ?? "text/plain", content }) }
      },
      createTextNote(parent, title, content) {
        return { note: addNote(parent, title, { type: "text", mime: "text/html", content }) }
      },
      getNote: id => (store.has(id) && !store.get(id)!.isDeleted ? wrap(id) : null),
      getNotesWithLabel: (name, value) => [...store.values()]
        .filter(r => !r.isDeleted && r.labels.has(name) && (value === undefined || r.labels.get(name) === value))
        .map(r => wrap(r.noteId)),
      transactional<T>(fn: () => T): T {
        const snap = snapshot()
        try { return fn() } catch (e) { restore(snap); throw e }
      }
    }
  }

  function buildInstallation(opts: {
    title?: string
    version?: string
    schema: number
    htmlCode?: string
    feCode?: string
    beCode?: string
    withAppLabels?: boolean
  }) {
    const root = addNote(null, opts.title ?? "ImageHost")
    if (opts.withAppLabels) {
      root.setLabel("imageHostApp", "trilium-imagehost")
      root.setLabel("imageHostRole", "app")
    }
    if (opts.version) root.setLabel("imageHostVersion", opts.version)
    const dashboard = addNote(root.noteId, "Dashboard", { type: "render", mime: "" })
    const runtime = addNote(root.noteId, "Runtime")
    const html = addNote(runtime.noteId, "HTML", { type: "code", mime: "text/html", content: opts.htmlCode ?? '<div data-imagehost></div>' })
    const frontend = addNote(html.noteId, "Frontend", { type: "code", mime: "application/javascript;env=frontend", content: opts.feCode ?? "// fe" })
    const backend = addNote(frontend.noteId, "ImageHostService", { type: "code", mime: "application/javascript;env=backend", content: opts.beCode ?? "// be" })
    dashboard.setRelation!("renderNote", html.noteId)

    const data = addNote(root.noteId, "Data")
    data.setLabel("imageHostSchema", String(opts.schema))
    const settings = addNote(data.noteId, "Settings", { type: "code", mime: "application/json", content: JSON.stringify(encode({}, opts.schema)) })
    settings.setLabel("imageHostRole", "settings")
    const instances = addNote(data.noteId, "Instances")
    instances.setLabel("imageHostRole", "instances")
    const history = addNote(data.noteId, "History")
    history.setLabel("imageHostRole", "history")
    backend.setRelation!("imageHostData", data.noteId)

    if (opts.withAppLabels) {
      dashboard.setLabel("imageHostRole", "dashboard")
      runtime.setLabel("imageHostRole", "runtime")
      html.setLabel("imageHostRole", "html")
      frontend.setLabel("imageHostRole", "frontend")
      backend.setLabel("imageHostRole", "backend")
      data.setLabel("imageHostRole", "data")
      if (opts.version) {
        runtime.setLabel("imageHostVersion", opts.version)
        frontend.setLabel("imageHostVersion", opts.version)
        backend.setLabel("imageHostVersion", opts.version)
      }
    }

    return { root, dashboard, runtime, html, frontend, backend, data, settings, instances, history }
  }

  return { store, addNote, wrap, makeApi, buildInstallation }
}

test("registry rejects duplicate and missing types; schema rejects unknown fields", () => {
  assert.equal(new Registry(definition).get("cloudinary"), definition)
  assert.throws(() => new Registry(definition, definition))
  assert.throws(() => new Registry().get("missing"))
  const cfg = { cloud: "account", apiKey: "12345", credential: "PERSONAL", folder: "albums/team" }
  definition.validate(cfg)
  definition.validate({ cloud: "account", apiKey: "12345", credential: "", folder: "" })
  assert.throws(() => definition.validate({ ...cfg, folder: "../escape" }))
  assert.throws(() => definition.validate({ ...cfg, extra: "unexpected" }))
  assert.throws(() => definition.validate({ ...cfg, apiSecret: "never-in-public-config" }))
})

test("sorted Cloudinary authentication signature matches known digests", async () => {
  const p = { timestamp: "1315060510", public_id: "sample_image", eager: "w_400,h_300,c_pad|w_260,h_200,c_crop" }
  assert.equal(await signature(p, "abcd"), "cc927e1290f9e3ae4c1a741eda21a4630b4ce80f9ce0bc0296337d25cf40f91e")
  assert.equal(await signature(p, "abcd", "SHA-1"), "bfd09f95f331f558cbd1320e67aa8d488770583e")
})

test("provider validates delivery origin, type and server-side upload receipt with label priority and env fallback", async () => {
  const config = { cloud: "example", apiKey: "12345", credential: "UNIT", folder: "work" }
  const id = "10000000-0000-4000-8000-000000000000"
  const public_id = "work/" + id
  const envKey = crypto.randomUUID()
  const labelKey = crypto.randomUUID()
  process.env.TRILIUM_IMAGEHOST_SECRET_UNIT = envKey
  try {
    assert.equal(server.credential(config), true)
    const rawEnv = {
      resource_type: "image", type: "upload", public_id, asset_id: "a".repeat(32), width: 20, height: 10, bytes: 100, version: 123, format: "png",
      secure_url: "https://res.cloudinary.com/example/image/upload/v123/" + public_id + ".png",
      signature: await signature({ public_id, version: "123" }, envKey, "SHA-1")
    }
    const asset = parseAsset(config, rawEnv, true)
    const p = { ...asset, id } as Picture
    assert.equal((await server.verify(config, p)).metadata.signature, undefined)
    await assert.rejects(() => server.verify(config, { ...p, metadata: { ...p.metadata, version: 124 } }))
    assert.throws(() => parseAsset(config, { ...rawEnv, format: "svg" }, false))
    assert.throws(() => parseAsset(config, { ...rawEnv, secure_url: "https://other.example/p.png" }, true))

    const rawLabel = { ...rawEnv, signature: await signature({ public_id, version: "123" }, labelKey, "SHA-256") }
    const pLabel = { ...parseAsset(config, rawLabel, true), id } as Picture
    assert.equal((await server.verify(config, pLabel, { apiSecret: labelKey })).metadata.signature, undefined)
    await assert.rejects(() => server.verify(config, p, { apiSecret: labelKey }))
    assert.equal(server.credential({ ...config, credential: "" }, { apiSecret: labelKey }), true)
    assert.equal(server.credential({ ...config, credential: "" }), false)
  } finally { delete process.env.TRILIUM_IMAGEHOST_SECRET_UNIT }
})

test("usage keeps independent units, zero and missing caps", () => {
  assert.deepEqual(
    usageMetrics({ credits: { usage: 2, limit: 10 }, storage: { usage: 0 }, bandwidth: null }).map(m => [m.unit, m.used, m.limit]),
    [["credits", 2, 10], ["bytes", 0, undefined]]
  )
})

async function until(ok: () => boolean) {
  for (let i = 0; i < 150; i++) { if (ok()) return; await wait(5) }
  assert.fail("Timed out waiting for expected state")
}

test("queue limits concurrency, cancels a pending item and drains a batch once", async () => {
  let active = 0, peak = 0
  const batches: number[][] = []
  const queue = new Queue<number, number>(async j => {
    active++; peak = Math.max(peak, active); await wait(10); active--; return j.input
  }, () => {}, out => batches.push(out), 2)
  queue.add([1, 2, 3, 4]); queue.cancel(queue.jobs[3])
  await until(() => batches.length === 1)
  assert.equal(peak, 2); assert.deepEqual(batches, [[1, 2, 3]])
  assert.deepEqual(queue.jobs.map(j => j.status), ["done", "done", "done", "cancelled"])
  queue.clear(); assert.equal(queue.jobs.length, 1)
})

test("bounded backoff, permanent failures and explicit retry", async () => {
  let fixed = false
  const q = new Queue<string, string>(async j => {
    if (!fixed) throw j.input === "network" ? new TemporaryFailure("Network") : Error("HTTP 401")
    return j.input
  }, () => {}, () => {}, 3, 1)
  q.add(["network", "auth"])
  await until(() => q.jobs.every(j => j.status === "failed"))
  assert.deepEqual(q.jobs.map(j => j.attempts), [3, 1])
  fixed = true; q.jobs.forEach(j => q.retry(j)); await until(() => q.jobs.every(j => j.status === "done"))
})

test("cancelling during backoff clears scheduled retry", async () => {
  const q = new Queue<number, number>(async () => { throw new TemporaryFailure("retry") }, () => {}, () => {}, 1, 10)
  q.add([1]); await until(() => q.jobs[0].status === "backoff"); q.cancel(q.jobs[0]); await wait(22)
  assert.equal(q.jobs[0].status, "cancelled"); assert.equal(q.jobs[0].attempts, 1); q.dispose()
})

test("v2 records round-trip and newer schemas are refused", () => {
  const p = { id: "1", filename: "山.png", metadata: { version: 12 }, hash: "" }
  assert.deepEqual(decode(JSON.stringify(encode(p))), p)
  assert.throws(() => decode('{"schema":3,"value":{}}'))
})

test("separate history rows support idempotency, search and instance-scoped dedup", () => {
  const mock = createMockTrilium()
  const inst = mock.buildInstallation({ schema: 2, version: "0.2.0", withAppLabels: true })
  const db = new Repository(mock.makeApi(inst.backend.noteId))
  assert.deepEqual(db.settings(), defaults)
  const p = { id: crypto.randomUUID(), instanceId: crypto.randomUUID(), filename: "山.png", uploadedAt: new Date().toISOString(), hash: "a".repeat(64), recipe: "original" } as Picture
  db.saveHistory(p); db.saveHistory(p); db.saveHistory({ ...p, id: crypto.randomUUID(), filename: "other.png", instanceId: "different" })
  assert.equal(db.history.getChildNotes().length, 2)
  assert.deepEqual(db.page({ search: "山", instance: "", oldest: false, offset: 0 }).items, [p])
  assert.deepEqual(db.duplicate(p.instanceId, p.hash, p.recipe), p)
  assert.equal(db.duplicate(p.instanceId, p.hash, "webp"), null)
})

test("legacy v1 migration handles JSON, Data/Settings hashtags, root hashtags, conflicts and is idempotent", async () => {
  const mock = createMockTrilium()
  const inst = mock.buildInstallation({ schema: 1, version: "0.1.1" })
  const api = mock.makeApi(inst.backend.noteId)
  const lookup = (id: string) => id === "cloudinary" ? definition : undefined

  // Source 1: Data/Settings hashtag config (primary)
  inst.settings.setContent(JSON.stringify(encode({ ...defaults, defaultId: LEGACY_PRIMARY_INSTANCE_ID, concurrency: 5 }, 1)))
  inst.settings.setLabel("provider", "cloudinary")
  inst.settings.setLabel("instanceName", "Personal")
  inst.settings.setLabel("cloud", "personal-cloud")
  inst.settings.setLabel("apiKey", "111111")
  inst.settings.setLabel("apiSecret", "personal-secret")
  inst.settings.setLabel("folder", "blog")

  // Source 2: Different account on ImageHost root (must NOT mix credentials or configs!)
  inst.root.setLabel("provider", "cloudinary")
  inst.root.setLabel("cloudName", "root-cloud")
  inst.root.setLabel("key", "222222")
  inst.root.setLabel("apiSecret", "root-secret")

  // Source 3: Legacy v0.1.0 JSON + Label mixed child note (using old "key" field name)
  const childId = crypto.randomUUID()
  const childNote = api.createDataNote(inst.instances.noteId, "Backup Cloud", encode({
    id: childId, providerId: "cloudinary", name: "Backup Cloud",
    config: { cloud: "backup-cloud", key: "333333", credential: "BACKUP", folder: "old-folder" },
    archived: false, revision: 3
  }, 1)).note
  childNote.setLabel("imageHostId", childId)
  childNote.setLabel("folder", "label-folder") // Label overrides JSON on same account

  const report = api.transactional(() => migrateDataTree(api, inst.data, lookup, inst.root))
  assert.equal(report.migrated, true)
  assert.equal(report.fromSchema, 1)
  assert.equal(report.toSchema, 2)
  assert.equal(report.migratedInstances, 3)
  assert.equal(inst.data.getOwnedLabelValue("imageHostSchema"), "2")
  // Legacy hashtags cleaned from Settings & root
  assert.equal(inst.settings.getOwnedLabelValue("provider"), null)
  assert.equal(inst.settings.getOwnedLabelValue("apiSecret"), null)
  assert.equal(inst.root.getOwnedLabelValue("provider"), null)
  assert.equal(inst.root.getOwnedLabelValue("apiSecret"), null)

  const db = new Repository(api)
  assert.equal(db.settings().concurrency, 5)
  assert.equal(db.settings().defaultId, LEGACY_PRIMARY_INSTANCE_ID)
  const all = await db.allInstances(lookup)
  assert.equal(all.length, 3)

  const personal = all.find(r => r.instance.id === LEGACY_PRIMARY_INSTANCE_ID)!
  assert.equal(personal.instance.name, "Personal")
  assert.equal(personal.instance.config.cloud, "personal-cloud")
  assert.equal(personal.secrets.apiSecret, "personal-secret")

  const fromRoot = all.find(r => r.instance.config.cloud === "root-cloud")!
  assert.equal(fromRoot.secrets.apiSecret, "root-secret")
  assert.notEqual(fromRoot.instance.id, LEGACY_PRIMARY_INSTANCE_ID)

  const backup = all.find(r => r.instance.id === childId)!
  assert.equal(backup.instance.config.apiKey, "333333")
  assert.equal(backup.instance.config.folder, "label-folder")
  assert.equal(backup.secrets.apiSecret, undefined) // Strict isolation: never borrowed from Personal/root

  // Idempotent second run
  const second = api.transactional(() => migrateDataTree(api, inst.data, lookup, inst.root))
  assert.equal(second.migrated, false)
  assert.equal((await db.allInstances(lookup)).length, 3)

  // Conflicting JSON vs Label identity on the same note aborts transaction and preserves original data
  const mock2 = createMockTrilium()
  const bad = mock2.buildInstallation({ schema: 1 })
  const api2 = mock2.makeApi(bad.backend.noteId)
  const badId = crypto.randomUUID()
  const badNote = api2.createDataNote(bad.instances.noteId, "Conflict", encode({
    id: badId, providerId: "cloudinary", name: "Conflict", config: { cloud: "cloud-a", apiKey: "12345" }, archived: false, revision: 1
  }, 1)).note
  badNote.setLabel("imageHostId", badId)
  badNote.setLabel("cloud", "cloud-b")
  assert.throws(() => api2.transactional(() => migrateDataTree(api2, bad.data, lookup, bad.root)), /Conflicting account identity/)
  assert.equal(bad.data.getOwnedLabelValue("imageHostSchema"), "1")
})

test("labels are single source of truth, secret clearing falls back to env, and clones vs duplicate UUIDs are distinguished", async () => {
  const mock = createMockTrilium()
  const inst = mock.buildInstallation({ schema: 2, version: "0.2.0", withAppLabels: true })
  const api = mock.makeApi(inst.backend.noteId)
  ;(globalThis as Record<string, unknown>).api = api
  const { dispatch } = await import("../src/backend/service")
  process.env.TRILIUM_IMAGEHOST_SECRET_ENVONLY = "env-secret-value"
  try {
    // 1. Create instance via dispatch (stored under Data/Instances, NOT Data/Settings)
    const id1 = crypto.randomUUID()
    const saved = await dispatch("saveInstance", {
      id: id1, providerId: "cloudinary", name: "Work Cloud", revision: 0,
      config: { cloud: "work-cloud", apiKey: "123456", credential: "ENVONLY", folder: "docs" },
      secrets: { apiSecret: "label-secret" }
    })
    assert.equal(saved.id, id1)
    assert.equal(saved.hasSecret, true)
    assert.equal("apiSecret" in saved.config, false)
    assert.equal(inst.settings.getOwnedLabelValue("provider"), null) // Settings note stays clean!
    assert.equal(inst.instances.getChildNotes().length, 1)

    const note1 = inst.instances.getChildNotes()[0]
    // Deleting #folder label in Trilium must NOT fall back to JSON!
    note1.removeLabel!("folder")
    const stAfterDelete = await dispatch("state", null)
    assert.equal(stAfterDelete.instances[0].config.folder, "")

    // 2. External modification detection: stale fingerprint from before removeLabel is rejected!
    await assert.rejects(() => dispatch("saveInstance", {
      id: id1, noteId: saved.noteId, providerId: "cloudinary", name: "Work Cloud", revision: saved.revision,
      fingerprint: saved.fingerprint,
      config: { cloud: "work-cloud", apiKey: "123456", credential: "ENVONLY", folder: "stale-overwrite" }
    }), /changed externally/i)

    // 3. Clear #apiSecret explicitly -> label deleted and falls back to TRILIUM_IMAGEHOST_SECRET_ENVONLY
    const latest = stAfterDelete.instances[0]
    const cleared = await dispatch("saveInstance", {
      id: id1, noteId: latest.noteId, providerId: "cloudinary", name: "Work Cloud", revision: latest.revision,
      fingerprint: latest.fingerprint,
      config: { cloud: "work-cloud", apiKey: "999999", credential: "ENVONLY", folder: "" }, // API key rotation allowed!
      clearSecrets: ["apiSecret"]
    })
    assert.equal(cleared.hasSecret, false)
    assert.equal(note1.getOwnedLabelValue("apiSecret"), null)
    assert.equal(await dispatch("credential", id1), true) // Env fallback works!

    // Cross-note secret isolation: putting #apiSecret on ImageHost root does NOT leak to instance
    inst.root.setLabel("apiSecret", "rogue-root-secret")
    const id2 = crypto.randomUUID()
    await dispatch("saveInstance", {
      id: id2, providerId: "cloudinary", name: "No Secret", revision: 0,
      config: { cloud: "nosecret-cloud", apiKey: "555555", credential: "", folder: "" }
    })
    assert.equal(await dispatch("credential", id2), false)

    // 4. Identity guard: changing #cloud externally triggers IDENTITY_MISMATCH and blocks operations
    note1.setLabel("cloud", "other-account")
    const stMismatch = await dispatch("state", null)
    const broken = stMismatch.instances.find(i => i.id === id1)!
    assert.equal(broken.issues?.[0].code, "IDENTITY_MISMATCH")
    assert.deepEqual(broken.issues?.[0].expectedIdentity, { cloud: "work-cloud" })
    await assert.rejects(() => dispatch("sign", { instanceId: id1, id: crypto.randomUUID() }), /identity/i)
    await assert.rejects(() => dispatch("duplicate", { instanceId: id1, hash: "a".repeat(64), recipe: "r" }), /identity/i)
    // Restoring original identity via saveInstance works!
    const restored = await dispatch("saveInstance", {
      id: id1, noteId: broken.noteId, providerId: "cloudinary", name: "Work Cloud", revision: broken.revision,
      fingerprint: broken.fingerprint,
      config: { cloud: "work-cloud", apiKey: "999999", credential: "ENVONLY", folder: "" }
    })
    assert.equal(restored.issues, undefined)

    // 5. Trilium Clone (same noteId in childIds twice) is deduplicated as 1 instance
    mock.store.get(inst.instances.noteId)!.childIds.push(note1.noteId)
    assert.equal((await dispatch("state", null)).instances.length, 2)

    // 6. Distinct note with duplicate #imageHostId is flagged cleanly without breaking healthy instances
    const dupNote = mock.addNote(inst.instances.noteId, "Copied Work Cloud")
    dupNote.setLabel("imageHostId", id1)
    dupNote.setLabel("provider", "cloudinary")
    dupNote.setLabel("cloud", "work-cloud")
    dupNote.setLabel("apiKey", "123456")
    const stDup = await dispatch("state", null)
    const dups = stDup.instances.filter(i => i.id === id1)
    assert.equal(dups.length, 2)
    assert(dups.every(d => d.issues?.some(x => x.code === "DUPLICATE_ID")))
    await assert.rejects(() => dispatch("sign", { instanceId: id1, id: crypto.randomUUID() }), /Duplicate Instance ID/)
    // Healthy sibling instance id2 still works!
    assert.equal(stDup.instances.find(i => i.id === id2)!.issues, undefined)
  } finally {
    delete process.env.TRILIUM_IMAGEHOST_SECRET_ENVONLY
    delete (globalThis as Record<string, unknown>).api
  }
})

test("in-app upgrade engine detects old install, blocks downgrade/concurrent lock, upgrades in-place and rolls back cleanly", () => {
  const mock = createMockTrilium()
  const lookup = (id: string) => id === "cloudinary" ? definition : undefined

  // Old v0.1.1 installation with Data/Settings hashtags and upload history
  const oldInst = mock.buildInstallation({
    title: "ImageHost Old",
    schema: 1,
    htmlCode: '<div data-imagehost="v011"></div>',
    feCode: "// frontend v0.1.1",
    beCode: "// backend v0.1.1"
  })
  oldInst.settings.setContent(JSON.stringify(encode({ ...defaults, defaultId: LEGACY_PRIMARY_INSTANCE_ID, format: "Markdown" }, 1)))
  oldInst.settings.setLabel("provider", "cloudinary")
  oldInst.settings.setLabel("cloud", "old-cloud")
  oldInst.settings.setLabel("apiKey", "444444")
  oldInst.settings.setLabel("apiSecret", "old-secret-keep")
  const histPic = mock.addNote(oldInst.history.noteId, "cat.png", { type: "code", mime: "application/json", content: JSON.stringify(encode({ id: crypto.randomUUID() }, 1)) })
  histPic.setLabel("imageHostInstance", LEGACY_PRIMARY_INSTANCE_ID)

  // Newly imported v0.2.0 installation
  const newInst = mock.buildInstallation({
    title: "ImageHost",
    version: "0.2.0",
    schema: 2,
    htmlCode: '<div data-imagehost></div>',
    feCode: "// frontend v0.2.0",
    beCode: "// backend v0.2.0",
    withAppLabels: true
  })

  // Also add a hypothetical newer v0.3.0 installation to verify downgrade refusal
  const futureInst = mock.buildInstallation({
    title: "ImageHost Future",
    version: "0.3.0",
    schema: 2,
    withAppLabels: true
  })

  const api = mock.makeApi(newInst.backend.noteId)
  const overview = scanUpgrades(api)
  assert.equal(overview.isFreshImport, true)
  const oldCand = overview.candidates.find(c => c.rootNoteId === oldInst.root.noteId)!
  assert.equal(oldCand.canUpgrade, true)
  assert.equal(oldCand.appVersion, "0.1.1")
  assert.equal(oldCand.schemaVersion, 1)
  assert.equal(oldCand.instanceCount, 1)
  assert.equal(oldCand.historyCount, 1)

  const futureCand = overview.candidates.find(c => c.rootNoteId === futureInst.root.noteId)!
  assert.equal(futureCand.canUpgrade, false)
  assert.throws(() => performUpgrade(api, futureInst.root.noteId, lookup, [definition]), /Downgrade/)

  // Concurrent upgrade lock blocks a second upgrader
  oldInst.data.setLabel("imageHostUpgradeLock", `other-client:${Date.now()}`)
  assert.throws(() => performUpgrade(api, oldInst.root.noteId, lookup, [definition]), /Another client/)
  oldInst.data.removeLabel!("imageHostUpgradeLock")

  // Execute in-place upgrade!
  const result = performUpgrade(api, oldInst.root.noteId, lookup, [definition])
  assert.equal(result.verified, true)
  assert.equal(result.targetDashboardNoteId, oldInst.dashboard.noteId) // Preserves original Dashboard Note ID!
  assert.equal(oldInst.frontend.getContent(), "// frontend v0.2.0")
  assert.equal(oldInst.backend.getContent(), "// backend v0.2.0")
  assert.equal(oldInst.data.getOwnedLabelValue("imageHostSchema"), "2")
  assert.equal(oldInst.root.getOwnedLabelValue("imageHostVersion"), "0.2.0")
  assert.equal(oldInst.instances.getChildNotes().length, 1)
  assert.equal(oldInst.instances.getChildNotes()[0].getOwnedLabelValue("apiSecret"), "old-secret-keep")

  // Backup manifest must NOT contain plaintext secret!
  const backupNote = api.getNote!(result.backupNoteId)!
  assert(!backupNote.getContent().includes("old-secret-keep"))

  // Rollback restores old Runtime, #apiSecret on Data/Settings, and schema v1!
  const rb = rollbackUpgrade(api, result.backupNoteId)
  assert.equal(rb.restoredVersion, "0.1.1")
  assert.equal(rb.restoredSchema, 1)
  assert.equal(oldInst.frontend.getContent(), "// frontend v0.1.1")
  assert.equal(oldInst.backend.getContent(), "// backend v0.1.1")
  assert.equal(oldInst.data.getOwnedLabelValue("imageHostSchema"), "1")
  assert.equal(oldInst.settings.getOwnedLabelValue("apiSecret"), "old-secret-keep")
  assert.equal(oldInst.instances.getChildNotes().length, 0)

  // Cleanup of temporary imported copy works when empty and confirmed
  cleanupTemporaryImport(api, newInst.root.noteId)
  assert.equal(newInst.root.isDeleted, true)
  assert.equal(oldInst.root.isDeleted, false)
})

test("Cloudinary provider recovers lost upload response and rejects mismatching conflicts without overwriting", async () => {
  const inst = {
    id: crypto.randomUUID(),
    providerId: "cloudinary",
    name: "Cloud",
    config: { cloud: "demo", apiKey: "12345", credential: "", folder: "notes" },
    archived: false,
    revision: 1
  }
  const taskId = "20000000-0000-4000-8000-000000000000"
  const publicId = "notes/" + taskId
  const secretKey = "unit-secret"
  const validAsset = {
    remoteId: publicId,
    url: `https://res.cloudinary.com/demo/image/upload/v10/${publicId}.png`,
    width: 100, height: 50, bytes: 12, mime: "image/png",
    metadata: {
      public_id: publicId, asset_id: "b".repeat(32), resource_type: "image", type: "upload", format: "png", version: 10,
      signature: await signature({ public_id: publicId, version: "10" }, secretKey, "SHA-256")
    }
  }

  // Case 1: Network drops after Cloudinary accepted upload -> immediate recover succeeds without re-upload!
  let postCalls = 0, recoverCalls = 0
  const call1 = (async (action: keyof Actions, payload: any) => {
    if (action === "sign") {
      const fields = { public_id: publicId, overwrite: "false", timestamp: "1700000000", allowed_formats: "png,jpg,jpeg,webp,gif,avif,bmp" }
      return { ...fields, api_key: "12345", signature: await signature(fields, secretKey, "SHA-256") }
    }
    if (action === "recover") {
      recoverCalls++
      assert.equal(payload.id, taskId)
      assert.equal(payload.bytes, 12)
      assert.equal(payload.mime, "image/png")
      return validAsset
    }
    throw Error("unexpected action " + action)
  }) as Bridge
  const p1 = cloudinary(call1, async () => { postCalls++; throw new TemporaryFailure("Connection dropped") })
  const file = new File([new Uint8Array(12)], "a.png", { type: "image/png" })
  const recovered = await p1.upload(inst, { file, id: taskId, signal: new AbortController().signal, progress: () => {} })
  assert.equal(postCalls, 1)
  assert.equal(recoverCalls, 1)
  assert.equal(recovered.remoteId, publicId)

  // Case 2: Conflict where remote asset belongs to different file -> throws non-retryable conflict error!
  const call2 = (async (action: keyof Actions) => {
    if (action === "sign") {
      const fields = { public_id: publicId, overwrite: "false", timestamp: "1700000000", allowed_formats: "png,jpg,jpeg,webp,gif,avif,bmp" }
      return { ...fields, api_key: "12345", signature: await signature(fields, secretKey, "SHA-256") }
    }
    if (action === "recover") throw Error("Remote resource conflict: existing asset does not match upload task")
    throw Error("unexpected")
  }) as Bridge
  const p2 = cloudinary(call2, async () => { throw new ResourceConflict("Already exists") })
  await assert.rejects(
    () => p2.upload(inst, { file, id: taskId, signal: new AbortController().signal, progress: () => {} }),
    err => !(err instanceof TemporaryFailure) && /conflict/i.test(String(err))
  )

  // Case 3: Server-side recover verifies bytes & mime via mocked fetch
  const origFetch = globalThis.fetch
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      resource_type: "image", type: "upload", public_id: publicId, asset_id: "b".repeat(32),
      width: 100, height: 50, bytes: 12, version: 10, format: "png",
      secure_url: `https://res.cloudinary.com/demo/image/upload/v10/${publicId}.png`
    }), { status: 200 })) as typeof fetch
    const okAsset = await server.recover(inst.config, { id: taskId, bytes: 12, mime: "image/png" }, { apiSecret: secretKey })
    assert.equal(okAsset?.remoteId, publicId)
    await assert.rejects(() => server.recover(inst.config, { id: taskId, bytes: 999, mime: "image/png" }, { apiSecret: secretKey }), /conflict/i)

    globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch
    assert.equal(await server.recover(inst.config, { id: taskId, bytes: 12, mime: "image/png" }, { apiSecret: secretKey }), null)
  } finally {
    globalThis.fetch = origFetch
  }
})

test("SemVer comparison and GitHub Releases filtering ignore drafts and prereleases", () => {
  assert.equal(compareSemver("0.10.0", "0.2.0"), 1)
  assert.equal(compareSemver("v0.2.0", "0.2.0"), 0)
  assert.equal(compareSemver("0.1.1", "0.2.0"), -1)

  const info = pickLatestStableRelease([
    { tag_name: "v0.3.0-rc.1", prerelease: true, draft: false },
    { tag_name: "v0.4.0", prerelease: false, draft: true },
    { tag_name: "v0.1.1", prerelease: false, draft: false, html_url: "https://example/011" },
    {
      tag_name: "v0.2.1", prerelease: false, draft: false, html_url: "https://example/021",
      body: "Bug fixes", published_at: "2026-12-07T00:00:00Z",
      assets: [{ name: "trilium-imagehost-v0.2.1.zip", browser_download_url: "https://example/021.zip" }]
    }
  ], "0.2.0", 2)
  assert.equal(info.latestVersion, "0.2.1")
  assert.equal(info.updateAvailable, true)
  assert.equal(info.downloadUrl, "https://example/021.zip")
  assert.equal(info.releaseNotes, "Bug fixes")
})
