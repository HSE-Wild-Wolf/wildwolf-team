import "server-only";
import {db} from "@/lib/db";
import {loadNativeTaskReview} from "./task-review-native";
import {loadNativeRecordedVoiceTaskReview} from "./recorded-voice-task-review-native";
import {parseRecordedVoiceTaskSubmissionReference} from "./recorded-voice-task-submission-reference";
import {parseTaskSubmissionReference,buildTaskSubmissionReceipt,TASK_SUBMISSION_SELECT} from "./task-submission-receipt";
import {prepareTaskDraftText} from "./ww-ai-model";
import {runTaskDraftModelJob} from "./ww-ai-service";
import type {TaskReview} from "./task-review";
import type {RecordedVoiceTaskReview} from "./recorded-voice-task-review";

type Kind="typed"|"recorded_voice";
type Binding={sourceKind:Kind;sourceId:string;actorId:string;sourceHash:string};
export type TaskDraftPreparationResult=
  {kind:"unavailable"}|
  (Binding&{kind:"prepared";title:string;details:string|null;supportingText:string})|
  (Binding&{kind:"clarify";question:string});
const unavailable=():TaskDraftPreparationResult=>({kind:"unavailable"});
type Review=TaskReview|RecordedVoiceTaskReview;
function source(review:Review|null,kind:Kind){
  if(!review)return null;
  if(kind==="typed"&&review.kind==="task_review"){
    const ref=parseTaskSubmissionReference(review);
    return ref?{sourceKind:kind,sourceId:ref.chatRequestId,actorId:ref.actorId,
      sourceHash:review.source.originalTextSha256,text:review.source.originalText,language:review.interfaceLanguage}:null;
  }
  if(kind==="recorded_voice"&&review.kind==="recorded_voice_task_review"){
    const ref=parseRecordedVoiceTaskSubmissionReference(review);
    return ref?{sourceKind:kind,sourceId:ref.chatRequestId,actorId:ref.actorId,
      sourceHash:review.source.transcript.sha256,text:review.source.transcript.text,language:review.interfaceLanguage}:null;
  }
  return null;
}
async function unsubmitted(review:Review,binding:Binding):Promise<boolean>{
  try{
    const row=await db.task.findUnique({where:{aiChatRequestId:binding.sourceId},select:TASK_SUBMISSION_SELECT});
    return buildTaskSubmissionReceipt(review,row).kind==="unsubmitted";
  }catch{return false;}
}
async function prepare(requestId:unknown,kind:Kind):Promise<TaskDraftPreparationResult>{
  const deadline=Date.now()+45_000;
  const load=kind==="typed"?loadNativeTaskReview:loadNativeRecordedVoiceTaskReview;
  // Fixed native source entry; raw request IDs never grant source access.
  // Native auth/redirect errors propagate, as with the existing submit action.
  const review=await load(requestId),original=source(review,kind);
  if(!review||!original||!await unsubmitted(review,original))return unavailable();
  let result:Awaited<ReturnType<typeof prepareTaskDraftText>>;
  try{
    result=await runTaskDraftModelJob(original.actorId,original.sourceId,
      ()=>prepareTaskDraftText(original.text,original.language,deadline));
  }catch{return unavailable();}
  // Requalify native ownership/source and current association after model latency.
  const freshReview=await load(requestId),fresh=source(freshReview,kind);
  if(!freshReview||!fresh||Date.now()>deadline||fresh.sourceId!==original.sourceId||
    fresh.actorId!==original.actorId||fresh.sourceHash!==original.sourceHash||
    fresh.text!==original.text)return unavailable();
  if(!await unsubmitted(freshReview,fresh)||Date.now()>deadline)return unavailable();
  const binding:Binding={sourceKind:kind,sourceId:fresh.sourceId,actorId:fresh.actorId,sourceHash:fresh.sourceHash};
  return result.draft.decision==="draft"
    ? {...binding,kind:"prepared",title:result.draft.title!,details:result.draft.details,supportingText:result.draft.supportingText!}
    : {...binding,kind:"clarify",question:result.draft.clarification!};
}
export async function prepareNativeTaskDraft(requestId:unknown):Promise<TaskDraftPreparationResult>{
  return prepare(requestId,"typed");
}
export async function prepareNativeRecordedVoiceTaskDraft(requestId:unknown):Promise<TaskDraftPreparationResult>{
  return prepare(requestId,"recorded_voice");
}
