import Link from "next/link";
import AppShell from "@/components/app-shell";
import { db } from "@/lib/db";
import { getCurrentUser, MANAGER_ROLES } from "@/lib/auth";
import { formatDate, formatDateTime } from "@/lib/format";
import { toggleFaireRequestFulfilledAction, deleteFaireRequestAction } from "@/lib/actions/faire";
import FaireRequestForm from "./faire-request-form";

export default async function FairePage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const user = await getCurrentUser();
  const canManage = !!user && MANAGER_ROLES.includes(user.role);
  const { status } = await searchParams;
  const filter = status === "all" ? "all" : "open";

  const [items, activeProducts] = await Promise.all([
    db.faireRequestItem.findMany({
      where: filter === "open" ? { fulfilled: false } : {},
      orderBy: [{ date: "desc" }, { createdAt: "asc" }],
      include: {
        product: { select: { sku: true, name: true } },
        requestedBy: { select: { name: true } },
        fulfilledBy: { select: { name: true } },
      },
      take: 200,
    }),
    db.faireProduct.findMany({
      where: { active: true },
      orderBy: { sku: "asc" },
      select: { id: true, sku: true, name: true },
    }),
  ]);

  const groups = new Map<string, typeof items>();
  for (const item of items) {
    const key = formatDate(item.date);
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }

  return (
    <AppShell>
      <div className="flex items-center justify-between mb-2 flex-wrap gap-3">
        <h1 className="text-xl font-bold text-black">Faire Requests</h1>
        <div className="flex items-center gap-3">
          <div className="flex rounded-lg border border-neutral-800 overflow-hidden text-xs font-medium">
            <Link
              href="/faire"
              className={`px-3 py-1.5 ${filter === "open" ? "bg-orange-600 text-white" : "bg-neutral-900 text-neutral-400"}`}
            >
              Open
            </Link>
            <Link
              href="/faire?status=all"
              className={`px-3 py-1.5 ${filter === "all" ? "bg-orange-600 text-white" : "bg-neutral-900 text-neutral-400"}`}
            >
              All
            </Link>
          </div>
          {user?.role === "ADMIN" && (
            <Link href="/faire/products" className="text-xs text-orange-400 hover:text-orange-300 font-medium">
              Manage products
            </Link>
          )}
        </div>
      </div>
      <p className="text-sm text-neutral-500 mb-6">
        What&apos;s needed for Faire today — add a product and quantity, check it off once it&apos;s packed.
      </p>

      <div className="mb-8">
        {activeProducts.length === 0 ? (
          <p className="text-sm text-neutral-500">
            No Faire products in the catalog yet.{" "}
            {user?.role === "ADMIN" && (
              <Link href="/faire/products" className="text-orange-400 hover:text-orange-300">
                Add some
              </Link>
            )}
          </p>
        ) : (
          <FaireRequestForm products={activeProducts} />
        )}
      </div>

      {items.length === 0 ? (
        <p className="text-neutral-400">
          {filter === "open" ? "Nothing open right now." : "No Faire requests yet."}
        </p>
      ) : (
        <div className="space-y-6">
          {[...groups.entries()].map(([dateLabel, dateItems]) => (
            <div key={dateLabel}>
              <h2 className="text-xs font-semibold text-neutral-500 uppercase tracking-wide mb-2">
                {dateLabel}
              </h2>
              <ul className="space-y-2">
                {dateItems.map((item) => (
                  <li
                    key={item.id}
                    className={`rounded-lg border bg-neutral-900 p-3 ${
                      item.fulfilled ? "border-neutral-800 opacity-60" : "border-neutral-700"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className={`text-sm font-semibold text-black ${item.fulfilled ? "line-through" : ""}`}>
                          {item.product.sku} — {item.product.name}
                        </p>
                        <p className="text-xs text-neutral-400 mt-0.5">
                          Qty {item.quantity} · requested by {item.requestedBy.name}
                        </p>
                        {item.notes && <p className="text-xs text-neutral-500 mt-1">{item.notes}</p>}
                        {item.fulfilled && item.fulfilledBy && (
                          <p className="text-xs text-green-500 mt-1">
                            Packed by {item.fulfilledBy.name}
                            {item.fulfilledAt ? ` · ${formatDateTime(item.fulfilledAt)}` : ""}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <form action={toggleFaireRequestFulfilledAction.bind(null, item.id)}>
                          <button
                            type="submit"
                            className={`text-xs px-2.5 py-1 rounded-md border transition-colors whitespace-nowrap ${
                              item.fulfilled
                                ? "border-neutral-700 text-neutral-300 hover:bg-neutral-800"
                                : "border-green-800 text-green-400 hover:bg-green-950/40"
                            }`}
                          >
                            {item.fulfilled ? "Reopen" : "Mark packed"}
                          </button>
                        </form>
                        {canManage && (
                          <form action={deleteFaireRequestAction.bind(null, item.id)}>
                            <button
                              type="submit"
                              className="text-xs px-2 py-1 rounded-md border border-red-900 text-red-400 hover:bg-red-950/40 transition-colors"
                              title="Remove"
                            >
                              ✕
                            </button>
                          </form>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </AppShell>
  );
}
