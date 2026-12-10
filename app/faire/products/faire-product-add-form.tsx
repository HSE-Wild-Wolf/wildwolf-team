"use client";

import { useActionState, useRef } from "react";
import { addFaireProductAction, type FaireProductFormState } from "@/lib/actions/faire";

const initialState: FaireProductFormState = {};

export default function FaireProductAddForm() {
  const [state, formAction, pending] = useActionState(addFaireProductAction, initialState);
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
      <div>
        <label className="block text-xs font-medium text-neutral-400 mb-1">SKU</label>
        <input
          type="text"
          name="sku"
          required
          maxLength={100}
          placeholder="e.g. FAIRE-001"
          className="rounded-lg bg-neutral-950 border border-neutral-700 text-black px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
        />
      </div>
      <div className="flex-1 min-w-[220px]">
        <label className="block text-xs font-medium text-neutral-400 mb-1">Product name</label>
        <input
          type="text"
          name="name"
          required
          maxLength={200}
          className="w-full rounded-lg bg-neutral-950 border border-neutral-700 text-black px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
        />
      </div>
      <button
        type="submit"
        disabled={pending}
        className="rounded-lg bg-orange-600 hover:bg-orange-500 disabled:opacity-60 text-white text-sm font-semibold px-4 py-2 transition-colors"
      >
        {pending ? "Adding…" : "+ Add product"}
      </button>
      {state.error && <p className="text-sm text-red-400 basis-full">{state.error}</p>}
    </form>
  );
}
