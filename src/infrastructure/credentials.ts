export interface CredentialStore { read(alias: string): string | undefined }
export const environment: CredentialStore = {
  read(alias) {
    if (!alias) return undefined
    if (!/^[A-Z][A-Z0-9_]{0,39}$/.test(alias)) throw Error("Invalid credential alias")
    return process.env["TRILIUM_IMAGEHOST_SECRET_" + alias] || undefined
  }
}
export function resolveSecret(labelSecret: string | undefined, alias: string | undefined): string | undefined {
  const direct = labelSecret?.trim()
  if (direct) return direct
  return alias ? environment.read(alias) : undefined
}
