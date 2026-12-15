import { buildTaskReview, canonicalTaskReviewId, parseTaskReviewActor, type TaskReview } from "./task-review";

export type TaskReviewDependencies = Readonly<{
  /** Resolve the current active native manager; auth/redirect failures propagate. */
  requireManager: () => Promise<unknown>;
  /**
   * Trusted read-only adapter, not client input. Return the strict minimal source,
   * first caller binding, and authoritative voice/Live exclusion projection.
   * It must filter the source by both canonical request ID and authorized actor.
   * No production adapter or source-backed route exists in this foundation.
   */
  readProjection: (requestId: string, actorId: string) => Promise<unknown>;
}>;

/**
 * Review preparation only: no default auth/database, Task reads/writes, retries,
 * model, transport, notification, schema or environment access.
 */
export async function loadTaskReview(
  requestId: unknown,
  dependencies: TaskReviewDependencies,
): Promise<TaskReview | null> {
  // Keep native authorization outside source-unavailability handling.
  const authorizedActor = await dependencies.requireManager();
  const actor = parseTaskReviewActor(authorizedActor);
  const id = canonicalTaskReviewId(requestId);
  if (!actor || !id) return null;

  try {
    const projection = await dependencies.readProjection(id, actor.id);
    const review = buildTaskReview(projection, actor);
    return review.source.chatRequestId === id ? review : null;
  } catch {
    // Unknown or failed source/provenance reads never become an operational form.
    return null;
  }
}
