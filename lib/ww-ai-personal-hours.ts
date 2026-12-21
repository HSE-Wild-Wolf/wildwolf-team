import {currentJibbleWeek,type JibbleCalendarWeek,type JibbleWeekSettings} from './jibble-calendar-week';

export type PersonalHoursPrincipal={actorId:string;sessionHash:string};
export type PersonalHoursAuthorization={
  actorId:string;sessionHash:string;organizationId:string;personId:string;
  permission:'self_weekly_hours';mappingVerified:true;expiresAt:string;
  settings:JibbleWeekSettings;
};
// A server-owned port, not an HTTP/model argument. A future approved connection
// must verify the private session, actor/member mapping, organization and native
// timesheet semantics. Warehouse name selection alone cannot implement authorize.
export type PersonalHoursSource={
  authorize(principal:PersonalHoursPrincipal):Promise<PersonalHoursAuthorization|null>;
  readWeek(request:{organizationId:string;personId:string;week:JibbleCalendarWeek}):Promise<unknown>;
};
// This is our normalized source contract, NOT a claim about Jibble API fields.
// Only verified native daily WORKED seconds are accepted. Do not derive payroll
// hours from punches or subtract breaks from a native worked-time total again.
export type PersonalHoursSnapshot={
  provider:'jibble';organizationId:string;personId:string;
  metric:'native_worked_seconds_excluding_breaks';semanticsVerified:true;
  timezone:string;firstDayOfWeek:number;startDate:string;endDateInclusive:string;
  sourceAsOf:string;coverage:'complete';
  days:{date:string;workedSeconds:number;breakSeconds:number;openShift:boolean;overlapDetected:boolean}[];
};
type HoursReason='private_connection_pending'|'personal_access_required'|'source_unavailable'|
  'source_invalid'|'source_partial'|'open_shift'|'overlapping_records';
export type PersonalHoursResult=
  {status:'unavailable';reason:HoursReason}|
  {status:'available';provider:'jibble';metric:'worked_time';workedSeconds:number;
    week:JibbleCalendarWeek;sourceAsOf:string;daysCovered:7};

const unavailable=(reason:HoursReason):PersonalHoursResult=>({status:'unavailable',reason});
function record(value:unknown):value is Record<string,unknown>{
  return !!value&&typeof value==='object'&&!Array.isArray(value);
}
function instant(value:unknown):number|null{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))return null;
  const ms=Date.parse(value);
  return Number.isFinite(ms)&&new Date(ms).toISOString()===value?ms:null;
}
function validId(value:unknown):value is string{
  return typeof value==='string'&&value.length>0&&value.length<=200&&value===value.trim()&&!/[\u0000-\u001f\u007f-\u009f]/.test(value);
}
// Conservative admission ceiling for a native day; larger totals need separately
// verified source assignment semantics before this adapter can accept them.
function seconds(value:unknown):value is number{
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=25*60*60;
}

// Pure calculation: complete explicit day coverage is required even for zero.
// Native belongs-to-date assignment is preserved; no UTC/24-hour reconstruction.
export function summarizePersonalHours(snapshot:unknown,authorization:PersonalHoursAuthorization,week:JibbleCalendarWeek,checkedAt:Date=new Date(week.asOf)):PersonalHoursResult{
  if(!record(snapshot)||snapshot.provider!=='jibble'||
    snapshot.organizationId!==authorization.organizationId||snapshot.personId!==authorization.personId||
    snapshot.metric!=='native_worked_seconds_excluding_breaks'||snapshot.semanticsVerified!==true||
    snapshot.timezone!==week.timezone||snapshot.firstDayOfWeek!==week.firstDayOfWeek||
    snapshot.startDate!==week.startDate||snapshot.endDateInclusive!==week.endDateInclusive)
    return unavailable('source_invalid');
  const sourceTime=instant(snapshot.sourceAsOf),asOf=checkedAt.getTime();
  // Never present a stale/future or cached prior-week value as current.
  if(sourceTime===null||!Number.isFinite(asOf)||sourceTime>asOf||asOf-sourceTime>5*60*1000)return unavailable('source_invalid');
  if(currentJibbleWeek(new Date(sourceTime),authorization.settings).startDate!==week.startDate)return unavailable('source_invalid');
  if(snapshot.coverage!=='complete')return unavailable('source_partial');
  if(!Array.isArray(snapshot.days)||snapshot.days.length!==7)return unavailable('source_partial');
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:week.timezone,year:'numeric',month:'2-digit',day:'2-digit',calendar:'gregory',numberingSystem:'latn'}).formatToParts(new Date(sourceTime));
  const localDate=['year','month','day'].map(kind=>parts.find(p=>p.type===kind)!.value).join('-');
  const seen=new Set<string>();let total=0,open=false,overlap=false;
  for(const row of snapshot.days){
    if(!record(row)||typeof row.date!=='string'||!week.dates7.includes(row.date)||seen.has(row.date)||
      !seconds(row.workedSeconds)||!seconds(row.breakSeconds)||
      typeof row.openShift!=='boolean'||typeof row.overlapDetected!=='boolean')
      return unavailable('source_invalid');
    if(row.date>localDate&&(row.workedSeconds!==0||row.breakSeconds!==0||row.openShift))return unavailable('source_invalid');
    seen.add(row.date);total+=row.workedSeconds;
    open ||= row.openShift;overlap ||= row.overlapDetected;
  }
  if(overlap)return unavailable('overlapping_records');
  // No unverified accumulation of an open clock and no partial numeric total.
  if(open)return unavailable('open_shift');
  return {status:'available',provider:'jibble',metric:'worked_time',workedSeconds:total,
    week,sourceAsOf:snapshot.sourceAsOf as string,daysCovered:7};
}

