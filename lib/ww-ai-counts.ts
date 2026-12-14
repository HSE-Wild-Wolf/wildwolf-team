import { z } from 'zod';

export const isInventorySession = (type:unknown,id:unknown) => type==='general' && typeof id==='string' && /^inventory-count:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
export const countCandidate = z.object({
  kind:z.enum(['FG','RAW','UNKNOWN']), sourceId:z.string(), spokenProduct:z.string(), quantity:z.number().finite().nonnegative().nullable(), unit:z.string(),
  scope:z.enum(['FULL','PARTIAL','UNSURE']), location:z.string(), sourceText:z.string(),
  confidence:z.enum(['EXACT','ESTIMATE','RANGE','UNKNOWN']), notes:z.string()
}).strict();
export type CountCandidate = z.infer<typeof countCandidate>;
export type CountCatalog = { finished:Array<{code:string;name:string;container?:string|null}>, raw:Array<{id:string;name:string;unit_type:string}> };
const strings=['sourceId','spokenProduct','unit','location','sourceText','notes'] as const;
export const countCandidateJson = {type:'object',additionalProperties:false,properties:{
  kind:{type:'string',enum:['FG','RAW','UNKNOWN']},quantity:{type:['number','null']},
  scope:{type:'string',enum:['FULL','PARTIAL','UNSURE']},
  confidence:{type:'string',enum:['EXACT','ESTIMATE','RANGE','UNKNOWN']},
  ...Object.fromEntries(strings.map(k=>[k,{type:'string'}]))
},required:['kind','quantity','scope','confidence',...strings]};
const norm=(s:string)=>s.toLowerCase().replace(/\s+/g,' ').trim();
export function inventoryProposal(c:CountCandidate,catalog:CountCatalog,original:string):CountCandidate{
  const matches=c.kind==='FG'?catalog.finished.filter(s=>s.code===c.sourceId):c.kind==='RAW'?catalog.raw.filter(s=>s.id===c.sourceId):[];
  const reasons:string[]=[];
  if(matches.length!==1)reasons.push('Exact source ID not verified');
  if(!c.sourceText.trim() || !norm(original).includes(norm(c.sourceText)))reasons.push('Spoken excerpt needs verification');
  if(c.kind==='FG'&&c.quantity!==null&&!Number.isInteger(c.quantity))reasons.push('Finished pack count must be a whole number');
  if(c.kind==='FG'&&!/^(bags?|buckets?|packs?|packages?|jars?|units?|bolsas?|cubetas?|paquetes?|frascos?|unidades?)$/i.test(c.unit.trim()))reasons.push('Finished packaging unit requires review');
  if(c.kind==='RAW' && matches.length===1 && norm(c.unit)!==norm((matches[0] as {unit_type?:string}).unit_type||''))reasons.push('Raw unit differs from ledger; manager conversion required');
  if(c.quantity===null||c.confidence==='RANGE'||c.confidence==='UNKNOWN')reasons.push('Quantity unresolved');
  const sourceId=matches.length===1?c.sourceId:'';
  return {...c,sourceId,confidence:reasons.length?'UNKNOWN':c.confidence,notes:[c.notes,...reasons].filter(Boolean).join('; ')};
}
export function proposedStatus(c:CountCandidate):'PENDING'|'NEEDS_REVIEW'{
  return c.sourceId && c.kind!=='UNKNOWN' && c.quantity!==null && c.scope==='FULL' && c.confidence!=='UNKNOWN' && c.confidence!=='RANGE' ? 'PENDING':'NEEDS_REVIEW';
}
export function observedTime(value:unknown):string|null{
  if(typeof value!=='string'||!value.match(/^\d{4}-\d{2}-\d{2}T/))return null;
  const t=Date.parse(value);
  return Number.isFinite(t)&&t<=Date.now()+300000&&t>=Date.now()-90*86400000?new Date(t).toISOString():null;
}
