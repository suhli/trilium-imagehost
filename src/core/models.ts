export type Localized = readonly [en: string, zh: string]
export type Config = Record<string, string>
export type InstanceIssueCode = "INVALID_CONFIG" | "UNKNOWN_PROVIDER" | "IDENTITY_MISMATCH" | "DUPLICATE_ID" | "MISSING_ID"
export interface InstanceIssue {
  code: InstanceIssueCode
  message: string
  expectedIdentity?: Config
  actualIdentity?: Config
}
export interface Instance {
  id: string
  noteId?: string
  providerId: string
  name: string
  config: Config
  archived: boolean
  revision: number
  fingerprint?: string
  hasSecret?: boolean
  issues?: InstanceIssue[]
}
export interface UpgradeCandidate {
  rootNoteId: string
  rootTitle: string
  dashboardNoteId: string
  runtimeNoteId: string
  dataNoteId: string
  appVersion: string
  schemaVersion: number
  instanceCount: number
  historyCount: number
  canUpgrade: boolean
  reason?: string
}
export interface BackupInfo {
  noteId: string
  title: string
  fromVersion: string
  fromSchema: number
  createdAt: string
  targetRootNoteId: string
}
export interface UpgradeOverview {
  currentAppVersion: string
  currentSchemaVersion: number
  currentRootNoteId: string
  currentDashboardNoteId: string
  currentDataNoteId: string
  isFreshImport: boolean
  candidates: UpgradeCandidate[]
  backups: BackupInfo[]
}
export interface UpgradeResult {
  targetRootNoteId: string
  targetDashboardNoteId: string
  targetDataNoteId: string
  fromVersion: string
  toVersion: string
  fromSchema: number
  toSchema: number
  backupNoteId: string
  migratedInstances: number
  warnings: string[]
  verified: boolean
}
export interface UsageMetric {
  id: string
  label: string
  used: number
  limit?: number
  unit: string
  resetAt?: string
  description?: string
}
export interface Asset {
  remoteId: string
  url: string
  width: number
  height: number
  bytes: number
  mime: string
  metadata: Record<string, string | number>
}
export interface Picture extends Asset {
  id: string
  providerId: string
  instanceId: string
  filename: string
  uploadedAt: string
  hash: string
  recipe: string
}
export interface Processing {
  compress: boolean
  webp: boolean
  maxSide: number
  quality: number
  dedup: boolean
}
export type Format = "URL" | "Markdown" | "HTML" | "BBCode"
export interface Settings extends Processing {
  revision: number
  defaultId: string
  concurrency: number
  format: Format
  autoCopy: boolean
  previews: boolean
  language: "auto" | "en" | "zh"
}
export const defaults: Settings = {
  revision: 0, defaultId: "", concurrency: 3, compress: false, webp: false,
  maxSide: 0, quality: 0.85, dedup: false, format: "URL", autoCopy: false,
  previews: true, language: "auto"
}
export interface Field {
  key: string
  label: Localized
  pattern: string
  optional?: boolean
  placeholder?: string
  identity?: boolean
  secret?: boolean
  aliases?: readonly string[]
}
export interface Definition {
  id: string
  name: string
  capabilities: Readonly<Record<"upload" | "delete" | "list" | "usage" | "uploadProgress" | "cancellation", boolean>>
  fields: readonly Field[]
  validate(config: Config): void
}
export interface UploadInput {
  file: File
  id: string
  signal: AbortSignal
  progress: (fraction: number) => void
}
export interface Page<T> { items: T[]; next?: string }
export interface ImageHostProvider extends Definition {
  test(instance: Instance): Promise<void>
  upload(instance: Instance, input: UploadInput): Promise<Asset>
  parseResult(instance: Instance, raw: unknown): Asset
  remove?(instance: Instance, picture: Picture): Promise<void>
  list?(instance: Instance, cursor?: string): Promise<Page<Asset>>
  usage?(instance: Instance): Promise<UsageMetric[]>
}
export class Registry<T extends Definition> {
  readonly all: readonly T[]
  constructor(...providers: T[]) {
    if (new Set(providers.map(p => p.id)).size !== providers.length) throw Error("Duplicate provider")
    this.all = providers
  }
  get(id: string): T {
    const provider = this.all.find(p => p.id === id)
    if (!provider) throw Error("Unknown provider")
    return provider
  }
}
export class TemporaryFailure extends Error {}
export const isUUID = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s)
export function uuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("")
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-")
}
