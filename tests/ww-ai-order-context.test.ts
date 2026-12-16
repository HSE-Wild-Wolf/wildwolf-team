import test from 'node:test';
import assert from 'node:assert/strict';
import {isTodayOrderCountQuestion,customerOrderContext} from '../lib/ww-ai-order-context';
const now=new Date('2026-12-15T03:00:00Z');
function fixture(){return {available:true,source:'Wild Wolf synced TikTok customer orders',channel:'TikTok',metric:'distinct_orders_created',date:'2026-12-14',timeZone:'America/New_York',skuId:null,
  sourceQueriedAt:now.toISOString(),retrievedAt:now.toISOString(),sourceCoverage:'complete_for_synced_database_day',liveMarketplaceCompleteness:'unknown',syncWatermark:null,latestOrderUpdateAt:null,
  counts:{allOrders:1,notCancelledOrders:1,cancelledOrders:0,unknownStatusOrders:0},statuses:[{status:'COMPLETED',orders:1}],
  products:[{sku_id:'1729382256910270465',product_names:['Bully Sticks'],variant_names:['12 inch / 8 oz'],all_orders:1,not_cancelled_orders:1}],productsTruncated:false,productCount:1,units:null,unitsNote:'Not unit counts'};}
test('count intent accepts English/Spanish and excludes unrelated/production requests',()=>{
  for(const m of ['How many orders of 12 inch bully sticks today?','¿Cuántos pedidos de palitos tenemos hoy?','¿Cuántas órdenes hay hoy?'])assert.equal(isTodayOrderCountQuestion(m),true,m);
  for(const m of ['Order more boxes today','Print my order label today','How many production orders today?','How many work orders today?','¿Cuántas órdenes de trabajo hay hoy?','How many orders yesterday?'])assert.equal(isTodayOrderCountQuestion(m),false,m);
});
test('adapter is read-only, uses Eastern date, and preserves external ID/source limits',async()=>{
  const old=globalThis.fetch;
  try{
    globalThis.fetch=async(url,init)=>{assert.equal(new URL(String(url)).searchParams.get('date'),'2026-12-14');assert.equal(init?.method,'GET');assert.equal(init?.cache,'no-store');return Response.json(fixture());};
    const p=await customerOrderContext('How many orders today?',now);assert.equal(p?.available,true);if(p?.available){assert.equal(p.products[0].sku_id,'1729382256910270465');assert.equal(p.liveMarketplaceCompleteness,'unknown');}
  }finally{globalThis.fetch=old;}
});
test('failures, malformed coverage and inconsistent counts never become zero',async()=>{
  const old=globalThis.fetch;
  try{
    for(const mutate of [(p:any)=>{p.counts.allOrders=5;},(p:any)=>{p.date='2026-12-15';},(p:any)=>{p.skuId='123';},(p:any)=>{p.productCount=101;},(p:any)=>{p.products[0].all_orders=8;},(p:any)=>{p.statuses=[];},(p:any)=>{p.products.push(p.products[0]);p.productCount=2;}]){
      const p=fixture();mutate(p);globalThis.fetch=async()=>Response.json(p);assert.equal((await customerOrderContext('How many orders today?',now))?.available,false);
    }
    globalThis.fetch=async()=>Response.json({error:'no source'},{status:503});assert.equal((await customerOrderContext('How many orders today?',now))?.available,false);
    globalThis.fetch=async()=>{throw new Error('timeout');};assert.equal((await customerOrderContext('How many orders today?',now))?.available,false);
    let calls=0;globalThis.fetch=async()=>{calls++;throw new Error('must not call');};assert.equal(await customerOrderContext('Order more boxes today',now),null);assert.equal(calls,0);
  }finally{globalThis.fetch=old;}
});



type OrderContextFixture=ReturnType<typeof fixture>;
type CountPartition=readonly [all:number,noncancelled:number,cancelled:number,unknown:number];
function scopedFixture([all,noncancelled,cancelled,unknown]:CountPartition,skus:ReadonlyArray<readonly[all:number,noncancelled:number]>):OrderContextFixture{
 const p=fixture();p.counts={allOrders:all,notCancelledOrders:noncancelled,cancelledOrders:cancelled,unknownStatusOrders:unknown};
 p.statuses=[{status:'COMPLETED',orders:noncancelled},{status:'CANCELLED',orders:cancelled},{status:'UNKNOWN',orders:unknown}].filter(s=>s.orders>0);
 p.products=skus.map(([all_orders,not_cancelled_orders],index)=>({...fixture().products[0],sku_id:'172938225691027'+String(index+1).padStart(4,'0'),all_orders,not_cancelled_orders}));
 p.productCount=p.products.length;return p;
}
async function withCountSource(payload:OrderContextFixture|Response,run:(result:Awaited<ReturnType<typeof customerOrderContext>>)=>void|Promise<void>){
 const previous=globalThis.fetch,seen:Array<{url:string;init:RequestInit|undefined}>=[];
 globalThis.fetch=async(url,init)=>{seen.push({url:String(url),init});return payload instanceof Response?payload:Response.json(payload);};
 try{
  const result=await customerOrderContext('How many orders of this exact product today?',now);
  // Validate transport outside the adapter's catch, so a bad-URL assertion
  // cannot be swallowed and mistaken for a valid unavailable test result.
  assert.equal(seen.length,1);assert.equal(seen[0].url,'https://ww-pack-check.vercel.app/api/order-counts?date=2026-12-14');
  assert.equal(seen[0].init?.method,'GET');assert.equal(seen[0].init?.cache,'no-store');assert.ok(seen[0].init?.signal instanceof AbortSignal);
  await run(result);
 }finally{globalThis.fetch=previous;}
}
function fixedUnavailable(result:Awaited<ReturnType<typeof customerOrderContext>>){
 assert.deepEqual(result,{available:false,source:'Wild Wolf synced TikTok customer orders',channel:'TikTok',date:'2026-12-14',timeZone:'America/New_York',reason:'Counts could not be verified. This is not zero.'});
 assert.equal(Object.hasOwn(result!,'counts'),false);assert.equal(Object.hasOwn(result!,'products'),false);
 assert.equal(Object.hasOwn(result!,'sourceCoverage'),false,'An unavailable source must not invent complete coverage');
}

