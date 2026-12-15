import { canonicalSupplyDestination } from "./supply-review";
import { canonicalTaskReviewDestination } from "./task-review-destination";

/** Two closed local continuations, never a generic return URL. */
export function loginDestination(value: unknown): string {
  const task = canonicalTaskReviewDestination(value);
  return task !== "/" ? task : canonicalSupplyDestination(value);
}
