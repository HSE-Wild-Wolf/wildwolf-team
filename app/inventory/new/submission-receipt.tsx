import Link from "next/link";
import {BOX_SIZE_LABELS} from "@/lib/inventory";
import type {SupplySubmissionReceipt} from "@/lib/supply-submission-receipt";

export default function SubmissionReceipt({receipt,language}:{receipt:SupplySubmissionReceipt;language:"en"|"es"}) {
  const es=language==="es";
  const status=receipt.status==="OPEN"?(es?"Abierto":"Open"):
    receipt.resolution==="RESTOCKED"?(es?"Resuelto: marcado como reabastecido":"Resolved: marked restocked"):
    receipt.resolution==="DISCONTINUED"?(es?"Resuelto: marcado como descontinuado":"Resolved: marked discontinued"):
    (es?"Resuelto: motivo no registrado":"Resolved: resolution not recorded");
  const urgency=receipt.urgency===null?(es?"No registrada":"Not recorded"):
    ({LOW:es?"Baja":"Low",MEDIUM:es?"Media":"Medium",HIGH:es?"Alta":"High"}[receipt.urgency]);
  const utc=(value:string)=>value.replace("T"," ").replace("Z"," UTC");
  return <section className="mb-5 rounded-lg border border-neutral-500 p-4 text-black" aria-label={es?"Reporte guardado":"Saved report"}>
    <h2 className="font-bold mb-3">{es?"Reporte guardado":"Saved report"}</h2>
    <dl className="space-y-3">
      <div><dt className="font-semibold">{es?"Artículo enviado":"Submitted item"}</dt><dd className="whitespace-pre-wrap break-words">{receipt.itemName}</dd></div>
      <div><dt className="font-semibold">{es?"Estado registrado":"Recorded status"}</dt><dd>{status}</dd></div>
      <div><dt className="font-semibold">{es?"Urgencia":"Urgency"}</dt><dd>{urgency}</dd></div>
      {receipt.boxSize&&<div><dt className="font-semibold">{es?"Tamaño de caja":"Box size"}</dt><dd>{BOX_SIZE_LABELS[receipt.boxSize]}</dd></div>}
      {receipt.supplySize&&<div><dt className="font-semibold">{es?"Tamaño del suministro":"Supply size"}</dt><dd className="whitespace-pre-wrap break-words">{receipt.supplySize}</dd></div>}
      {receipt.notes&&<div><dt className="font-semibold">{es?"Notas enviadas":"Submitted notes"}</dt><dd className="whitespace-pre-wrap break-words">{receipt.notes}</dd></div>}
      <div><dt className="font-semibold">{es?"Guardado":"Saved"}</dt><dd><time dateTime={receipt.createdAt}>{utc(receipt.createdAt)}</time></dd></div>
      {receipt.status==="RESOLVED"&&<div><dt className="font-semibold">{es?"Resolución registrada":"Resolution recorded"}</dt><dd>{receipt.resolvedAt?<time dateTime={receipt.resolvedAt}>{utc(receipt.resolvedAt)}</time>:(es?"Fecha no registrada":"Time not recorded")}</dd></div>}
    </dl>
    <p className="my-3">{es?"Notificación a gerencia: entrega no verificada.":"Manager notification: delivery unverified."}</p>
    <Link className="underline" href={receipt.status==="RESOLVED"?"/inventory?status=resolved":"/inventory?status=open"}>{es?"Ver avisos con este estado":"View alerts with this status"}</Link>
  </section>;
}
