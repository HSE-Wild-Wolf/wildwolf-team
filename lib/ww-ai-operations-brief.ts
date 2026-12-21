import {z} from 'zod';

const iso=z.iso.datetime(),uuid=z.uuid(),statuses=z.enum(['available','partial','empty','unavailable']);
const original=z.object({requestId:uuid,sourceKind:z.enum(['typed','recorded_voice']),excerpt:z.string().min(1).max(181),requestCreatedAt:iso,
  processingState:z.enum(['pending','complete','failed','unknown']),stateRecordedAt:iso,
  receiptStatus:z.enum(['queued','pending','unknown','not_accepted','unverified']),receiptRecordedAt:iso.nullable()}).strict();
const followup=z.object({questionRequestId:uuid,sourceKind:z.enum(['typed','recorded_voice']),excerpt:z.string().min(1).max(181),questionRecordedAt:iso,
  processingState:z.enum(['pending','complete','failed','unknown']),processingRecordedAt:iso,
  modelState:z.enum(['started','pending','complete','failed','unknown','not_recorded']),modelRecordedAt:iso.nullable(),
  answerStatus:z.enum(['queued','pending','unknown','not_accepted','clarification','unavailable','unverified']),answerRecordedAt:iso.nullable(),originalCheckedAt:iso.nullable(),
  originalRequestId:uuid.optional(),originalSourceKind:z.enum(['typed','recorded_voice']).optional()}).strict();
const saved=z.object({version:z.literal(1),status:statuses,source:z.literal('retained_original_copy_requests'),coverage:z.literal('most_recent_three'),checkedAt:iso,
  providerQueried:z.literal(false),physicalPrintVerified:z.literal(false),atomicAcrossRecords:z.literal(false),hasMore:z.boolean(),someSourcesUnavailable:z.boolean(),entries:z.array(original).max(3),
  statusFollowups:z.object({version:z.literal(1),status:statuses,source:z.literal('retained_native_status_questions'),coverage:z.literal('most_recent_two'),checkedAt:iso,
    entries:z.array(followup).max(2),hasMore:z.boolean(),someSourcesUnavailable:z.boolean(),providerQueried:z.literal(false),workerLivenessVerified:z.literal(false),
    physicalPrintVerified:z.literal(false),atomicAcrossRecords:z.literal(false)}).strict()}).strict();
const integer=z.number().int().nonnegative().safe();
const counts=z.object({allOrders:integer,notCancelledOrders:integer,cancelledOrders:integer,unknownStatusOrders:integer}).strict();
const orders=z.object({available:z.literal(true),source:z.literal('Wild Wolf synced TikTok customer orders'),channel:z.literal('TikTok'),metric:z.literal('distinct_orders_created'),
  date:z.string().regex(/^20\d{2}-\d{2}-\d{2}$/),timeZone:z.literal('America/New_York'),skuId:z.null(),sourceQueriedAt:iso,retrievedAt:iso,
  sourceCoverage:z.literal('complete_for_synced_database_day'),liveMarketplaceCompleteness:z.literal('unknown'),syncWatermark:z.null(),counts,units:z.null()});
export const operationsBriefOrderSnapshotSchema=orders.strict();
export type OrderSnapshot=z.infer<typeof orders>;
type SavedSnapshot=z.infer<typeof saved>;
type Input={requestId:string;actorId:string;sessionHash:string;entityType:string;entityId:string;isTest:boolean;language:'en'|'es';deadline:number};
type Dependencies={authorize:()=>Promise<boolean>;readOrders:(daySnapshot:Date)=>Promise<unknown>;readSavedWork:(deadline:number)=>Promise<unknown>;now?:()=>number};
type Reason='unavailable'|'budget'|'authority';
export type OperationsBrief={reply:string;operationsBrief:{version:1;source:'supported_wild_wolf_operations';requestId:string;requestedAt:string;checkedAt:string;
  day:string;timeZone:'America/New_York';dayAtCompletion:string;dayChangedDuringRead:boolean;status:'available'|'partial'|'unavailable';
  coverage:'synced_tiktok_day_and_recent_own_saved_copy_work';orders:OrderSnapshot|null;ordersUnavailableReason:Reason|null;savedWork:SavedSnapshot|null;
  savedWorkUnavailableReason:Reason|null;atomicAcrossSources:false;workerLivenessVerified:false;physicalPrintVerified:false;actionsExecuted:false}};
const day=(at:number)=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at));

