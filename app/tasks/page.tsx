import Link from "next/link";
import AppShell from "@/components/app-shell";
import ReactionBar from "@/components/reaction-bar";
import { db } from "@/lib/db";
import { getCurrentUser, requireUser, MANAGER_ROLES } from "@/lib/auth";
import { getReactionSummaries } from "@/lib/reactions";
import { formatDateTime } from "@/lib/format";
import { completeTaskAction, reopenTaskAction } from "@/lib/actions/tasks";

export default async function TasksPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[]; scope?: string | string[] }>;
}) {
  const { status, scope } = await searchParams;
  const view = scope === "mine" || scope === "assigned" ? scope : "all";
  const user = view === "all" ? await getCurrentUser() : await requireUser();
  const es = user?.preferredLang === "ES";
  const canManage = !!user && MANAGER_ROLES.includes(user.role);
  const filter = status === "done" ? "DONE" : "OPEN";

  const tasks = await db.task.findMany({
    where: {
      status: filter,
      ...(view === "mine" && user ? { OR: [
        { assignedToId: user.id },
        { assignedToId: null, departmentId: null },
        ...(user.departmentId ? [{ departmentId: user.departmentId }] : []),
      ] } : {}),
      ...(view === "assigned" && user ? { assignedById: user.id } : {}),
    },
    orderBy: { createdAt: "desc" },
    include: {
      assignedTo: { select: { id: true, name: true } },
      department: { select: { id: true, name: true } },
      assignedBy: { select: { name: true } },
    },
  });

  const reactionsByTask = await getReactionSummaries(
    "TASK",
    tasks.map((t) => t.id),
    user?.id ?? null
  );

  return (
    <AppShell>
      <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
        <h1 className="text-xl font-bold text-black">{es ? "Tareas" : "Tasks"}</h1>
        {canManage && (
          <Link
            href="/tasks/new"
            className="rounded-lg bg-orange-600 hover:bg-orange-500 text-white text-sm font-semibold px-4 py-2 transition-colors"
          >
            {es ? "+ Nueva tarea" : "+ New task"}
          </Link>
        )}
      </div>

      <nav aria-label={es ? "Filtrar tareas" : "Task filters"} className="flex gap-2 mb-3 flex-wrap">
        {([
          ["all", es ? "Todas las tareas" : "All tasks"],
          ["mine", es ? "Mis tareas" : "My tasks"],
          ["assigned", es ? "Asignadas por mí" : "Assigned by me"],
        ] as const).map(([value, label]) => (
          <Link key={value} href={"/tasks?status=" + (filter === "DONE" ? "done" : "open") + "&scope=" + value}
            aria-current={view === value ? "page" : undefined}
            className={"text-sm px-3 py-1.5 rounded-md border " + (view === value ? "border-orange-500 text-orange-500" : "border-neutral-800 text-neutral-400 hover:text-black")}>
            {label}
          </Link>
        ))}
      </nav>
      {view === "mine" && <p className="text-sm text-neutral-400 mb-3">{es ? "Asignadas a ti, a tu departamento o a todos." : "Assigned to you, your department or everyone."}</p>}
      {view === "assigned" && <p className="text-sm text-neutral-400 mb-3">{es ? "Tareas que tú asignaste." : "Tasks you assigned."}</p>}
      <div className="flex gap-2 mb-5">
        <Link
          href={"/tasks?status=open&scope=" + view}
          className={`text-sm px-3 py-1.5 rounded-md border ${
            filter === "OPEN"
              ? "bg-neutral-800 border-neutral-600 text-black"
              : "border-neutral-800 text-neutral-400 hover:text-black"
          }`}
        >
          {es ? "Abiertas" : "Open"}
        </Link>
        <Link
          href={"/tasks?status=done&scope=" + view}
          className={`text-sm px-3 py-1.5 rounded-md border ${
            filter === "DONE"
              ? "bg-neutral-800 border-neutral-600 text-black"
              : "border-neutral-800 text-neutral-400 hover:text-black"
          }`}
        >
          {es ? "Completadas" : "Done"}
        </Link>
      </div>

      {tasks.length === 0 ? (
        <p className="text-neutral-400">
          {filter === "OPEN"
            ? (view === "all" ? (es ? "No hay tareas abiertas. 🎉" : "No open tasks. 🎉") : (es ? "No hay tareas abiertas en esta vista." : "No open tasks in this view."))
            : (view === "all" ? (es ? "Ninguna tarea se ha marcado como completada." : "Nothing marked done yet.") : (es ? "No hay tareas completadas en esta vista." : "No completed tasks in this view."))}
        </p>
      ) : (
        <ul className="space-y-3">
          {tasks.map((task) => {
            const canComplete =
              !!user &&
              (task.assignedToId === user.id ||
                (task.assignedToId === null && task.departmentId === null) ||
                (task.departmentId !== null && task.departmentId === user.departmentId) ||
                canManage);
            return (
              <li
                key={task.id}
                className="rounded-lg border border-neutral-800 bg-neutral-900 p-4"
              >
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <h2 className="font-semibold text-black">{task.title}</h2>
                      <span className="inline-flex items-center rounded-md border border-neutral-700 bg-neutral-800 px-2.5 py-0.5 text-xs text-neutral-300">
                        {task.assignedTo ? task.assignedTo.name : task.department ? task.department.name : (es ? "Todos" : "Everyone")}
                      </span>
                    </div>
                    {task.details && (
                      <p className="text-sm text-neutral-400 whitespace-pre-wrap">{task.details}</p>
                    )}
                    <p className="text-xs text-neutral-500 mt-2">
                      {es ? "Asignada por" : "Assigned by"} {task.assignedBy.name} · {formatDateTime(task.createdAt)}
                      {task.status === "DONE" && task.completedAt && (
                        <> · {es ? "Completada" : "Completed"} {formatDateTime(task.completedAt)}</>
                      )}
                    </p>
                    <ReactionBar
                      messageType="TASK"
                      messageId={task.id}
                      reactions={reactionsByTask[task.id] ?? []}
                      canReact={!!user}
                    />
                  </div>
                  {task.status === "OPEN" && canComplete && (
                    <form action={completeTaskAction.bind(null, task.id)}>
                      <button
                        type="submit"
                        className="text-sm px-3 py-1.5 rounded-md border border-green-800 text-green-400 hover:bg-green-950/40 shrink-0 transition-colors"
                      >
                        {es ? "Marcar como completada" : "Mark done"}
                      </button>
                    </form>
                  )}
                  {task.status === "DONE" && canManage && (
                    <form action={reopenTaskAction.bind(null, task.id)}>
                      <button
                        type="submit"
                        className="text-sm px-3 py-1.5 rounded-md border border-neutral-700 text-neutral-300 hover:bg-neutral-800 shrink-0 transition-colors"
                      >
                        {es ? "Reabrir" : "Reopen"}
                      </button>
                    </form>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </AppShell>
  );
}
