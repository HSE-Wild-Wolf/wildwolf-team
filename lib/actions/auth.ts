"use server";

import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { createSession, destroySession } from "@/lib/auth";
import { loginDestination } from "@/lib/login-destination";

export type LoginState = { error?: string };

export async function loginAction(
  _prevState: LoginState,
  formData: FormData
): Promise<LoginState> {
  const userId = String(formData.get("userId") ?? "");

  if (!userId) {
    return { error: "Select your name." };
  }

  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user || !user.active) {
    return { error: "Account not found." };
  }

  // Owner-selected policy: choose an active profile; no PIN or one-time code.
  await createSession({ userId: user.id, name: user.name, role: user.role });
  redirect(loginDestination(formData.get("returnTo")));
}

export async function logoutAction() {
  await destroySession();
  redirect("/login");
}
