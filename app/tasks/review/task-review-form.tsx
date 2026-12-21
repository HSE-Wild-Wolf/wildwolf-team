"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import type { FormEvent } from "react";
import { submitTaskSourceReviewAction, submitRecordedVoiceTaskSourceReviewAction } from "@/lib/actions/task-source";
import { prepareTaskSourceDraftAction, prepareRecordedVoiceTaskSourceDraftAction } from "@/lib/actions/task-draft";
import { canonicalTaskReviewDestination } from "@/lib/task-review-destination";
import { canonicalRecordedVoiceTaskReviewDestination } from "@/lib/recorded-voice-task-review-destination";
import type { TaskSubmissionReceipt } from "@/lib/task-submission-receipt";
import type { TaskSourceSubmissionCode } from "@/lib/task-source-submission";
import SubmissionReceipt from "./submission-receipt";

type SourceKind = "typed" | "recorded_voice";
type Props = {
  sourceKind?: SourceKind;
  actorId: string; sourceId: string; sourceHash?: string; language: "en" | "es";
  people: readonly { id: string; name: string }[];
  departments: readonly { id: string; name: string }[];
};
type Target = "" | "everyone" | "person" | "department";
const ERRORS: Record<TaskSourceSubmissionCode, readonly [string, string]> = {
  invalid_input: ["Review the task fields and try again.", "Revisa los campos de la tarea e inténtalo de nuevo."],
  title_required: ["Enter a task title.", "Escribe el título de la tarea."],
  title_too_long: ["Keep the task title within 200 characters.", "El título debe tener un máximo de 200 caracteres."],
  details_too_long: ["Keep details within 2,000 characters.", "Los detalles deben tener un máximo de 2.000 caracteres."],
  target_required: ["Choose who this task is for.", "Elige a quién asignar esta tarea."],
  target_conflict: ["Choose one recipient: everyone, a person or a department.", "Elige un destinatario: todos, una persona o un departamento."],
  person_unavailable: ["Choose an available person.", "Elige una persona disponible."],
  department_unavailable: ["Choose an available department.", "Elige un departamento disponible."],
};
function dataRecord(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype ||
    Reflect.ownKeys(value).length !== keys.length) return null;
  const data: Record<string, unknown> = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, "value")) return null;
    data[key] = descriptor.value;
  }
  return data;
}
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max && value.isWellFormed() && !value.includes("\0");
const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,99}$/.test(value);
function iso(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}
/** Display validation of a serialized server result; never source authorization. */
function savedReceipt(value: unknown): TaskSubmissionReceipt | null {
  const result = dataRecord(value, ["kind", "receipt"]);
  const row = result?.kind === "submitted" ? dataRecord(result.receipt, ["title", "details", "assignedToId", "departmentId", "status", "createdAt", "completedAt"]) : null;
  if (!row || !text(row.title, 200) || !row.title.trim() || row.details !== null && !text(row.details, 2000) ||
    row.assignedToId !== null && !identifier(row.assignedToId) || row.departmentId !== null && !identifier(row.departmentId) ||
    row.assignedToId !== null && row.departmentId !== null || row.status !== "OPEN" && row.status !== "DONE" ||
    !iso(row.createdAt) || row.completedAt !== null && !iso(row.completedAt) || row.status === "OPEN" && row.completedAt !== null) return null;
  return { title: row.title, details: row.details, assignedToId: row.assignedToId, departmentId: row.departmentId,
    status: row.status, createdAt: row.createdAt, completedAt: row.completedAt };
}

export default function TaskReviewForm(props: Props) {
  const sourceKind = props.sourceKind === undefined ? "typed" : props.sourceKind;
  if (sourceKind !== "typed" && sourceKind !== "recorded_voice") return <p role="alert">
    {props.language === "es" ? "Esta solicitud guardada no está disponible para el perfil actual." : "This saved request is unavailable for the current profile."}
  </p>;
  return <TaskEditor key={JSON.stringify([sourceKind, props.actorId, props.sourceId, props.sourceHash ?? null])} {...props} sourceKind={sourceKind}/>;
}

