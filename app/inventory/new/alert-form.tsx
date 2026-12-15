"use client";

import { useActionState, useState, useEffect } from "react";
import type {SupplyReview} from "@/lib/supply-review";
import {alertFormErrorText} from "@/lib/inventory-alert-errors";
import { createAlertAction, type AlertFormState } from "@/lib/actions/inventory";
import { COMMON_SUPPLIES } from "@/lib/constants";
import { BOX_SIZES, BOXES_ITEM_NAME, SIZED_SUPPLY_ITEMS } from "@/lib/inventory";

const initialState: AlertFormState = {};

const CATEGORIES = [
  { value: "FINISHED_GOOD", label: "Finished good" },
  { value: "RAW_MATERIAL", label: "Raw material" },
  { value: "SUPPLY", label: "Warehouse supply (boxes, tape, gloves, etc.)" },
] as const;

const CATEGORY_LABELS_ES = {
  FINISHED_GOOD: "Producto terminado",
  RAW_MATERIAL: "Materia prima",
  SUPPLY: "Suministro de almacén (cajas, cinta, guantes, etc.)",
} satisfies Record<(typeof CATEGORIES)[number]["value"], string>;

const COMMON_SUPPLY_LABELS_ES = {
  Boxes: "Cajas",
  "Packing tape": "Cinta de empaque",
  "Thermal labels": "Etiquetas térmicas",
  Gloves: "Guantes",
  "Poly bags": "Bolsas de plástico",
  "Clear bags": "Bolsas transparentes",
  "Shipping labels": "Etiquetas de envío",
  Buckets: "Cubetas",
  "Bucket lids": "Tapas de cubeta",
  Water: "Agua",
  "Hand soap": "Jabón de manos",
  "Paper towels": "Toallas de papel",
  "Toilet paper": "Papel higiénico",
} satisfies Record<(typeof COMMON_SUPPLIES)[number], string>;

const fieldClass =
  "w-full rounded-lg bg-neutral-900 border border-neutral-700 text-black px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-orange-500";

