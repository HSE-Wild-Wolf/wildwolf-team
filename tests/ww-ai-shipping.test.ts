import test from 'node:test';
import assert from 'node:assert/strict';
import {groundedShippingArgs,readShippingPreflight,shippingPreflightArgs,shippingPreflightTool} from '../lib/ww-ai-shipping-context';
import {assistEmployee} from '../lib/ww-ai-model';

const ORDER='577692655550369918',OTHER='577548974090916846',TRACKING='1ZV5676H0333192445',PRINTER=76105454;
const args=(changes:Record<string,unknown>={})=>({channel:'TikTok',orderId:ORDER,tracking:null,printerId:null,...changes});
const payload=(changes:Record<string,unknown>={})=>({
  version:1,status:'found',errorCode:null,channel:'TikTok',orderId:ORDER,checkedAt:new Date().toISOString(),
  source:'synced_tiktok_order',liveMarketplaceCompleteness:'unknown',orderStatus:'AWAITING_SHIPMENT',orderStage:'open',
  tracking:{state:'selected',selected:TRACKING,candidates:[{tracking:TRACKING,kind:'primary',provenance:['synced_order']}]},
  document:{state:'primary_cache_candidate_unverified',kind:'primary'},
  printer:{state:'not_selected',requestedId:null,id:null,name:null,computer:null,driverState:null,computerState:null,aliasResolved:false},
  scope:{resend:'unverified',combinedOrders:'unverified',documentBarcode:'unverified'},
  readOnly:true,postagePurchased:false,printQueued:false,physicalPrintVerified:false,...changes,
});
const printerPayload=(changes:Record<string,unknown>={})=>payload({printer:{
  state:'ready',requestedId:PRINTER,id:PRINTER,name:'Packing Zebra',computer:'WW-Scan-1',
  driverState:'online',computerState:'connected',aliasResolved:false,...changes,
}});
const call=(changes:Record<string,unknown>={})=>({
  type:'function_call',id:'fc_synthetic',call_id:'call_synthetic',name:shippingPreflightTool.name,status:'completed',
  arguments:JSON.stringify(args()),...changes,
});
const message=(text='The lookup is read-only; nothing was printed or purchased.')=>({
  type:'message',id:'msg_synthetic',status:'completed',role:'assistant',phase:'final_answer',
  content:[{type:'output_text',text}],
});
const result=(output:unknown[],changes:Record<string,unknown>={})=>({
  status:'completed',output,usage:{input_tokens:11,output_tokens:7},...changes,
});
const isCode=(code:string)=>(e:any)=>e?.code===code;
async function mockedFetch<T>(mock:typeof fetch,run:()=>Promise<T>){
  const oldFetch=globalThis.fetch,oldKey=process.env.OPENAI_API_KEY;
  globalThis.fetch=mock;process.env.OPENAI_API_KEY='synthetic-test-key-only';
  try{return await run();}finally{globalThis.fetch=oldFetch;if(oldKey===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=oldKey;}
}

test('shipping arguments require exact typed strings, explicit optional nulls, and no authority extras',()=>{
  assert.deepEqual(shippingPreflightArgs.parse(args()),args());
  for(const change of [
    {channel:'Faire'},{orderId:Number(ORDER)},{orderId:'WO-123'},{orderId:ORDER+'1'.repeat(10)},
    {tracking:'bad tracking'},{tracking:TRACKING.toLowerCase()},{printerId:'76105454'},
    {printerId:0},{printerId:Number.MAX_SAFE_INTEGER+1},{execute:true},{url:'https://evil.example/'},
  ])assert.throws(()=>groundedShippingArgs(args(change),ORDER+' '+TRACKING+' '+PRINTER),isCode('ai_tool_invalid'));
  for(const key of ['tracking','printerId']){const a:any=args();delete a[key];assert.throws(()=>groundedShippingArgs(a,ORDER),isCode('ai_tool_invalid'));}
});

test('grounding rejects invented order, tracking and printer references without reading a source',()=>{
  assert.deepEqual(groundedShippingArgs(args(), 'Can I copy TikTok order '+ORDER+'?'),args());
  assert.deepEqual(groundedShippingArgs(args({tracking:TRACKING,printerId:PRINTER}),ORDER+' '+TRACKING.toLowerCase()+' printer '+PRINTER),args({tracking:TRACKING,printerId:PRINTER}));
  for(const [a,text] of [
    [args(),OTHER],[args(),'9'+ORDER+'9'],[args(),'prefix'+ORDER+'suffix'],
    [args({tracking:TRACKING}),ORDER],[args({printerId:PRINTER}),ORDER],
  ] as Array<[unknown,string]>)assert.throws(()=>groundedShippingArgs(a,text),isCode('ai_tool_reference'));
  // Token presence is a read-reference guard, not semantic intent or execution approval.
});

test('preflight uses only the fixed GET endpoint, encoded typed refs, no cache/body and bounded timeout',async()=>{
  const oldTimeout=AbortSignal.timeout,timeouts:number[]=[];
  AbortSignal.timeout=(ms:number)=>{timeouts.push(ms);return oldTimeout(ms);};
  try{
    await mockedFetch(async(url,init)=>{
      const u=new URL(String(url));
      assert.equal(u.origin,'https://ww-pack-check.vercel.app');assert.equal(u.pathname,'/api/shipping-preflight');
      assert.deepEqual([...u.searchParams.entries()], [['channel','TikTok'],['orderId',ORDER],['tracking',TRACKING],['printerId',String(PRINTER)]]);
      assert.equal(init?.method,'GET');assert.equal(init?.cache,'no-store');assert.equal(init?.body,undefined);
      assert.ok(init?.signal instanceof AbortSignal);
      return Response.json(printerPayload());
    },async()=>{
      const got=await readShippingPreflight(args({tracking:TRACKING,printerId:PRINTER}) as any,Date.now()+30000);
      assert.equal(got.status,'found');assert.equal(got.printQueued,false);assert.equal(got.physicalPrintVerified,false);
    });
    assert.deepEqual(timeouts,[12000]);
  }finally{AbortSignal.timeout=oldTimeout;}
});

test('optional refs omitted from GET never fabricate a printer or force parcel selection',async()=>{
  await mockedFetch(async(url)=>{
    const u=new URL(String(url));assert.equal(u.searchParams.has('tracking'),false);assert.equal(u.searchParams.has('printerId'),false);
    return Response.json(payload());
  },async()=>{
    const got=await readShippingPreflight(args() as any,Date.now()+5000);
    assert.equal(got.status,'found');assert.equal((got as any).printer.state,'not_selected');
  });
});

test('source timeout/status/malformed JSON and insufficient deadline remain unavailable, never no-label',async()=>{
  for(const mock of [
    async()=>{throw new Error('synthetic timeout');},
    async()=>Response.json({error:'unavailable'},{status:503}),
    async()=>new Response('not json',{headers:{'content-type':'application/json'}}),
    async()=>Response.json({}),
  ] as Array<typeof fetch>){
    await mockedFetch(mock,async()=>{
      const got=await readShippingPreflight(args() as any,Date.now()+5000);
      assert.equal(got.status,'source_unavailable');assert.equal(got.printQueued,false);
      assert.match((got as any).reason,/does not mean no label/);
    });
  }
  let reads=0;
  await mockedFetch(async()=>{reads++;throw new Error('must not read');},async()=>{
    const got=await readShippingPreflight(args() as any,Date.now()+1000);assert.equal(got.status,'source_unavailable');
  });
  assert.equal(reads,0);
});

test('stale, wrong-order, mismatched parcel, duplicate tracking and execution claims fail closed',async()=>{
  const mutations:Array<(p:any)=>void>=[
    p=>{p.checkedAt=new Date(Date.now()-6*60000).toISOString();},
    p=>{p.orderId=OTHER;},p=>{p.channel='Faire';},p=>{p.tracking.selected='OTHER12345';},
    p=>{p.tracking.candidates.push({...p.tracking.candidates[0]});},
    p=>{p.tracking.state='missing';},
    p=>{p.tracking.candidates[0].kind='conflict';},
    p=>{p.readOnly=false;},p=>{p.postagePurchased=true;},p=>{p.printQueued=true;},
    p=>{p.physicalPrintVerified=true;},p=>{p.labelUrl='https://evil.example/';},
    p=>{p.scope.documentBarcode='verified';},
    p=>{p.document.kind='extra';},
    p=>{p.tracking.state='missing';p.tracking.selected=null;p.tracking.candidates=[];},
  ];
  for(const mutate of mutations){
    const p:any=payload();mutate(p);
    await mockedFetch(async()=>Response.json(p),async()=>{
      assert.equal((await readShippingPreflight(args() as any,Date.now()+5000)).status,'source_unavailable');
    });
  }
  await mockedFetch(async()=>Response.json(payload()),async()=>{
    assert.equal((await readShippingPreflight(args({tracking:'OTHER12345'}) as any,Date.now()+5000)).status,'source_unavailable');
  });
});

test('printer route consistency rejects wrong request, fake readiness and excluded computer',async()=>{
  const fixtures=[
    printerPayload({requestedId:PRINTER+1}),printerPayload({driverState:'offline'}),
    printerPayload({computerState:'disconnected'}),printerPayload({computer:'Maryjoooo'}),
    printerPayload({id:PRINTER+1,aliasResolved:false}),
  ];
  for(const p of fixtures)await mockedFetch(async()=>Response.json(p),async()=>{
    assert.equal((await readShippingPreflight(args({printerId:PRINTER}) as any,Date.now()+5000)).status,'source_unavailable');
  });
  await mockedFetch(async()=>Response.json(printerPayload({id:PRINTER+1,aliasResolved:true})),async()=>{
    const got=await readShippingPreflight(args({printerId:PRINTER}) as any,Date.now()+5000);
    assert.equal(got.status,'found');assert.equal((got as any).printer.aliasResolved,true);
  });
  await mockedFetch(async()=>Response.json(printerPayload()),async()=>{
    assert.equal((await readShippingPreflight(args() as any,Date.now()+5000)).status,'source_unavailable');
  });
});

test('ordinary response succeeds in one model call with and without optional shipping capability',async()=>{
  for(const enabled of [false,true]){
    let models=0,reads=0;
    await mockedFetch(async(url,init)=>{
      models++;assert.equal(String(url),'https://api.openai.com/v1/responses');
      const body=JSON.parse(String(init?.body));assert.equal(body.store,false);assert.equal(body.reasoning.effort,'medium');
      assert.equal(Array.isArray(body.tools),enabled);return Response.json(result([message('Hello.')]));
    },async()=>{
      const got=await assistEmployee({},'Hello',[],'en',Date.now()+10000,enabled?{shippingPreflight:async()=>{reads++;return payload();}}:undefined);
      assert.equal(got.reply,'Hello.');assert.deepEqual(got.usage,{input_tokens:11,output_tokens:7});
    });
    assert.equal(models,1);assert.equal(reads,0);
  }
});

test('single tool loop replays exact output ordering, encrypted reasoning and call ID; usage covers both steps',async()=>{
  const reasoning={type:'reasoning',id:'rs_synthetic',encrypted_content:'synthetic-opaque-state',summary:[]};
  const commentary={...message('I am checking the existing-label record.'),phase:'commentary'};
  const initial=result([reasoning,commentary,call()]);
  const bodies:any[]=[],reads:any[]=[];
  await mockedFetch(async(url,init)=>{
    assert.equal(String(url),'https://api.openai.com/v1/responses');assert.equal(init?.method,'POST');
    const body=JSON.parse(String(init?.body));bodies.push(body);
    return Response.json(bodies.length===1?initial:result([message()],{usage:{input_tokens:23,output_tokens:13}}));
  },async()=>{
    const got=await assistEmployee({},'Copy TikTok order '+ORDER,[],'en',Date.now()+20000,{shippingPreflight:async a=>{reads.push(a);return payload();}});
    assert.equal(got.reply,message().content[0].text);assert.equal(reads.length,1);assert.deepEqual(reads[0],args());
    assert.equal(bodies.length,2);assert.equal(bodies[0].parallel_tool_calls,false);
    const final=bodies[1],prefix=bodies[0].input;
    assert.deepEqual(final.input.slice(0,prefix.length),prefix);
    assert.deepEqual(final.input.slice(prefix.length,-1),initial.output);
    assert.deepEqual(final.input.at(-1),{type:'function_call_output',call_id:'call_synthetic',output:JSON.stringify(payload({checkedAt:JSON.parse(final.input.at(-1).output).checkedAt}))});
    assert.equal(final.tool_choice,'none');assert.equal(final.store,false);
    assert.deepEqual(got.usage,{steps:[initial.usage,{input_tokens:23,output_tokens:13}]});
    assert.equal(JSON.stringify(got).includes('synthetic-opaque-state'),false,'Encrypted reasoning is not exposed as reply/usage');
  });
});

test('the allowed loop may combine POST model calls with exactly one read-only Pack Check GET',async()=>{
  let models=0,sourceReads=0;
  await mockedFetch(async(url,init)=>{
    if(String(url).startsWith('https://api.openai.com/')){
      models++;assert.equal(init?.method,'POST');
      return Response.json(result(models===1?[call()]:[message()]));
    }
    sourceReads++;assert.equal(new URL(String(url)).origin,'https://ww-pack-check.vercel.app');
    assert.equal(init?.method,'GET');return Response.json(payload());
  },async()=>{
    await assistEmployee({},'Print existing label for TikTok '+ORDER,[],'en',Date.now()+20000,{shippingPreflight:a=>readShippingPreflight(a,Date.now()+10000)});
  });
  assert.equal(models,2);assert.equal(sourceReads,1);
});

test('unknown, multiple, incomplete or unavailable function calls fail before any source read',async()=>{
  const cases=[
    result([call({name:'buy_postage'})]),
    result([call(),call({call_id:'second_call'})]),
    result([call()],{status:'incomplete'}),
    result([call({status:'in_progress'})]),
    result([call({status:'incomplete'})]),
    result([call({call_id:''})]),
    result([call({arguments:'x'.repeat(3001)})]),
  ];
  for(const first of cases){
    let models=0,reads=0;
    await mockedFetch(async()=>{models++;return Response.json(first);},async()=>{
      await assert.rejects(assistEmployee({},'TikTok '+ORDER,[],'en',Date.now()+10000,{shippingPreflight:async()=>{reads++;return payload();}}));
    });
    assert.equal(models,1);assert.equal(reads,0);
  }
  let models=0;
  await mockedFetch(async()=>{models++;return Response.json(result([call()]));},async()=>{
    await assert.rejects(assistEmployee({},'TikTok '+ORDER,[],'en',Date.now()+10000),isCode('ai_tool_limit'));
  });
  assert.equal(models,1);
});

test('malformed/expanded/ungrounded function arguments reject before source read',async()=>{
  for(const raw of ['{', 'null','[]',JSON.stringify(args({orderId:OTHER})),JSON.stringify(args({execute:true})),JSON.stringify({channel:'TikTok',orderId:ORDER})]){
    let reads=0,models=0;
    await mockedFetch(async()=>{models++;return Response.json(result([call({arguments:raw})]));},async()=>{
      await assert.rejects(assistEmployee({},'TikTok '+ORDER,[],'en',Date.now()+10000,{shippingPreflight:async()=>{reads++;return payload();}}));
    });
    assert.equal(reads,0);assert.equal(models,1);
  }
});

test('history grounds references from employee messages, never model replies or operational context',async()=>{
  await mockedFetch(async()=>Response.json(result([call()])),async()=>{
    let reads=0;
    await assert.rejects(assistEmployee({orderId:ORDER},'Print that label',[{message:'Hello',reply:'Order '+ORDER}],'en',Date.now()+10000,{shippingPreflight:async()=>{reads++;return payload();}}),isCode('ai_tool_reference'));
    assert.equal(reads,0);
  });
  let models=0,reads=0;
  await mockedFetch(async()=>Response.json(result(++models===1?[call()]:[message()])),async()=>{
    await assistEmployee({},'The same existing label',[{message:'TikTok order '+ORDER,reply:'Which label?'}],'es',Date.now()+10000,{shippingPreflight:async()=>{reads++;return payload();}});
  });
  assert.equal(reads,1);assert.equal(models,2);
});

test('a repeated function call or incomplete final answer is rejected without a second read',async()=>{
  for(const final of [result([call({call_id:'repeat'})]),result([message()],{status:'incomplete'})]){
    let models=0,reads=0;
    await mockedFetch(async()=>Response.json(++models===1?result([call()]):final),async()=>{
      await assert.rejects(assistEmployee({},'TikTok '+ORDER,[],'en',Date.now()+10000,{shippingPreflight:async()=>{reads++;return payload();}}));
    });
    assert.equal(models,2);assert.equal(reads,1);
  }
});

test('expired overall deadline prevents a model request and tool callback failure prevents final generation',async()=>{
  let models=0,reads=0;
  await mockedFetch(async()=>{models++;return Response.json(result([call()]));},async()=>{
    await assert.rejects(assistEmployee({},'TikTok '+ORDER,[],'en',Date.now()+1000,{shippingPreflight:async()=>{reads++;return payload();}}),isCode('ai_timeout'));
  });
  assert.equal(models,0);assert.equal(reads,0);
  models=0;
  await mockedFetch(async()=>{models++;return Response.json(result([call()]));},async()=>{
    await assert.rejects(assistEmployee({},'TikTok '+ORDER,[],'en',Date.now()+10000,{shippingPreflight:async()=>{throw new Error('synthetic source denial');}}),/synthetic source denial/);
  });
  assert.equal(models,1);
});

test('shared deadline consumed by initial reasoning prevents source GET and final model request',async()=>{
  const originalNow=Date.now,start=originalNow();let clock=start,models=0,sourceReads=0;
  const deadline=start+3000;Date.now=()=>clock;
  try{
    await mockedFetch(async(url)=>{
      if(String(url).startsWith('https://api.openai.com/')){
        models++;clock=start+2000;return Response.json(result([call()]));
      }
      sourceReads++;throw new Error('Expired budget must not read source');
    },async()=>{
      await assert.rejects(assistEmployee({},'TikTok '+ORDER,[],'en',deadline,{shippingPreflight:a=>readShippingPreflight(a,deadline)}),isCode('ai_timeout'));
    });
    assert.equal(models,1);assert.equal(sourceReads,0);
  }finally{Date.now=originalNow;}
});
