"use server";

import { submitNativeTaskSource } from "@/lib/task-source-submission";
import type { TaskSourceSubmissionResult } from "@/lib/task-source-submission";

/** The service freshly authorizes and reads saved outcome before editable input. */
export async function submitTaskSourceReviewAction(
  sourceId: unknown,
  editedInput: unknown,
): Promise<TaskSourceSubmissionResult> {
  return submitNativeTaskSource(sourceId, editedInput);
}
