"use client";

import { useState } from "react";

// Reloads the page, like a browser's refresh button. Opened from a phone's
// home screen there is no browser bar, so this is the only way to do it.
export default function RefreshButton({ label, className }: { label: string; className?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      data-refresh
      disabled={busy}
      onClick={() => {
        setBusy(true);
        window.location.reload();
      }}
      className={className}
    >
      <span aria-hidden="true" className={busy ? "inline-block animate-spin" : "inline-block"}>
        ↻
      </span>{" "}
      {label}
    </button>
  );
}
