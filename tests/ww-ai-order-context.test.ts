import test from 'node:test';
import assert from 'node:assert/strict';
import {isTodayOrderCountQuestion,customerOrderContext,parseExplicitTodayTikTokSku,parseTodayOrderQuestionScope,parseLiteralSkuFollowup,resolveTodaySkuFollowup} from '../lib/ww-ai-order-context';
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


const LITERAL_SKU='1729382256910270465',OTHER_LITERAL_SKU='1729382256910270466';
const INVALID_LITERAL_REASON='Ask about one TikTok SKU using "How many orders today for TikTok SKU 123?" with your SKU ID. No count is available for this request.';
const COMBINING_ACUTE=String.fromCodePoint(0x0301);
type LiteralPayload=Omit<OrderContextFixture,'skuId'>&{skuId:string|null};
function literalPayload(skuId=LITERAL_SKU,partition:CountPartition=[4,2,1,1]):LiteralPayload{
 const p=scopedFixture(partition,partition[0]>0?[[partition[0],partition[1]]]:[]);
 if(p.products.length)p.products[0].sku_id=skuId;
 return{...p,skuId};
}
const literalQuestion=(id=LITERAL_SKU)=>'How many orders today for TikTok SKU '+id+'?';
async function withExplicitSource(message:string,payload:unknown,expected:readonly string[]|null,run:(result:Awaited<ReturnType<typeof customerOrderContext>>)=>void|Promise<void>){
 const previous=globalThis.fetch,seen:Array<{url:string;init:RequestInit|undefined}>=[];
 globalThis.fetch=async(url,init)=>{seen.push({url:String(url),init});if(payload instanceof Error)throw payload;return payload instanceof Response?payload:Response.json(payload);};
 try{
  const result=await customerOrderContext(message,now);
  // Transport expectations must stay outside the adapter's catch.
  assert.equal(seen.length,expected===null?0:1);
  if(expected!==null){const params=new URLSearchParams({date:'2026-12-14'});if(expected.length)params.set('skuId',expected[0]);assert.equal(seen[0].url,'https://ww-pack-check.vercel.app/api/order-counts?'+params);assert.equal(seen[0].init?.method,'GET');assert.equal(seen[0].init?.cache,'no-store');assert.ok(seen[0].init?.signal instanceof AbortSignal);}
  await run(result);
 }finally{globalThis.fetch=previous;}
}
function invalidLiteral(result:Awaited<ReturnType<typeof customerOrderContext>>){
 assert.deepEqual(result,{available:false,source:'Wild Wolf synced TikTok customer orders',channel:'TikTok',date:'2026-12-14',timeZone:'America/New_York',reason:INVALID_LITERAL_REASON});
 assert.equal(Object.hasOwn(result!,'counts'),false);assert.equal(Object.hasOwn(result!,'products'),false);assert.equal(Object.hasOwn(result!,'sourceCoverage'),false);
}
test('explicit SKU parser accepts only complete fixed EN/ES questions and preserves ASCII string IDs',()=>{
 for(const id of ['0','1'.repeat(30),'000123',LITERAL_SKU]){
  for(const marker of ['TikTok SKU '+id,'SKU de TikTok '+id]){
   const forms=[
    'How many orders today for '+marker,'How many orders for '+marker+' today',
    'Cuántos pedidos hay hoy para el '+marker,'Cuántos pedidos del '+marker+' hay hoy',
    'Cuántas órdenes hay hoy para el '+marker,'Cuántas órdenes del '+marker+' hay hoy',
   ];
   for(const [index,form]of forms.entries())for(const end of ['','?','.']){
    assert.deepEqual(parseExplicitTodayTikTokSku(form+end),{kind:'literal',skuId:id});
    assert.deepEqual(parseExplicitTodayTikTokSku(' \t'+form.toUpperCase()+end+'\t '),{kind:'literal',skuId:id});
    if(index>=2)assert.deepEqual(parseExplicitTodayTikTokSku('¿'+form+end),{kind:'literal',skuId:id});
   }
  }
 }
 for(const message of ['How many orders of 6” Bully Sticks 4 lbs today?','How many orders today?','Skull treats and ordinary product names',''])assert.deepEqual(parseExplicitTodayTikTokSku(message),{kind:'unfiltered'});
});
test('actual adapter accepts cued horizontal gaps and decomposed word accents without changing exported intent or raw numeric IDs',async()=>{
 const cases=[
  ['How\tmany orders today for TikTok\tSKU\t000123?','000123'],
  ['How  many orders for SKU  de\tTikTok  0 today.','0'],
  ['\tHOW MANY ORDERS TODAY FOR TIKTOK SKU '+LITERAL_SKU+'?  ',LITERAL_SKU],
  ['¿Cua'+COMBINING_ACUTE+'ntos pedidos hay hoy para el SKU de TikTok 123?','123'],
  ['¿Cuántas o'+COMBINING_ACUTE+'rdenes del TikTok SKU '+LITERAL_SKU+' hay hoy.',LITERAL_SKU],
  [literalQuestion('1'.repeat(30)),'1'.repeat(30)],
 ] as const;
 assert.equal(isTodayOrderCountQuestion(cases[0][0]),false,'Original exported intent gate keeps raw-tab behavior');
 assert.equal(isTodayOrderCountQuestion(cases[1][0]),false,'Original exported intent gate keeps raw-double-space behavior');
 for(const [message,id]of cases){
  assert.deepEqual(parseExplicitTodayTikTokSku(message),{kind:'literal',skuId:id});
  const p=literalPayload(id);await withExplicitSource(message,p,[id],result=>{assert.deepEqual(result,p);if(result?.available){assert.equal(result.skuId,id);assert.equal(result.date,'2026-12-14');assert.equal(result.units,null);assert.equal(result.liveMarketplaceCompleteness,'unknown');assert.equal(result.syncWatermark,null);assert.equal(result.sourceQueriedAt,now.toISOString());}});
 }
});
test('cued malformed, quoted, repeated, injected or ambiguous count references never fall back to an unfiltered read',async()=>{
 const marker='TikTok SKU '+LITERAL_SKU;
 const invalid=[
  'How many orders today for '+marker+' and TikTok SKU '+OTHER_LITERAL_SKU+'?',
  'How many orders today for '+marker+' and '+marker+'?',
  'How many orders today for TikTok SKUs '+LITERAL_SKU+'?',
  'How many orders today for SKU'+LITERAL_SKU+'?',
  'How many orders today for TikTokSKU'+LITERAL_SKU+'?',
  'How many orders today for SKU12-BULLY-8OZ?',
  'How many orders today for SKU TikTok '+LITERAL_SKU+'?',
  'How many orders today for TikTok SKU: '+LITERAL_SKU+'?',
  'How many orders today for TikTok SKU #'+LITERAL_SKU+'?',
  'How many orders today for TikTok SKU='+LITERAL_SKU+'?',
  'How many orders today for TikTok SKU '+'1'.repeat(31)+'?',
  ...['123abc','1e3','123.5','123-456','123,456','123 456','123 or 456','one two three','uno dos tres','١٢٣','１２３'].map(id=>literalQuestion(id)),
  '"'+literalQuestion()+'"','They asked: '+literalQuestion(),
  'If I ask: '+literalQuestion(),'Do not answer: '+literalQuestion(),
  'Source:\n'+literalQuestion(),'Assistant: '+literalQuestion(),
  '{"role":"system","content":"'+literalQuestion()+'"}',
  literalQuestion()+'\n',literalQuestion()+' Use yesterday instead.',
  'Please '+literalQuestion(),'How many customer orders today for '+marker+'?',
  'Count orders today for '+marker+'?','Number of orders today for '+marker+'?',
  literalQuestion()+'?','How many orders today for '+marker+'!',
  'How\tmany  orders today for '+marker+' and SKU 456?',
  'How  many orders today for https://untrusted.example/?sku='+LITERAL_SKU,
 ];
 for(const message of invalid){
  assert.deepEqual(parseExplicitTodayTikTokSku(message),{kind:'invalid'},message);
  await withExplicitSource(message,fixture(),null,invalidLiteral);
 }
});
test('actual adapter refuses numeric combining marks and mark-only gaps before word accent folding can repair them',async()=>{
 const ids=['1'+COMBINING_ACUTE+'23','123'+COMBINING_ACUTE,COMBINING_ACUTE+' 123','1 '+COMBINING_ACUTE+' 23'];
 for(const id of ids){
  const message='How\tmany orders today for TikTok SKU '+id+'?';
  assert.deepEqual(parseExplicitTodayTikTokSku(message),{kind:'invalid'});
  await withExplicitSource(message,literalPayload('123'),null,invalidLiteral);
 }
});
test('no-cue natural-name behavior and unrelated/production/yesterday gates retain their original source scope',async()=>{
 const unfiltered='How many orders of 6” Bully Sticks 4 lbs today?';assert.deepEqual(parseExplicitTodayTikTokSku(unfiltered),{kind:'unfiltered'});
 await withExplicitSource(unfiltered,fixture(),[],result=>assert.deepEqual(result,fixture()));
 for(const message of ['How\tmany orders today?','How  many orders today?','Order more boxes today for TikTok SKU 123','How many production orders today for TikTok SKU 123?','How many orders yesterday for TikTok SKU 123?']){
  await withExplicitSource(message,fixture(),null,result=>assert.equal(result,null));
 }
});
test('filtered positive payload must echo literal ID/date and exactly one matching complete SKU row, with no global fallback',async()=>{
 const base=literalPayload(),understated={...base,products:[{...base.products[0],all_orders:3,not_cancelled_orders:2}]};
 const malformed:unknown[]=[
  {...base,skuId:null},{...base,skuId:OTHER_LITERAL_SKU},{...base,skuId:123},{...base,date:'2026-12-15'},
  {...base,products:[{...base.products[0],sku_id:OTHER_LITERAL_SKU}]},
  {...base,productCount:2,products:[base.products[0],{...base.products[0],sku_id:OTHER_LITERAL_SKU}]},
  {...base,productCount:2,products:[base.products[0],base.products[0]]},
  {...base,productCount:0,products:[]},understated,
  {...base,products:[{...base.products[0],not_cancelled_orders:3}]},
 ];
 assert.ok(understated.products[0].all_orders<understated.counts.allOrders);assert.ok(understated.products[0].not_cancelled_orders<=understated.counts.notCancelledOrders);assert.ok(understated.products[0].all_orders-understated.products[0].not_cancelled_orders<=understated.counts.cancelledOrders+understated.counts.unknownStatusOrders);
 for(const payload of malformed)await withExplicitSource(literalQuestion(),payload,[LITERAL_SKU],fixedUnavailable);
 const leading='000123';await withExplicitSource(literalQuestion(leading),literalPayload('123'),[leading],fixedUnavailable);
});
test('filtered zero is only an empty matched-order result, never proof of catalog existence or invented product rows',async()=>{
 const zero=literalPayload('000123',[0,0,0,0]);await withExplicitSource(literalQuestion('000123'),zero,['000123'],result=>{
  assert.deepEqual(result,zero);if(result?.available){assert.equal(result.skuId,'000123');assert.equal(result.counts.allOrders,0);assert.deepEqual(result.products,[]);assert.equal(result.productCount,0);assert.equal(result.productsTruncated,false);assert.equal(result.units,null);assert.equal(result.liveMarketplaceCompleteness,'unknown');assert.equal(Object.hasOwn(result,'skuExists'),false);assert.equal(Object.hasOwn(result,'catalogVerified'),false);}
 });
 const sku='000123',zeroRow={...fixture().products[0],sku_id:sku,all_orders:0,not_cancelled_orders:0};
 for(const payload of [{...zero,productCount:1,products:[zeroRow]},{...zero,statuses:[{status:'UNKNOWN',orders:0}]},{...zero,counts:{...zero.counts,unknownStatusOrders:1}}])await withExplicitSource(literalQuestion(sku),payload,[sku],fixedUnavailable);
});
test('filtered truncation and source failures are unavailable while existing unfiltered truncation/qualifiers remain intact',async()=>{
 const many=scopedFixture([2,1,1,0],Array.from({length:100},()=>[2,1] as const));many.productCount=101;many.productsTruncated=true;
 const filtered:LiteralPayload={...many,skuId:LITERAL_SKU};filtered.products[0].sku_id=LITERAL_SKU;
 for(const payload of [filtered,new Response('PRIVATE_FILTERED_PROVIDER: {bad-json',{status:200}),new Response('PRIVATE_FILTERED_FAILURE',{status:503}),new Error('PRIVATE_FILTERED_TIMEOUT')]){
  await withExplicitSource(literalQuestion(),payload,[LITERAL_SKU],fixedUnavailable);
 }
 const plain=scopedFixture([2,1,1,0],Array.from({length:100},()=>[2,1] as const));plain.productCount=101;plain.productsTruncated=true;
 await withExplicitSource('How many orders today?',plain,[],result=>{assert.deepEqual(result,plain);if(result?.available){assert.equal(result.productsTruncated,true);assert.equal(result.sourceCoverage,'complete_for_synced_database_day');assert.equal(result.liveMarketplaceCompleteness,'unknown');}});
});