export default function AlertForm({draft,language="en"}:{draft?:SupplyReview;language?:"en"|"es"}) {
  const [state, formAction, pending] = useActionState(createAlertAction, initialState);
  const [category, setCategory] = useState("SUPPLY");
  const [itemName, setItemName] = useState(draft?.itemName??"");
  const [notes,setNotes]=useState(draft?.notes??"");
  const [urgency,setUrgency]=useState(draft?"":"MEDIUM");
  const [boxSize,setBoxSize]=useState("");
  const [supplySize,setSupplySize]=useState("");
  const interfaceLanguage=draft?.interfaceLanguage??language;
  const text=(en:string,es:string)=>interfaceLanguage==="es"?es:en;
  const errorText=state.errorCode===undefined?state.error:alertFormErrorText(state.errorCode,interfaceLanguage);
  const [restored,setRestored]=useState(false);
  const editKey=draft?"ww-supply-draft:"+draft.actorId+":"+draft.id:null;
  useEffect(()=>{if(editKey){try{const saved=JSON.parse(localStorage.getItem(editKey)||"null");if(saved){if(typeof saved.itemName==="string"&&saved.itemName.length<=200)setItemName(saved.itemName);if(typeof saved.notes==="string"&&saved.notes.length<=2000)setNotes(saved.notes);if(["","LOW","MEDIUM","HIGH"].includes(saved.urgency))setUrgency(saved.urgency);if(BOX_SIZES.some(s=>s.value===saved.boxSize))setBoxSize(saved.boxSize);if(typeof saved.supplySize==="string"&&saved.supplySize.length<=100)setSupplySize(saved.supplySize);}}catch{}}setRestored(true);},[editKey]);
  useEffect(()=>{if(editKey&&restored){try{localStorage.setItem(editKey,JSON.stringify({itemName,notes,urgency,boxSize,supplySize}));}catch{}}},[editKey,restored,itemName,notes,urgency,boxSize,supplySize]);

  const needsBoxSize = category === "SUPPLY" && itemName === BOXES_ITEM_NAME;
  const needsSupplySize = category === "SUPPLY" && SIZED_SUPPLY_ITEMS.includes(itemName);

  return (
    <form action={formAction} className="space-y-5 max-w-xl">
      {draft&&<><input type="hidden" name="aiDraft" value={draft.id}/><input type="hidden" name="draftLanguage" value={draft.interfaceLanguage}/></>}
      <div>
        <label className="block text-sm font-medium text-neutral-300 mb-2">{text("Category","Categoría")}</label>
        <div className="grid grid-cols-1 gap-2">
          {CATEGORIES.map((c) => (
            <label
              key={c.value}
              className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 cursor-pointer ${
                category === c.value
                  ? "border-orange-600 bg-orange-950/30"
                  : "border-neutral-700 bg-neutral-900"
              }`}
            >
              <input
                type="radio"
                name="category"
                disabled={!!draft&&c.value!=="SUPPLY"}
                value={c.value}
                checked={category === c.value}
                onChange={() => {
                  setCategory(c.value);
                  setItemName("");
                }}
                className="accent-orange-600"
              />
              <span className="text-sm text-black">{text(c.label,CATEGORY_LABELS_ES[c.value])}</span>
            </label>
          ))}
        </div>
      </div>

      {category === "SUPPLY" && (
        <div>
          <label className="block text-sm font-medium text-neutral-300 mb-2">{text("Quick pick","Selección rápida")}</label>
          <div className="flex flex-wrap gap-2">
            {COMMON_SUPPLIES.map((s) => (
              <button
                type="button"
                key={s}
                onClick={() => setItemName(s)}
                className={`text-sm px-3 py-1.5 rounded-md border transition-colors ${
                  itemName === s
                    ? "border-orange-600 bg-orange-950/40 text-orange-300"
                    : "border-neutral-700 text-neutral-300 hover:bg-neutral-800"
                }`}
              >
                {text(s,COMMON_SUPPLY_LABELS_ES[s])}
              </button>
            ))}
          </div>
        </div>
      )}

      <div>
        <label className="block text-sm font-medium text-neutral-300 mb-2">{text("Item name","Nombre del artículo")}</label>
        <input
          type="text"
          name="itemName"
          required
          value={itemName}
          onChange={(e) => setItemName(e.target.value)}
          placeholder={
            category === "FINISHED_GOOD"
              ? text("e.g. Wolf Mug 12oz","p. ej., Wolf Mug 12oz")
              : category === "RAW_MATERIAL"
                ? text("e.g. Kraft paper stuffing","p. ej., relleno de papel kraft")
                : text("e.g. Large shipping boxes","p. ej., cajas grandes para envío")
          }
          className={fieldClass}
        />
      </div>

      {category === "FINISHED_GOOD" && (
        <div>
          <label className="block text-sm font-medium text-neutral-300 mb-2">{text("Stock level","Nivel de existencias")}</label>
          <select name="stockLevel" defaultValue="" required className={fieldClass}>
            <option value="" disabled>
              {text("Select a level","Elige un nivel")}
            </option>
            <option value="UNDER_100">{text("Under 100 units","Menos de 100 unidades")}</option>
            <option value="UNDER_50">{text("Under 50 units","Menos de 50 unidades")}</option>
            <option value="UNDER_25">{text("Under 25 units","Menos de 25 unidades")}</option>
            <option value="OUT_OF_STOCK">{text("Out of stock","Agotado")}</option>
          </select>
        </div>
      )}

      {category === "RAW_MATERIAL" && (
        <>
          <div>
            <label className="block text-sm font-medium text-neutral-300 mb-2">{text("Status","Estado")}</label>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex items-center gap-2 rounded-lg border border-red-800 bg-red-950/20 px-3 py-2.5 cursor-pointer has-[:checked]:bg-red-950/50 has-[:checked]:border-red-600">
                <input type="radio" name="rawMaterialStatus" value="OUT" required className="accent-red-600" />
                <span className="text-sm text-red-300 font-medium">{text("Out of material","Sin material")}</span>
              </label>
              <label className="flex items-center gap-2 rounded-lg border border-amber-800 bg-amber-950/20 px-3 py-2.5 cursor-pointer has-[:checked]:bg-amber-950/50 has-[:checked]:border-amber-600">
                <input type="radio" name="rawMaterialStatus" value="LOW" required className="accent-amber-600" />
                <span className="text-sm text-amber-300 font-medium">{text("Low — more to pack","Bajo — aún queda material")}</span>
              </label>
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-neutral-300 mb-2">{text("Amount left","Cantidad restante")}</label>
            <input
              type="text"
              name="quantity"
              required
              placeholder={text("e.g. 12 bags, 3 pallets, 450 lbs","p. ej., 12 bolsas, 3 tarimas, 450 lbs")}
              className={fieldClass}
            />
          </div>
        </>
      )}

      {needsBoxSize && (
        <div>
          <label className="block text-sm font-medium text-neutral-300 mb-2">{text("Box size","Tamaño de caja")}</label>
          <select name="boxSize" value={boxSize} onChange={e=>setBoxSize(e.target.value)} required className={fieldClass}>
            <option value="" disabled>
              {text("Select a size","Elige un tamaño")}
            </option>
            {BOX_SIZES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {needsSupplySize && (
        <div>
          <label className="block text-sm font-medium text-neutral-300 mb-2">{text("Size","Tamaño")}</label>
          <input
            type="text"
            name="supplySize"
            value={supplySize}
            onChange={e=>setSupplySize(e.target.value)}
            required
            placeholder={text("e.g. 12x16, 5 gallon","p. ej., 12x16, 5 galones")}
            className={fieldClass}
          />
        </div>
      )}

      {category === "SUPPLY" && (
        <div>
          <label className="block text-sm font-medium text-neutral-300 mb-2">{text("Urgency","Urgencia")}</label>
          <select name="urgency" value={urgency} onChange={e=>setUrgency(e.target.value)} required className={fieldClass}>
            <option value="" disabled>{text("Choose urgency","Elige la urgencia")}</option>
            <option value="LOW">{text("Low — worth noting","Baja — para tener en cuenta")}</option>
            <option value="MEDIUM">{text("Medium — order soon","Media — pedir pronto")}</option>
            <option value="HIGH">{text("High — need it now","Alta — se necesita ahora")}</option>
          </select>
        </div>
      )}

      <div>
        <label className="block text-sm font-medium text-neutral-300 mb-2">
          {text("Notes","Notas")}
          {category === "RAW_MATERIAL" && (
            <span className="text-amber-400 font-normal">{text(" (important — where it's stored, supplier, etc.)"," (importante — ubicación, proveedor, etc.)")}</span>
          )}
          {category !== "RAW_MATERIAL" && <span className="text-neutral-500">{text(" (optional)"," (opcional)")}</span>}
        </label>
        <textarea
          name="notes"
          value={notes}
          onChange={e=>setNotes(e.target.value)}
          rows={3}
          placeholder={text("How much is left, where it's stored, preferred supplier, etc.","Cuánto queda, dónde se guarda, proveedor preferido, etc.")}
          className={fieldClass}
        />
      </div>

      {errorText && (
        <p className="text-sm text-red-400 bg-red-950/40 border border-red-900 rounded-lg px-3 py-2">
          {errorText}
        </p>
      )}

      <button
        type="submit"
        disabled={pending||!!draft?.isTest}
        className="rounded-lg bg-orange-600 hover:bg-orange-500 disabled:opacity-60 text-white font-semibold px-5 py-2.5 transition-colors"
      >
        {pending ? text("Submitting…","Enviando…") : text("Submit report","Enviar reporte")}
      </button>
    </form>
  );
}
