import Link from "next/link";
import AppShell from "@/components/app-shell";
import { getCurrentUser, MANAGER_ROLES } from "@/lib/auth";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { canonicalRecordedVoiceTaskReviewDestination } from "@/lib/recorded-voice-task-review-destination";
import { loadNativeRecordedVoiceTaskReview } from "@/lib/recorded-voice-task-review-native";
import { parseRecordedVoiceTaskSubmissionReference } from "@/lib/recorded-voice-task-submission-reference";
import {
  buildTaskSubmissionReceipt,
  TASK_SUBMISSION_SELECT, TASK_SUBMISSION_UNAVAILABLE,
} from "@/lib/task-submission-receipt";
import SubmissionReceipt from "../review/submission-receipt";
import TaskReviewForm from "../review/task-review-form";
import OriginalAudio from "./original-audio";

export default async function RecordedVoiceTaskReviewPage({
  searchParams,
}: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams, query = new URLSearchParams();
  let invalid = false;
  for (const [key, value] of Object.entries(raw)) {
    if (key !== "source" && key !== "mode") invalid = true;
    else if (typeof value === "string") query.set(key, value);
    else if (value !== undefined) invalid = true;
  }
  const destination = invalid ? "/" : canonicalRecordedVoiceTaskReviewDestination("/tasks/voice-review?" + query.toString());
  if (destination === "/") return <AppShell>
    <p role="alert">This review link is invalid. / El enlace de revisión no es válido.</p>
    <Link className="underline" href="/tasks">Tasks / Tareas</Link>
  </AppShell>;
  const user = await getCurrentUser();
  if (!user || !user.active) redirect("/login?next=" + encodeURIComponent(destination));
  if (!MANAGER_ROLES.includes(user.role)) redirect("/");
  const language = user.preferredLang === "ES" ? "es" : "en", es = language === "es";
  const canonical = new URLSearchParams(destination.slice(destination.indexOf("?") + 1));
  const sourceId = canonical.get("source")!;
  const statusUrl = canonicalRecordedVoiceTaskReviewDestination("/tasks/voice-review?source=" + sourceId + "&mode=status");
  const heading = <h1 className="text-xl font-bold text-black mb-5">{es ? "Revisar una tarea desde voz" : "Review a task from voice"}</h1>;
  const statusLink = <a className="inline-block my-4 underline" href={statusUrl}>{es ? "Revisar el estado guardado" : "Check saved status"}</a>;
  // The native loader rechecks current manager/source authorization; do not catch redirects.
  const review = await loadNativeRecordedVoiceTaskReview(sourceId);
  const reference = parseRecordedVoiceTaskSubmissionReference(review);
  if (!review || !reference || reference.actorId !== user.id || reference.chatRequestId !== sourceId) return <AppShell>
    {heading}<p role="alert">{es ? "Esta solicitud guardada no está disponible para el perfil actual." : "This saved request is unavailable for the current profile."}</p>{statusLink}
  </AppShell>;
  let submission;
  try {
    const row = await db.task.findUnique({
      where: { aiChatRequestId: reference.chatRequestId }, select: TASK_SUBMISSION_SELECT,
    });
    submission = buildTaskSubmissionReceipt(review, row);
  } catch {
    submission = TASK_SUBMISSION_UNAVAILABLE;
  }
  const original = <section className="mb-5 rounded-lg border border-neutral-400 bg-white p-4 text-black">
    <details><summary className="font-semibold">{es ? "Transcripción original guardada" : "Saved original transcript"}</summary>
      <blockquote className="mt-3 whitespace-pre-wrap break-words">{review.source.transcript.text}</blockquote>
      <p className="mt-3">{es ? "La transcripción se generó a partir de la grabación guardada y puede contener errores." : "The transcript was generated from the saved recording and may contain errors."}</p>
    </details>
    <details className="mt-3"><summary className="font-semibold">{es ? "Referencia de la grabación guardada" : "Saved recording reference"}</summary>
      <dl className="space-y-2 mt-3">
        <div><dt>{es ? "ID de la grabación" : "Recording ID"}</dt><dd className="break-all">{review.source.originalAudio.evidenceId}</dd></div>
        <div><dt>SHA-256</dt><dd className="break-all">{review.source.originalAudio.sha256}</dd></div>
        <div><dt>{es ? "Formato" : "Format"}</dt><dd>{review.source.originalAudio.mimeType}</dd></div>
        <div><dt>{es ? "Bytes guardados" : "Saved bytes"}</dt><dd>{review.source.originalAudio.byteLength}</dd></div>
      </dl>
    </details>
    <OriginalAudio key={JSON.stringify([reference.actorId, reference.chatRequestId, review.source.originalAudio.evidenceId, review.source.originalAudio.sha256])}
      actorId={reference.actorId} sourceId={reference.chatRequestId}
      evidenceId={review.source.originalAudio.evidenceId} mimeType={review.source.originalAudio.mimeType}
      byteLength={review.source.originalAudio.byteLength} sha256={review.source.originalAudio.sha256} language={language}/>
  </section>;
  if (submission.kind === "submitted") return <AppShell>
    {heading}{original}<SubmissionReceipt receipt={submission.receipt} language={language}/>{statusLink}
  </AppShell>;
  if (submission.kind === "unavailable" || canonical.get("mode") === "status") return <AppShell>
    {heading}{original}<p role="status">{submission.kind === "unavailable"
      ? (es ? "No se pudo verificar el resultado guardado. Revisa el estado antes de hacer otra cosa." : "The saved outcome could not be verified. Check status before doing anything else.")
      : (es ? "No se encontró una tarea guardada vinculada actualmente." : "No current saved task association was found.")}</p>{statusLink}
  </AppShell>;
  let people, departments;
  try {
    [people, departments] = await Promise.all([
      db.user.findMany({ where: { active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
      db.department.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    ]);
  } catch {
    return <AppShell>{heading}{original}<p role="alert">{es ? "No se pudieron cargar las opciones de destinatario." : "Recipient options could not be loaded."}</p>
      <a className="underline" href={destination}>{es ? "Volver a abrir esta revisión" : "Open this review again"}</a>
    </AppShell>;
  }
  return <AppShell>
    {heading}<p className="mb-4">{es ? "Abrir esta revisión no asigna una tarea ni envía una notificación." : "Opening this review does not assign a task or send a notification."}</p>{original}
    <TaskReviewForm sourceKind="recorded_voice" actorId={user.id} sourceId={reference.chatRequestId} sourceHash={review.source.transcript.sha256} language={language}
      people={people.map((person) => ({ id: person.id, name: person.name }))}
      departments={departments.map((department) => ({ id: department.id, name: department.name }))}/>
  </AppShell>;
}
