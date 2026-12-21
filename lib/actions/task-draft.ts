"use server";

import {prepareNativeTaskDraft,prepareNativeRecordedVoiceTaskDraft} from "@/lib/task-draft-preparation";

// Separate preparation surface; existing Task submit actions stay unchanged.
export async function prepareTaskSourceDraftAction(sourceId:unknown){
  return prepareNativeTaskDraft(sourceId);
}
export async function prepareRecordedVoiceTaskSourceDraftAction(sourceId:unknown){
  return prepareNativeRecordedVoiceTaskDraft(sourceId);
}
