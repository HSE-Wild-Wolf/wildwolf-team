import Link from "next/link";
import AppShell from "@/components/app-shell";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth";
import { updateFaireProductAction, toggleFaireProductActiveAction } from "@/lib/actions/faire";
import FaireProductAddForm from "./faire-product-add-form";

export default async function FaireProductsPage() {
  await requireRole(["ADMIN"]);

  const products = await db.faireProduct.findMany({ orderBy: { sku: "asc" } });

  return (
    <AppShell>
      <div className="mb-6">
        <Link href="/faire" className="text-sm text-neutral-400 hover:text-black">
          ← Faire Requests
        </Link>
        <h1 className="text-xl font-bold text-black mt-2">Faire Product Catalog</h1>
        <p className="text-sm text-neutral-500 mt-1">
          Only Admins can manage this. Deactivate a product instead of deleting it to keep past requests
          intact.
        </p>
      </div>

      <div className="mb-6">
        <FaireProductAddForm />
      </div>

      {products.length === 0 ? (
        <p className="text-neutral-400">No Faire products yet.</p>
      ) : (
        <ul className="space-y-2">
          {products.map((p) => (
            <li
              key={p.id}
              className={`flex flex-wrap items-center gap-2 rounded-lg border bg-neutral-900 px-3 py-2 ${
                p.active ? "border-neutral-800" : "border-neutral-800 opacity-50"
              }`}
            >
              <form
                action={updateFaireProductAction.bind(null, p.id)}
                className="flex-1 min-w-[280px] flex flex-wrap items-center gap-2"
              >
                <input
                  type="text"
                  name="sku"
                  defaultValue={p.sku}
                  maxLength={100}
                  className="w-32 rounded-md bg-neutral-950 border border-neutral-700 text-black px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
                <input
                  type="text"
                  name="name"
                  defaultValue={p.name}
                  maxLength={200}
                  className="flex-1 min-w-[180px] rounded-md bg-neutral-950 border border-neutral-700 text-black px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
                <button
                  type="submit"
                  className="shrink-0 text-xs px-2.5 py-1.5 rounded-md border border-neutral-700 text-neutral-300 hover:bg-neutral-800 transition-colors"
                >
                  Save
                </button>
              </form>
              <form action={toggleFaireProductActiveAction.bind(null, p.id)}>
                <button
                  type="submit"
                  className={`text-xs px-2.5 py-1.5 rounded-md border transition-colors whitespace-nowrap ${
                    p.active
                      ? "border-neutral-700 text-neutral-300 hover:bg-neutral-800"
                      : "border-green-800 text-green-400 hover:bg-green-950/40"
                  }`}
                >
                  {p.active ? "Deactivate" : "Activate"}
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </AppShell>
  );
}
