// Tree metadata follows packages/trilium-core/src/services/export/zip.ts at v0.108.0.
const rel = (name,value) => ({type:"relation",name,value})
const label = (name,value) => ({type:"label",name,value})
export function tree(frontend,backend) {
  return {title:"ImageHost",id:"IHRoot000001",children:[
    {title:"Dashboard",id:"IHDash000001",type:"render",mime:"",file:"Dashboard.render",body:"",attrs:[rel("renderNote","IHHtml000001")]},
    {title:"Runtime",id:"IHRuntime001",children:[
      {title:"HTML",id:"IHHtml000001",type:"code",mime:"text/html",file:"HTML.html",body:'<div data-imagehost></div>',children:[
        {title:"Frontend",id:"IHFront00001",type:"code",mime:"application/javascript;env=frontend",file:"Frontend.js",body:frontend,children:[
          {title:"ImageHostService",id:"IHBack000001",type:"code",mime:"application/javascript;env=backend",file:"ImageHostService.js",body:backend,attrs:[rel("imageHostData","IHData000001")]}
        ]}
      ]}
    ]},
    {title:"Data",id:"IHData000001",attrs:[label("imageHostSchema","1")],children:[
      {title:"Settings",id:"IHSettings01",type:"code",mime:"application/json",file:"Settings.json",body:'{"schema":1,"value":{}}',attrs:[label("imageHostRole","settings")]},
      ...["Instances","History"].map((title,n)=>({title,id:["IHInstance01","IHHistory001"][n],file:title+".html",body:"",attrs:[label("imageHostRole",title.toLowerCase())]}))
    ]}
  ]}
}
