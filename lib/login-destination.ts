import { canonicalSupplyDestination } from "./supply-review";
import { canonicalTaskReviewDestination } from "./task-review-destination";
import { canonicalRecordedVoiceTaskReviewDestination } from "./recorded-voice-task-review-destination";

/** Three closed local continuations, never a generic return URL. */
export function loginDestination(value: unknown): string {
  const task = canonicalTaskReviewDestination(value);
  if (task !== "/") return task;
  const voice = canonicalRecordedVoiceTaskReviewDestination(value);
  return voice !== "/" ? voice : canonicalSupplyDestination(value);
}
