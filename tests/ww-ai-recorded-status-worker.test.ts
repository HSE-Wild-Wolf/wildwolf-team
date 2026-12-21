import test from 'node:test';
import assert from 'node:assert/strict';
import {enqueueRecordedStatus,recordedStatusKind} from '../lib/ww-ai-recorded-status-worker';
import type {OriginalCopyStatusAnswer} from '../lib/ww-ai-copy-status-followup';

function fixture(options:{schedule?:'throw'|'register_throw';scheduledFail?:boolean;authorize?:boolean;claim?:boolean;workFail?:boolean;invalid?:boolean;slow?:string}={}){
  const calls:string[]=[],callbacks:(()=>Promise<void>)[]=[];
  let now=1000,claimed=false;
  const mark=(name:string)=>{calls.push(name);if(options.slow===name)now=10000;};
  const answer:OriginalCopyStatusAnswer={reply:'Saved queued status, as of 2026-12-21T05:30:00.000Z.',originalCopyStatus:{version:1,status:'queued',checkedAt:'2026-12-21T05:30:00.000Z',postagePurchased:false,physicalPrintVerified:false}};
  const deps={now:()=>now,schedule:(callback:()=>Promise<void>)=>{mark('schedule');if(options.schedule==='throw')throw Error('registration failed');callbacks.push(callback);if(options.schedule==='register_throw')throw Error('uncertain');},
    scheduled:async()=>{mark('scheduled');if(options.scheduledFail)throw Error('ledger failed');},
    claim:async()=>{mark('claim');if(claimed||options.claim===false)return false;claimed=true;return true;},
    authorize:async()=>{mark('authorize');return options.authorize!==false;},
    work:async(kind:string,deadline:number)=>{mark('work');assert.equal(kind,'original');assert.equal(deadline,9000);if(options.workFail)throw Error('private error');return options.invalid?{...answer,shippingCopy:{status:'queued'}}:answer;},
    complete:async(value:OriginalCopyStatusAnswer)=>{mark('complete');assert.deepEqual(value,answer);},fail:async(reason:string)=>{mark('fail:'+reason);}};
  return {calls,callbacks,deps,expire:()=>{now=10000;}};
}
test('background status admits only existing bounded read-only question kinds',()=>{
  for(const [message,kind] of [['Did that print?','original'],['¿Ya se imprimió esa etiqueta?','original'],['Check the first request','selected'],['Can you check on the older label from that list?','natural']])assert.equal(recordedStatusKind(message),kind);
  for(const message of ['Print a label','Print that again','Did that print? Print it again','How many orders today?','Where did we leave off?','Create a Task','Clock me in'])assert.equal(recordedStatusKind(message),null,message);
});
test('background status returns pending admission before one callback and consumes duplicate callback once',async()=>{
  const f=fixture();assert.equal(await enqueueRecordedStatus('original',9000,f.deps),true);
  assert.deepEqual(f.calls,['schedule','scheduled']);
  await f.callbacks[0]();await f.callbacks[0]();
  assert.deepEqual(f.calls,['schedule','scheduled','claim','authorize','work','authorize','complete']);
});
test('background status uncertain admission never runs queued callback or synchronous fallback',async()=>{
  for(const options of [{schedule:'throw' as const},{schedule:'register_throw' as const},{scheduledFail:true}]){
    const f=fixture(options);assert.equal(await enqueueRecordedStatus('original',9000,f.deps),false);
    for(const callback of f.callbacks)await callback();
    assert.ok(f.calls.includes('fail:admission_uncertain'));assert.equal(f.calls.includes('claim'),false);assert.equal(f.calls.includes('work'),false);
  }
});
test('background status obeys original deadline before admission and after every awaited authorization/work phase',async()=>{
  for(const slow of ['scheduled','claim','authorize','work']){
    const f=fixture({slow});await enqueueRecordedStatus('original',9000,f.deps);for(const callback of f.callbacks)await callback();
    assert.ok(f.calls.includes('fail:expired'),slow);assert.equal(f.calls.includes('complete'),false,slow);
  }
  const f=fixture();f.expire();assert.equal(await enqueueRecordedStatus('original',9000,f.deps),false);assert.deepEqual(f.calls,['fail:expired']);
});
test('background status requalifies current authority and preserves failed callback without retry',async()=>{
  for(const options of [{authorize:false},{workFail:true},{invalid:true}]){
    const f=fixture(options);await enqueueRecordedStatus('original',9000,f.deps);await f.callbacks[0]();await f.callbacks[0]();
    assert.equal(f.calls.at(-1),'fail:callback_failed');assert.equal(f.calls.includes('complete'),false);assert.equal(f.calls.filter(c=>c==='claim').length,1);
  }
  const f=fixture({claim:false});await enqueueRecordedStatus('original',9000,f.deps);await f.callbacks[0]();assert.deepEqual(f.calls,['schedule','scheduled','claim']);
});
