import Link from "next/link";
import AppShell from "@/components/app-shell";
import { getCurrentUser, MANAGER_ROLES } from "@/lib/auth";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { canonicalTaskReviewDestination } from "@/lib/task-review-destination";
import { loadNativeTaskReview } from "@/lib/task-review-native";
import {
  buildTaskSubmissionReceipt, parseTaskSubmissionReference,
  TASK_SUBMISSION_SELECT, TASK_SUBMISSION_UNAVAILABLE,
} from "@/lib/task-submission-receipt";
import SubmissionReceipt from "./submission-receipt";
import TaskReviewForm from "./task-review-form";

export default async function TaskReviewPage({
  searchParams,
}: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams, query = new URLSearchParams();
  let invalid = false;
  for (const [key, value] of Object.entries(raw)) {
    if (key !== "source" && key !== "mode") invalid = true;
    else if (typeof value === "string") query.set(key, value);
    else if (value !== undefined) invalid = true;
  }
  const destination = invalid ? "/" : canonicalTaskReviewDestination("/tasks/review?" + query.toString());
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
  const statusUrl = canonicalTaskReviewDestination("/tasks/review?source=" + sourceId + "&mode=status");
  const heading = <h1 className="text-xl font-bold text-black mb-5">{es ? "Revisar una tarea" : "Review a task"}</h1>;
  const statusLink = <a className="inline-block my-4 underline" href={statusUrl}>{es ? "Revisar el estado guardado" : "Check saved status"}</a>;
  // The native loader rechecks current manager/source authorization; do not catch redirects.
  const review = await loadNativeTaskReview(sourceId);
  const reference = parseTaskSubmissionReference(review);
  if (!review || !reference || reference.actorId !== user.id) return <AppShell>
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
    <details><summary className="font-semibold">{es ? "Solicitud original guardada" : "Saved original request"}</summary>
      <blockquote className="mt-3 whitespace-pre-wrap break-words">{review.source.originalText}</blockquote>
    </details>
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
    <TaskReviewForm actorId={user.id} sourceId={reference.chatRequestId} sourceHash={review.source.originalTextSha256} language={language}
      people={people.map((person) => ({ id: person.id, name: person.name }))}
      departments={departments.map((department) => ({ id: department.id, name: department.name }))}/>
  </AppShell>;
}
