import {createHash} from 'node:crypto';
import {ensure} from './ww-ai-rules';
import {normalizeShippingCopyBinding,issueShippingCopyTicket,verifyShippingCopyTicket,type ShippingCopyMode} from './ww-ai-shipping-copy';
type Database={query:(sql:string,args?:unknown[])=>Promise<{rows:Record<string,any>[]}>};
type Dependencies={database:Database,transaction:<T>(fn:(db:Database)=>Promise<T>)=>Promise<T>,secret:()=>string|undefined,now?:()=>number};
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Internal foundation only. No HTTP issuer and no chat/Live tool calls authorize.
// A future explicit-action path must establish intent and current actor/session
// before using authorize; supplying lookup references is never that authority.
export function shippingCopyAuthorizations(deps:Dependencies){
  const clock=deps.now||Date.now;
  async function authorize(value:unknown,sessionHash:string,mode:ShippingCopyMode='execute'){
    ensure(mode==='execute'||mode==='status','shipping_copy_mode','Invalid copy authorization scope.',400);
    const binding=normalizeShippingCopyBinding(value),bindingHash=hash(binding),now=clock();
    ensure(/^[a-f0-9]{64}$/.test(sessionHash),'shipping_copy_session','An active selected-profile session is required.',403);
    await deps.transaction(async db=>{
      const active=await db.query('SELECT u.id FROM ww_ai_sessions s JOIN "User" u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.user_id=$2 AND s.expires_at>now() AND u.active',[sessionHash,binding.actorId]);
      ensure(active.rows.length===1,'shipping_copy_session','The selected-profile session is no longer active.',403);
      const source=(await db.query('SELECT actor_id,entity_type,entity_id,is_test,state FROM ww_ai_chat_requests WHERE id=$1',[binding.requestId])).rows[0];
      ensure(source&&source.actor_id===binding.actorId&&source.entity_type===binding.entityType&&source.entity_id===binding.entityId&&source.is_test===false&&(mode==='status'||['pending','complete'].includes(source.state)),
        'shipping_copy_source','The original non-test request does not match this actor and context.',403);
      if(mode==='execute')await db.query('INSERT INTO ww_ai_shipping_copy_authorizations(request_id,actor_id,session_hash,binding,binding_hash,created_at,dispatch_expires_at) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7) ON CONFLICT(request_id) DO NOTHING',
        [binding.requestId,binding.actorId,sessionHash,JSON.stringify(binding),bindingHash,new Date(now).toISOString(),new Date(now+120000).toISOString()]);
      const row=(await db.query('SELECT * FROM ww_ai_shipping_copy_authorizations WHERE request_id=$1 FOR UPDATE',[binding.requestId])).rows[0];
      ensure(row&&row.actor_id===binding.actorId&&row.session_hash===sessionHash&&row.binding_hash===bindingHash&&JSON.stringify(normalizeShippingCopyBinding(row.binding))===JSON.stringify(binding),
        'shipping_copy_conflict','This request already belongs to another actor, order, parcel or printer.',409);
      ensure(mode==='status'||new Date(row.dispatch_expires_at).getTime()>now,'shipping_copy_expired','This print authorization expired; its recorded status can still be inspected.',409);
      await db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,$2,$3,$4::jsonb)',[binding.actorId,'shipping_copy_ticket_issued',binding.requestId,JSON.stringify({bindingHash,mode,entityType:binding.entityType,entityId:binding.entityId,postagePurchased:false})]);
    });
    return issueShippingCopyTicket(binding,mode,deps.secret()||'',clock());
  }
  async function redeem(ticket:string){
    const claims=verifyShippingCopyTicket(ticket,deps.secret()||'',clock()),binding=claims.binding;
    const row=(await deps.database.query(`SELECT a.*,c.state AS source_state FROM ww_ai_shipping_copy_authorizations a JOIN ww_ai_sessions s ON s.token_hash=a.session_hash AND s.user_id=a.actor_id JOIN "User" u ON u.id=a.actor_id JOIN ww_ai_chat_requests c ON c.id=a.request_id AND c.actor_id=a.actor_id AND c.entity_type=a.binding->>'entityType' AND c.entity_id=a.binding->>'entityId' WHERE a.request_id=$1 AND a.actor_id=$2 AND s.expires_at>now() AND u.active AND NOT c.is_test`,
      [binding.requestId,binding.actorId])).rows[0];
    let exact=false;
    try{exact=!!row&&row.binding_hash===hash(binding)&&JSON.stringify(normalizeShippingCopyBinding(row.binding))===JSON.stringify(binding);}catch{}
    ensure(exact,'shipping_copy_denied','This copy authorization is not active or does not match its saved request.',403);
    return {version:1 as const,binding,mode:claims.mode,dispatchAllowed:claims.mode==='execute'&&['pending','complete'].includes(row.source_state)&&new Date(row.dispatch_expires_at).getTime()>clock(),checkedAt:new Date(clock()).toISOString()};
  }
  return {authorize,redeem};
}
