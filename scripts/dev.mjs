import {context} from "esbuild"
import {mkdir,copyFile} from "node:fs/promises"
await mkdir(".tmp/dev",{recursive:true})
await copyFile("dev/index.html",".tmp/dev/index.html")
const ctx=await context({entryPoints:["dev/entry.ts"],outfile:".tmp/dev/dev.js",bundle:true,loader:{".css":"text"}})
await ctx.watch()
const {port}=await ctx.serve({servedir:".tmp/dev",host:"127.0.0.1",port:4173})
console.log("ImageHost dev · http://127.0.0.1:"+port)
