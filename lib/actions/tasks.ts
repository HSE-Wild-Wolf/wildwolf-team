"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser, requireRole, MANAGER_ROLES } from "@/lib/auth";
import { sendLocalizedPushToUsers, notifyUser } from "@/lib/push";

const taskSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  details: z.string().trim().max(2000).optional(),
  assignedToId: z.string().trim().optional(),
  departmentId: z.string().trim().optional(),
});

export type TaskFormState = { error?: string };

export async function createTaskAction(
  _prevState: TaskFormState,
  formData: FormData
): Promise<TaskFormState> {
  const user = await requireRole(MANAGER_ROLES);

  const parsed = taskSchema.safeParse({
    title: formData.get("title"),
    details: formData.get("details") || undefined,
    assignedToId: formData.get("assignedToId") || undefined,
    departmentId: formData.get("departmentId") || undefined,
  });

  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  const { title, details, assignedToId, departmentId } = parsed.data;

  if (assignedToId && departmentId) {
    return { error: "Choose one target: a person or a department. / Elige un destinatario: una persona o un departamento." };
  }

  let assignee = null;
  if (assignedToId) {
    assignee = await db.user.findUnique({ where: { id: assignedToId } });
    if (!assignee || !assignee.active) {
      return { error: "Selected person not found." };
    }
  }

  let department = null;
  if (departmentId) {
    department = await db.department.findUnique({ where: { id: departmentId } });
    if (!department) {
      return { error: "Selected department not found." };
    }
  }

  await db.task.create({
    data: {
      title,
      details,
      assignedToId: assignee?.id,
      departmentId: department?.id,
      assignedById: user.id,
    },
  });

  let recipientIds: string[] | "all" = "all";
  if (assignee) {
    recipientIds = [assignee.id];
  } else if (department) {
    const members = await db.user.findMany({
      where: { departmentId: department.id, active: true, id: { not: user.id } },
      select: { id: true },
    });
    recipientIds = members.map((m) => m.id);
  }

  const target = assignee ? assignee.name : department ? department.name : null;
  await sendLocalizedPushToUsers(recipientIds, {
    EN: {
      title: target ? `New task for ${target}` : "New task for everyone",
      body: title,
      url: "/tasks",
    },
    ES: {
      title: target ? `Nueva tarea para ${target}` : "Nueva tarea para todos",
      body: title,
      url: "/tasks",
    },
  }).catch(() => {});

  revalidatePath("/tasks");
  revalidatePath("/");
  redirect("/tasks");
}

export async function completeTaskAction(taskId: string) {
  const user = await requireUser();

  const task = await db.task.findUnique({ where: { id: taskId } });
  if (!task) return;

  const canComplete =
    task.assignedToId === user.id ||
    (task.assignedToId === null && task.departmentId === null) ||
    (task.departmentId !== null && task.departmentId === user.departmentId) ||
    MANAGER_ROLES.includes(user.role);
  if (!canComplete) return;

  const completion = await db.task.updateMany({
    where: { id: taskId, status: "OPEN" },
    data: { status: "DONE", completedAt: new Date() },
  });

  if (completion.count === 1) await notifyUser(task.assignedById, user.id, {
    EN: {
      title: "Task completed",
      body: `${user.name} marked "${task.title}" done`,
      url: "/tasks",
    },
    ES: {
      title: "Tarea completada",
      body: `${user.name} marcó "${task.title}" como hecha`,
      url: "/tasks",
    },
  }).catch(() => {});

  revalidatePath("/tasks");
  revalidatePath("/");
}

export async function reopenTaskAction(taskId: string) {
  await requireRole(MANAGER_ROLES);

  await db.task.update({
    where: { id: taskId },
    data: { status: "OPEN", completedAt: null },
  });

  revalidatePath("/tasks");
  revalidatePath("/");
}
