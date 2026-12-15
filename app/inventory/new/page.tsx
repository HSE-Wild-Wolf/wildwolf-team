import AppShell from "@/components/app-shell";
import { getCurrentUser } from "@/lib/auth";
import { redirect } from "next/navigation";
import AlertForm from "./alert-form";

export default async function NewAlertPage() {
  if (!(await getCurrentUser())) redirect("/login?next=/inventory/new");

  return (
    <AppShell>
      <h1 className="text-xl font-bold text-black mb-6">Report a low item</h1>
      <AlertForm />
    </AppShell>
  );
}
