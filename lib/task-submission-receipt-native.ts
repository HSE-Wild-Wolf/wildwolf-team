import "server-only";

import { db } from "@/lib/db";
import { loadNativeTaskReview } from "./task-review-native";
import {
  buildTaskSubmissionReceipt, parseTaskSubmissionReference,
  TASK_SUBMISSION_SELECT, TASK_SUBMISSION_UNAVAILABLE,
} from "./task-submission-receipt";
import type { TaskSubmissionResult } from "./task-submission-receipt";

/**
 * Current native manager's own eligible source first; no route or action yet.
 * Auth/redirect errors propagate. Task read failures never become absence.
 */
export async function loadNativeTaskSubmissionReceipt(requestId: unknown): Promise<TaskSubmissionResult> {
  const review = await loadNativeTaskReview(requestId);
  const reference = parseTaskSubmissionReference(review);
  if (!reference || !review) return TASK_SUBMISSION_UNAVAILABLE;
  try {
    const row = await db.task.findUnique({
      where: { aiChatRequestId: reference.chatRequestId },
      select: TASK_SUBMISSION_SELECT,
    });
    return buildTaskSubmissionReceipt(review, row);
  } catch {
    return TASK_SUBMISSION_UNAVAILABLE;
  }
}
