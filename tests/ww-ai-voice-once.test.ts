import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import type {Pool} from 'pg';
import {handleAi,installAiTestPool} from '../lib/ww-ai-service';
import {digest} from '../lib/ww-ai-rules';
import {voiceRequests} from '../lib/ww-ai-voice-request';
import {shippingCopyAuthorizations} from '../lib/ww-ai-shipping-copy-service';
import {verifyShippingCopyTicket} from '../lib/ww-ai-shipping-copy';

const USER='synthetic-voice-once',TOKEN='a'.repeat(64),SECRET='synthetic-voice-once-secret-only';
const ORDER='1732904685127346081',TRACK='1Z1234567890123456';
const MESSAGE='Print an existing TikTok label copy for order '+ORDER+'.';
const ROUTE={version:1 as const,requestedPrinterId:11,printerId:22,station:'Synthetic Voice Once Station'};
const WAV=Buffer.concat([Buffer.from('RIFF'),Buffer.from([40,0,0,0]),Buffer.from('WAVEfmt '),Buffer.alloc(32)]);
const result=(id:string)=>({id,phase:'complete',ok:true,status:200,printStatus:'queued',jobId:876,physicalPrintVerified:false,postagePurchased:false});
const responseMessage=(text:string)=>({status:'completed',output:[{type:'message',status:'completed',content:[{type:'output_text',text}]}]});
async function fixture(options:{failGeneric?:boolean;failChatInsert?:boolean;transcript?:string}={}){
 Object.assign(process.env,{NODE_ENV:'test',SESSION_SECRET:SECRET,OPENAI_API_KEY:'synthetic-never-live',WW_AI_OPS_READ_KEY:'synthetic-read',WW_AI_PROXY_SECRET:'synthetic-proxy'});
 const db=new PGlite();
 await db.exec('CREATE TABLE "User"(id text PRIMARY KEY,name text,role text,"preferredLang" text,"pinHash" text,active boolean);CREATE FUNCTION pg_advisory_xact_lock(integer) RETURNS void LANGUAGE SQL AS $$SELECT$$;');
 for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot','20261215130000_shipping_copy_authorization']){
  await db.exec(await readFile(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
 }
 await db.query('INSERT INTO "User" VALUES($1,$2,$3,$4,null,true)',[USER,'Synthetic Voice Once','ADMIN','EN']);
 await db.query("INSERT INTO ww_ai_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[digest(TOKEN),USER]);
 let failChat=options.failChatInsert===true;
 const query=async(sql:string,args:unknown[]=[])=>{
  if(failChat&&sql.startsWith('INSERT INTO ww_ai_chat_requests')){failChat=false;throw Error('Synthetic initial chat persistence failure');}
  const r=await db.query<Record<string,any>>(sql,args);return {rows:r.rows,rowCount:r.affectedRows||r.rows.length};
 };
 const database={query};
 const transaction=async<T>(run:(d:typeof database)=>Promise<T>)=>{
  await db.exec('BEGIN');try{const value=await run(database);await db.exec('COMMIT');return value;}catch(e){await db.exec('ROLLBACK');throw e;}
 };
 installAiTestPool({query,connect:async()=>({query,release(){}})} as unknown as Pool);
 const savedFetch=globalThis.fetch,calls={asr:0,semantic:0,generic:0,source:0,posts:0,gets:0,unexpected:0},tickets:string[]=[];
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));
  if(url.origin==='https://api.openai.com'&&url.pathname==='/v1/audio/transcriptions'){calls.asr++;return Response.json({text:options.transcript??MESSAGE});}
  if(url.origin==='https://api.openai.com'&&url.pathname==='/v1/responses'){
   const b=JSON.parse(String(init?.body));
   if(b.text?.format?.name==='wild_wolf_current_copy_intent'){
    calls.semantic++;const message=JSON.parse(b.input[0].content[0].text).currentMessage;
    if(!/print|label|slip/i.test(message))return Response.json(responseMessage(JSON.stringify({decision:'none',document:null,orderId:null,tracking:null,authorizationText:null,reason:'not_action'})));
    return Response.json(responseMessage(JSON.stringify({decision:'execute',document:'label',orderId:ORDER,tracking:null,authorizationText:message,reason:'explicit_copy'})));
   }
   calls.generic++;if(options.failGeneric)return Response.json({error:'synthetic provider unavailable'},{status:503});
   return Response.json(responseMessage('Read-only response; no print was sent.'));
  }
  if(url.origin==='https://plapngxupmczstrqlhmg.supabase.co'){calls.source++;return Response.json([]);}
  if(url.origin==='https://ww-pack-check.vercel.app'&&url.pathname==='/api/extrabox'){
   calls.source++;return Response.json({bridge:true,allPrinters:[{id:22,name:'Synthetic Zebra',computer:ROUTE.station,state:'online',computerState:'connected',formerIds:[11]}]});
  }
  if(url.origin==='https://ww-pack-check.vercel.app'&&url.pathname==='/api/shipping-preflight'){
   calls.source++;return Response.json({version:1,status:'found',errorCode:null,channel:'TikTok',orderId:ORDER,checkedAt:new Date(Date.now()).toISOString(),source:'synced_tiktok_order',
    liveMarketplaceCompleteness:'unknown',orderStatus:'AWAITING_SHIPMENT',orderStage:'open',tracking:{state:'selected',selected:TRACK,candidates:[{tracking:TRACK,kind:'primary',provenance:['synced_order']}]},
    document:{state:'primary_cache_candidate_unverified',kind:'primary'},printer:{state:'ready',requestedId:11,id:22,name:'Synthetic Zebra',computer:ROUTE.station,driverState:'online',computerState:'connected',aliasResolved:true},
    scope:{resend:'unverified',combinedOrders:'unverified',documentBarcode:'unverified'},readOnly:true,postagePurchased:false,printQueued:false,physicalPrintVerified:false});
  }
  if(url.origin==='https://ww-pack-check.vercel.app'&&url.pathname==='/api/assistant-copy'){
   const token=(new Headers(init?.headers).get('authorization')||'').replace(/^Bearer /,'');
   const claims=verifyShippingCopyTicket(token,SECRET);tickets.push(token);
   if(init?.method==='POST'){calls.posts++;assert.equal(claims.mode,'execute');}else{calls.gets++;assert.equal(init?.method,'GET');assert.equal(claims.mode,'status');}
   return Response.json(result(claims.binding.requestId));
  }
  calls.unexpected++;throw Error('Unexpected mocked request');
 };
 const body=(isTest=true)=>({id:randomUUID(),evidenceId:randomUUID(),entityType:'general',entityId:'warehouse',shippingRoute:{...ROUTE},shippingOrderId:ORDER as string|null,isTest,language:'en'});
 const call=async(b:Record<string,unknown>,op:string)=>{
  const response=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op='+op,{method:'POST',headers:{
   origin:'http://localhost:3000',cookie:'ww_ai_session='+TOKEN,'content-type':'application/json'},body:JSON.stringify({actorId:USER,...b})}));
  return {response,body:await response.json()};
 };
 const upload=async(b:ReturnType<typeof body>)=>{
  assert.equal((await call({id:b.evidenceId,entityType:b.entityType,entityId:b.entityId,mediaType:'audio',mime:'audio/wav',bytes:WAV.length,sha256:digest(WAV),name:'synthetic.wav',note:'',isTest:b.isTest},'manifest')).response.status,200);
  assert.equal((await call({id:b.evidenceId,seq:0,data:WAV.toString('base64')},'chunk')).response.status,200);
  assert.equal((await call({id:b.evidenceId},'finalize')).response.status,200);
 };
 const audit=async(id:string,action:string)=>(await db.query<Record<string,any>>('SELECT * FROM ww_ai_audit WHERE entity_id=$1 AND action=$2',[id,action])).rows;
 const health=async()=> (await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op=health'))).json();
 const redeem=async(ticket:string)=>{const response=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op=shipping-copy-redeem',{headers:{authorization:'Bearer '+ticket}}));return {response,body:await response.json()};};
 return {db,database,transaction,body,call,upload,audit,health,redeem,calls,tickets,close:async()=>{globalThis.fetch=savedFetch;await db.close();assert.equal(calls.unexpected,0);}};
}
test('duplicate voice-assist after model failure is status-only and cannot classify or dispatch again',async()=>{
 const failedMessage='What do we pack next?',f=await fixture({failGeneric:true,transcript:failedMessage});
 try{
  const b=f.body();assert.equal((await f.call(b,'voice-reserve')).response.status,201);await f.upload(b);
  const first=await f.call(b,'voice-assist');assert.equal(first.response.status,503);assert.equal(f.calls.asr,1);assert.equal(f.calls.generic,1);
  const before={...f.calls};
  const retry=await f.call(b,'voice-assist');assert.equal(retry.response.status,200);assert.equal(retry.body.status,'failed');assert.equal(retry.body.transcript,failedMessage);
  assert.deepEqual(f.calls,before);assert.equal(f.calls.semantic,1);assert.equal(f.calls.posts,0);
  assert.equal((await f.audit(b.id,'voice_request_assist_started')).length,1);
  assert.equal((await f.db.query('SELECT * FROM ww_ai_shipping_copy_authorizations WHERE request_id=$1',[b.id])).rows.length,0);
 }finally{await f.close();}
});
test('a submission claim followed by pre-chat failure is never restarted by another voice-assist call',async()=>{
 const f=await fixture({failChatInsert:true});
 try{
  const b=f.body();await f.call(b,'voice-reserve');await f.upload(b);
  assert.equal((await f.call(b,'voice-assist')).response.status,503);
  assert.equal((await f.audit(b.id,'voice_request_assist_started')).length,1);
  assert.equal((await f.db.query('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[b.id])).rows.length,0);
  const before={...f.calls};const retry=await f.call(b,'voice-assist');
  assert.equal(retry.response.status,200);assert.equal(retry.body.status,'pending');
  assert.deepEqual(f.calls,before);assert.equal(f.calls.asr,1);assert.equal(f.calls.generic,0);assert.equal(f.calls.posts,0);
 }finally{await f.close();}
});
test('old canonical audio with no prior assist cannot start a new submission after the fresh window',async()=>{
 const f=await fixture();
 try{
  const b={...f.body(),shippingOrderId:null},past=Date.now()-200000;
  const helper=voiceRequests({database:f.database,transaction:f.transaction,now:()=>past,transcribe:async()=>MESSAGE});
  await helper.reserve({requestId:b.id,evidenceId:b.evidenceId,actorId:USER,sessionHash:digest(TOKEN),entityType:'general',entityId:'warehouse',route:ROUTE,isTest:true,dispatchAuthority:false});
  await f.upload(b);await helper.finish({requestId:b.id,actorId:USER,sessionHash:digest(TOKEN)},past+45000);
  const before={...f.calls};const result=await f.call(b,'voice-assist');
  assert.equal(result.response.status,409);assert.equal(result.body.code,'voice_request_expired');
  assert.deepEqual(f.calls,before);assert.equal((await f.audit(b.id,'voice_request_assist_started')).length,0);
  assert.equal((await f.call(b,'voice-status')).body.status,'failed');
  assert.equal((await f.db.query('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[b.id])).rows.length,0);
 }finally{await f.close();}
});
test('issued voice ticket loses execute authority at original expiry while its saved queue receipt remains readable',async t=>{
 const f=await fixture(),realNow=Date.now;
 try{
  if(!(await f.health()).voiceExistingCopyEnabled){t.skip('Positive voice dispatch gate is deliberately disabled; run before enabled release');return;}
  const b=f.body(false),at=realNow();
  assert.equal((await f.call(b,'voice-reserve')).body.executionEnabled,true);await f.upload(b);
  // First submission is still fresh near the end of its 3-minute window.
  Date.now=()=>at+150000;
  assert.equal((await f.call(b,'voice-assist')).body.shippingCopy.status,'queued');assert.equal(f.calls.posts,1);
  const execute=f.tickets[0];assert.equal((await f.redeem(execute)).body.dispatchAllowed,true);
  Date.now=()=>at+181000;
  // The ordinary grant and 90-second ticket remain valid: only the original
  // recording window has expired, so this isolates the voice-specific gate.
  const base=shippingCopyAuthorizations({database:f.database,transaction:f.transaction,secret:()=>SECRET});
  assert.equal((await base.redeem(execute)).dispatchAllowed,true);
  assert.equal((await f.redeem(execute)).body.dispatchAllowed,false);
  const before={...f.calls},status=await f.call(b,'voice-status');
  assert.equal(status.body.shippingCopy.status,'queued');assert.equal(status.body.shippingCopy.reconciled,true);
  assert.equal(f.calls.gets,before.gets+1);assert.equal(f.calls.posts,1);assert.equal(f.calls.asr,1);
  assert.equal(f.calls.semantic,before.semantic);assert.equal(f.calls.source,before.source);
 }finally{Date.now=realNow;await f.close();}
});
