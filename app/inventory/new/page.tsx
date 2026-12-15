import Link from "next/link";
import AppShell from "@/components/app-shell";
import { getCurrentUser } from "@/lib/auth";
import { redirect } from "next/navigation";
import {db} from "@/lib/db";
import {canonicalSupplyDestination,type SupplyReview} from "@/lib/supply-review";
import {loadSupplyReview} from "@/lib/supply-review-source";
import {loadSupplySubmissionReceipt} from "@/lib/supply-submission-receipt";
import SubmissionReceipt from "./submission-receipt";
import AlertForm from "./alert-form";
export default async function NewAlertPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  const raw=await searchParams, query=new URLSearchParams();
  let invalid=false;
  for(const [key,value]of Object.entries(raw)){if(Array.isArray(value))invalid=true;else if(value!==undefined)query.set(key,value);}
  const destination=invalid?"/":canonicalSupplyDestination("/inventory/new"+(query.size?"?"+query.toString():""));
  if(destination==="/")return <AppShell><p role="alert">This draft link is invalid / El enlace del borrador no es válido.</p><Link href="/inventory/new">Open a blank report / Abrir un reporte vacío</Link></AppShell>;
  const user=await getCurrentUser();
  if(!user||!user.active)redirect("/login?next="+encodeURIComponent(destination));
  const lang=raw.lang==="es"||(raw.lang===undefined&&user.preferredLang==="ES")?"es":"en",id=typeof raw.aiDraft==="string"?raw.aiDraft:undefined;
  let draft:SupplyReview|null=null;
  try{if(id)draft=await loadSupplyReview(id,user.id,lang);}catch{}
  if(id&&!draft)return <AppShell><p role="alert">This saved draft is unavailable. Try again, or sign in as the person who made the request / Este borrador guardado no está disponible. Reintenta o inicia sesión como la persona que hizo la solicitud.</p><a className="underline" href={destination}>{lang==="es"?"Revisar este borrador otra vez":"Check this draft again"}</a><p>Use Sign out above to change the selected person / Usa Sign out arriba para cambiar la persona seleccionada.</p></AppShell>;
  const submission=draft?await loadSupplySubmissionReceipt(draft,user.id,args=>db.inventoryAlert.findUnique(args)):null;
  return <AppShell>
    <h1 className="text-xl font-bold text-black mb-6">{lang==="es"?"Reportar un suministro bajo":"Report a low item"}</h1>
    {draft&&<section className="mb-5 rounded-lg border border-neutral-500 p-4 text-black">
      <strong>{submission?.kind==="submitted"?(lang==="es"?"Este reporte ya fue enviado":"This report was already submitted"):submission?.kind==="unavailable"?(lang==="es"?"Estado del reporte no disponible":"Report status unavailable"):(lang==="es"?"Borrador: revisa antes de enviar":"Draft: review before submitting")}</strong>
      <p>{draft.isTest?"TEST / PRUEBA — no operational report or notification can be submitted. / No se puede enviar un reporte ni una notificación real.":(lang==="es"?"Abrir este borrador no envía el reporte ni avisa a gerencia.":"Opening this draft does not submit a report or notify managers.")}</p>
      <details><summary>{lang==="es"?"Solicitud original guardada":"Saved original request"}</summary><blockquote className="whitespace-pre-wrap break-words">{draft.originalText}</blockquote></details>
      {draft.originalText.length>2000&&<p>{lang==="es"?"El original completo se conserva arriba; no se recortó para llenar los campos.":"The full original is retained above; it was not shortened to fill these fields."}</p>}
    </section>}
    {submission?.kind==="submitted"?<><SubmissionReceipt receipt={submission.receipt} language={lang}/><a className="underline" href={destination}>{lang==="es"?"Revisar el estado actual":"Check current status"}</a></>:submission?.kind==="unavailable"?<section role="alert"><p>{lang==="es"?"No se pudo verificar si este reporte ya fue enviado. No se creó otro reporte ni se reenvió una notificación.":"The saved submission could not be verified. No additional report was created or notification resent."}</p><a className="underline" href={destination}>{lang==="es"?"Revisar este reporte otra vez":"Check this report again"}</a></section>:<AlertForm key={draft?JSON.stringify(["supply-draft",draft.actorId,draft.id]):JSON.stringify(["supply-blank",user.id])} draft={draft??undefined} language={lang}/>}
  </AppShell>;
}
