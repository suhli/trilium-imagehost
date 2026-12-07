export interface CredentialStore { read(alias: string): string | undefined }
export const environment: CredentialStore = {
  read(alias) {
    if (!/^[A-Z][A-Z0-9_]{0,39}$/.test(alias)) throw Error("Invalid credential alias")
    return process.env["TRILIUM_IMAGEHOST_SECRET_" + alias] || undefined
  }
}
