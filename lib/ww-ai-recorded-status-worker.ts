import {resumeStatusSelection} from './ww-ai-resume-status';
import {naturalResumeStatusQuestion} from './ww-ai-resume-interpretation';
import {originalCopyStatusQuestion,type OriginalCopyStatusAnswer} from './ww-ai-copy-status-followup';

export type RecordedStatusKind='selected'|'natural'|'original';
export function recordedStatusKind(message:string):RecordedStatusKind|null{
  return resumeStatusSelection(message)?'selected':naturalResumeStatusQuestion(message)?'natural':originalCopyStatusQuestion(message)?'original':null;
}
export const recordedStatusAnswerMode={selected:'selected_saved_copy_status',natural:'natural_saved_copy_status',original:'recorded_original_copy_status'} as const;
type Dependencies={schedule:(callback:()=>Promise<void>)=>void;scheduled:()=>Promise<void>;claim:()=>Promise<boolean>;
  authorize:()=>Promise<boolean>;work:(kind:RecordedStatusKind,deadline:number)=>Promise<OriginalCopyStatusAnswer>;
  complete:(answer:OriginalCopyStatusAnswer)=>Promise<void>;fail:(reason:'admission_uncertain'|'expired'|'callback_failed')=>Promise<void>;now?:()=>number};

// A single supported after-response callback, not a durable job or liveness
// claim. Persisted admission belongs to the caller before entering this helper.
export async function enqueueRecordedStatus(kind:RecordedStatusKind,deadline:number,deps:Dependencies):Promise<boolean>{
  let admitted=false,consumed=false;
  const hasTime=()=>Number.isFinite(deadline)&&deadline-(deps.now||Date.now)()>1500;
  const fail=async(reason:Parameters<Dependencies['fail']>[0])=>{try{await deps.fail(reason);}catch{/* Retained pending evidence stays unknown; never replay. */}};
  const callback=async()=>{
    if(!admitted||consumed)return;
    consumed=true;
    try{
      if(!hasTime()){await fail('expired');return;}
      const claimed=await deps.claim();
      if(!claimed)return;
      if(!hasTime()){await fail('expired');return;}
      const allowed=await deps.authorize();
      if(!hasTime()){await fail('expired');return;}
      if(!allowed)throw Error('Authorization changed');
      const answer=await deps.work(kind,deadline);
      if(!hasTime()){await fail('expired');return;}
      const status=answer?.originalCopyStatus;
      if(typeof answer?.reply!=='string'||!answer.reply.trim()||answer.reply.length>12000||!status||status.version!==1||
        !['queued','pending','unknown','not_accepted','clarification','unavailable'].includes(status.status)||
        !Number.isFinite(Date.parse(status.checkedAt))||status.postagePurchased!==false||status.physicalPrintVerified!==false||
        Object.hasOwn(answer,'shippingCopy'))throw Error('Invalid status-only answer');
      // Recheck current authority after any status/model I/O before publication.
      const stillAllowed=await deps.authorize();
      if(!hasTime()){await fail('expired');return;}
      if(!stillAllowed)throw Error('Authorization changed');
      await deps.complete(answer);
    }catch{await fail(hasTime()?'callback_failed':'expired');}
  };
  try{
    if(!hasTime()){await fail('expired');return false;}
    deps.schedule(callback);
    await deps.scheduled();
    if(!hasTime()){await fail('expired');return false;}
    admitted=true;
    return true;
  }catch{
    // Registration may have happened before an exception. The local admission
    // latch stays closed even if that callback subsequently runs.
    await fail('admission_uncertain');
    return false;
  }
}
