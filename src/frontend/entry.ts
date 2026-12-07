import {mount} from "./app"
import {Registry} from "../core/models"
import {cloudinary} from "../providers/cloudinary/client"
import {call,container} from "../infrastructure/trilium"
const host=container().querySelector<HTMLElement>("[data-imagehost]")
if (host && !host.shadowRoot) {
  const dispose=mount(host,{call,registry:new Registry(cloudinary(call))})
  const observer=new MutationObserver(()=>{
    if (!host.isConnected) {observer.disconnect(); dispose()}
  })
  observer.observe(document.documentElement,{childList:true,subtree:true})
}
