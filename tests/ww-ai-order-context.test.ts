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

