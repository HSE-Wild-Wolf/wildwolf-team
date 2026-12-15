import Link from "next/link";
import AppShell from "@/components/app-shell";
import { getCurrentUser } from "@/lib/auth";
import { redirect } from "next/navigation";
import {db} from "@/lib/db";
import {canonicalSupplyDestination} from "@/lib/supply-review";
import {loadSupplyReview} from "@/lib/supply-review-source";
import AlertForm from "./alert-form";
export default async function NewAlertPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  const raw=await searchParams, query=new URLSearchParams();
  let invalid=false;
  for(const [key,value]of Object.entries(raw)){if(Array.isArray(value))invalid=true;else if(value!==undefined)query.set(key,value);}
  const destination=invalid?"/":canonicalSupplyDestination("/inventory/new"+(query.size?"?"+query.toString():""));
  if(destination==="/")return <AppShell><p role="alert">This draft link is invalid / El enlace del borrador no es válido.</p><Link href="/inventory/new">Open a blank report / Abrir un reporte vacío</Link></AppShell>;
  const user=await getCurrentUser();
  if(!user)redirect("/login?next="+encodeURIComponent(destination));
  const lang=raw.lang==="es"?"es":"en",id=typeof raw.aiDraft==="string"?raw.aiDraft:undefined;
  const draft=id?await loadSupplyReview(id,user.id,lang):null;
  if(id&&!draft)return <AppShell><p role="alert">This draft is unavailable for the selected person. Choose the person who made the request / Este borrador no está disponible para la persona seleccionada. Elige a quien hizo la solicitud.</p><p>Use Sign out above, then select the person who made the request / Usa Sign out arriba y luego elige a quien hizo la solicitud.</p><Link href="/">Return to dashboard / Volver al inicio</Link></AppShell>;
  const existing=draft?await db.inventoryAlert.findUnique({where:{aiChatRequestId:draft.id},select:{id:true}}):null;
  return <AppShell>
    <h1 className="text-xl font-bold text-black mb-6">{lang==="es"?"Reportar un suministro bajo":"Report a low item"}</h1>
    {draft&&<section className="mb-5 rounded-lg border border-neutral-500 p-4 text-black">
      <strong>{existing?(lang==="es"?"Este reporte ya fue enviado":"This report was already submitted"):(lang==="es"?"Borrador: revisa antes de enviar":"Draft: review before submitting")}</strong>
      <p>{draft.isTest?"TEST / PRUEBA — no operational report or notification can be submitted. / No se puede enviar un reporte ni una notificación real.":(lang==="es"?"Abrir este borrador no envía el reporte ni avisa a gerencia.":"Opening this draft does not submit a report or notify managers.")}</p>
      <details><summary>{lang==="es"?"Solicitud original guardada":"Saved original request"}</summary><blockquote className="whitespace-pre-wrap break-words">{draft.originalText}</blockquote></details>
      {draft.originalText.length>2000&&<p>{lang==="es"?"El original completo se conserva arriba; no se recortó para llenar los campos.":"The full original is retained above; it was not shortened to fill these fields."}</p>}
    </section>}
    {existing?<Link href="/inventory">{lang==="es"?"Ver avisos existentes":"View existing alerts"}</Link>:<AlertForm draft={draft??undefined}/>}
  </AppShell>;
}
