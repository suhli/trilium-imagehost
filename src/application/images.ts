import type { Processing } from "../core/models"
const formats: Record<string,string> = {jpg:"jpeg",jpeg:"jpeg",png:"png",gif:"gif",bmp:"bmp",webp:"webp",avif:"avif"}
export function candidate(file: File) {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? ""
  return file.type ? Object.values(formats).includes(file.type.replace(/^image\//,"")) && file.type.startsWith("image/") : Object.hasOwn(formats,ext)
}
function chars(view: Uint8Array,start: number,n: number) { return String.fromCharCode(...view.subarray(start,start+n)) }
function detect(bytes: Uint8Array) {
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpeg"
  if (bytes[0] === 137 && chars(bytes,1,7) === "PNG\r\n\x1a\n") return "png"
  if (/^GIF8[79]a$/.test(chars(bytes,0,6))) return "gif"
  if (chars(bytes,0,4)==="RIFF" && chars(bytes,8,4)==="WEBP") return "webp"
  if (chars(bytes,0,2)==="BM") return "bmp"
  if (chars(bytes,4,4)==="ftyp" && /avif|avis/.test(chars(bytes,8,48))) return "avif"
  throw Error("Unsupported image contents")
}
function animated(bytes: Uint8Array,format: string) {
  if (format === "gif" || format === "avif") return true
  if (format === "webp") return chars(bytes,12,4) === "VP8X" && Boolean(bytes[20] & 2)
  if (format !== "png") return false
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  for (let i=8;i+12<=bytes.length;) {
    const tag = chars(bytes,i+4,4)
    if (tag==="acTL") return true
    if (tag==="IDAT") return false
    i += 12 + view.getUint32(i)
  }
  return true
}
export async function prepare(source: File, s: Processing, signal: AbortSignal) {
  const bytes = new Uint8Array(await source.arrayBuffer())
  signal.throwIfAborted()
  const format = detect(bytes)
  const mime = "image/"+format
  let file = source.type === mime ? source : new File([source],source.name,{type:mime})
  const recipe = JSON.stringify([1,s.compress,s.webp,s.maxSide,s.quality])
  let hash = ""
  if (s.dedup) {
    if (!crypto.subtle) throw Error("SHA-256 requires HTTPS or localhost")
    hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),v => v.toString(16).padStart(2,"0")).join("")
  }
  if ((s.compress || s.webp || s.maxSide) && !animated(bytes,format)) {
    const url = URL.createObjectURL(file)
    try {
      const image = new Image()
      image.src = url
      await image.decode()
      signal.throwIfAborted()
      const scale = Math.min(1,(s.maxSide || Infinity) / Math.max(image.width,image.height))
      if (scale<1 || s.webp || s.compress) {
        const canvas = document.createElement("canvas")
        canvas.width = Math.max(1,Math.round(image.width*scale))
        canvas.height = Math.max(1,Math.round(image.height*scale))
        const ctx = canvas.getContext("2d")
        if (!ctx) throw Error("Image conversion unavailable")
        ctx.drawImage(image,0,0,canvas.width,canvas.height)
        const target = s.webp ? "image/webp" : format==="jpeg" ? mime : "image/png"
        const blob = await new Promise<Blob>((ok,fail) => canvas.toBlob(b => b ? ok(b) : fail(Error("Image conversion failed")),target,s.quality))
        if (s.webp && blob.type!==target) throw Error("WebP conversion unavailable")
        if (scale<1 || s.webp || blob.size < file.size) file = new File([blob],source.name.replace(/\.[^.]*$/,"")+"."+blob.type.split("/")[1],{type:blob.type})
      }
    } finally { URL.revokeObjectURL(url) }
  }
  return {file,hash,recipe}
}
export function dropped(data: DataTransfer,onError: (e: unknown)=>void) {
  // Capture entries while the drop event's data store is still readable.
  const items = Array.from(data.items).filter(i => i.kind==="file").map(i => ({entry:i.webkitGetAsEntry?.(),file:i.getAsFile()}))
  const fallback = Array.from(data.files)
  async function walk(entry: FileSystemEntry,files: File[]) {
    try {
      if (entry.isFile) files.push(await new Promise<File>((ok,fail) => (entry as FileSystemFileEntry).file(ok,fail)))
      else {
        const reader = (entry as FileSystemDirectoryEntry).createReader()
        for (;;) {
          const batch = await new Promise<FileSystemEntry[]>((ok,fail) => reader.readEntries(ok,fail))
          if (!batch.length) break
          for (const child of batch) await walk(child,files)
        }
      }
    } catch (e) { onError(e) }
  }
  return (async () => {
    if (!items.length) return fallback
    const files: File[] = []
    for (const i of items) {
      if (i.entry) await walk(i.entry,files)
      else if (i.file) files.push(i.file)
    }
    return files
  })()
}
