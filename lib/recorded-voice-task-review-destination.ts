const DESTINATION = "/tasks/voice-review";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Closed native navigation only; no voice, Task or playback authority. */
export function canonicalRecordedVoiceTaskReviewDestination(value: unknown): string {
  if (typeof value !== "string" || value.length > 512 || value.includes("#")) return "/";
  const queryIndex = value.indexOf("?");
  if (queryIndex === -1 || value.slice(0, queryIndex) !== DESTINATION) return "/";
  const query = value.slice(queryIndex + 1);
  if (!query || query.split("&").some(part => !part || !part.includes("="))) return "/";
  const params = new URLSearchParams(query);
  for (const key of params.keys()) {
    if ((key !== "source" && key !== "mode") || params.getAll(key).length !== 1) return "/";
  }
  const source = params.get("source"), mode = params.get("mode");
  if (source === null || !UUID.test(source) || mode !== null && mode !== "status") return "/";
  const canonical = new URLSearchParams({ source: source.toLowerCase() });
  if (mode !== null) canonical.set("mode", mode);
  return DESTINATION + "?" + canonical.toString();
}
