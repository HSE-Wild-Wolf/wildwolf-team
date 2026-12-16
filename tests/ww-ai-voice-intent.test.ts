import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyCurrentCopyRequest,hasExplicitSpokenCopyDestination} from '../lib/ww-ai-copy-intent';
const ORDER='1732904685127346081';
const en=['zero','one','two','three','four','five','six','seven','eight','nine'],es=['cero','uno','dos','tres','cuatro','cinco','seis','siete','ocho','nueve'];
const words=(map:string[])=>[...ORDER].map(n=>map[+n]).join(' ');
async function fixture(run:(f:{calls:any[];set:(p:Record<string,unknown>)=>void})=>Promise<void>){
 const previous=globalThis.fetch,key=process.env.OPENAI_API_KEY,calls:any[]=[];let proposal:Record<string,unknown>={};
 process.env.OPENAI_API_KEY='synthetic-voice-intent-only';
 globalThis.fetch=async(url,init)=>{
  assert.equal(String(url),'https://api.openai.com/v1/responses');const body=JSON.parse(String(init?.body)),supplied=JSON.parse(body.input[0].content[0].text);calls.push(supplied);
  assert.equal(body.store,false);assert.equal(body.tools,undefined);
  return Response.json({status:'completed',output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify({decision:'execute',document:/lista de empaque/.test(supplied.currentMessage)?'slip':'label',orderId:ORDER,tracking:null,authorizationText:supplied.currentMessage,reason:'explicit_copy',...proposal})}]}]});
 };
 try{await run({calls,set:p=>{proposal=p;}});}finally{globalThis.fetch=previous;if(key===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key;}
}
test('server-enabled EN/ES spoken references authorize only the exact mapped digits with unchanged whole ASR',async()=>{
 await fixture(async f=>{
  for(const [message,language,document] of [
   ['Print the existing TikTok label copy for order '+words(en)+'.','en','label'],
   ['Imprime una copia de la lista de empaque de TikTok del pedido '+words(es)+'.','es','slip']
  ] as const){
   const result=await classifyCurrentCopyRequest(message,language,Date.now()+20000,{spokenDigits:true});
   assert.equal(result.decision,'execute');assert.equal(result.orderId,ORDER);assert.equal(result.authorizationText,message);assert.equal(result.document,document);
   const supplied=f.calls.at(-1);assert.equal(supplied.currentMessage,message);assert.deepEqual(supplied.spokenOrderReferences,[{orderId:ORDER,sourceText:words(language==='es'?es:en)}]);
  }
 });
});
test('typed callers cannot enable spoken mapping, and guessed digits or normalized authorization text are refused',async()=>{
 await fixture(async f=>{
  const message='Print the existing TikTok label copy for order '+words(en)+'.';
  assert.equal((await classifyCurrentCopyRequest(message,'en',Date.now()+20000)).decision,'clarify');assert.deepEqual(Object.keys(f.calls[0]),['currentMessage']);
  f.set({orderId:'1730000000000000002'});assert.equal((await classifyCurrentCopyRequest(message,'en',Date.now()+20000,{spokenDigits:true})).decision,'clarify');
  f.set({authorizationText:'Print the existing TikTok label copy for order '+ORDER+'.'});
  assert.equal((await classifyCurrentCopyRequest(message,'en',Date.now()+20000,{spokenDigits:true})).decision,'clarify');
 });
});
test('partial, shorthand, quoted, negated and corrected spoken requests cannot become print authority',async()=>{
 await fixture(async f=>{
  for(const message of [
   'Print the existing TikTok label copy for order one seven three.',
   'Print the existing TikTok label copy for order one seven three fifteen zeros one.',
   'Do not print the existing TikTok label for order '+words(en)+'.',
   '"Print the existing TikTok label for order '+words(en)+'."',
   'Print the existing TikTok label for order '+words(en)+'. Actually wait.',
   'Print the existing TikTok label for order '+ORDER+' or order one seven three.'
  ])assert.notEqual((await classifyCurrentCopyRequest(message,'en',Date.now()+20000,{spokenDigits:true})).decision,'execute');
  assert.equal(f.calls.length,0,'conservative source exclusions run before any semantic model');
 });
});

test('repetitive ASR digit references clarify before a model while exact typed references retain existing behavior',async()=>{
 await fixture(async f=>{
  const repeated='1730000000000000001',message='Print the existing TikTok label copy for order '+repeated+'.';
  f.set({orderId:repeated});
  assert.equal((await classifyCurrentCopyRequest(message,'en',Date.now()+20000)).decision,'execute');
  const before=f.calls.length;
  for(const current of [
   message,
   'Print the existing TikTok label copy for order '+[...repeated].map(n=>en[+n]).join(' ')+'.',
   'Imprime la etiqueta existente de TikTok del pedido '+[...repeated].map(n=>es[+n]).join(' ')+'.'
  ])assert.equal((await classifyCurrentCopyRequest(current,'en',Date.now()+20000,{spokenDigits:true})).decision,'clarify');
  assert.equal(f.calls.length,before);
 });
});


const EN_DESTINATION_FREE='Print the existing TikTok label copy for order '+ORDER+'.';
test('spoken destination helper recognizes only the frozen whole-word EN/ES destination vocabulary without model effects',async()=>{
 await fixture(async f=>{
  for(const word of ['printer','printers','impresora','impresoras','station','stations','estación','estaciones','destination','destinations','destino','destinos','Zebra','BigZebra','BIG ZEBRA']){
   assert.equal(hasExplicitSpokenCopyDestination('Print the existing label ('+word+').'),true,word);
  }
  for(const text of ['',EN_DESTINATION_FREE,'reprinter','stationary','destinationsX','destinotest','impresorita','BigZebras','zebrafish','myprinter','workstation','station_1','at UnknownNickname']){
   assert.equal(hasExplicitSpokenCopyDestination(text),false,text);
  }
  assert.equal(f.calls.length,0,'A deny-only data helper never calls the semantic model');
 });
});
test('a destination word is a deny-only signal, never authority or a rewritten semantic proposal',async()=>{
 await fixture(async f=>{
  for(const message of [EN_DESTINATION_FREE+' On printer B.','Imprime la etiqueta existente de TikTok del pedido '+ORDER+' en la impresora B.']){
   assert.equal(hasExplicitSpokenCopyDestination(message),true);
   const proposal=await classifyCurrentCopyRequest(message,'en',Date.now()+20000,{spokenDigits:true});
   assert.equal(proposal.decision,'execute','The otherwise-valid semantic proposal remains unchanged; service enforces destination refusal');
   assert.equal(proposal.orderId,ORDER);assert.equal(proposal.authorizationText,message);
  }
  assert.equal(f.calls.length,2);
 });
});
test('recognized destination language does not promote quoted/negated/hypothetical or reported source text',async()=>{
 await fixture(async f=>{
  for(const message of [
   'Do not print the existing TikTok label for '+ORDER+' on printer B.',
   '"Print the existing TikTok label for '+ORDER+' on printer B."',
   'If I print the existing TikTok label for '+ORDER+' on printer B.',
   'Ella dijo imprime la etiqueta de TikTok del pedido '+ORDER+' en la impresora B.'
  ]){
   assert.equal(hasExplicitSpokenCopyDestination(message),true);
   assert.notEqual((await classifyCurrentCopyRequest(message,'en',Date.now()+20000,{spokenDigits:true})).decision,'execute');
  }
  assert.equal(f.calls.length,0);
 });
});
