import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {createHash,webcrypto} from 'node:crypto';
import vm from 'node:vm';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {OriginalAudioProps} from '../app/tasks/voice-review/original-audio';
type Data=Record<string,unknown>;
const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',EVIDENCE='2d5759b7-f23c-43a2-8574-f45becf4316b',OTHER='4f3e5172-096e-4ae6-a9db-a21774661abb',PART=1024*1024;
const sha=(value:Uint8Array)=>createHash('sha256').update(value).digest('hex'),BYTES=Buffer.alloc(PART+44,17);
BYTES.write('RIFF');BYTES.write('WAVE',8);
const props=(changes:Partial<OriginalAudioProps>={}):OriginalAudioProps=>({actorId:'manager-a',sourceId:ID,evidenceId:EVIDENCE,mimeType:'audio/wav',byteLength:BYTES.length,sha256:sha(BYTES),language:'en',...changes});
const from=createRequire(import.meta.url),ts=from('typescript') as typeof import('typescript'),filename=fileURLToPath(new URL('../app/tasks/voice-review/original-audio.tsx',import.meta.url)),code=ts.transpileModule(readFileSync(filename,'utf8'),{fileName:filename,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
const deferred=<T,>()=>{let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return{promise,resolve};};
function nodes(tree:React.ReactNode):React.ReactElement<Data>[]{if(Array.isArray(tree))return tree.flatMap(nodes);if(!React.isValidElement<Data>(tree))return[];return[tree,...nodes(tree.props.children as React.ReactNode)];}
type Effect={deps:unknown[];cleanup?:()=>void};
type Instance={slots:unknown[];effects:Map<number,Effect>;queue:Array<()=>void>;cursor:number};
const instance=():Instance=>({slots:[],effects:new Map(),queue:[],cursor:0});
type Options={fetch?:(url:string,init:RequestInit,index:number)=>Promise<Response>|Response;digest?:(data:BufferSource)=>Promise<ArrayBuffer>};
function fixture(initial=props(),options:Options={}){
 let active=instance(),current=initial,key:unknown=null,tree:React.ReactNode,mounted=true,nextUrl=0,digests=0,attached:{ref:unknown;value:unknown}|null=null;
 const calls:Array<{url:string;init:RequestInit}>=[],urls=new Map<string,Blob>(),revoked:string[]=[],media:Array<{pauses:number;removed:string[]}>=[],events:string[]=[];
 const hooks={
  useState:(initialValue:unknown)=>{const own=active,index=own.cursor++;if(!Object.hasOwn(own.slots,index))own.slots[index]=typeof initialValue==='function'?(initialValue as ()=>unknown)():initialValue;return[own.slots[index],(value:unknown)=>{own.slots[index]=typeof value==='function'?(value as (prior:unknown)=>unknown)(own.slots[index]):value;}];},
  useCallback:(callback:unknown,deps:unknown[])=>{const own=active,index=own.cursor++,prior=own.slots[index] as {callback:unknown;deps:unknown[]}|undefined;if(!prior||prior.deps.length!==deps.length||prior.deps.some((v,n)=>!Object.is(v,deps[n])))own.slots[index]={callback,deps:[...deps]};return(own.slots[index] as {callback:unknown}).callback;},
  useRef:(value:unknown)=>{const own=active,index=own.cursor++;if(!Object.hasOwn(own.slots,index))own.slots[index]={current:value};return own.slots[index];},
  useEffect:(callback:()=>void|(()=>void),deps:unknown[])=>{const own=active,index=own.cursor++,prior=own.effects.get(index);if(!prior||prior.deps.some((v,n)=>!Object.is(v,deps[n]))){own.queue.push(()=>{prior?.cleanup?.();const cleanup=callback();own.effects.set(index,{deps:[...deps],...(typeof cleanup==='function'?{cleanup}:{})});});}},
 };
 const actualResponse=(start:number,end:number)=>new Response(BYTES.subarray(start,end+1),{status:206,headers:{'Content-Type':current.mimeType,'Content-Range':'bytes '+start+'-'+end+'/'+current.byteLength,'Content-Length':String(end-start+1)}});
 const fetch=async(url:string,init:RequestInit)=>{const index=calls.length;calls.push({url,init});events.push('fetch');if(options.fetch)return options.fetch(url,init,index);const range=(init.headers as Record<string,string>).Range.match(/^bytes=(\d+)-(\d+)$/)!;return actualResponse(Number(range[1]),Number(range[2]));};
 const crypto={subtle:{digest:async(algorithm:string,data:BufferSource)=>{digests++;events.push('digest');assert.equal(algorithm,'SHA-256');return options.digest?options.digest(data):webcrypto.subtle.digest(algorithm,data as ArrayBuffer);}}};
 const url={createObjectURL:(blob:Blob)=>{events.push('url');const next='blob:synthetic-'+ ++nextUrl;urls.set(next,blob);return next;},revokeObjectURL:(value:string)=>{revoked.push(value);urls.delete(value);}};
 const loaded={exports:{} as Data},run=vm.runInThisContext('(function(module,exports,require,fetch,crypto,URL){'+code+'})',{filename}) as (module:unknown,exports:unknown,require:(name:string)=>unknown,fetch:unknown,crypto:unknown,url:unknown)=>void;
 run(loaded,loaded.exports,name=>{if(name==='react')return hooks;if(name==='react/jsx-runtime')return from(name);assert.fail('Unexpected real client dependency '+name);},fetch,crypto,url);
 const Component=loaded.exports.default as (p:OriginalAudioProps)=>React.ReactElement;
 function detach(){if(!attached)return;const ref=attached.ref;if(typeof ref==='function')ref(null);else if(ref&&typeof ref==='object')(ref as {current:unknown}).current=null;attached=null;}
 function cleanup(){detach();for(const effect of active.effects.values())effect.cleanup?.();active.queue=[];}
 function paint(next:OriginalAudioProps=current){mounted=true;current=next;active.cursor=0;const outer=Component(current);
  assert.equal(typeof outer.type,'function');if(outer.key!==key){cleanup();active=instance();key=outer.key;}active.cursor=0;tree=(outer.type as (p:unknown)=>React.ReactNode)(outer.props);
  for(const effect of active.queue.splice(0))effect();
  const element=nodes(tree).find(n=>n.type==='audio');if(!element)detach();else if(!attached||attached.ref!==element.props.ref){detach();const ref=element.props.ref,value={pauses:0,removed:[] as string[],pause(){this.pauses++;},removeAttribute(name:string){this.removed.push(name);},play(){assert.fail('No automatic playback');}};media.push(value);attached={ref,value};if(typeof ref==='function')ref(value);else if(ref&&typeof ref==='object')(ref as {current:unknown}).current=value;}
  return tree;
 }
 function button(){const result=nodes(tree).find(n=>n.type==='button');assert.ok(result);return result;}
 function audio(){return nodes(tree).find(n=>n.type==='audio');}
 async function load(){await(button().props.onClick as ()=>Promise<void>)();if(mounted)paint();}
 paint();return{calls,urls,revoked,media,events,button,audio,paint,load,get tree(){return tree;},get digests(){return digests;},html:()=>renderToStaticMarkup(tree),unmount(){cleanup();mounted=false;},response:actualResponse};
}
const oldFetch=globalThis.fetch;let network=0;globalThis.fetch=async()=>{network++;throw Error('No real private audio/provider');};after(()=>{globalThis.fetch=oldFetch;assert.equal(network,0);});
// This controlled-hook fixture exercises actual callbacks/refs/effect cleanup/key
// ownership. It does not prove browser hydration, decoder/codec or physical sound.
test('actual client renders only explicit bilingual Load and no fetch/audio/autoplay before a user click',()=>{
 for(const language of ['en','es'] as const){const f=fixture(props({language}));assert.equal(f.calls.length,0);assert.equal(f.digests,0);assert.equal(f.urls.size,0);assert.equal(f.audio(),undefined);assert.equal(f.button().props.type,'button');assert.ok(f.html().includes(language==='es'?'Cargar la grabación original guardada':'Load saved original recording'));assert.doesNotMatch(f.html(),/<audio|autoplay|form|source=|ww_ai_session|wwb_session/);}
});
test('actual explicit load uses fixed same-origin bounded ranges then whole SHA before Blob controls; no automatic play',async()=>{
 const f=fixture();await f.load();assert.equal(f.calls.length,2);for(const [i,call]of f.calls.entries()){assert.equal(call.url,'/tasks/voice-review/original?source='+ID);assert.equal(call.init.method,'GET');assert.equal(call.init.credentials,'same-origin');assert.equal(call.init.cache,'no-store');assert.equal(call.init.redirect,'error');assert.ok(call.init.signal instanceof AbortSignal);assert.deepEqual(call.init.headers,{Range:i===0?'bytes=0-'+(PART-1):'bytes='+PART+'-'+(BYTES.length-1)});}
 assert.equal(f.digests,1);assert.ok(f.events.indexOf('digest')<f.events.indexOf('url'));assert.equal(f.urls.size,1);const element=f.audio()!;assert.ok(element);assert.equal(element.props.controls,true);assert.equal(element.props.preload,'none');assert.equal(element.props.autoPlay,undefined);assert.match(element.props.src as string,/^blob:synthetic-/);assert.deepEqual(Buffer.from(await [...f.urls.values()][0].arrayBuffer()),BYTES);assert.doesNotMatch(f.html(),/actorId=|evidenceId=|sha256=|\/api\/wild-wolf-ai|op=media|autoplay/);
});
test('duplicate click lock prevents repeated transport and release permits only explicit independent reload',async()=>{
 const gate=deferred<Response>();const f:ReturnType<typeof fixture>=fixture(props(),{fetch:(_url,init,index)=>{if(index===0)return gate.promise;const m=(init.headers as Record<string,string>).Range.match(/^bytes=(\d+)-(\d+)$/)!;return f.response(Number(m[1]),Number(m[2]));}});
 const click=f.button().props.onClick as ()=>Promise<void>,a=click(),b=click();f.paint();assert.equal(f.calls.length,1);assert.equal(f.button().props.disabled,true);gate.resolve(f.response(0,PART-1));await Promise.all([a,b]);f.paint();assert.equal(f.calls.length,2);assert.equal(f.urls.size,1);
 const old=f.audio()!.props.src as string;await f.load();assert.equal(f.calls.length,4);assert.ok(f.revoked.includes(old));assert.equal(f.urls.size,1);assert.equal(f.media[0].pauses,1);assert.deepEqual(f.media[0].removed,['src']);
});
test('HTTP failures, redirect/auth HTML, malformed range/type/length and short payload never create a playable URL',async()=>{
 const cases:Array<(f:ReturnType<typeof fixture>)=>Response>=[
  ()=>new Response('Private denied',{status:401}),()=>new Response('Private unavailable',{status:404}),()=>new Response('Range unavailable',{status:416}),()=>new Response('<html>login</html>',{status:200,headers:{'content-type':'text/html'}}),
  f=>{const r=f.response(0,PART-1);Object.defineProperty(r,'redirected',{value:true});return r;},
  ()=>new Response(BYTES.subarray(0,PART),{status:206,headers:{'content-type':'audio/mp4','content-range':'bytes 0-'+(PART-1)+'/'+BYTES.length,'content-length':String(PART)}}),
  ()=>new Response(BYTES.subarray(0,PART),{status:206,headers:{'content-type':'audio/wav','content-range':'bytes 1-'+PART+'/'+BYTES.length,'content-length':String(PART)}}),
  ()=>new Response(BYTES.subarray(0,PART),{status:206,headers:{'content-type':'audio/wav','content-range':'bytes 0-'+(PART-1)+'/'+BYTES.length,'content-length':String(PART-1)}}),
  ()=>new Response(BYTES.subarray(0,PART-1),{status:206,headers:{'content-type':'audio/wav','content-range':'bytes 0-'+(PART-1)+'/'+BYTES.length,'content-length':String(PART)}}),
 ];
 for(const make of cases){const f:ReturnType<typeof fixture>=fixture(props({language:'es'}),{fetch:()=>make(f)});await f.load();assert.equal(f.calls.length,1);assert.equal(f.urls.size,0);assert.equal(f.audio(),undefined);assert.match(f.html(),/transcripción y la referencia guardadas siguen disponibles/);assert.doesNotMatch(f.html(),/Private denied|Private unavailable|<html>|Range unavailable/);}
});
test('second range/network and whole SHA failures retain only honest failure text and never retry or persist bytes',async()=>{
 for(const failure of ['network','second','hash','crypto']){
  const f:ReturnType<typeof fixture>=fixture(props(failure==='hash'?{sha256:'0'.repeat(64)}:{}),{fetch:(_url,_init,index)=>{if(failure==='network'||failure==='second'&&index===1)throw Error('Private transport detail');return index===0?f.response(0,PART-1):f.response(PART,BYTES.length-1);},...(failure==='crypto'?{digest:async()=>{throw Error('Private digest issue');}}:{})});
  await f.load();assert.equal(f.urls.size,0);assert.equal(f.audio(),undefined);assert.match(f.html(),/saved transcript and reference remain available/);assert.doesNotMatch(f.html(),/Private transport|Private digest/);const count=f.calls.length;await Promise.resolve();assert.equal(f.calls.length,count);
 }
});
test('invalid server props cannot fetch or turn arbitrary URLs/test identities into playback',async()=>{
 for(const changes of [{actorId:'ww-ai-verification-one'},{actorId:''},{sourceId:'https://evil.test/'},{sourceId:EVIDENCE},{evidenceId:'bad'},{mimeType:'audio/aac'},{byteLength:0},{byteLength:12*1024*1024+1},{byteLength:44.5},{sha256:'invalid'}]){
  const f=fixture(props(changes));assert.equal(f.button().props.disabled,true);await f.load();assert.equal(f.calls.length,0);assert.equal(f.urls.size,0);assert.match(f.html(),/saved transcript and reference remain available/);
 }
});
test('actor/source/evidence/hash key changes abort old transport and late responses cannot create old URLs in the new player',async()=>{
 for(const changes of [{actorId:'manager-b'},{sourceId:OTHER},{evidenceId:OTHER},{sha256:'0'.repeat(64)}]){
  const gate=deferred<Response>();const f:ReturnType<typeof fixture>=fixture(props(),{fetch:()=>gate.promise});const pending=f.load();assert.equal(f.calls.length,1);const oldClick=f.button().props.onClick as ()=>Promise<void>,signal=f.calls[0].init.signal!;
  f.paint(props({...changes,language:'es'}));assert.equal(signal.aborted,true);assert.equal(f.audio(),undefined);assert.equal(f.urls.size,0);gate.resolve(f.response(0,PART-1));await pending;await oldClick();f.paint(props({...changes,language:'es'}));assert.equal(f.calls.length,1);assert.equal(f.urls.size,0);assert.doesNotMatch(f.html(),/could not/);
 }
});
test('cleanup during digest prevents late URL; unmount pauses/revokes loaded audio and stale callbacks never restart a load',async()=>{
 const gate=deferred<ArrayBuffer>();const f=fixture(props(),{digest:()=>gate.promise}),pending=f.load();for(let i=0;i<20&&f.digests===0;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(f.digests,1);f.unmount();gate.resolve(new ArrayBuffer(32));await pending;assert.equal(f.urls.size,0);
 const loaded=fixture();await loaded.load();const src=loaded.audio()!.props.src as string,click=loaded.button().props.onClick as ()=>Promise<void>;loaded.unmount();assert.ok(loaded.revoked.includes(src));assert.equal(loaded.media[0].pauses,1);assert.deepEqual(loaded.media[0].removed,['src']);await click();assert.equal(loaded.calls.length,2);
});
test('language-only rerender retains same verified Blob, while decode errors remain local and old errors cannot contaminate replacement',async()=>{
 const f=fixture();await f.load();const src=f.audio()!.props.src,oldError=f.audio()!.props.onError as ()=>void;f.paint(props({language:'es'}));assert.equal(f.audio()!.props.src,src);assert.equal(f.calls.length,2);assert.match(f.html(),/Reproducir grabación original/);
 oldError();f.paint(props({language:'es'}));assert.match(f.html(),/No se pudo cargar o reproducir/);assert.equal(f.calls.length,2);assert.equal(f.urls.size,1);
 await f.load();f.paint(props({language:'es'}));assert.notEqual(f.audio()!.props.src,src);oldError();f.paint(props({language:'es'}));assert.equal(nodes(f.tree).some(n=>n.props.role==='alert'),false);assert.equal(f.calls.length,4);
});

test('actual stable callback ref detaches synchronously before passive cleanup and cannot pause a newer owner element',async()=>{
 const f=fixture();await f.load();const ref=f.audio()!.props.ref as (value:unknown)=>void;assert.equal(typeof ref,'function');ref(null);assert.equal(f.media[0].pauses,1);assert.deepEqual(f.media[0].removed,['src']);
 f.paint(props({actorId:'manager-b'}));await f.load();const newer=f.media[1];assert.ok(newer);ref(null);assert.equal(newer.pauses,0);assert.equal(f.media[0].pauses,1);f.unmount();assert.equal(newer.pauses,1);assert.equal(f.urls.size,0);
});