function TaskEditor({ sourceKind, actorId, sourceId, sourceHash, people, departments, language }: Props & { sourceKind: SourceKind }) {
  const es = language === "es";
  const [title, setTitle] = useState(""), [details, setDetails] = useState("");
  const [target, setTarget] = useState<Target>(""), [personId, setPersonId] = useState(""), [departmentId, setDepartmentId] = useState("");
  const [phase, setPhase] = useState<"editing" | "pending" | "blocked" | "submitted">("editing");
  const [error, setError] = useState<TaskSourceSubmissionCode | null>(null), [receipt, setReceipt] = useState<TaskSubmissionReceipt | null>(null);
  const locked = useRef(false), alive = useRef(true), preparing = useRef(false);
  const draftEdits = useRef({revision:0,title:"",details:""});
  const [draftPending,setDraftPending] = useState(false), [draftNotice,setDraftNotice] = useState<string|null>(null);
  const [draftQuote,setDraftQuote] = useState<string|null>(null);
  const [transitionPending, startTransition] = useTransition();
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const voice = sourceKind === "recorded_voice";
  const canonicalDestination = voice ? canonicalRecordedVoiceTaskReviewDestination : canonicalTaskReviewDestination;
  const destinationPath = voice ? "/tasks/voice-review" : "/tasks/review";
  const submitAction = voice ? submitRecordedVoiceTaskSourceReviewAction : submitTaskSourceReviewAction;
  const initialUrl = canonicalDestination(destinationPath + "?source=" + encodeURIComponent(sourceId));
  const statusUrl = canonicalDestination(destinationPath + "?source=" + encodeURIComponent(sourceId) + "&mode=status");
  const statusLink = <a className="inline-block mt-4 underline" href={statusUrl}>{es ? "Revisar el estado guardado" : "Check saved status"}</a>;
  const canPrepare = typeof sourceHash === "string" && /^[a-f0-9]{64}$/.test(sourceHash);
  function prepareDraft() {
    if (!alive.current || locked.current || preparing.current || phase !== "editing" || transitionPending ||
      !canPrepare || draftEdits.current.title !== "" || draftEdits.current.details !== "") return;
    if (canonicalDestination(window.location.pathname + window.location.search) !== initialUrl) return;
    preparing.current = true; const revision = draftEdits.current.revision;
    setDraftPending(true); setDraftNotice(null); setDraftQuote(null);
    startTransition(async () => {
      const failed = es ? "No se pudo preparar el borrador. Puedes escribir la tarea manualmente." : "The draft could not be prepared. You can enter the task manually.";
      try {
        const result = await (voice ? prepareRecordedVoiceTaskSourceDraftAction : prepareTaskSourceDraftAction)(sourceId);
        if (!alive.current || canonicalDestination(window.location.pathname + window.location.search) !== initialUrl) return;
        if (draftEdits.current.revision !== revision) {
          setDraftNotice(es ? "Conservamos tus cambios; el borrador no los reemplazó." : "Your edits were kept; the draft did not replace them."); return;
        }
        const ready = dataRecord(result,["sourceKind","sourceId","actorId","sourceHash","kind","title","details","supportingText"]);
        const clarify = dataRecord(result,["sourceKind","sourceId","actorId","sourceHash","kind","question"]);
        const binding = ready || clarify;
        if (!binding || binding.sourceKind !== sourceKind || binding.sourceId !== sourceId ||
          binding.actorId !== actorId || binding.sourceHash !== sourceHash) { setDraftNotice(failed); return; }
        if (ready?.kind === "prepared" && text(ready.title,200) && ready.title.trim() &&
          (ready.details === null || text(ready.details,2000)) && text(ready.supportingText,2000) && ready.supportingText.trim()) {
          draftEdits.current = {revision,title:ready.title,details:ready.details === null ? "" : ready.details};
          setTitle(ready.title); setDetails(ready.details === null ? "" : ready.details); setDraftQuote(ready.supportingText);
          setDraftNotice(es ? "Borrador de IA preparado. Revisa el texto y elige un destinatario antes de asignar." : "AI draft prepared. Review the text and choose a recipient before assigning.");
        } else if (clarify?.kind === "clarify" && text(clarify.question,500) && clarify.question.trim()) {
          setDraftNotice(clarify.question);
        } else setDraftNotice(failed);
      } catch { if (alive.current) setDraftNotice(failed); }
      finally { preparing.current = false; if (alive.current) setDraftPending(false); }
    });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!alive.current || locked.current || preparing.current || phase !== "editing" || transitionPending) return;
    locked.current = true;
    setPhase("pending"); setError(null);
    try {
      if (initialUrl === "/" || statusUrl === "/" ||
        canonicalDestination(window.location.pathname + window.location.search) !== initialUrl) {
        throw new Error("Review navigation changed.");
      }
      window.history.replaceState(null, "", statusUrl);
    } catch {
      setPhase("blocked"); return;
    }
    startTransition(async () => {
      try {
        const result = await submitAction(sourceId, {
          title, details: details === "" ? null : details, target,
          assignedToId: target === "person" ? personId : null,
          departmentId: target === "department" ? departmentId : null,
        });
        if (!alive.current) return;
        const currentUrl = canonicalDestination(window.location.pathname + window.location.search);
        if (currentUrl !== statusUrl) { setPhase("blocked"); return; }
        const saved = savedReceipt(result);
        if (saved) {
          setReceipt(saved); setTitle(""); setDetails(""); setTarget(""); setPersonId(""); setDepartmentId("");
          setPhase("submitted"); return;
        }
        const failure = dataRecord(result, ["kind", "code"]);
        if (failure?.kind === "invalid" && typeof failure.code === "string" && Object.hasOwn(ERRORS, failure.code)) {
          window.history.replaceState(null, "", initialUrl);
          setError(failure.code as TaskSourceSubmissionCode); setPhase("editing"); locked.current = false;
          return;
        }
        setPhase("blocked");
      } catch {
        if (alive.current) setPhase("blocked");
      }
    });
  }
  if (receipt && phase === "submitted") return <><SubmissionReceipt receipt={receipt} language={language}/>{statusLink}</>;
  if (phase === "blocked") {
    const recipient = target === "everyone" ? (es ? "Todos" : "Everyone")
      : target === "person" ? people.find((person) => person.id === personId)?.name
      : target === "department" ? departments.find((department) => department.id === departmentId)?.name : null;
    return <section>
      <p role="alert">{es ? "No se pudo verificar el resultado guardado. Revisa el estado antes de hacer otra cosa." : "The saved outcome could not be verified. Check status before doing anything else."}</p>
      <details className="mt-4"><summary>{es ? "Detalles de este intento" : "Details from this attempt"}</summary>
        <dl className="space-y-3 mt-3">
          <div><dt>{es ? "Tarea" : "Task"}</dt><dd className="whitespace-pre-wrap break-words">{title}</dd></div>
          <div><dt>{es ? "Detalles" : "Details"}</dt><dd className="whitespace-pre-wrap break-words">{details}</dd></div>
          <div><dt>{es ? "Selección de destinatario" : "Recipient selection"}</dt><dd>{recipient ?? (es ? "Sin selección disponible" : "No available selection")}</dd></div>
        </dl>
      </details>{statusLink}
    </section>;
  }
  const disabled = phase !== "editing" || transitionPending || draftPending;
  const fieldClass = "block w-full mt-1 rounded-md border border-neutral-400 bg-white text-black px-3 py-2";
  return <form method="post" onSubmit={submit} className="max-w-xl space-y-4 text-black" aria-label={es ? "Revisar una tarea" : "Review a task"}>
    <fieldset disabled={disabled} className="space-y-4">
      {canPrepare && <button type="button" data-task-draft="prepare" disabled={disabled || title !== "" || details !== ""} onClick={prepareDraft}
        className="rounded-lg border border-orange-500 px-4 py-2 disabled:opacity-60">
        {draftPending ? (es ? "Preparando borrador…" : "Preparing draft…") : (es ? "Preparar borrador desde la solicitud" : "Prepare draft from request")}
      </button>}
      {draftNotice && <p role="status">{draftNotice}</p>}
      {draftQuote && <details><summary>{es ? "Texto original usado para el borrador" : "Original excerpt used for this draft"}</summary><blockquote className="whitespace-pre-wrap break-words">{draftQuote}</blockquote></details>}
      <label className="block" htmlFor="task-review-title">{es ? "Tarea" : "Task"}<input id="task-review-title" name="title" className={fieldClass} value={title} onChange={(event) => { draftEdits.current = {...draftEdits.current,title:event.target.value,revision:draftEdits.current.revision+1}; setTitle(event.target.value); }} maxLength={200} required autoComplete="off"/></label>
      <label className="block" htmlFor="task-review-details">{es ? "Detalles (opcional)" : "Details (optional)"}<textarea id="task-review-details" name="details" className={fieldClass} value={details} onChange={(event) => { draftEdits.current = {...draftEdits.current,details:event.target.value,revision:draftEdits.current.revision+1}; setDetails(event.target.value); }} maxLength={2000} rows={4}/></label>
      <label className="block" htmlFor="task-review-target">{es ? "Elige a quién asignar esta tarea" : "Choose who this task is for"}
        <select id="task-review-target" name="target" className={fieldClass} value={target} required onChange={(event) => { setTarget(event.target.value as Target); setPersonId(""); setDepartmentId(""); }}>
          <option value="" disabled>{es ? "Elige un destinatario" : "Choose a target"}</option>
          <option value="everyone">{es ? "Todos" : "Everyone"}</option><option value="person">{es ? "Una persona" : "A person"}</option><option value="department">{es ? "Un departamento" : "A department"}</option>
        </select>
      </label>
      {target === "person" && <label className="block" htmlFor="task-review-person">{es ? "Persona" : "Person"}<select id="task-review-person" name="assignedToId" className={fieldClass} value={personId} required onChange={(event) => setPersonId(event.target.value)}>
        <option value="" disabled>{es ? "Elige una persona" : "Choose a person"}</option>{people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
      </select></label>}
      {target === "department" && <label className="block" htmlFor="task-review-department">{es ? "Departamento" : "Department"}<select id="task-review-department" name="departmentId" className={fieldClass} value={departmentId} required onChange={(event) => setDepartmentId(event.target.value)}>
        <option value="" disabled>{es ? "Elige un departamento" : "Choose a department"}</option>{departments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}
      </select></label>}
      {error && <p role="alert">{ERRORS[error][es ? 1 : 0]}</p>}
      <button type="submit" disabled={disabled} className="rounded-lg bg-orange-600 text-white font-semibold px-4 py-2 disabled:opacity-60">{phase === "pending" ? (es ? "Asignando…" : "Assigning…") : (es ? "Asignar tarea" : "Assign task")}</button>
    </fieldset>
    {phase === "pending" && <p role="status">{es ? "Revisando el resultado guardado…" : "Checking the saved outcome…"}</p>}
    {statusLink}<noscript>{es ? "Activa JavaScript para usar esta revisión." : "Enable JavaScript to use this review."}</noscript>
  </form>;
}
