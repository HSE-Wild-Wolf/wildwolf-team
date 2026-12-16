"use server";

import { submitNativeTaskSource, submitNativeRecordedVoiceTaskSource } from "@/lib/task-source-submission";
import type { TaskSourceSubmissionResult } from "@/lib/task-source-submission";

/** The service freshly authorizes and reads saved outcome before editable input. */
export async function submitTaskSourceReviewAction(
  sourceId: unknown,
  editedInput: unknown,
): Promise<TaskSourceSubmissionResult> {
  return submitNativeTaskSource(sourceId, editedInput);
}

/** Fixed voice entry; raw input is authorized and validated by its native service. */
export async function submitRecordedVoiceTaskSourceReviewAction(
  sourceId: unknown,
  editedInput: unknown,
): Promise<TaskSourceSubmissionResult> {
  return submitNativeRecordedVoiceTaskSource(sourceId, editedInput);
}
