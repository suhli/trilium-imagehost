import {readFile} from "node:fs/promises"
export const {version}=JSON.parse(await readFile(new URL("../package.json",import.meta.url),"utf8"))
export const name="trilium-imagehost-v"+version+".zip"
export const archive="release/"+name