export async function readPersonalWeeklyHours(
  principal:PersonalHoursPrincipal,
  source:PersonalHoursSource|null=null,
  clock:()=>Date=()=>new Date()
):Promise<PersonalHoursResult>{
  // No environment flag, credential lookup or provider call enables this port.
  // Production stays unbound until the existing private connection is approved.
  if(source===null)return unavailable('private_connection_pending');
  const now=clock();
  if(!validId(principal.actorId)||!/^[a-f0-9]{64}$/.test(principal.sessionHash)||
    !(now instanceof Date)||!Number.isFinite(now.getTime()))return unavailable('personal_access_required');
  try{
    const proof=await source.authorize({...principal});
    if(!proof||proof.actorId!==principal.actorId||proof.sessionHash!==principal.sessionHash||
      proof.permission!=='self_weekly_hours'||proof.mappingVerified!==true||
      !validId(proof.organizationId)||!validId(proof.personId))return unavailable('personal_access_required');
    const expiry=instant(proof.expiresAt);
    if(expiry===null||expiry<=now.getTime())return unavailable('personal_access_required');
    const authorization={...proof,settings:{...proof.settings}};
    const week=currentJibbleWeek(now,authorization.settings);
    const withinRequest=(at:Date)=>at instanceof Date&&Number.isFinite(at.getTime())&&
      at.getTime()>=now.getTime()&&at.getTime()-now.getTime()<=45_000&&
      expiry>at.getTime()&&currentJibbleWeek(at,authorization.settings).startDate===week.startDate;
    if(!withinRequest(clock()))return unavailable('personal_access_required');
    const snapshot=await source.readWeek({organizationId:authorization.organizationId,personId:authorization.personId,
      week:{...week,dates7:[...week.dates7]}});
    const checkedAt=clock();
    if(!withinRequest(checkedAt))return unavailable('source_unavailable');
    return summarizePersonalHours(snapshot,authorization,week,checkedAt);
  }catch{return unavailable('source_unavailable');}
}

export function personalWeeklyHoursIntent(message:string):boolean{
  if(typeof message!=='string'||message.length>240||/[\u0000-\u001f\u007f-\u009f]/.test(message))return false;
  const normalized=message.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim().replace(/\s+/g,' ');
  return /^(?:how many hours (?:have i worked|did i work|do i have)|(?:what are|show|tell me) my (?:worked )?hours)(?: (?:on|in|from) jibble)?(?: for)? this week(?: (?:on|in|from) jibble)?[?!.]*$/.test(normalized)||
    /^¿?(?:cuantas horas (?:he trabajado|trabaje|llevo trabajadas)|(?:muestra|dime) mis horas)(?: en jibble)?(?: de)? esta semana(?: en jibble)?[?!.]*$/.test(normalized);
}

function duration(value:number):string{
  const hours=Math.floor(value/3600),minutes=Math.floor(value%3600/60),remaining=value%60;
  return hours+' h '+minutes+' min'+(remaining?' '+remaining+' s':'');
}
export function personalHoursReply(result:PersonalHoursResult,language:string):string{
  const es=language==='es';
  if(result.status==='available'){
    const range=result.week.startDate+' — '+result.week.endDateInclusive+' ('+result.week.timezone+')';
    return es
      ? 'Jibble registra '+duration(result.workedSeconds)+' de trabajo esta semana: '+range+'. Fuente actualizada al '+result.sourceAsOf+'. Se excluyen los descansos. Las horas de nómina pueden ser diferentes.'
      : 'Jibble records '+duration(result.workedSeconds)+' worked this week: '+range+'. Source as of '+result.sourceAsOf+'. Breaks are excluded. Payroll hours can differ.';
  }
  if(result.reason==='private_connection_pending')return es
    ? 'La conexión privada de Jibble para consultar tus horas sigue pendiente de aprobación. Todavía no hay un total semanal verificado para ti.'
    : 'The private Jibble connection for your hours is still awaiting approval. Your verified weekly total is not available yet.';
  if(result.reason==='personal_access_required')return es
    ? 'Primero hay que verificar tu acceso personal a Jibble y la cuenta de asistencia asociada. Elegir un nombre de Almacén no verifica ese acceso. Todavía no hay un total semanal verificado para ti.'
    : 'Your personal Jibble access and matching attendance account need verification first. Selecting a Warehouse name does not verify that access. Your verified weekly total is not available yet.';
  if(result.reason==='open_shift')return es
    ? 'Jibble tiene un turno abierto en esta semana. No hay un total semanal completo verificado; el tiempo del turno abierto necesita confirmación de Jibble.'
    : 'Jibble has an open shift this week. A complete weekly total is unverified; the open shift needs Jibble confirmation.';
  return es
    ? 'No se pudo verificar un total semanal completo y actual de Jibble. Revisa la hoja de horas personal en Jibble; no hay un total verificado disponible aquí.'
    : 'A complete, current Jibble weekly total could not be verified. Check your personal timesheet in Jibble; a verified total is unavailable here.';
}
