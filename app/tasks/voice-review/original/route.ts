import { loadNativeRecordedVoiceTaskAudio } from "@/lib/recorded-voice-task-audio-native";
import { ApiError, byteRange } from "@/lib/ww-ai-rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const RESPONSE_LIMIT = 3 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  Vary: "Cookie",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
};
function unavailable(head: boolean, status = 404, total?: number) {
  return new Response(head ? null : "Original recording unavailable. / Grabación original no disponible.", {
    status, headers: {
      ...PRIVATE_HEADERS, "Content-Type": "text/plain; charset=utf-8",
      ...(status === 416 && total !== undefined ? { "Content-Range": "bytes */" + total } : {}),
    },
  });
}
async function original(request: Request, head: boolean) {
  const url = new URL(request.url), keys = [...url.searchParams.keys()];
  const source = url.searchParams.get("source");
  const valid = !url.hash && keys.length === 1 && keys[0] === "source" &&
    typeof source === "string" && UUID.test(source);
  // Invalid links still pass through fresh native authentication; no byte query follows.
  // Native auth/redirect errors intentionally remain outside the operational error handling.
  const audio = await loadNativeRecordedVoiceTaskAudio(valid ? source!.toLowerCase() : null);
  if (!valid || !audio) return unavailable(head);
  let range;
  try {
    range = byteRange(request.headers.get("range"), audio.byteLength);
  } catch (error) {
    if (error instanceof ApiError && error.status === 416) return unavailable(head, 416, audio.byteLength);
    return unavailable(head);
  }
  if (!range && audio.byteLength > RESPONSE_LIMIT) return unavailable(head, 400);
  const start = range?.start ?? 0, end = range?.end ?? audio.byteLength - 1;
  if (end - start + 1 > RESPONSE_LIMIT) return unavailable(head, 416, audio.byteLength);
  const extension = /wav/.test(audio.mimeType) ? "wav" : /mp4|m4a/.test(audio.mimeType) ? "mp4" :
    /mpeg/.test(audio.mimeType) ? "mp3" : /ogg/.test(audio.mimeType) ? "ogg" : "webm";
  return new Response(head ? null : new Uint8Array(audio.bytes.subarray(start, end + 1)), {
    status: range ? 206 : 200,
    headers: {
      ...PRIVATE_HEADERS,
      "Content-Type": audio.mimeType,
      "Content-Length": String(end - start + 1),
      "Accept-Ranges": "bytes",
      ...(range ? { "Content-Range": `bytes ${start}-${end}/${audio.byteLength}` } : {}),
      "Content-Disposition": `inline; filename="voice-${audio.evidenceId}.${extension}"`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
export async function GET(request: Request) { return original(request, false); }
export async function HEAD(request: Request) { return original(request, true); }
