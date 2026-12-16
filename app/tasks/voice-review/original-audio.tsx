"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type OriginalAudioProps = {
  actorId: string;
  sourceId: string;
  evidenceId: string;
  mimeType: string;
  byteLength: number;
  sha256: string;
  language?: "en" | "es";
};
const PART_BYTES = 1024 * 1024;
const MAX_BYTES = 12 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default function OriginalAudio(props: OriginalAudioProps) {
  return <OriginalAudioPlayer key={JSON.stringify([
    props.actorId, props.sourceId, props.evidenceId, props.mimeType, props.byteLength, props.sha256,
  ])} {...props}/>;
}
function OriginalAudioPlayer({
  actorId, sourceId, evidenceId, mimeType, byteLength, sha256, language = "en",
}: OriginalAudioProps) {
  const es = language === "es";
  const [busy, setBusy] = useState(false), [url, setUrl] = useState(""), [failed, setFailed] = useState(false);
  const alive = useRef(true), lock = useRef(false), serial = useRef(0);
  const transport = useRef<AbortController | null>(null), objectUrl = useRef("");
  const audio = useRef<HTMLAudioElement | null>(null);
  const valid = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,99}$/.test(actorId) &&
    !/^ww-ai-verification-/i.test(actorId) && UUID.test(sourceId) && UUID.test(evidenceId) &&
    sourceId.toLowerCase() !== evidenceId.toLowerCase() &&
    /^audio\/(webm|ogg|mp4|mpeg|wav|x-wav|x-m4a)$/.test(mimeType) &&
    Number.isSafeInteger(byteLength) && byteLength > 0 && byteLength <= MAX_BYTES && /^[a-f0-9]{64}$/.test(sha256);
  const releaseAudio = useCallback(() => {
    try { audio.current?.pause(); audio.current?.removeAttribute("src"); } catch { /* Playback cleanup is best-effort. */ }
    try { if (objectUrl.current) URL.revokeObjectURL(objectUrl.current); } catch { /* The original remains on the server. */ }
    objectUrl.current = "";
  }, []);
  const attachAudio = useCallback((element: HTMLAudioElement | null) => {
    const previous = audio.current;
    if (previous && previous !== element) {
      try { previous.pause(); previous.removeAttribute("src"); } catch { /* Detach must not leave audio playing. */ }
    }
    audio.current = element;
  }, []);
  const dispose = useCallback(() => {
    alive.current = false; serial.current++; lock.current = false;
    transport.current?.abort(); transport.current = null;
    releaseAudio();
  }, [releaseAudio]);
  useEffect(() => {
    alive.current = true;
    return dispose;
  }, [dispose]);
  async function load() {
    if (!alive.current || lock.current || !valid) return;
    lock.current = true;
    const attempt = ++serial.current, controller = new AbortController();
    transport.current = controller;
    const current = () => alive.current && serial.current === attempt && transport.current === controller;
    releaseAudio(); setUrl(""); setFailed(false); setBusy(true);
    try {
      const bytes = new Uint8Array(byteLength);
      const destination = "/tasks/voice-review/original?" + new URLSearchParams({ source: sourceId.toLowerCase() });
      for (let start = 0; start < byteLength; start += PART_BYTES) {
        if (!current()) return;
        const end = Math.min(byteLength - 1, start + PART_BYTES - 1), expected = end - start + 1;
        const response = await fetch(destination, {
          method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
          headers: { Range: `bytes=${start}-${end}` }, signal: controller.signal,
        });
        if (!current()) return;
        if (response.status !== 206 || response.redirected ||
          response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== mimeType ||
          response.headers.get("content-range") !== `bytes ${start}-${end}/${byteLength}` ||
          response.headers.get("content-length") !== String(expected)) throw new Error("Audio response unavailable");
        const part = await response.arrayBuffer();
        if (!current()) return;
        if (part.byteLength !== expected) throw new Error("Audio part length mismatch");
        bytes.set(new Uint8Array(part), start);
      }
      const hash = await crypto.subtle.digest("SHA-256", bytes.buffer);
      if (!current()) return;
      const actual = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
      if (actual !== sha256) throw new Error("Audio checksum mismatch");
      const nextUrl = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
      objectUrl.current = nextUrl; setUrl(nextUrl);
    } catch {
      if (current()) { releaseAudio(); setUrl(""); setFailed(true); }
    } finally {
      if (current()) { transport.current = null; lock.current = false; setBusy(false); }
    }
  }
  return <section className="mt-4 space-y-3" aria-label={es ? "Grabación original" : "Original recording"}>
    <button type="button" className="rounded border border-neutral-500 px-3 py-2 disabled:opacity-50"
      disabled={busy || !valid} onClick={load}>
      {busy ? (es ? "Cargando grabación…" : "Loading recording…") :
        (es ? "Cargar la grabación original guardada" : "Load saved original recording")}
    </button>
    <p className="text-sm">{es
      ? "La grabación se carga solo al tocar el botón. Usa después el control de reproducción."
      : "The recording loads only when you tap the button. Then use the playback control."}</p>
    {url ? <audio ref={attachAudio} controls preload="none" src={url} className="w-full"
      aria-label={es ? "Reproducir grabación original" : "Play original recording"}
      onError={() => { if (alive.current && objectUrl.current === url) setFailed(true); }}/> : null}
    {failed || !valid ? <p role="alert">{es
      ? "No se pudo cargar o reproducir la grabación aquí. La transcripción y la referencia guardadas siguen disponibles."
      : "The recording could not be loaded or played here. The saved transcript and reference remain available."}</p> : null}
  </section>;
}
