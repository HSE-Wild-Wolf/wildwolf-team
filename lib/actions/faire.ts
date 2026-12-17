"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser, requireRole, MANAGER_ROLES } from "@/lib/auth";
import { notifyManagers } from "@/lib/push";

// --- Product catalog: Admin-only ---

const productSchema = z.object({
  sku: z.string().trim().min(1, "Enter a SKU").max(100),
  name: z.string().trim().min(1, "Enter a product name").max(200),
});

export type FaireProductFormState = { error?: string };

export async function addFaireProductAction(
  _prevState: FaireProductFormState,
  formData: FormData
): Promise<FaireProductFormState> {
  await requireRole(["ADMIN"]);
  const parsed = productSchema.safeParse({
    sku: formData.get("sku"),
    name: formData.get("name"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  try {
    await db.faireProduct.create({ data: parsed.data });
  } catch {
    return { error: "That SKU is already in the catalog." };
  }

  revalidatePath("/faire");
  revalidatePath("/faire/products");
  return {};
}

export async function updateFaireProductAction(id: string, formData: FormData) {
  await requireRole(["ADMIN"]);
  const sku = String(formData.get("sku") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  if (!sku || !name) return;

  await db.faireProduct.update({ where: { id }, data: { sku, name } });

  revalidatePath("/faire");
  revalidatePath("/faire/products");
}

export async function toggleFaireProductActiveAction(id: string) {
  await requireRole(["ADMIN"]);
  const product = await db.faireProduct.findUnique({ where: { id } });
  if (!product) return;

  await db.faireProduct.update({ where: { id }, data: { active: !product.active } });

  revalidatePath("/faire");
  revalidatePath("/faire/products");
}

// --- Daily requests: any signed-in user ---

const requestSchema = z.object({
  productId: z.string().trim().min(1, "Select a product"),
  quantity: z.coerce.number().int().min(1, "Enter a quantity"),
  notes: z.string().trim().max(500).optional(),
});

export type FaireRequestFormState = { error?: string };

export async function addFaireRequestAction(
  _prevState: FaireRequestFormState,
  formData: FormData
): Promise<FaireRequestFormState> {
  const user = await requireUser();
  const parsed = requestSchema.safeParse({
    productId: formData.get("productId"),
    quantity: formData.get("quantity"),
    notes: formData.get("notes") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const request = await db.faireRequestItem.create({
    data: {
      productId: parsed.data.productId,
      quantity: parsed.data.quantity,
      notes: parsed.data.notes,
      requestedById: user.id,
    },
    select: {
      quantity: true,
      product: { select: { sku: true, name: true } },
    },
  });

  const product = `${request.product.sku} — ${request.product.name}`;
  await notifyManagers(user.id, {
    EN: {
      title: "New Faire request",
      body: `${request.quantity} × ${product} · Requested by ${user.name}`,
      url: "/faire",
    },
    ES: {
      title: "Nueva solicitud de Faire",
      body: `${request.quantity} × ${product} · Solicitado por ${user.name}`,
      url: "/faire",
    },
  }).catch(() => {});

  revalidatePath("/faire");
  return {};
}

export async function toggleFaireRequestFulfilledAction(id: string) {
  const user = await requireUser();
  const item = await db.faireRequestItem.findUnique({ where: { id } });
  if (!item) return;

  await db.faireRequestItem.update({
    where: { id },
    data: item.fulfilled
      ? { fulfilled: false, fulfilledById: null, fulfilledAt: null }
      : { fulfilled: true, fulfilledById: user.id, fulfilledAt: new Date() },
  });

  revalidatePath("/faire");
}

export async function deleteFaireRequestAction(id: string) {
  await requireRole(MANAGER_ROLES);
  await db.faireRequestItem.delete({ where: { id } });
  revalidatePath("/faire");
}
