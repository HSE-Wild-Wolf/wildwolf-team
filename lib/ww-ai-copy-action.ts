import {z} from 'zod';
import {ensure,ApiError} from './ww-ai-rules';
import {readShippingPreflight} from './ww-ai-shipping-context';
import {shippingCopyAuthorizations} from './ww-ai-shipping-copy-service';
import {normalizeShippingCopyBinding,type ShippingCopyBinding} from './ww-ai-shipping-copy';
const positive=z.number().int().positive().safe();
const clean=(max:number)=>z.string().min(1).max(max).refine(v=>v===v.trim()&&!/[\x00-\x1f\x7f]/.test(v)&&!/maryjoooo/i.test(v));
export const copyRouteSchema=z.object({version:z.literal(1),requestedPrinterId:positive,printerId:positive,station:clean(60).refine(v=>!/^SETUP-TEST$/i.test(v))}).strict();
export type CopyRoute=z.infer<typeof copyRouteSchema>;
export function copyRoute(value:unknown):CopyRoute|null{
  if(value===undefined||value===null)return null;
  const p=copyRouteSchema.safeParse(value);ensure(p.success,'shipping_route','Choose a current print destination / Elige un destino de impresión.',400);
  return {version:1,requestedPrinterId:p.data.requestedPrinterId,printerId:p.data.printerId,station:p.data.station};
}
const printer=z.object({id:positive,name:clean(160),computer:clean(60),driverState:z.string().max(100),computerState:z.string().max(100),formerIds:z.array(positive).max(30)}).strict();
export async function readCopyPrinters(deadline=Date.now()+12000){
  ensure(deadline-Date.now()>1500,'shipping_printers','Printer list could not be verified / No se pudo verificar la lista de impresoras.',503);
  try{
    const r=await fetch('https://ww-pack-check.vercel.app/api/extrabox',{method:'GET',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(Math.min(11000,deadline-Date.now()))});
    if(!r.ok)throw Error('source_unavailable');
    const raw=await r.json(),source=raw?.allPrinters;
    if(raw.bridge!==true||raw.truncated||!Array.isArray(source)||!source.length||source.length>100)throw Error('source_unavailable');
    const list=source.filter(p=>p&&!p.hidden&&!/maryjoooo/i.test(String(p.computer||''))).map(p=>printer.parse({id:p.id,name:p.name,computer:p.computer,driverState:p.state,computerState:p.computerState,formerIds:p.formerIds||[]}));
    if(new Set(list.map(p=>p.id)).size!==list.length)throw Error('ambiguous_printer');
    return {version:1 as const,printers:list,physicalRoutingVerified:false as const};
  }catch{throw new ApiError(503,'shipping_printers','Printer list could not be verified / No se pudo verificar la lista de impresoras.');}
}
type Database={query:(sql:string,args?:unknown[])=>Promise<{rows:Record<string,any>[]}>};
type Dependencies={database:Database,transaction:<T>(fn:(db:Database)=>Promise<T>)=>Promise<T>,secret:()=>string|undefined,readPreflight?:typeof readShippingPreflight,readPrinters?:typeof readCopyPrinters};
const receipt=z.object({
 id:z.uuid(),phase:z.enum(['working','label_ready','printing','complete','failed','uncertain']),ok:z.boolean(),
 status:z.number().int().optional(),printStatus:z.enum(['queued','unknown','not_submitted','not_accepted']),
 physicalPrintVerified:z.literal(false),postagePurchased:z.literal(false),duplicate:z.boolean().optional(),pending:z.boolean().optional(),
 jobId:z.union([positive,z.string().regex(/^[1-9]\d{0,29}$/)]).optional(),error:z.string().max(600).optional()
}).strict();
export function copyReply(status:string,orderId:string|null,station:string|null,language:string){
 const es=language==='es',order=orderId||'',where=station||'';
 if(status==='queued')return es?'La copia del pedido '+order+' fue aceptada en la cola de '+where+'. No se compró franqueo; el papel todavía no está verificado.':'The copy for order '+order+' was accepted in the queue at '+where+'. No postage was purchased; paper output is not verified.';
 if(status==='pending')return es?'La solicitud original sigue pendiente. Conservo el mismo ID y no envío otra impresión.':'The original request is still pending. I am keeping its request ID and not sending another print.';
 if(status==='not_accepted')return es?'La solicitud no fue aceptada. No envié otra impresión ni compré franqueo. Revisa el pedido y el destino de impresión.':'The request was not accepted. I did not send another print or purchase postage. Check the order and print destination.';
 if(status==='route_required')return es?'Elige dónde imprimir junto al mensaje. Lo recordaré en este navegador; después pide la copia de nuevo.':'Choose where to print beside the message. I will remember it on this browser; then ask for the copy again.';
 if(status==='reference_required')return es?'Indica un único pedido de TikTok y, si tiene varios paquetes, el rastreo del paquete. No envié ninguna impresión.':'Give one exact TikTok order number and, if it has several parcels, that parcel’s tracking. No print was sent.';
 if(status==='source_unavailable')return es?'No pude verificar el pedido, el paquete o el destino actual. No envié ninguna impresión ni compré franqueo.':'I could not verify the current order, parcel or print destination. No print was sent or postage purchased.';
 return es?'No pude verificar el resultado de la solicitud original. Conservo su ID; revisa la impresora antes de pedir otra copia. No la reenvío automáticamente.':'I could not verify the original request’s outcome. I am keeping its ID; check the printer before requesting another copy. I will not automatically resend it.';
}
export type CopyActionResult={reply:string;shippingCopy:{version:1;status:string;requestId:string|null;orderId:string|null;station:string|null;postagePurchased:false;physicalPrintVerified:false;receipt?:z.infer<typeof receipt>|null;reconciled?:boolean}};
export function copyActions(deps:Dependencies){
 const auth=shippingCopyAuthorizations(deps);
 const readPreflight=deps.readPreflight||readShippingPreflight,printers=deps.readPrinters||readCopyPrinters;
 const result=(status:string,binding:ShippingCopyBinding|null,language:string,extra:Pick<CopyActionResult['shippingCopy'],'receipt'|'reconciled'>={}):CopyActionResult=>({
   reply:copyReply(status,binding?.orderId||null,binding?.station||null,language),
   shippingCopy:{version:1,status,requestId:binding?.requestId||null,orderId:binding?.orderId||null,station:binding?.station||null,postagePurchased:false,physicalPrintVerified:false,...extra}});
 async function bridge(binding:ShippingCopyBinding,ticket:string,method:'GET'|'POST',deadline:number){
  try{
   if(deadline-Date.now()<1500)throw Error('deadline');
   const r=await fetch('https://ww-pack-check.vercel.app/api/assistant-copy',{method,headers:{Authorization:'Bearer '+ticket},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(Math.min(22000,deadline-Date.now()))});
   const raw=await r.text();if(Buffer.byteLength(raw)>5000)throw Error('receipt_size');
   const parsed=receipt.safeParse(JSON.parse(raw));
   if(!parsed.success||parsed.data.id!==binding.requestId)throw Error('receipt_invalid');
   const p=parsed.data;
   if(p.status!==undefined&&p.status!==r.status)throw Error('receipt_invalid');
   const queued=r.status===200&&p.phase==='complete'&&p.ok&&p.printStatus==='queued'&&p.jobId!==undefined;
   const waiting=r.status===202&&p.phase==='working'&&!p.ok&&p.printStatus==='not_submitted';
   const rejected=r.status===409&&p.phase==='failed'&&!p.ok&&p.printStatus==='not_accepted';
   const unknown=!p.ok&&p.printStatus==='unknown'&&(
     r.status===409&&['uncertain','complete'].includes(p.phase)||[202,502].includes(r.status)&&p.phase==='printing');
   if(!queued&&!waiting&&!rejected&&!unknown)throw Error('receipt_invalid');
   // A missing GET record or failed HTTP request cannot prove that an earlier
   // delayed POST will never arrive; preserve unknown instead of enabling retry.
   return {status:queued?'queued':waiting?'pending':rejected?'not_accepted':'unknown',receipt:p,httpStatus:r.status};
  }catch{return {status:'unknown',receipt:null,httpStatus:null};}
 }
 async function recover(requestId:string,actorId:string,sessionHash:string,language:string,deadline:number){
  const row=(await deps.database.query('SELECT binding FROM ww_ai_shipping_copy_authorizations WHERE request_id=$1 AND actor_id=$2',[requestId,actorId])).rows[0];
  if(!row)return null;
  const binding=normalizeShippingCopyBinding(row.binding);
  try{
   const issued=await auth.authorize(binding,sessionHash,'status');
   const saved=await bridge(binding,issued.ticket,'GET',deadline);
   return result(saved.status,binding,language,{receipt:saved.receipt,reconciled:true});
  }catch{return result('unknown',binding,language,{reconciled:true});}
 }
 async function execute(input:{requestId:string,actorId:string,entityType:string,entityId:string,sessionHash:string,route:CopyRoute|null,language:string,deadline:number,plan:{document:'label'|'slip'|null,orderId:string|null,tracking:string|null}}){
  const {requestId,actorId,entityType,entityId,sessionHash,route,language,deadline,plan}=input;
  const prior=await recover(requestId,actorId,sessionHash,language,deadline);if(prior)return prior;
  if(!route)return result('route_required',null,language);
  // The shared Live method is read-only; even a later HTTP submission of its UUID
  // cannot promote an authoritative Live delegation into a physical action.
  const live=await deps.database.query('SELECT request_id FROM ww_ai_live_delegations WHERE request_id=$1 LIMIT 1',[requestId]);
  ensure(!live.rows.length,'shipping_live_read_only','Live voice is read-only; no print was sent.',403);
  if(!plan.orderId||!plan.document)return result('reference_required',null,language);
  let snapshot;
  try{
   const list=await printers(deadline),matches=list.printers.filter(p=>p.id===route.requestedPrinterId||p.formerIds.includes(route.requestedPrinterId));
   if(matches.length!==1||matches[0].id!==route.printerId||matches[0].computer!==route.station||matches[0].driverState!=='online'||matches[0].computerState!=='connected')return result('source_unavailable',null,language);
   snapshot=await readPreflight({channel:'TikTok',orderId:plan.orderId,tracking:plan.tracking,printerId:route.requestedPrinterId},deadline);
  }catch{return result('source_unavailable',null,language);}
  const check=snapshot as any,selected=check.tracking?.candidates?.find((p:any)=>p.tracking===check.tracking.selected);
  if(check.status!=='found'||check.orderId!==plan.orderId||!['open','fulfilled'].includes(check.orderStage)||check.tracking?.state!=='selected'||selected?.kind!=='primary'||
    plan.tracking!==null&&check.tracking.selected!==plan.tracking||plan.document==='label'&&check.tracking.candidates.filter((p:any)=>p.kind==='primary').length!==1||
    check.printer?.state!=='ready'||check.printer.id!==route.printerId||check.printer.requestedId!==route.requestedPrinterId||check.printer.computer!==route.station)return result('reference_required',null,language);
  const binding=normalizeShippingCopyBinding({version:1,requestId,actorId,entityType,entityId,channel:'TikTok',orderId:plan.orderId,tracking:check.tracking.selected,requestedPrinterId:route.requestedPrinterId,printerId:route.printerId,station:route.station,document:plan.document,isTest:false});
  const issued=await auth.authorize(binding,sessionHash,'execute');
  const claimed=await deps.transaction(async db=>{
   await db.query('SELECT id FROM ww_ai_chat_requests WHERE id=$1 FOR UPDATE',[requestId]);
   const prior=await db.query("SELECT id FROM ww_ai_audit WHERE action='shipping_copy_dispatch_attempt' AND entity_id=$1",[requestId]);
   if(prior.rows.length)return false;
   await db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,$2,$3,$4::jsonb)',[actorId,'shipping_copy_dispatch_attempt',requestId,JSON.stringify({binding,source:snapshot,postagePurchased:false})]);return true;
  });
  if(!claimed)return await recover(requestId,actorId,sessionHash,language,deadline)||result('unknown',binding,language);
  const submitted=await bridge(binding,issued.ticket,'POST',deadline);
  return result(submitted.status,binding,language,{receipt:submitted.receipt,reconciled:false});
 }
 return {recover,execute};
}
