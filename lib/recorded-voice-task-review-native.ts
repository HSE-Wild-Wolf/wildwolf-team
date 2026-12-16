import "server-only";

import { Prisma } from "@/lib/generated/prisma/client";
import { db } from "@/lib/db";
import { requireRole, MANAGER_ROLES } from "@/lib/auth";
import {
  loadRecordedVoiceTaskReview, RECORDED_VOICE_TASK_REVIEW_SQL,
} from "./recorded-voice-task-review-projection";
import type { RecordedVoiceTaskReview } from "./recorded-voice-task-review";

/**
 * Current native manager's own recorded-voice source only. The source loader
 * resolves authorization before any query or ID handling on every call.
 * This read grants no playback, Task creation, notification or dispatch.
 */
export async function loadNativeRecordedVoiceTaskReview(
  requestId: unknown,
): Promise<RecordedVoiceTaskReview | null> {
  return loadRecordedVoiceTaskReview(requestId, {
    requireManager: async () => {
      const user = await requireRole(MANAGER_ROLES);
      return {
        id: user.id,
        role: user.role,
        active: user.active,
        preferredLang: user.preferredLang,
      };
    },
    query: async (sql, parameters) => {
      if (sql !== RECORDED_VOICE_TASK_REVIEW_SQL) {
        throw new Error("Invalid recorded-voice Task review statement.");
      }
      const markers = [...sql.matchAll(/\$\d+\b/g)].map((match) => match[0]);
      if (markers.length !== 2 || markers[0] !== "$1" || markers[1] !== "$2") {
        throw new Error("Invalid recorded-voice Task review bindings.");
      }
      const fragments = sql.split(/\$\d+\b/g);
      if (fragments.length !== 3) {
        throw new Error("Invalid recorded-voice Task review fragments.");
      }
      const bound = Prisma.sql(fragments, ...parameters);
      if (bound.text !== RECORDED_VOICE_TASK_REVIEW_SQL || bound.values.length !== 2) {
        throw new Error("Invalid recorded-voice Task review query.");
      }
      return { rows: await db.$queryRaw<unknown>(bound) };
    },
  });
}
