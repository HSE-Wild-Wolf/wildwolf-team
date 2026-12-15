import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {normalizeShippingCopyBinding,issueShippingCopyTicket,verifyShippingCopyTicket,type ShippingCopyBinding} from '../lib/ww-ai-shipping-copy';

const secret='synthetic-shipping-secret-only',now=Date.parse('2026-12-15T12:00:00Z');
const binding:ShippingCopyBinding={version:1,requestId:'a8b91f24-767a-4e04-9f96-0ed1da46b19e',actorId:'user_synthetic_123',
  entityType:'general',entityId:'warehouse',channel:'TikTok',orderId:'1730000000000000001',tracking:'1Z1234567890123456',
  requestedPrinterId:11,printerId:22,station:'Pack Station',document:'label',isTest:false};
const originalFetch=globalThis.fetch;
let networkCalls=0;
globalThis.fetch=async()=>{networkCalls++;throw Error('Network forbidden');};
after(()=>{globalThis.fetch=originalFetch;assert.equal(networkCalls,0);});
const denied=(fn:()=>unknown)=>assert.throws(fn,(e:unknown)=>!!e&&typeof e==='object'&&'code' in e&&e.code==='shipping_copy_ticket');
function signed(value:unknown,domain='shipping-existing-copy-v1'){
  const body=Buffer.from(typeof value==='string'?value:JSON.stringify(value)).toString('base64url');
  return body+'.'+createHmac('sha256',secret).update(domain+':'+body).digest('base64url');
}
const claims=()=>({binding,mode:'execute',issuedAt:now,expiresAt:now+90000});

