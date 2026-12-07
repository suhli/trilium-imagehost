import "./build.mjs"
import { readFile,mkdir,writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { zipSync,strToU8 } from "fflate"
import { tree } from "../packaging/tree.mjs"
import { archive,name,version } from "./paths.mjs"
const root=tree(await readFile("dist/frontend.js","utf8"),await readFile("dist/backend.js","utf8"),version)
const entries={}
function visit(n,dir,path,index) {
  const type=n.type ?? "text"
  const meta={noteId:n.id,notePath:[...path,n.id],title:n.title,type,mime:n.mime ?? "text/html",isClone:false,isExpanded:n===root,notePosition:(index+1)*10,prefix:null,
    attributes:(n.attrs ?? []).map((a,i)=>({...a,isInheritable:false,position:(i+1)*10}))}
  if(type==="text")meta.format="html"
  if(n.file){meta.dataFileName=n.file;entries[dir+n.file]=strToU8(n.body)}
  if(n.children){
    meta.dirFileName=n.title
    const prefix=dir+n.title+"/"
    entries[prefix]=new Uint8Array()
    meta.children=n.children.map((child,i)=>visit(child,prefix,meta.notePath,i))
  }
  return meta
}
const meta={formatVersion:2,appVersion:"0.108.0",files:[visit(root,"",[],0)]}
// The streaming importer must see metadata first and parent entries before children.
const bytes=zipSync({"!!!meta.json":strToU8(JSON.stringify(meta,null,2)),...entries},{level:9,mtime:new Date(2000,0,1)})
await mkdir("release",{recursive:true})
await writeFile(archive,bytes)
await writeFile(archive+".sha256",createHash("sha256").update(bytes).digest("hex")+"  "+name+"\n")
console.log(archive,bytes.length+" bytes")