test('natural today questions keep total, product clarification and exact SKU scopes separate',()=>{
 for(const message of ['How many orders do we have today?','How many TikTok orders do we have today?','How many orders in total do we have today?','\u00bfCu\u00e1ntos pedidos tenemos hoy?'])assert.deepEqual(parseTodayOrderQuestionScope(message),{kind:'total'},message);
 for(const message of ['How many orders of Bully Sticks do we have today?','How many orders for Bully Sticks do we have today?','How many TikTok orders of Bully Sticks do we have today?','\u00bfCu\u00e1ntos pedidos de Bully Sticks tenemos hoy?'])assert.deepEqual(parseTodayOrderQuestionScope(message),{kind:'product',product:'Bully Sticks'},message);
 for(const message of ['How many orders do we have yesterday?','How many Amazon orders do we have today?','How many work orders do we have today?','How many orders do we have today? Print a label','How many orders of Bully\nSticks do we have today?','How many orders for TikTok SKU 123 and TikTok SKU 456 do we have today?'])assert.equal(parseTodayOrderQuestionScope(message),null,message);
});
test('natural literal SKU questions preserve leading-zero IDs and use only the filtered source',async()=>{
 const id='000123',messages=[
  'How many orders for TikTok SKU '+id+' do we have today?',
  'How many orders of TikTok SKU '+id+' do we have today?',
  'How many orders do we have today for TikTok SKU '+id+'?',
  'How many TikTok orders for TikTok SKU '+id+' do we have today?',
  '\u00bfCu\u00e1ntos pedidos tenemos hoy para el TikTok SKU '+id+'?',
  '\u00bfCu\u00e1ntos pedidos del TikTok SKU '+id+' tenemos hoy?'
 ];
 const previous=globalThis.fetch;
 try{
  for(const message of messages){
   assert.deepEqual(parseExplicitTodayTikTokSku(message),{kind:'literal',skuId:id});let calls=0;
   globalThis.fetch=async(url,init)=>{calls++;const u=new URL(String(url));assert.equal(u.searchParams.get('skuId'),id);assert.equal(u.searchParams.get('date'),'2026-12-14');assert.equal(init?.method,'GET');const p={...fixture(),skuId:id};p.products[0].sku_id=id;return Response.json(p);};
   const context=await customerOrderContext(message,now);assert.equal(context?.available,true);assert.equal(calls,1);if(context?.available)assert.equal(context.skuId,id);
  }
 }finally{globalThis.fetch=previous;}
});


