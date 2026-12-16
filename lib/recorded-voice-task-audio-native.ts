import "server-only";

import { Prisma } from "@/lib/generated/prisma/client";
import { db } from "@/lib/db";
import { loadNativeRecordedVoiceTaskReview } from "./recorded-voice-task-review-native";
import { parseRecordedVoiceTaskSubmissionReference } from "./recorded-voice-task-submission-reference";
import { assembleVerifiedOriginalAudio } from "./ww-ai-original-audio";

export const RECORDED_VOICE_TASK_AUDIO_SQL = `SELECT c.seq,c.data
FROM ww_ai_evidence e JOIN ww_ai_chunks c ON c.evidence_id=e.id
WHERE e.id=$1::uuid AND e.uploader_id=$2::text
  AND e.entity_type=$3::text AND e.entity_id=$4::text
  AND e.media_type='audio' AND e.is_test=false AND e.upload_status='uploaded'
  AND e.processing_status='complete' AND e.processing_error IS NULL
  AND e.mime_type=$5::text AND e.byte_length=$6::integer AND e.sha256=$7::text
ORDER BY c.seq LIMIT 25`;

export type VerifiedNativeVoiceAudio = Readonly<{
  requestId: string;
  evidenceId: string;
  mimeType: string;
  byteLength: number;
  sha256: string;
  bytes: Buffer;
}>;

/** A deliberate same-owner native read. No Ops session, audit write or media replay. */
export async function loadNativeRecordedVoiceTaskAudio(
  requestId: unknown,
): Promise<VerifiedNativeVoiceAudio | null> {
  // Fresh native role/source authorization, including redirects, precedes all byte reads.
  const review = await loadNativeRecordedVoiceTaskReview(requestId);
  const reference = parseRecordedVoiceTaskSubmissionReference(review);
  if (!review || !reference || typeof requestId !== "string" ||
    requestId.toLowerCase() !== reference.chatRequestId) return null;
  try {
    const audio = review.source.originalAudio;
    const descriptor = { mimeType: audio.mimeType, byteLength: audio.byteLength, sha256: audio.sha256 };
    const fragments = RECORDED_VOICE_TASK_AUDIO_SQL.split(/\$\d+\b/g);
    const parameters = [
      audio.evidenceId, reference.actorId, review.source.entityType, review.source.entityId,
      audio.mimeType, audio.byteLength, audio.sha256,
    ];
    const bound = Prisma.sql(fragments, ...parameters);
    if (bound.text !== RECORDED_VOICE_TASK_AUDIO_SQL || bound.values.length !== 7) return null;
    const chunks = await db.$queryRaw<unknown>(bound);
    const bytes = assembleVerifiedOriginalAudio(descriptor, chunks);
    return bytes ? Object.freeze({
      requestId: reference.chatRequestId, evidenceId: audio.evidenceId, ...descriptor, bytes,
    }) : null;
  } catch { return null; }
}
