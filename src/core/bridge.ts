import type { Asset, Config, Instance, Page, Picture, Settings, UpgradeOverview, UpgradeResult, UsageMetric } from "./models"
import type { ReleaseInfo } from "./version"
export interface InstanceInput {
  id: string
  noteId?: string
  name: string
  providerId: string
  config: Config
  secrets?: Config
  clearSecrets?: string[]
  revision: number
  fingerprint?: string
}
export interface Query { search: string; instance: string; oldest: boolean; offset: number }
export interface RecoverRequest { instanceId: string; id: string; bytes: number; mime: string }
export interface AppState {
  instances: Instance[]
  settings: Settings
  appVersion: string
  schemaVersion: number
  migrationWarnings?: string[]
  upgradeAvailableInTree?: boolean
}
export interface Actions {
  state: [null, AppState]
  settings: [Settings, Settings]
  saveInstance: [InstanceInput, Instance]
  archive: [{ id: string; noteId?: string; revision: number; fingerprint?: string }, void]
  credential: [string, boolean]
  test: [string, void]
  sign: [{ instanceId: string; id: string }, unknown]
  recover: [RecoverRequest, Asset | null]
  remember: [Picture, Picture]
  duplicate: [{ instanceId: string; hash: string; recipe: string }, Picture | null]
  history: [Query, { items: Picture[]; total: number }]
  forget: [string, void]
  remove: [string, void]
  list: [{ instanceId: string; cursor?: string }, Page<Asset>]
  usage: [string, UsageMetric[]]
  checkUpdate: [null, ReleaseInfo]
  upgradeScan: [null, UpgradeOverview]
  upgradeRun: [{ targetRootNoteId: string }, UpgradeResult]
  upgradeRollback: [{ backupNoteId: string }, { restoredVersion: string; restoredSchema: number }]
  upgradeCleanup: [{ confirmRootNoteId: string }, void]
}
export type Bridge = <K extends keyof Actions>(action: K, payload: Actions[K][0]) => Promise<Actions[K][1]>
