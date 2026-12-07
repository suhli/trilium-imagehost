declare const __IMAGEHOST_VERSION__: string | undefined
export const APP_ID = "trilium-imagehost"
export const APP_REPO = "suhli/trilium-imagehost"
export const APP_VERSION = typeof __IMAGEHOST_VERSION__ === "string" ? __IMAGEHOST_VERSION__ : "0.2.0"
export const DATA_SCHEMA_VERSION = 2

export function parseSemver(input: string): readonly [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(input.trim())
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])] as const
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a), pb = parseSemver(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1
  }
  return 0
}

export interface GitHubReleaseAsset {
  name?: string
  browser_download_url?: string
}

export interface GitHubReleaseRow {
  tag_name?: string
  draft?: boolean
  prerelease?: boolean
  html_url?: string
  body?: string
  published_at?: string
  assets?: GitHubReleaseAsset[]
}

export interface ReleaseInfo {
  currentVersion: string
  schemaVersion: number
  latestVersion: string
  updateAvailable: boolean
  releaseUrl: string
  downloadUrl: string
  releaseNotes: string
  publishedAt: string
}

export function pickLatestStableRelease(releases: unknown, currentVersion = APP_VERSION, schemaVersion = DATA_SCHEMA_VERSION): ReleaseInfo {
  if (!Array.isArray(releases)) throw Error("Invalid releases payload")
  let best: { row: GitHubReleaseRow; version: string } | null = null
  for (const item of releases) {
    if (!item || typeof item !== "object") continue
    const row = item as GitHubReleaseRow
    if (row.draft || row.prerelease || typeof row.tag_name !== "string") continue
    const parsed = parseSemver(row.tag_name)
    if (!parsed) continue
    const version = parsed.join(".")
    if (!best || compareSemver(version, best.version) > 0) best = { row, version }
  }
  if (!best) {
    return {
      currentVersion, schemaVersion, latestVersion: currentVersion, updateAvailable: false,
      releaseUrl: `https://github.com/${APP_REPO}/releases`, downloadUrl: "", releaseNotes: "", publishedAt: ""
    }
  }
  const zipAsset = best.row.assets?.find(a => typeof a.name === "string" && a.name.endsWith(".zip") && typeof a.browser_download_url === "string")
  return {
    currentVersion,
    schemaVersion,
    latestVersion: best.version,
    updateAvailable: compareSemver(best.version, currentVersion) > 0,
    releaseUrl: typeof best.row.html_url === "string" ? best.row.html_url : `https://github.com/${APP_REPO}/releases`,
    downloadUrl: zipAsset?.browser_download_url ?? "",
    releaseNotes: typeof best.row.body === "string" ? best.row.body : "",
    publishedAt: typeof best.row.published_at === "string" ? best.row.published_at : ""
  }
}
