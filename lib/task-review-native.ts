import "server-only";

import { Prisma } from "@/lib/generated/prisma/client";
import { db } from "@/lib/db";
import { requireRole, MANAGER_ROLES } from "@/lib/auth";
import { loadTaskReview } from "./task-review-source";
import { createTaskReviewProjectionReader, TASK_REVIEW_PROJECTION_SQL } from "./task-review-projection";
import type { TaskReview } from "./task-review";

// Allocates only the trusted adapter. Authorization precedes every query at load.
const readProjection = createTaskReviewProjectionReader({
  query: async (sql, parameters) => {
    if (sql !== TASK_REVIEW_PROJECTION_SQL) throw new Error("Invalid Task review statement.");
    // Bind one audited statement, not a general SQL grammar or caller-supplied SQL.
    const markers = [...sql.matchAll(/\$\d+\b/g)].map((match) => match[0]);
    if (markers.length !== 2 || markers[0] !== "$1" || markers[1] !== "$2") {
      throw new Error("Invalid Task review bindings.");
    }
    const fragments = sql.split(/\$\d+\b/g);
    if (fragments.length !== 3) throw new Error("Invalid Task review fragments.");
    const bound = Prisma.sql(fragments, ...parameters);
    if (bound.text !== TASK_REVIEW_PROJECTION_SQL || bound.values.length !== 2) {
      throw new Error("Invalid Task review query.");
    }
    return { rows: await db.$queryRaw<unknown>(bound) };
  },
});

/**
 * Current native manager's own review source only. No route or Task action calls
 * this library yet; review output never grants creation or notification authority.
 * Native authorization errors propagate; source failures remain unavailable.
 */
export async function loadNativeTaskReview(requestId: unknown): Promise<TaskReview | null> {
  return loadTaskReview(requestId, {
    requireManager: async () => {
      const user = await requireRole(MANAGER_ROLES);
      return {
        id: user.id,
        role: user.role,
        active: user.active,
        preferredLang: user.preferredLang,
      };
    },
    readProjection,
  });
}
