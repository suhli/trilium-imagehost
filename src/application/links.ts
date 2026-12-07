import type { Format, Picture } from "../core/models"
export function link(p: Pick<Picture,"url"|"filename">,format: Format) {
  const url = new URL(p.url)
  if (!["https:","http:","blob:"].includes(url.protocol)) throw Error("Unsupported URL")
  const escape = (s: string) => s.replace(/&/g,"&amp;").replace(/"/g,"&quot;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
  switch (format) {
    case "HTML": return '<img src="'+escape(url.href)+'" alt="'+escape(p.filename)+'">'
    case "Markdown": return "!["+p.filename.replace(/[\\\[\]]/g,"\\$&").replace(/[\r\n]/g," ")+"](<"+url.href.replace(/>/g,"%3E")+">)"
    case "BBCode": return "[img]"+url.href.replace(/\]/g,"%5D")+"[/img]"
    default: return url.href
  }
}
