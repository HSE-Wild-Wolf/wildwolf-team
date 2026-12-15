import {createHmac,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {ApiError} from './ww-ai-rules';

const DOMAIN='shipping-existing-copy-v1';
const LIFETIME_MS=90000,MAX_PAYLOAD_BYTES=4096;
const cleanString=(max:number)=>z.string().min(1).max(max).refine(v=>v===v.trim()&&!/[\x00-\x1f\x7f]/.test(v));
const bindingSchema=z.object({
  version:z.literal(1),
  requestId:z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  actorId:cleanString(100).refine(v=>!/^ww-ai-verification-/i.test(v)),
  entityType:z.enum(['general','work_order']),entityId:cleanString(100),
  channel:z.literal('TikTok'),orderId:z.string().regex(/^\d{15,20}$/),
  tracking:z.string().regex(/^[A-Z0-9]{8,40}$/),
  requestedPrinterId:z.number().int().positive().safe(),printerId:z.number().int().positive().safe(),
  station:cleanString(60).refine(v=>v.toUpperCase()!=='SETUP-TEST'),
  document:z.enum(['label','slip']),isTest:z.literal(false)
}).strict().refine(v=>v.entityType!=='general'||v.entityId==='warehouse')
  .refine(v=>!Object.values(v).some(value=>typeof value==='string'&&/maryjoooo/i.test(value)));
export type ShippingCopyBinding=z.infer<typeof bindingSchema>;
export type ShippingCopyMode='execute'|'status';
export type ShippingCopyClaims={binding:ShippingCopyBinding;mode:ShippingCopyMode;issuedAt:number;expiresAt:number};

const ticketError=()=>new ApiError(403,'shipping_copy_ticket','Existing-copy authorization is invalid or expired.');
function signingKey(secret:unknown):string{
  if(typeof secret!=='string'||secret.length<16)throw new ApiError(503,'shipping_copy_configuration','Existing-copy authorization is not configured.');
  return secret;
}
function validClock(value:number){if(!Number.isSafeInteger(value)||value<0)throw ticketError();}
function signature(body:string,secret:string){return createHmac('sha256',secret).update(DOMAIN+':'+body).digest();}
function encode(claims:ShippingCopyClaims){return Buffer.from(JSON.stringify(claims),'utf8').toString('base64url');}

// Fixed field order is part of the ticket's canonical representation. This
// validates attribution/binding only; it does not establish a human identity,
// authorize an action, persist a grant, inspect a session, or contact Pack.
export function normalizeShippingCopyBinding(value:unknown):ShippingCopyBinding{
  const parsed=bindingSchema.safeParse(value);
  if(!parsed.success)throw new ApiError(400,'shipping_copy_binding','Existing-copy details are invalid.');
  const v=parsed.data;
  return {version:1,requestId:v.requestId,actorId:v.actorId,entityType:v.entityType,entityId:v.entityId,channel:'TikTok',
    orderId:v.orderId,tracking:v.tracking,requestedPrinterId:v.requestedPrinterId,printerId:v.printerId,station:v.station,document:v.document,isTest:false};
}

// The service must persist this exact grant before exposing or using its ticket.
// "execute" and "status" remain separate scopes within the signed claims.
export function issueShippingCopyTicket(value:unknown,mode:ShippingCopyMode,secret:string,now=Date.now()){
  const key=signingKey(secret);validClock(now);
  if(mode!=='execute'&&mode!=='status')throw ticketError();
  const binding=normalizeShippingCopyBinding(value),expiresAt=now+LIFETIME_MS;
  if(!Number.isSafeInteger(expiresAt))throw ticketError();
  const claims:ShippingCopyClaims={binding,mode,issuedAt:now,expiresAt};
  const body=encode(claims);
  if(Buffer.byteLength(JSON.stringify(claims),'utf8')>MAX_PAYLOAD_BYTES)throw ticketError();
  return {ticket:body+'.'+signature(body,key).toString('base64url'),...claims};
}

const claimsSchema=z.object({
  binding:bindingSchema,mode:z.enum(['execute','status']),
  issuedAt:z.number().int().nonnegative().safe(),expiresAt:z.number().int().nonnegative().safe()
}).strict();

// Verification proves this exact signed envelope only. The caller must still
// recheck active actor, original session/context, durable grant and execution ID.
export function verifyShippingCopyTicket(ticket:unknown,secret:string,now=Date.now()):ShippingCopyClaims{
  const key=signingKey(secret);validClock(now);
  if(typeof ticket!=='string'||ticket.length>5506)throw ticketError();
  const parts=ticket.split('.');
  if(parts.length!==2||!/^[A-Za-z0-9_-]{1,5462}$/.test(parts[0])||!/^[A-Za-z0-9_-]{43}$/.test(parts[1]))throw ticketError();
  const [body,mac]=parts,bytes=Buffer.from(body,'base64url'),supplied=Buffer.from(mac,'base64url');
  if(bytes.length>MAX_PAYLOAD_BYTES||bytes.toString('base64url')!==body||supplied.length!==32||supplied.toString('base64url')!==mac||
    !timingSafeEqual(supplied,signature(body,key)))throw ticketError();
  let decoded:unknown;
  try{decoded=JSON.parse(bytes.toString('utf8'));}catch{throw ticketError();}
  const parsed=claimsSchema.safeParse(decoded);if(!parsed.success)throw ticketError();
  const p=parsed.data;
  const claims:ShippingCopyClaims={binding:normalizeShippingCopyBinding(p.binding),mode:p.mode,issuedAt:p.issuedAt,expiresAt:p.expiresAt};
  if(claims.expiresAt-claims.issuedAt!==LIFETIME_MS||claims.issuedAt>now+5000||claims.expiresAt<=now||encode(claims)!==body)throw ticketError();
  return claims;
}
