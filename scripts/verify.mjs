import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { unzipSync,strFromU8 } from "fflate"
import { archive,name } from "./paths.mjs"
const bytes=await readFile(archive)
assert.equal((await readFile(archive+".sha256","utf8")).trim(),createHash("sha256").update(bytes).digest("hex")+"  "+name)
const entries=unzipSync(bytes)
assert.equal(Object.keys(entries)[0],"!!!meta.json")
const meta=JSON.parse(strFromU8(entries["!!!meta.json"]))
assert.equal(meta.formatVersion,2)
assert.equal(meta.appVersion,"0.108.0")
assert.equal(meta.files.length,1)
const seen=new Set(["!!!meta.json"]), notes=new Map(), relations=[]
function visit(n,prefix,path) {
  assert.match(n.noteId,/^[a-zA-Z0-9]{12}$/)
  assert(!notes.has(n.noteId))
  notes.set(n.noteId,n)
  assert.deepEqual(n.notePath,[...path,n.noteId])
  assert.equal(typeof n.notePosition,"number")
  for(const attr of n.attributes) if(attr.type==="relation")relations.push(attr)
  if(n.dataFileName){assert(entries[prefix+n.dataFileName]);seen.add(prefix+n.dataFileName)}
  if(n.dirFileName){
    prefix+=n.dirFileName+"/";assert(entries[prefix]);seen.add(prefix)
    n.children.forEach(c=>visit(c,prefix,n.notePath))
  }
}
visit(meta.files[0],"",[])
assert.deepEqual([...seen].sort(),Object.keys(entries).sort())
for(const attr of relations)assert(notes.has(attr.value))
const find=title=>[...notes.values()].find(n=>n.title===title)
assert.equal(find("Dashboard").type,"render")
assert.equal(find("Dashboard").attributes[0].value,find("HTML").noteId)
assert.equal(find("HTML").children[0].mime,"application/javascript;env=frontend")
assert.equal(find("Frontend").children[0].mime,"application/javascript;env=backend")
assert.equal(find("ImageHostService").attributes[0].value,find("Data").noteId)
assert.deepEqual(find("Data").children.map(c=>c.attributes[0].value),["settings","instances","history"])
assert.equal(Object.keys(entries).filter(p=>p.endsWith(".js")).length,2)
assert.deepEqual(Object.keys(entries).filter(p=>!p.endsWith("/") && p!=="!!!meta.json").map(p=>p.split("/").pop()).sort(),["Dashboard.render","Frontend.js","HTML.html","History.html","ImageHostService.js","Instances.html","Settings.json"].sort())
for(const [file,source] of [["Frontend.js","frontend"],["ImageHostService.js","backend"]]){
  const key=Object.keys(entries).find(p=>p.endsWith("/"+file))
  assert.equal(strFromU8(entries[key]),await readFile("dist/"+source+".js","utf8"))
  if(source==="frontend")assert(!strFromU8(entries[key]).includes("TRILIUM_IMAGEHOST_SECRET_"))
}
console.log("Verified archive, checksum, note paths, roles, script bytes and remappable relations.")
