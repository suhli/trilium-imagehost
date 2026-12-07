import {mount} from "../src/frontend/app"
import {defaults,uuid,Registry,type ImageHostProvider,type Picture,type Instance} from "../src/core/models"
import {APP_VERSION,DATA_SCHEMA_VERSION} from "../src/core/version"
import type {Actions,Bridge} from "../src/core/bridge"
const id=uuid()
let settings={...defaults,defaultId:id}
const instances:Instance[]=[{id,noteId:"dev-inst-1",providerId:"mock",name:"Development",config:{},archived:false,revision:1,fingerprint:"dev-fp-1",hasSecret:false}]
let pictures:Picture[]=[]
const handlers:{[K in keyof Actions]:(v:Actions[K][0])=>Actions[K][1]}={
  state:()=>({settings,instances,appVersion:APP_VERSION,schemaVersion:DATA_SCHEMA_VERSION}),
  settings:s=>settings={...s,revision:s.revision+1},
  saveInstance:p=>{const i:Instance={id:p.id,noteId:p.noteId || "dev-"+p.id.slice(0,6),providerId:p.providerId,name:p.name,config:p.config,revision:p.revision+1,archived:false,fingerprint:"dev-fp-"+(p.revision+1),hasSecret:Boolean(p.secrets && Object.keys(p.secrets).length)};const old=instances.findIndex(v=>v.id===i.id);if(old<0)instances.push(i);else instances[old]=i;return i},
  archive:p=>{instances.find(i=>i.id===p.id)!.archived=true},
  history:q=>{const rows=pictures.filter(p=>(!q.instance || p.instanceId===q.instance) && p.filename.toLowerCase().includes(q.search.toLowerCase()));if(!q.oldest)rows.reverse();return {total:rows.length,items:rows.slice(q.offset,q.offset+40)}},
  duplicate:q=>pictures.find(p=>p.hash===q.hash && p.recipe===q.recipe && p.instanceId===q.instanceId) || null,
  remember:p=>{pictures.push(p);return p},forget:id=>{pictures=pictures.filter(p=>p.id!==id)},
  remove:id=>{pictures=pictures.filter(p=>p.id!==id)},sign:()=>({}),recover:()=>null,credential:()=>true,test:()=>{},
  list:()=>({items:pictures}),usage:()=>[{id:"count",label:"Images",used:pictures.length,limit:100,unit:"images"}],
  checkUpdate:()=>({currentVersion:APP_VERSION,schemaVersion:DATA_SCHEMA_VERSION,latestVersion:APP_VERSION,updateAvailable:false,releaseUrl:"https://github.com/suhli/trilium-imagehost/releases",downloadUrl:"",releaseNotes:"Local development mock.",publishedAt:""}),
  upgradeScan:()=>({currentAppVersion:APP_VERSION,currentSchemaVersion:DATA_SCHEMA_VERSION,currentRootNoteId:"dev-root",currentDashboardNoteId:"dev-dash",currentDataNoteId:"dev-data",isFreshImport:false,candidates:[],backups:[]}),
  upgradeRun:()=>{throw Error("Upgrade unavailable in mock dev mode")},
  upgradeRollback:()=>{throw Error("Rollback unavailable in mock dev mode")},
  upgradeCleanup:()=>{throw Error("Cleanup unavailable in mock dev mode")}
}
const call:Bridge=async(k,p)=>handlers[k](p)
const urls=new Set<string>()
const mock:ImageHostProvider={id:"mock",name:"Development provider",fields:[],validate:()=>{},capabilities:{upload:true,delete:true,list:true,usage:true,uploadProgress:true,cancellation:true},
  async upload(_i,{file,id,progress,signal}){
    for(let i=0;i<5;i++){signal.throwIfAborted();await new Promise(r=>setTimeout(r,100));progress((i+1)/5)}
    signal.throwIfAborted()
    const url=URL.createObjectURL(file);urls.add(url)
    const img=new Image();img.src=url;await img.decode()
    return {remoteId:id,url,width:img.width,height:img.height,bytes:file.size,mime:file.type,metadata:{}}
  },parseResult(){throw Error("No external response in development")},test:i=>call("test",i.id),usage:i=>call("usage",i.id),list:i=>call("list",{instanceId:i.id}),remove:(_i,p)=>call("remove",p.id)}
const dispose=mount(document.getElementById("app")!,{call,registry:new Registry(mock)})
window.addEventListener("pagehide",()=>{dispose();for(const url of urls)URL.revokeObjectURL(url)},{once:true})
