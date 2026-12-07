import { build } from "esbuild"
import { version } from "./paths.mjs"
const common = {
  bundle:true,target:"es2022",charset:"utf8",legalComments:"none",minify:true,
  define:{"process.env.NODE_ENV":'"production"',"__IMAGEHOST_VERSION__":JSON.stringify(version)}
}
await Promise.all([
  build({...common,entryPoints:["src/frontend/entry.ts"],outfile:"dist/frontend.js",format:"iife",platform:"browser",loader:{".css":"text"}}),
  build({...common,entryPoints:["src/backend/service.ts"],outfile:"dist/backend.js",format:"cjs",platform:"node"})
])
