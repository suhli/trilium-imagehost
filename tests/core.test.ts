import test from "node:test"
import assert from "node:assert/strict"
import { setTimeout as wait } from "node:timers/promises"
import { Registry,TemporaryFailure,defaults,type Picture } from "../src/core/models"
import { definition,usageMetrics,parseAsset } from "../src/providers/cloudinary/definition"
import { server,signature } from "../src/providers/cloudinary/server"
import { Queue } from "../src/application/queue"
import { PRIMARY_INSTANCE_ID,Repository,encode,decode,writeInstanceLabels, type Note } from "../src/infrastructure/persistence"

test("registry rejects duplicate and missing types; schema rejects unknown fields",()=>{
  assert.equal(new Registry(definition).get("cloudinary"),definition)
  assert.throws(()=>new Registry(definition,definition))
  assert.throws(()=>new Registry().get("missing"))
  const cfg={cloud:"account",apiKey:"12345",credential:"PERSONAL",folder:"albums/team"}
  definition.validate(cfg)
  definition.validate({cloud:"account",apiKey:"12345",credential:"",folder:""})
  assert.throws(()=>definition.validate({...cfg,folder:"../escape"}))
  assert.throws(()=>definition.validate({...cfg,extra:"unexpected"}))
  assert.throws(()=>definition.validate({...cfg,apiSecret:"never-in-public-config"}))
})
test("sorted Cloudinary authentication signature matches known digests",async()=>{
  const p={timestamp:"1315060510",public_id:"sample_image",eager:"w_400,h_300,c_pad|w_260,h_200,c_crop"}
  assert.equal(await signature(p,"abcd"),"cc927e1290f9e3ae4c1a741eda21a4630b4ce80f9ce0bc0296337d25cf40f91e")
  assert.equal(await signature(p,"abcd","SHA-1"),"bfd09f95f331f558cbd1320e67aa8d488770583e")
})
test("provider validates delivery origin, type and server-side upload receipt with label priority and env fallback",async()=>{
  const config={cloud:"example",apiKey:"12345",credential:"UNIT",folder:"work"}
  const id="10000000-0000-4000-8000-000000000000"
  const public_id="work/"+id
  const envKey=crypto.randomUUID()
  const labelKey=crypto.randomUUID()
  process.env.TRILIUM_IMAGEHOST_SECRET_UNIT=envKey
  try {
    // Env fallback works when no label secret is passed
    assert.equal(server.credential(config),true)
    const rawEnv={resource_type:"image",type:"upload",public_id,asset_id:"a".repeat(32),width:20,height:10,bytes:100,version:123,format:"png",
      secure_url:"https://res.cloudinary.com/example/image/upload/v123/"+public_id+".png",signature:await signature({public_id,version:"123"},envKey,"SHA-1")}
    const asset=parseAsset(config,rawEnv,true)
    const p={...asset,id} as Picture
    assert.equal((await server.verify(config,p)).metadata.signature,undefined)
    await assert.rejects(()=>server.verify(config,{...p,metadata:{...p.metadata,version:124}}))
    assert.throws(()=>parseAsset(config,{...rawEnv,format:"svg"},false))
    assert.throws(()=>parseAsset(config,{...rawEnv,secure_url:"https://other.example/p.png"},true))
    // Label #apiSecret takes priority over env var
    const rawLabel={...rawEnv,signature:await signature({public_id,version:"123"},labelKey,"SHA-256")}
    const pLabel={...parseAsset(config,rawLabel,true),id} as Picture
    assert.equal((await server.verify(config,pLabel,{apiSecret:labelKey})).metadata.signature,undefined)
    await assert.rejects(()=>server.verify(config,p,{apiSecret:labelKey}))
    assert.equal(server.credential({...config,credential:""},{apiSecret:labelKey}),true)
    assert.equal(server.credential({...config,credential:""}),false)
  } finally {delete process.env.TRILIUM_IMAGEHOST_SECRET_UNIT}
})
test("usage keeps independent units, zero and missing caps",()=>{
  assert.deepEqual(usageMetrics({credits:{usage:2,limit:10},storage:{usage:0},bandwidth:null}).map(m=>[m.unit,m.used,m.limit]),[["credits",2,10],["bytes",0,undefined]])
})
test("queue limits concurrency, cancels a pending item and drains a batch once",async()=>{
  let active=0,peak=0
  const batches:number[][]=[]
  const queue=new Queue<number,number>(async j=>{
    active++;peak=Math.max(peak,active);await wait(10);active--;return j.input
  },()=>{},out=>batches.push(out),2)
  queue.add([1,2,3,4]);queue.cancel(queue.jobs[3])
  await until(()=>batches.length===1)
  assert.equal(peak,2);assert.deepEqual(batches,[[1,2,3]])
  assert.deepEqual(queue.jobs.map(j=>j.status),["done","done","done","cancelled"])
  queue.clear();assert.equal(queue.jobs.length,1)
})
async function until(ok:()=>boolean) {
  for(let i=0;i<150;i++){if(ok())return;await wait(5)}
  assert.fail("Timed out waiting for expected state")
}
test("bounded backoff, permanent failures and explicit retry",async()=>{
  let fixed=false
  const q=new Queue<string,string>(async j=>{
    if(!fixed)throw j.input==="network"?new TemporaryFailure("Network"):Error("HTTP 401")
    return j.input
  },()=>{},()=>{},3,1)
  q.add(["network","auth"])
  await until(()=>q.jobs.every(j=>j.status==="failed"))
  assert.deepEqual(q.jobs.map(j=>j.attempts),[3,1])
  fixed=true;q.jobs.forEach(j=>q.retry(j));await until(()=>q.jobs.every(j=>j.status==="done"))
})
test("cancelling during backoff clears scheduled retry",async()=>{
  const q=new Queue<number,number>(async()=>{throw new TemporaryFailure("retry")},()=>{},()=>{},1,10)
  q.add([1]);await until(()=>q.jobs[0].status==="backoff");q.cancel(q.jobs[0]);await wait(22)
  assert.equal(q.jobs[0].status,"cancelled");assert.equal(q.jobs[0].attempts,1);q.dispose()
})
test("v1 records round-trip and newer schemas are refused",()=>{
  const p={id:"1",filename:"山.png",metadata:{version:12},hash:""}
  assert.deepEqual(decode(JSON.stringify(encode(p))),p)
  assert.throws(()=>decode('{"schema":2,"value":{}}'))
})
test("separate history rows support idempotency, search and instance-scoped dedup",()=>{
  const notes=new Map<string,Note>()
  function note(title:string,value:object={},children:Note[]=[]):Note {
    let body=JSON.stringify(value)
    const labels=new Map<string,string>()
    const n:Note={title,noteId:crypto.randomUUID(),getChildNotes:()=>children,getContent:()=>body,setContent:s=>{body=s},getRelationTarget:()=>null,
      setLabel:(k,v)=>{labels.set(k,v)},getOwnedLabelValue:k=>labels.get(k) ?? null,deleteNote:()=>{}}
    notes.set(n.noteId,n);return n
  }
  const children=["settings","instances","history"].map(role=>{const n=note(role,encode({}));n.setLabel("imageHostRole",role);return n})
  const root=note("Data",{},children);root.setLabel("imageHostSchema","1")
  const current=note("Service");current.getRelationTarget=()=>root
  const db=new Repository({currentNote:current,transactional:f=>f(),createDataNote:(parent,title,v)=>{const n=note(title,v);notes.get(parent)!.getChildNotes().push(n);return {note:n}}})
  assert.deepEqual(db.settings(),defaults)
  const p={id:crypto.randomUUID(),instanceId:crypto.randomUUID(),filename:"山.png",uploadedAt:new Date().toISOString(),hash:"a".repeat(64),recipe:"original"} as Picture
  db.saveHistory(p);db.saveHistory(p);db.saveHistory({...p,id:crypto.randomUUID(),filename:"other.png",instanceId:"different"})
  assert.equal(db.history.getChildNotes().length,2)
  assert.deepEqual(db.page({search:"山",instance:"",oldest:false,offset:0}).items,[p])
  assert.deepEqual(db.duplicate(p.instanceId,p.hash,p.recipe),p)
  assert.equal(db.duplicate(p.instanceId,p.hash,"webp"),null)
})
test("hashtags on Data/Settings or ImageHost root drive primary instance and secrets stay out of public config",()=>{
  function makeNote(title:string,value:object={},children:Note[]=[],parents:Note[]=[]):Note {
    let body=JSON.stringify(value)
    const labels=new Map<string,string>()
    return {title,noteId:crypto.randomUUID(),parents,getChildNotes:()=>children,getParentNotes:()=>parents,getContent:()=>body,setContent:s=>{body=s},
      getRelationTarget:()=>null,setLabel:(k,v)=>{labels.set(k,v)},removeLabel:k=>{labels.delete(k)},getOwnedLabelValue:k=>labels.get(k) ?? null,deleteNote:()=>{}}
  }
  const ihRoot=makeNote("ImageHost")
  const settingsNote=makeNote("Settings",encode({}));settingsNote.setLabel("imageHostRole","settings")
  const instancesNote=makeNote("Instances",{});instancesNote.setLabel("imageHostRole","instances")
  const historyNote=makeNote("History",{});historyNote.setLabel("imageHostRole","history")
  const dataRoot=makeNote("Data",{},[settingsNote,instancesNote,historyNote],[ihRoot]);dataRoot.setLabel("imageHostSchema","1")
  const current=makeNote("Service");current.getRelationTarget=()=>dataRoot
  const db=new Repository({currentNote:current,transactional:f=>f(),createDataNote:()=>{throw Error("unused")}})
  const lookup=(id:string)=>id==="cloudinary"?definition:undefined

  // Case 1: User adds hashtags manually on ImageHost root note (including aliases #cloudName & #key)
  ihRoot.setLabel("provider","cloudinary")
  ihRoot.setLabel("cloudName","root-cloud")
  ihRoot.setLabel("key","987654")
  ihRoot.setLabel("apiSecret","root-secret")
  const fromRoot=db.resolve(PRIMARY_INSTANCE_ID,lookup)
  assert.equal(fromRoot.instance.providerId,"cloudinary")
  assert.deepEqual(fromRoot.instance.config,{cloud:"root-cloud",apiKey:"987654",credential:"",folder:""})
  assert.equal("apiSecret" in fromRoot.instance.config,false)
  assert.equal(fromRoot.secrets.apiSecret,"root-secret")

  // Case 2: Hashtags on Data/Settings take precedence and writeInstanceLabels syncs back
  writeInstanceLabels(settingsNote,"cloudinary","Primary",definition,{cloud:"settings-cloud",apiKey:"112233",credential:"PERSONAL",folder:"notes"},{apiSecret:"settings-secret"},true)
  const fromSettings=db.resolve(PRIMARY_INSTANCE_ID,lookup)
  assert.equal(fromSettings.instance.name,"Primary")
  assert.deepEqual(fromSettings.instance.config,{cloud:"settings-cloud",apiKey:"112233",credential:"PERSONAL",folder:"notes"})
  assert.equal(fromSettings.secrets.apiSecret,"settings-secret")
  assert.equal(settingsNote.getOwnedLabelValue("provider"),"cloudinary")
  assert.equal(settingsNote.getOwnedLabelValue("apiSecret"),"settings-secret")
})
test("backend dispatch supports two-way #hashtag sync, #apiSecret priority, env fallback and archiving",async()=>{
  const notes=new Map<string,Note>()
  function makeNote(title:string,value:object={},children:Note[]=[],parents:Note[]=[]):Note {
    let body=JSON.stringify(value)
    const labels=new Map<string,string>()
    const n:Note={title,noteId:crypto.randomUUID(),parents,getChildNotes:()=>children,getParentNotes:()=>parents,getContent:()=>body,setContent:s=>{body=s},
      getRelationTarget:()=>null,setLabel:(k,v)=>{labels.set(k,v)},removeLabel:k=>{labels.delete(k)},getOwnedLabelValue:k=>labels.get(k) ?? null,deleteNote:()=>{}}
    notes.set(n.noteId,n);return n
  }
  const ihRoot=makeNote("ImageHost")
  const settingsNote=makeNote("Settings",encode({}));settingsNote.setLabel("imageHostRole","settings")
  const instancesNote=makeNote("Instances",{});instancesNote.setLabel("imageHostRole","instances")
  const historyNote=makeNote("History",{});historyNote.setLabel("imageHostRole","history")
  const dataRoot=makeNote("Data",{},[settingsNote,instancesNote,historyNote],[ihRoot]);dataRoot.setLabel("imageHostSchema","1")
  const serviceNote=makeNote("ImageHostService");serviceNote.getRelationTarget=()=>dataRoot
  ;(globalThis as Record<string,unknown>).api={
    currentNote:serviceNote,
    transactional:<T>(fn:()=>T)=>fn(),
    createDataNote:(parent:string,title:string,v:object)=>{const n=makeNote(title,v);notes.get(parent)!.getChildNotes().push(n);return {note:n}}
  }
  const { dispatch } = await import("../src/backend/service")
  process.env.TRILIUM_IMAGEHOST_SECRET_FALLBACK="env-fallback-secret"
  try {
    // 1. Save first instance via UI -> writes #provider/#cloud/#apiKey/#apiSecret/#folder to Data/Settings
    const first=await dispatch("saveInstance",{
      id:crypto.randomUUID(),providerId:"cloudinary",name:"Main Account",revision:0,
      config:{cloud:"my-cloud",apiKey:"123456",credential:"",folder:"blog"},
      secrets:{apiSecret:"direct-label-secret"}
    })
    assert.equal(first.id,PRIMARY_INSTANCE_ID)
    assert.equal("apiSecret" in first.config,false)
    assert.equal(settingsNote.getOwnedLabelValue("provider"),"cloudinary")
    assert.equal(settingsNote.getOwnedLabelValue("cloud"),"my-cloud")
    assert.equal(settingsNote.getOwnedLabelValue("apiKey"),"123456")
    assert.equal(settingsNote.getOwnedLabelValue("apiSecret"),"direct-label-secret")
    assert.equal(settingsNote.getOwnedLabelValue("folder"),"blog")
    assert.equal(await dispatch("credential",PRIMARY_INSTANCE_ID),true)

    // 2. Edit via UI leaving apiSecret omitted -> preserves existing #apiSecret label
    const edited=await dispatch("saveInstance",{
      id:PRIMARY_INSTANCE_ID,providerId:"cloudinary",name:"Main Account",revision:first.revision,
      config:{cloud:"my-cloud",apiKey:"123456",credential:"",folder:"updated"}
    })
    assert.equal(settingsNote.getOwnedLabelValue("folder"),"updated")
    assert.equal(settingsNote.getOwnedLabelValue("apiSecret"),"direct-label-secret")
    assert.equal(edited.revision,2)

    // 3. Edit #folder manually in Trilium -> state reflects it immediately
    settingsNote.setLabel("folder","manual-tag")
    const st=await dispatch("state",null)
    assert.equal(st.instances[0].config.folder,"manual-tag")
    assert.equal("apiSecret" in st.instances[0].config,false)

    // 4. Add second instance with env fallback only (no #apiSecret)
    const secondId=crypto.randomUUID()
    const second=await dispatch("saveInstance",{
      id:secondId,providerId:"cloudinary",name:"Backup",revision:0,
      config:{cloud:"backup-cloud",apiKey:"654321",credential:"FALLBACK",folder:""}
    })
    assert.equal(second.id,secondId)
    assert.equal(await dispatch("credential",secondId),true)
    const child=instancesNote.getChildNotes()[0]
    assert.equal(child.getOwnedLabelValue("provider"),"cloudinary")
    assert.equal(child.getOwnedLabelValue("apiKey"),"654321")
    assert.equal(child.getOwnedLabelValue("credential"),"FALLBACK")

    // 5. Archive primary instance -> keeps #apiSecret & switches defaultId to Backup
    await dispatch("archive",{id:PRIMARY_INSTANCE_ID,revision:edited.revision})
    assert.equal(settingsNote.getOwnedLabelValue("imageHostArchived"),"true")
    assert.equal(settingsNote.getOwnedLabelValue("apiSecret"),"direct-label-secret")
    const st2=await dispatch("state",null)
    assert.equal(st2.settings.defaultId,secondId)
  } finally {
    delete process.env.TRILIUM_IMAGEHOST_SECRET_FALLBACK
    delete (globalThis as Record<string,unknown>).api
  }
})