export function operationsBriefQuestion(message:string):boolean{
  if(typeof message!=='string')return false;
  const text=message.trim();if(text.length>240||/[\x00-\x1f\x7f]/.test(text))return false;
  const value=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[\u2019]/g,"'").replace(/^[¿?\s]+/,'').replace(/[?!.]+$/,'').trim().replace(/\s+/g,' ');
  return /^(?:(?:give me|show me) (?:an?|my|the|today's) (?:daily )?operations brief(?: for today)?|(?:my |daily )?operations brief(?: for today)?|what is (?:my|today's) operations brief)$/.test(value)||
    /^(?:(?:dame|muestrame) (?:mi|el|un) resumen de operaciones(?: de hoy)?|(?:mi )?resumen de operaciones de hoy)$/.test(value);
}

export async function readOperationsBrief(input:Input,deps:Dependencies):Promise<OperationsBrief>{
  const clock=deps.now||Date.now,started=clock(),date=day(started),es=input.language==='es',hasTime=()=>Number.isFinite(input.deadline)&&input.deadline-clock()>1500;
  let order:OrderSnapshot|null=null,work:SavedSnapshot|null=null,orderReason:Reason|null='unavailable',workReason:Reason|null='unavailable';
  const permitted=async()=>{try{if(!hasTime())return false;const allowed=await deps.authorize();return hasTime()&&allowed;}catch{return false;}};
  function answer():OperationsBrief{
    const checked=clock(),dateNow=day(checked),changed=date!==dateNow,workUsable=!!work&&[work.status,work.statusFollowups.status].some(v=>v!=='unavailable');
    const complete=!!order&&!!work&&[work.status,work.statusFollowups.status].every(v=>v==='available'||v==='empty');
    const status=complete?'available':order||workUsable?'partial':'unavailable';
    let reply=(es?'Resumen de operaciones para ':'Operations brief for ')+date+' (America/New_York).\n';
    if(order){const n=order.counts;
      reply+=(es?'Pedidos de clientes de TikTok creados ese día: ':'TikTok customer orders created that day: ')+n.allOrders+
        (es?' pedidos distintos sincronizados. Estados registrados: ':' distinct synced orders. Recorded statuses: ')+n.notCancelledOrders+
        (es?' distintos de CANCELLED, ':' other than CANCELLED, ')+n.cancelledOrders+(es?' cancelados y ':' cancelled and ')+n.unknownStatusOrders+
        (es?' sin estado. El total incluye los cancelados y sin estado; son pedidos, no unidades. Fuente: ':' without a status. The total includes cancelled and unknown-status orders; these are orders, not units. Source: ')+order.source+
        (es?'. Consultada: ':'. Checked: ')+order.sourceQueriedAt+(es?'. No está verificada la cobertura actual de TikTok.':'. Current marketplace sync completeness is unverified.');
    }else reply+=es?'Total de pedidos: no disponible; no hay un conteo verificado. Esto no significa cero.':'Order total: unavailable; there is no verified count. This does not mean zero.';
    const labels:Record<string,string>=es?{queued:'en cola',pending:'pendiente',unknown:'desconocido',not_accepted:'no aceptada',unverified:'sin resultado verificado',clarification:'necesita aclaración',unavailable:'no disponible',complete:'completada',failed:'fallida',started:'iniciado',not_recorded:'sin registro'}:{};
    const label=(value:string)=>labels[value]||value;
    reply+=es?'\nCopias guardadas en este contexto (hasta tres):':'\nSaved copies in this context (up to three):';
    if(!work||work.status==='unavailable')reply+=es?' no disponibles.':' unavailable.';
    else if(!work.entries.length)reply+=es?' no hay registros verificados en esta vista limitada.':' no verified records in this bounded view.';
    else for(const e of work.entries)reply+='\n• “'+e.excerpt+'” — '+label(e.receiptStatus)+'; '+(es?'solicitud registrada: ':'request recorded: ')+e.requestCreatedAt+
      (es?'; estado de solicitud: ':'; request state: ')+label(e.processingState)+' ('+e.stateRecordedAt+'); '+(es?'recibo registrado: ':'receipt recorded: ')+(e.receiptRecordedAt??(es?'sin verificar':'unverified'))+'.';
    if(work&&work.status!=='unavailable')reply+=(es?'\nRegistros de copias consultados: ':'\nCopy records read: ')+work.checkedAt+(work.hasMore?(es?'; hay registros anteriores.':'; older records exist.'):'.')+
      (work.status==='partial'||work.someSourcesUnavailable?(es?' Algunas fuentes no se pudieron verificar.':' Some sources could not be verified.'):'');
    const questions=work?.statusFollowups;
    reply+=es?'\nPreguntas de estado guardadas (hasta dos):':'\nSaved status questions (up to two):';
    if(!questions||questions.status==='unavailable')reply+=es?' no disponibles.':' unavailable.';
    else if(!questions.entries.length)reply+=es?' no hay registros verificados en esta vista limitada.':' no verified records in this bounded view.';
    else for(const e of questions.entries)reply+='\n• “'+e.excerpt+'” — '+(es?'pregunta registrada: ':'question recorded: ')+e.questionRecordedAt+'; '+label(e.processingState)+' ('+e.processingRecordedAt+'); '+
      (es?'modelo registrado: ':'recorded model: ')+label(e.modelState)+' ('+(e.modelRecordedAt??(es?'sin registro':'not recorded'))+'); '+(es?'respuesta registrada: ':'recorded answer: ')+label(e.answerStatus)+
      ' ('+(e.originalCheckedAt??e.answerRecordedAt??(es?'sin verificar':'unverified'))+').';
    if(questions&&questions.status!=='unavailable')reply+=(es?'\nPreguntas guardadas consultadas: ':'\nSaved questions read: ')+questions.checkedAt+(questions.hasMore?(es?'; hay registros anteriores.':'; older records exist.'):'.')+
      (questions.status==='partial'||questions.someSourcesUnavailable?(es?' Algunas fuentes no se pudieron verificar.':' Some sources could not be verified.'):'');
    if(changed)reply+=es?'\nCambió el día durante la consulta; el conteo corresponde al '+date+', no al nuevo día.':'\nThe day changed during this read; the count is for '+date+', not the new day.';
    reply+=es?'\nCubre pedidos sincronizados de TikTok y registros guardados de este contexto. Los registros guardados son históricos; no cuentan trabajo completado hoy. No se consultó de nuevo la cola original. La actividad actual y la impresión física no están verificadas.':'\nCovers synced TikTok orders and saved records in this context. Saved records are historical; they are not a count of work completed today. The original queue was not queried again. Current worker activity and physical printing are unverified.';
    return {reply,operationsBrief:{version:1,source:'supported_wild_wolf_operations',requestId:input.requestId,requestedAt:new Date(started).toISOString(),checkedAt:new Date(checked).toISOString(),
      day:date,timeZone:'America/New_York',dayAtCompletion:dateNow,dayChangedDuringRead:changed,status,coverage:'synced_tiktok_day_and_recent_own_saved_copy_work',orders:order,ordersUnavailableReason:orderReason,
      savedWork:work,savedWorkUnavailableReason:workReason,atomicAcrossSources:false,workerLivenessVerified:false,physicalPrintVerified:false,actionsExecuted:false}};
  }
  if(input.isTest||!input.actorId||!input.entityId||!['general','work_order'].includes(input.entityType)||!uuid.safeParse(input.requestId).success||!/^[a-f0-9]{64}$/.test(input.sessionHash))return answer();
  if(!await permitted()){orderReason=workReason=hasTime()?'authority':'budget';return answer();}
  // The established order port has a ten-second maximum. Do not start it when
  // the original request budget cannot accommodate that supported maximum.
  if(input.deadline-clock()>11500){
    try{const result=orders.safeParse(await deps.readOrders(new Date(started)));
      if(hasTime()&&result.success&&result.data.date===date&&result.data.counts.allOrders===result.data.counts.notCancelledOrders+result.data.counts.cancelledOrders+result.data.counts.unknownStatusOrders){order=result.data;orderReason=null;}
    }catch{/* Other qualified sections can still be useful. */}
  }else orderReason='budget';
  if(!hasTime()){order=null;orderReason=workReason='budget';return answer();}
  if(!await permitted()){order=null;orderReason=workReason=hasTime()?'authority':'budget';return answer();}
  try{const raw=await deps.readSavedWork(input.deadline),parsed=saved.safeParse(raw&&typeof raw==='object'&&'workResume' in raw?raw.workResume:null);
    if(hasTime()&&parsed.success){work=parsed.data;workReason=null;}
  }catch{/* Keep a verified order section when saved work is unavailable. */}
  if(!hasTime()){order=null;work=null;orderReason=workReason='budget';return answer();}
  if(!await permitted()){order=null;work=null;orderReason=workReason=hasTime()?'authority':'budget';}
  return answer();
}
