"use client";

import { useActionState, useRef } from "react";
import { addFaireRequestAction, type FaireRequestFormState } from "@/lib/actions/faire";

const initialState: FaireRequestFormState = {};

export default function FaireRequestForm({
  products,
}: {
  products: { id: string; sku: string; name: string }[];
}) {
  const [state, formAction, pending] = useActionState(addFaireRequestAction, initialState);
  const formRef = useRef<HTMLFormElement>(null);

  return (
    <form
      ref={formRef}
      action={(formData) => {
        formAction(formData);
        formRef.current?.reset();
      }}
      className="rounded-lg border border-neutral-800 bg-neutral-900 p-4 flex flex-wrap items-end gap-3"
    >
      <div className="flex-1 min-w-[220px]">
        <label className="block text-xs font-medium text-neutral-400 mb-1">Product</label>
        <select
          name="productId"
          required
          defaultValue=""
          className="w-full rounded-lg bg-neutral-950 border border-neutral-700 text-black px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
        >
          <option value="" disabled>
            Select a Faire product
          </option>
          {products.map((p) => (
            <option key={p.id} value={p.id}>
              {p.sku} — {p.name}
            </option>
          ))}
        </select>
      </div>
      <div className="w-24">
        <label className="block text-xs font-medium text-neutral-400 mb-1">Qty</label>
        <input
          type="number"
          name="quantity"
          min={1}
          required
          className="w-full rounded-lg bg-neutral-950 border border-neutral-700 text-black px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
        />
      </div>
      <div className="flex-1 min-w-[180px]">
        <label className="block text-xs font-medium text-neutral-400 mb-1">
          Notes <span className="text-neutral-600">(optional)</span>
        </label>
        <input
          type="text"
          name="notes"
          maxLength={500}
          className="w-full rounded-lg bg-neutral-950 border border-neutral-700 text-black px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
        />
      </div>
      <button
        type="submit"
        disabled={pending}
        className="rounded-lg bg-orange-600 hover:bg-orange-500 disabled:opacity-60 text-white text-sm font-semibold px-4 py-2 transition-colors"
      >
        {pending ? "Adding…" : "+ Add request"}
      </button>
      {state.error && <p className="text-sm text-red-400 basis-full">{state.error}</p>}
    </form>
  );
}
