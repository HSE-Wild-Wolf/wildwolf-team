import Link from "next/link";
import AppShell from "@/components/app-shell";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import AddUserForm from "./add-user-form";
import DepartmentManager from "./department-manager";
import { RoleSelect, ActiveToggle, NameEditor, DepartmentSelect } from "./user-row-controls";

export default async function AdminUsersPage() {
  const currentUser = await requireRole(["ADMIN"]);

  const [users, departments] = await Promise.all([
    db.user.findMany({ orderBy: { createdAt: "asc" } }),
    db.department.findMany({ orderBy: { name: "asc" } }),
  ]);

  return (
    <AppShell>
      <h1 className="text-xl font-bold text-black mb-6">Team</h1>
      <p className="text-sm text-neutral-400 mb-6">
        Select an active person’s name to sign in. No PIN or email/text code is required.
        Existing roles control which tools are shown. Deactivate a person to remove their access.
      </p>

      <div className="mb-6">
        <AddUserForm />
      </div>

      <div className="mb-6">
        <DepartmentManager departments={departments} />
      </div>

      <div className="rounded-lg border border-neutral-800 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-neutral-900 text-neutral-400 text-xs uppercase tracking-wide">
            <tr>
              <th className="text-left px-4 py-2.5 font-medium">Name</th>
              <th className="text-left px-4 py-2.5 font-medium">Role</th>
              <th className="text-left px-4 py-2.5 font-medium">Department</th>
              <th className="text-left px-4 py-2.5 font-medium">Status</th>
              <th className="text-left px-4 py-2.5 font-medium"></th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className="border-t border-neutral-800">
                <td className="px-4 py-3">
                  <NameEditor userId={u.id} name={u.name} />
                  {u.id === currentUser.id && (
                    <span className="text-neutral-500 font-normal"> (you)</span>
                  )}
                </td>
                <td className="px-4 py-3">
                  <RoleSelect userId={u.id} role={u.role} />
                </td>
                <td className="px-4 py-3">
                  <DepartmentSelect userId={u.id} departmentId={u.departmentId} departments={departments} />
                </td>
                <td className="px-4 py-3">
                  <ActiveToggle userId={u.id} active={u.active} />
                </td>
                <td className="px-4 py-3">
                  <Link
                    href={`/admin/directives/${u.id}`}
                    className="text-xs text-orange-400 hover:text-orange-300 font-medium whitespace-nowrap"
                  >
                    Directives →
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AppShell>
  );
}