test('binding normalization fixes field order, preserves exact IDs and does not mutate input',()=>{
  const reversed=Object.fromEntries(Object.entries(binding).reverse());
  const result=normalizeShippingCopyBinding(reversed);
  assert.deepEqual(result,binding);assert.deepEqual(Object.keys(result),Object.keys(binding));
  assert.equal(Object.keys(reversed)[0],'isTest');
  assert.deepEqual(normalizeShippingCopyBinding({...binding,entityType:'work_order',entityId:'WO-123',document:'slip'}),{...binding,entityType:'work_order',entityId:'WO-123',document:'slip'});
});
test('binding rejects extra, missing, coerced and unsafe identifiers',()=>{
  for(const value of [
    {...binding,extra:'ignored'},Object.fromEntries(Object.entries(binding).filter(([key])=>key!=='isTest')),
    {...binding,version:'1'},{...binding,orderId:1730000000000000001},
    {...binding,requestId:'not-a-uuid'},{...binding,requestId:binding.requestId.toUpperCase()},
    {...binding,actorId:''},{...binding,actorId:'x'.repeat(101)},
    {...binding,actorId:'ww-ai-verification-123'},{...binding,actorId:'WW-AI-VERIFICATION-test'},
    {...binding,entityType:'customer_order'},{...binding,entityId:'another_place'},
    {...binding,entityType:'work_order',entityId:''},{...binding,entityType:'work_order',entityId:'x'.repeat(101)},
    {...binding,channel:'Faire'},{...binding,orderId:'12345678901234'},{...binding,orderId:'1'.repeat(21)},
    {...binding,tracking:binding.tracking.toLowerCase()},{...binding,tracking:'1234567'},
    {...binding,tracking:'X'.repeat(41)},{...binding,tracking:'https://evil.test/'},
    {...binding,requestedPrinterId:'11'},{...binding,requestedPrinterId:0},{...binding,printerId:-1},
    {...binding,printerId:1.5},{...binding,printerId:Number.MAX_SAFE_INTEGER+1},
    {...binding,document:'both'},{...binding,document:'extra'},{...binding,isTest:true},
    {...binding,station:''},{...binding,station:' Pack Station '},{...binding,station:'x'.repeat(61)},
    {...binding,station:'setup-test'},{...binding,station:'SeTuP-TeSt'},
    {...binding,station:'Pack\nStation'},{...binding,actorId:'Maryjoooo'},
    {...binding,station:'Office Maryjoooo printer'},{...binding,entityType:'work_order',entityId:'MARYJOOOO-123'}
  ])assert.throws(()=>normalizeShippingCopyBinding(value));
});
test('execute and status tickets round-trip exact bound fields and fixed90second lifetime',()=>{
  for(const mode of ['execute','status'] as const){
    const issued=issueShippingCopyTicket(binding,mode,secret,now);
    assert.equal(issued.issuedAt,now);assert.equal(issued.expiresAt,now+90000);assert.equal(issued.mode,mode);
    assert.deepEqual(verifyShippingCopyTicket(issued.ticket,secret,now),{binding,mode,issuedAt:now,expiresAt:now+90000});
    assert.match(issued.ticket,/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    const fresh=issueShippingCopyTicket(binding,mode,secret,now);
    assert.equal(fresh.ticket,issued.ticket);
  }
  assert.notEqual(issueShippingCopyTicket(binding,'execute',secret,now).ticket,issueShippingCopyTicket(binding,'status',secret,now).ticket);
});
test('every action binding field and mode is authenticated; modified ticket cannot replay altered data',()=>{
  const issued=issueShippingCopyTicket(binding,'execute',secret,now),[body,mac]=issued.ticket.split('.');
  const originals=JSON.parse(Buffer.from(body,'base64url').toString());
  const changes={requestId:'7adc28d1-d888-40c6-916f-060b36428b63',actorId:'another_user',entityType:'work_order',entityId:'WO-1',
    orderId:'1730000000000000002',tracking:'1Z9876543210987654',requestedPrinterId:33,printerId:44,station:'Another Station',document:'slip',isTest:true};
  for(const [field,value] of Object.entries(changes)){
    const altered=structuredClone(originals);altered.binding[field]=value;
    denied(()=>verifyShippingCopyTicket(Buffer.from(JSON.stringify(altered)).toString('base64url')+'.'+mac,secret,now));
  }
  const alteredMode={...originals,mode:'status'};
  denied(()=>verifyShippingCopyTicket(Buffer.from(JSON.stringify(alteredMode)).toString('base64url')+'.'+mac,secret,now));
  denied(()=>verifyShippingCopyTicket(issued.ticket,secret+'wrong',now));
  denied(()=>verifyShippingCopyTicket(signed(claims(),'another-domain'),secret,now));
});
test('expiry is strict and future issue tolerance is at most5seconds',()=>{
  const issued=issueShippingCopyTicket(binding,'execute',secret,now);
  assert.ok(verifyShippingCopyTicket(issued.ticket,secret,now+89999));
  denied(()=>verifyShippingCopyTicket(issued.ticket,secret,now+90000));
  assert.ok(verifyShippingCopyTicket(issueShippingCopyTicket(binding,'execute',secret,now+5000).ticket,secret,now));
  denied(()=>verifyShippingCopyTicket(issueShippingCopyTicket(binding,'execute',secret,now+5001).ticket,secret,now));
  for(const c of [
    {...claims(),issuedAt:now+0.5,expiresAt:now+90000.5},
    {...claims(),issuedAt:String(now)},{...claims(),expiresAt:now+90001},
    {...claims(),issuedAt:now-100000,expiresAt:now-10000},
    {...claims(),issuedAt:-90000,expiresAt:0},{...claims(),expiresAt:Number.MAX_SAFE_INTEGER+1}
  ])denied(()=>verifyShippingCopyTicket(signed(c),secret,now));
});
test('signed unknown claims, invalid modes and noncanonical JSON still reject',()=>{
  for(const value of [
    {...claims(),scope:'extra'},{...claims(),mode:'print'},
    {...claims(),binding:{...binding,command:'buy another label'}},
    Object.fromEntries(Object.entries(claims()).filter(([key])=>key!=='mode')),
    JSON.stringify(claims(),null,2),
    JSON.stringify({...claims(),binding:Object.fromEntries(Object.entries(binding).reverse())}),
    '{"binding":'+JSON.stringify(binding)+',"mode":"status","mode":"execute","issuedAt":'+now+',"expiresAt":'+(now+90000)+'}'
  ])denied(()=>verifyShippingCopyTicket(signed(value),secret,now));
});
test('malformed, oversized and noncanonical base64 tickets reject without accepting equivalent encodings',()=>{
  const issued=issueShippingCopyTicket(binding,'execute',secret,now),[body,mac]=issued.ticket.split('.');
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const noncanonicalMac=mac.slice(0,-1)+alphabet[alphabet.indexOf(mac.at(-1)!)+1];
  assert.deepEqual(Buffer.from(mac,'base64url'),Buffer.from(noncanonicalMac,'base64url'));
  for(const value of [
    null,{},'',body,issued.ticket+'.x',body+'=.'+mac,body+'.'+mac+'=',body+'.'+noncanonicalMac,
    '!.'+mac,'A'.repeat(5463)+'.'+mac,signed('x'.repeat(4097)),signed('{broken JSON')
  ])denied(()=>verifyShippingCopyTicket(value,secret,now));
});
test('configuration, clock and mode failures are explicit; helper never creates external authorization',()=>{
  for(const key of ['', 'short',undefined]){
    assert.throws(()=>issueShippingCopyTicket(binding,'execute',key as string,now),(e:unknown)=>!!e&&typeof e==='object'&&'code' in e&&e.code==='shipping_copy_configuration');
    assert.throws(()=>verifyShippingCopyTicket('invalid',key as string,now));
  }
  for(const clock of [-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,Number.MAX_SAFE_INTEGER]){
    assert.throws(()=>issueShippingCopyTicket(binding,'execute',secret,clock));
  }
  denied(()=>issueShippingCopyTicket(binding,'extra' as never,secret,now));
  assert.equal(networkCalls,0);
});
