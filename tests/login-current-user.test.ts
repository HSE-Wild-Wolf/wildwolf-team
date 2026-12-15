import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import * as destination from '../lib/login-destination';
import * as supply from '../lib/supply-review';

type Data=Record<string,unknown>;
const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',ACTOR='manager-a',NEXT='/inventory/new?aiDraft='+ID+'&lang=es';
const PAGE=fileURLToPath(new URL('../app/login/page.tsx',import.meta.url)),AUTH=fileURLToPath(new URL('../lib/auth.ts',import.meta.url));
const from=createRequire(PAGE),ts=from('typescript') as typeof import('typescript');
function evaluate(file:string,mocks:Record<string,unknown>,processMock:unknown={env:{}}){
 const code=ts.transpileModule(readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 const loaded={exports:{} as Record<string,unknown>};
 const run=vm.runInThisContext('(function(module,exports,require,process){'+code+'})',{filename:file}) as (loaded:unknown,exports:unknown,require:(name:string)=>unknown,processMock:unknown)=>void;
 run(loaded,loaded.exports,name=>{assert.ok(Object.hasOwn(mocks,name),'Forbidden real dependency '+name);return mocks[name];},processMock);return loaded.exports;
}
type Options={token?:string|null;verifyError?:Error;current?:unknown;currentError?:Error;profiles?:Data[];profilesError?:Error;payload?:Data;cookieError?:Error};
class Redirect extends Error{constructor(readonly location:string){super('Synthetic NEXT_REDIRECT '+location);}}
function fixture(options:Options={}){
 const events:string[]=[],uniqueQueries:unknown[]=[],profileQueries:unknown[]=[],formProps:Data[]=[];
 let current:unknown=Object.hasOwn(options,'current')?options.current:{id:ACTOR,name:'Native user',role:'EMPLOYEE',active:true,privateField:'Never serialize full native user'};
 let token=Object.hasOwn(options,'token')?options.token:'synthetic-token',forbidden=0;
 const forbid=(label:string):never=>{forbidden++;throw Error('Forbidden '+label);};
 const methods={
  findUnique:async(args:unknown)=>{events.push('current');uniqueQueries.push(structuredClone(args));if(options.currentError)throw options.currentError;return current;},
  findMany:async(args:unknown)=>{events.push('profiles');profileQueries.push(structuredClone(args));if(options.profilesError)throw options.profilesError;return options.profiles??[{id:'profile-a',name:'Profile <A> & español'}];},
 };
 const user=new Proxy(methods,{get(target,key){return typeof key==='string'&&Object.hasOwn(target,key)?target[key as keyof typeof methods]:forbid('user.'+String(key));}});
 const db=new Proxy({user},{get(target,key){return key==='user'?target.user:forbid('db.'+String(key));}});
 const redirect=(location:string):never=>{events.push('redirect:'+location);throw new Redirect(location);};
 const cookie={get:(name:string)=>{events.push('token');assert.equal(name,'wwb_session');return token?{value:token}:undefined;}};
 const cookieStore=new Proxy(cookie,{get(target,key){return key==='then'?undefined:key==='get'?target.get:forbid('cookie mutation '+String(key));}});
 const auth=evaluate(AUTH,{'server-only':{},'next/headers':{cookies:async()=>{events.push('cookies');if(options.cookieError)throw options.cookieError;return cookieStore;}},'next/navigation':{redirect},
  jose:{SignJWT:class {constructor(){forbid('JWT write');}},jwtVerify:async(received:string,key:Uint8Array)=>{events.push('verify');assert.equal(received,token);assert.equal(new TextDecoder().decode(key),'synthetic-login-test-only');if(options.verifyError)throw options.verifyError;return {payload:options.payload??{userId:ACTOR,name:'Stale JWT name',role:'ADMIN'}};}},
  './db':{db}},{env:{SESSION_SECRET:'synthetic-login-test-only'}});
 const reactRuntime=from('react/jsx-runtime');
 function LoginForm(props:Data){formProps.push(props);const profiles=props.users as Array<{id:string;name:string}>;return React.createElement('form',{'data-test':'controlled-login-form'},React.createElement('input',{type:'hidden',name:'next',value:String(props.returnTo),readOnly:true}),React.createElement('select',{name:'userId'},profiles.map(profile=>React.createElement('option',{value:profile.id,key:profile.id},profile.name))));}
 const image=(props:Data)=>React.createElement('img',props),link=(props:Data)=>React.createElement('a',props);
 const page=evaluate(PAGE,{'react/jsx-runtime':reactRuntime,'next/link':{default:link,__esModule:true},'next/image':{default:image,__esModule:true},'@/lib/db':{db},'@/lib/auth':auth,'next/navigation':{redirect},'./login-form':{default:LoginForm,__esModule:true},'@/lib/login-destination':destination});
 const load=page.default as (args:{searchParams:Promise<{next?:string|string[]}>})=>Promise<React.ReactNode>;
 return {load,auth,db,redirect,reactRuntime,events,uniqueQueries,profileQueries,formProps,render:async(next?:string|string[])=>renderToStaticMarkup(await load({searchParams:Promise.resolve({next})})),setCurrent(value:unknown){current=value;},setToken(value:string|null){token=value;},get forbidden(){return forbidden;}};
}
function exactProfileQuery(f:ReturnType<typeof fixture>){for(const args of f.profileQueries)assert.deepEqual(args,{where:{active:true},orderBy:{name:'asc'},select:{id:true,name:true}});}
async function redirected(promise:Promise<unknown>,location:string){await assert.rejects(promise,error=>error instanceof Redirect&&error.location===location);}
const oldFetch=globalThis.fetch;let network=0;globalThis.fetch=async()=>{network++;throw Error('No transport in login-current-user tests');};
after(()=>{globalThis.fetch=oldFetch;assert.equal(network,0);});

test('actual auth and login modules initialize with no cookie, DB, JWT or form effects',()=>{
 const f=fixture();assert.deepEqual(f.events,[]);assert.deepEqual(f.formProps,[]);assert.equal(f.forbidden,0);
});
test('no token and rejected JWT reach unchanged active profile selector without a current-user query',async()=>{
 for(const options of [{token:null},{token:''},{verifyError:Error('Synthetic expired token')}]){
  const f=fixture(options),html=await f.render(NEXT);assert.match(html,/Select your name/);assert.match(html,/Elige tu nombre/);assert.match(html,/controlled-login-form/);
  assert.equal(f.uniqueQueries.length,0);assert.equal(f.profileQueries.length,1);assert.deepEqual(f.formProps[0].returnTo,NEXT);exactProfileQuery(f);assert.equal(f.forbidden,0);
 }
});
test('valid stale JWT for inactive or deleted user renders selector rather than redirecting back',async()=>{
 for(const current of [null,{id:ACTOR,name:'Inactive private name',role:'ADMIN',active:false}]){
  const f=fixture({current}),html=await f.render(NEXT);assert.match(html,/controlled-login-form/);assert.doesNotMatch(html,/Inactive private name|Stale JWT name/);
  assert.deepEqual(f.uniqueQueries,[{where:{id:ACTOR}}]);assert.equal(f.profileQueries.length,1);assert.equal(f.events.some(e=>e.startsWith('redirect:')),false);assert.equal(f.forbidden,0);exactProfileQuery(f);
 }
});
test('actual Supply auth gate followed by actual login ends at selector with same stale token and no draft query',async()=>{
 for(const current of [null,{id:ACTOR,active:false,role:'MANAGER'}]){
  const f=fixture({current});let draftCalls=0;
  const unused=()=>{draftCalls++;throw Error('Draft or form must not be read before active auth');};
  const exports=evaluate(fileURLToPath(new URL('../app/inventory/new/page.tsx',import.meta.url)),{
   'react/jsx-runtime':f.reactRuntime,'next/link':{default:unused,__esModule:true},'@/components/app-shell':{default:unused,__esModule:true},'@/lib/auth':f.auth,'next/navigation':{redirect:f.redirect},'@/lib/db':{db:f.db},'@/lib/supply-review':supply,
   '@/lib/supply-review-source':{loadSupplyReview:unused},'@/lib/supply-submission-receipt':{loadSupplySubmissionReceipt:unused},'./submission-receipt':{default:unused,__esModule:true},'./alert-form':{default:unused,__esModule:true},
  });
  const supplyPage=exports.default as (args:{searchParams:Promise<Data>})=>Promise<unknown>;
  const loginPath='/login?next='+encodeURIComponent(NEXT);
  await redirected(supplyPage({searchParams:Promise.resolve({aiDraft:ID,lang:'es'})}),loginPath);
  const continued=new URL(loginPath,'https://local.invalid').searchParams.get('next')??undefined;
  assert.match(await f.render(continued),/controlled-login-form/);assert.equal(draftCalls,0);assert.equal(f.uniqueQueries.length,2);assert.equal(f.profileQueries.length,1);
  assert.equal(f.events.filter(e=>e.startsWith('redirect:')).length,1);assert.equal(f.forbidden,0);
 }
});
test('active native user redirects only to canonical destination, without profiles or full-user form serialization',async()=>{
 const cases:Array<[string|string[]|undefined,string]>=[
  [undefined,'/'],['/','/'],['/inventory/new','/inventory/new'],[NEXT,NEXT],
  ['/inventory/new?lang=es&aiDraft='+ID.toUpperCase(),NEXT],['https://example.invalid/inventory/new','/'],
  ['//example.invalid','/'],['/tasks/review?taskDraft='+ID,'/'],['/inventory/new?aiDraft='+ID+'&lang=fr','/'],
  ['/inventory/new?aiDraft='+ID+'&aiDraft='+ID,'/'],['/inventory/new#x','/'],[['/inventory/new'],'/'],
 ];
 for(const [next,expected] of cases){const f=fixture();await redirected(f.load({searchParams:Promise.resolve({next})}),expected);assert.equal(f.uniqueQueries.length,1);assert.equal(f.profileQueries.length,0);assert.deepEqual(f.formProps,[]);assert.equal(f.forbidden,0);}
});
test('current-user DB errors propagate exactly and never trust JWT alone or show fallback profiles',async()=>{
 const failure=Error('Synthetic current-user source unavailable'),f=fixture({currentError:failure});
 await assert.rejects(f.render(NEXT),error=>error===failure);assert.deepEqual(f.events,['cookies','token','verify','current']);assert.equal(f.profileQueries.length,0);assert.equal(f.formProps.length,0);assert.equal(f.forbidden,0);
});
test('profile query errors propagate and zero profiles preserve existing empty-selector message',async()=>{
 const failure=Error('Synthetic active profiles unavailable'),failed=fixture({token:null,profilesError:failure});
 await assert.rejects(failed.render(),error=>error===failure);assert.equal(failed.formProps.length,0);
 const empty=fixture({current:null,profiles:[]}),html=await empty.render();assert.match(html,/No sign-in profiles yet/);assert.doesNotMatch(html,/controlled-login-form/);assert.equal(empty.formProps.length,0);exactProfileQuery(empty);
});
test('actual getCurrentUser rereads active DB identity and does not promote stale JWT role or name',async()=>{
 const native={id:ACTOR,name:'Current native name',role:'EMPLOYEE',active:true},f=fixture({current:native,payload:{userId:ACTOR,name:'Stale admin name',role:'ADMIN'}});
 const getCurrentUser=f.auth.getCurrentUser as ()=>Promise<unknown>,requireRole=f.auth.requireRole as (roles:string[])=>Promise<unknown>;
 assert.equal(await getCurrentUser(),native);await redirected(requireRole(['ADMIN','MANAGER']),'/');
 f.setCurrent({...native,role:'MANAGER'});assert.deepEqual(await requireRole(['MANAGER']),{...native,role:'MANAGER'});
 f.setCurrent({...native,active:false});assert.equal(await getCurrentUser(),null);await redirected(requireRole(['EMPLOYEE']),'/login');
 assert.equal(f.uniqueQueries.length,5);assert.equal(f.profileQueries.length,0);assert.equal(f.forbidden,0);
});
test('profile projection passes only id/name and fixed returnTo, leaving extra private getters and raw text untouched',async()=>{
 let privateReads=0;const profiles=[{id:'profile-a',name:'Person <script>alert(1)</script> & español'}];
 Object.defineProperty(profiles[0],'privateField',{get(){privateReads++;throw Error('No private profile data');}});
 const f=fixture({current:null,profiles}),html=await f.render(NEXT);
 assert.deepEqual(Object.keys(f.formProps[0]).sort(),['returnTo','users']);assert.deepEqual(f.formProps[0].users,[{id:'profile-a',name:profiles[0].name}]);
 assert.equal(privateReads,0);assert.match(html,/Person &lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; español/);assert.doesNotMatch(html,/<script>|privateField|Stale JWT name/);exactProfileQuery(f);assert.equal(f.forbidden,0);
});
test('successive actual login calls reread same token against current user without cached JWT-only redirect',async()=>{
 const f=fixture();await redirected(f.load({searchParams:Promise.resolve({next:NEXT})}),NEXT);
 f.setCurrent(null);assert.match(await f.render(NEXT),/controlled-login-form/);f.setToken(null);assert.match(await f.render(),/controlled-login-form/);
 assert.equal(f.uniqueQueries.length,2);assert.equal(f.profileQueries.length,2);assert.equal(f.events.filter(e=>e==='verify').length,2);exactProfileQuery(f);assert.equal(f.forbidden,0);
});
