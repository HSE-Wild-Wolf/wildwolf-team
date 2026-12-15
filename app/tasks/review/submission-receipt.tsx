import Link from "next/link";
import type { TaskSubmissionReceipt } from "@/lib/task-submission-receipt";

export default function SubmissionReceipt({
  receipt, language,
}: { receipt: TaskSubmissionReceipt; language: "en" | "es" }) {
  const es = language === "es";
  const utc = (value: string) => value.replace("T", " ").replace("Z", " UTC");
  const target = receipt.assignedToId !== null ? (es ? "Persona" : "Person")
    : receipt.departmentId !== null ? (es ? "Departamento" : "Department")
    : (es ? "No se especifica en el registro actual" : "Not specified in the current record");
  return <section className="mb-5 rounded-lg border border-neutral-400 bg-white p-4 text-black" aria-label={es ? "Tarea guardada" : "Saved task"}>
    <h2 className="font-bold mb-3">{es ? "Tarea guardada" : "Saved task"}</h2>
    <dl className="space-y-3">
      <div><dt className="font-semibold">{es ? "Tarea" : "Task"}</dt><dd className="whitespace-pre-wrap break-words">{receipt.title}</dd></div>
      {receipt.details !== null && <div><dt className="font-semibold">{es ? "Detalles guardados" : "Saved details"}</dt><dd className="whitespace-pre-wrap break-words">{receipt.details}</dd></div>}
      <div><dt className="font-semibold">{es ? "Estado registrado" : "Recorded status"}</dt><dd>{receipt.status === "OPEN" ? (es ? "Abierta" : "Open") : (es ? "Marcada como completada" : "Marked done")}</dd></div>
      <div><dt className="font-semibold">{es ? "Destinatario en el registro actual" : "Recipient in the current record"}</dt><dd>{target}</dd></div>
      <div><dt className="font-semibold">{es ? "Creada" : "Created"}</dt><dd><time dateTime={receipt.createdAt}>{utc(receipt.createdAt)}</time></dd></div>
      {receipt.status === "DONE" && <div><dt className="font-semibold">{es ? "Marcada como completada el" : "Marked done at"}</dt><dd>{receipt.completedAt === null ? (es ? "Fecha de finalización desconocida" : "Completion date unknown") : <time dateTime={receipt.completedAt}>{utc(receipt.completedAt)}</time>}</dd></div>}
    </dl>
    <Link className="mt-4 inline-block underline" href={receipt.status === "DONE" ? "/tasks?status=done" : "/tasks?status=open"}>{es ? "Ver tareas con este estado" : "View tasks with this status"}</Link>
  </section>;
}
