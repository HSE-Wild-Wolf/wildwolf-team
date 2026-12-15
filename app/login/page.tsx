import Link from "next/link";
import Image from "next/image";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { redirect } from "next/navigation";
import LoginForm from "./login-form";
import { loginDestination } from "@/lib/login-destination";

export default async function LoginPage({searchParams}:{searchParams:Promise<{next?:string|string[]}>}) {
  const returnTo = loginDestination((await searchParams).next);
  const currentUser = await getCurrentUser();
  if (currentUser) redirect(returnTo);

  const rawUsers = await db.user.findMany({
    where: { active: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  const users = rawUsers.map((u) => ({
    id: u.id,
    name: u.name,
  }));

  return (
    <div className="min-h-screen flex items-center justify-center bg-neutral-950 px-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <Image src="/brand/wolf-icon-navy.png" alt="" width={56} height={56} className="mx-auto mb-3" />
          <h1 className="text-2xl font-bold text-black tracking-tight">
            Wild <span className="text-orange-600">Wolf</span> Warehouse
          </h1>
          <p className="text-neutral-400 mt-1">
            Select your name to continue. No PIN or verification code.
            <br />Elige tu nombre para continuar. Sin PIN ni código.
          </p>
        </div>
        {users.length === 0 ? (
          <p className="text-sm text-neutral-500 text-center">
            No sign-in profiles yet. Ask your admin to set one up from Team.
          </p>
        ) : (
          <LoginForm users={users} returnTo={returnTo} />
        )}
        <p className="text-center mt-6">
          <Link href="/" className="text-sm text-neutral-500 hover:text-neutral-300">
            ← Back to browsing without signing in
          </Link>
        </p>
      </div>
    </div>
  );
}
