export interface CredentialStore { read(alias: string): string | undefined }
export const environment: CredentialStore = {
  read(alias) {
    if (!alias) return undefined
    if (!/^[A-Z][A-Z0-9_]{0,39}$/.test(alias)) throw Error("Invalid credential alias")
    return process.env["TRILIUM_IMAGEHOST_SECRET_" + alias] || undefined
  }
}
export function resolveSecret(labelSecret: string | undefined, alias: string | undefined, store: CredentialStore = environment): string | undefined {
  const direct = labelSecret?.trim()
  if (direct) return direct
  return alias ? store.read(alias) : undefined
}
const processKeyBytes = crypto.getRandomValues(new Uint8Array(32))
let hmacKeyPromise: Promise<CryptoKey> | null = null
function hmacKey() {
  return hmacKeyPromise ??= crypto.subtle.importKey("raw", processKeyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
}
export async function computeFingerprint(parts: unknown): Promise<string> {
  const key = await hmacKey()
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(JSON.stringify(parts)))
  return Buffer.from(sig).toString("hex")
}