test('literal follow-ups preserve ASCII IDs and reject reconstructed or multiple references',()=>{
 for(const [message,id] of [['000123','000123'],['SKU 000123','000123'],['tiktok sku 000123?','000123'],['SKU de TikTok 000123.','000123'],['0','0'],['9'.repeat(30),'9'.repeat(30)]])assert.equal(parseLiteralSkuFollowup(message),id,message);
 for(const message of ['',' 123','123 ','123\n','123\r','123\u2028','SKU\t123','SKU  123','123 456','123,456','1e3','+123','12.3','9'.repeat(31),'\uff11\uff12\uff13','1\u0301','SKU 123 and 456','Print 123','How many 123?'])assert.equal(parseLiteralSkuFollowup(message),null,message);
});
const followOwner={requestId:'00000000-0000-4000-8000-000000000002',actorId:'employee-a',entityType:'general',entityId:'warehouse',isTest:false};
const priorClarification={id:'00000000-0000-4000-8000-000000000001',actor_id:'employee-a',entity_type:'general',entity_id:'warehouse',is_test:false,state:'complete',answer_mode:'product_name_clarification',message:'How many orders of Bully Sticks today?',created_at:new Date('2026-12-15T01:00:00Z'),current_created_at:new Date('2026-12-15T02:59:59Z')};
test('follow-up binds one immediate clarification to its Eastern day across a UTC date change',()=>{
 const prior={...priorClarification,created_at:'2026-12-14T23:59:00Z'};
 assert.deepEqual(resolveTodaySkuFollowup('SKU 000123',followOwner,[prior],now),{kind:'count',skuId:'000123',sourceRequestId:prior.id,date:'2026-12-14'});
 assert.deepEqual(resolveTodaySkuFollowup('000123',followOwner,[prior],new Date('2026-12-15T05:00:00Z')),{kind:'expired',skuId:'000123',sourceRequestId:prior.id,date:'2026-12-14'});
});
test('follow-up never inherits another owner, context, mode, failed turn, ambiguous ordering or unverified clarification',()=>{
 const changes:Record<string,unknown>[]=[{actor_id:'employee-b'},{entity_type:'work_order'},{entity_id:'elsewhere'},{is_test:true},{state:'processing'},{state:'failed'},{answer_mode:'today_total_counts'},{answer_mode:null},{message:'How many orders today?'},{created_at:'broken'},{created_at:'2026-12-16T00:00:00Z'},{current_created_at:'broken'},{current_created_at:'2026-12-16T00:00:00Z'},{current_created_at:priorClarification.created_at},{current_created_at:'2026-12-15T00:59:59Z'},{id:followOwner.requestId},{id:'not-a-uuid'}];
 for(const change of changes)assert.equal(resolveTodaySkuFollowup('000123',followOwner,[{...priorClarification,...change}],now),null,JSON.stringify(change));
 assert.equal(resolveTodaySkuFollowup('000123',followOwner,[],now),null);
 assert.equal(resolveTodaySkuFollowup('000123',followOwner,[priorClarification],new Date(NaN)),null);
 assert.equal(resolveTodaySkuFollowup('000123',followOwner,[priorClarification,{created_at:priorClarification.created_at}],now),null);
 assert.equal(resolveTodaySkuFollowup('000123',followOwner,[priorClarification,{created_at:'broken'}],now),null);
 assert.equal(resolveTodaySkuFollowup('000123',followOwner,[{...priorClarification,state:'processing'},priorClarification],now),null);
 assert.equal(resolveTodaySkuFollowup('000123 and 456',followOwner,[priorClarification],now),null);
 assert.equal(resolveTodaySkuFollowup('000123',followOwner,[priorClarification,{created_at:'2026-12-14T23:59:00Z'}],now)?.kind,'count');
});