test('each SKU must fit both global status subsets, not merely its own all-orders count',async()=>{
 const cases=[
  {global:[2,0,2,0],sku:[2,2],reason:'SKU noncancelled2 exceeds global noncancelled0'},
  {global:[4,3,0,1],sku:[3,1],reason:'SKU complement2 exceeds cancelled+unknown1'},
  {global:[4,2,1,1],sku:[4,1],reason:'SKU complement3 exceeds combined cancelled+unknown2'},
 ] as const;
 for(const c of cases){
  const p=scopedFixture(c.global,[c.sku]);assert.equal(p.counts.allOrders,p.counts.notCancelledOrders+p.counts.cancelledOrders+p.counts.unknownStatusOrders);
  assert.equal(p.statuses.reduce((sum,s)=>sum+s.orders,0),p.counts.allOrders);
  assert.ok(p.products[0].not_cancelled_orders<=p.products[0].all_orders,c.reason);assert.ok(p.products[0].all_orders<=p.counts.allOrders,c.reason);
  await withCountSource(p,fixedUnavailable);
 }
});
test('valid combined-bucket boundary/interior, all-cancelled, all-unknown, all-noncancelled and valid zero payloads remain available',async()=>{
 const cases=[
  {global:[4,2,1,1],skus:[[4,2]]},{global:[6,3,1,2],skus:[[3,2]]},
  {global:[2,0,2,0],skus:[[2,0]]},{global:[2,0,0,2],skus:[[2,0]]},
  {global:[2,2,0,0],skus:[[2,2]]},{global:[0,0,0,0],skus:[]},
 ] as const;
 for(const c of cases){
  const p=scopedFixture(c.global,c.skus),before=structuredClone(p);
  await withCountSource(p,result=>{assert.deepEqual(result,p);assert.equal(result?.available,true);if(result?.available){assert.equal(result.liveMarketplaceCompleteness,'unknown');assert.equal(result.syncWatermark,null);assert.equal(result.units,null);assert.equal(result.sourceQueriedAt,now.toISOString());assert.equal(result.retrievedAt,now.toISOString());}});
  assert.deepEqual(p,before);
 }
});
test('distinct SKUs can overlap completely and positive order sets need not expose any SKU rows',async()=>{
 const overlap=scopedFixture([2,1,1,0],[[2,1],[2,1]]);
 assert.ok(overlap.products.reduce((sum,s)=>sum+s.all_orders,0)>overlap.counts.allOrders);
 assert.ok(overlap.products.reduce((sum,s)=>sum+s.not_cancelled_orders,0)>overlap.counts.notCancelledOrders);
 await withCountSource(overlap,result=>assert.deepEqual(result,overlap));
 const noSkus=scopedFixture([3,2,1,0],[]);await withCountSource(noSkus,result=>{assert.deepEqual(result,noSkus);assert.equal(result?.available,true);});
});
test('a displayed UNKNOWN status may mix raw literal UNKNOWN and SQL NULL without redefining provider buckets',async()=>{
 const p=scopedFixture([2,1,0,1],[[2,1]]);p.statuses=[{status:'UNKNOWN',orders:2}];
 assert.notEqual(p.statuses[0].orders,p.counts.unknownStatusOrders);
 await withCountSource(p,result=>assert.deepEqual(result,p));
});
test('truncated 100-of-101 SKU coverage preserves overlap/qualifiers but any invalid last returned subset makes all context unavailable',async()=>{
 const valid=scopedFixture([2,1,1,0],Array.from({length:100},()=>[2,1] as const));valid.productCount=101;valid.productsTruncated=true;
 valid.products[99].product_names=['  Untrusted <product> & original text  '];valid.products[99].variant_names=['Exact / 4 lb / Bag'];
 await withCountSource(valid,result=>{assert.deepEqual(result,valid);if(result?.available){assert.equal(result.products.length,100);assert.equal(result.productCount,101);assert.equal(result.productsTruncated,true);assert.equal(result.units,null);assert.equal(result.liveMarketplaceCompleteness,'unknown');assert.equal(result.sourceCoverage,'complete_for_synced_database_day');}});
 for(const [partition,last]of [[[2,0,2,0],[2,2]],[[4,3,0,1],[3,1]]] as const){
  const invalid=scopedFixture(partition,Array.from({length:100},()=>partition[1]===0?[1,0] as const:[1,1] as const));
  invalid.productCount=101;invalid.productsTruncated=true;invalid.products[99]={...invalid.products[99],all_orders:last[0],not_cancelled_orders:last[1]};
  await withCountSource(invalid,fixedUnavailable);
 }
});
test('malformed JSON remains the same unavailable result without leaking provider text or manufacturing zero',async()=>{
 await withCountSource(new Response('PRIVATE_PROVIDER_DETAIL: {not-json',{status:200,headers:{'content-type':'application/json'}}),fixedUnavailable);
});
