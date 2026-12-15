/** Fixed form guidance only; never translate exception messages or user content. */
const ERROR_TEXT = {
  INPUT_INVALID: ["Review the report fields.", "Revisa los campos del reporte."],
  DRAFT_UNAVAILABLE: ["Draft unavailable for this person.", "Borrador no disponible para esta persona."],
  TEST_DRAFT_BLOCKED: ["Test drafts cannot create real reports.", "Los borradores de prueba no pueden crear reportes reales."],
  DRAFT_SUPPLY_ONLY: ["Use warehouse supply for this draft.", "Usa suministros de almacén para este borrador."],
  ITEM_NAME_REQUIRED: ["Item name is required.", "Escribe el nombre del artículo."],
  ITEM_NAME_TOO_LONG: ["Item name must be 200 characters or fewer.", "El nombre debe tener 200 caracteres o menos."],
  NOTES_TOO_LONG: ["Notes must be 2000 characters or fewer.", "Las notas deben tener 2000 caracteres o menos."],
  QUANTITY_TOO_LONG: ["Amount left must be 200 characters or fewer.", "La cantidad restante debe tener 200 caracteres o menos."],
  SUPPLY_SIZE_TOO_LONG: ["Size must be 100 characters or fewer.", "El tamaño debe tener 100 caracteres o menos."],
  CATEGORY_INVALID: ["Select a valid category.", "Selecciona una categoría válida."],
  URGENCY_INVALID: ["Select a valid urgency.", "Selecciona una urgencia válida."],
  STOCK_LEVEL_INVALID: ["Select a valid stock level.", "Selecciona un nivel de existencias válido."],
  RAW_STATUS_INVALID: ["Select out or low.", "Selecciona agotado o bajo."],
  BOX_SIZE_INVALID: ["Select a valid box size.", "Selecciona un tamaño de caja válido."],
  STOCK_LEVEL_REQUIRED: ["Select a stock level.", "Selecciona un nivel de existencias."],
  RAW_STATUS_REQUIRED: ["Select out or low.", "Selecciona agotado o bajo."],
  RAW_QUANTITY_REQUIRED: ["Enter the amount left (bags, boxes, pallets, or weight).", "Indica la cantidad restante (bolsas, cajas, tarimas o peso)."],
  URGENCY_REQUIRED: ["Select urgency.", "Selecciona la urgencia."],
  BOX_SIZE_REQUIRED: ["Select a box size.", "Selecciona un tamaño de caja."],
  SUPPLY_SIZE_REQUIRED: ["Enter a size.", "Escribe un tamaño."],
} as const;

export type AlertFormErrorCode = keyof typeof ERROR_TEXT;

const CUSTOM_FIELDS = {
  STOCK_LEVEL_REQUIRED: "stockLevel",
  RAW_STATUS_REQUIRED: "rawMaterialStatus",
  RAW_QUANTITY_REQUIRED: "quantity",
  URGENCY_REQUIRED: "urgency",
  BOX_SIZE_REQUIRED: "boxSize",
  SUPPLY_SIZE_REQUIRED: "supplySize",
} as const;

const ENUM_FIELDS = {
  category: "CATEGORY_INVALID",
  urgency: "URGENCY_INVALID",
  stockLevel: "STOCK_LEVEL_INVALID",
  rawMaterialStatus: "RAW_STATUS_INVALID",
  boxSize: "BOX_SIZE_INVALID",
} as const;

const MAXIMUM_FIELDS = {
  itemName: [200, "ITEM_NAME_TOO_LONG"],
  notes: [2000, "NOTES_TOO_LONG"],
  quantity: [200, "QUANTITY_TOO_LONG"],
  supplySize: [100, "SUPPLY_SIZE_TOO_LONG"],
} as const;

function owns(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/** Copy own data descriptors without invoking accessors or coercing values. */
function dataRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const result: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key !== "string") return null;
    const descriptor = descriptors[key];
    if (!owns(descriptor, "value")) return null;
    result[key] = descriptor.value;
  }
  return result;
}

function singleField(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value as object);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.length !== 2 || !owns(descriptors, "0") || !owns(descriptors, "length")) return null;
  const first = descriptors["0"];
  const length = descriptors.length;
  if (!owns(first, "value") || !owns(length, "value") || length.value !== 1) return null;
  return typeof first.value === "string" ? first.value : null;
}

/** Classifies one supplied issue only. The caller retains first-issue precedence. */
export function classifyAlertIssue(issue: unknown): AlertFormErrorCode {
  try {
    const data = dataRecord(issue);
    if (!data) return "INPUT_INVALID";
    const field = singleField(data.path);
    if (!field) return "INPUT_INVALID";
    if (data.code === "custom") {
      const params = dataRecord(data.params);
      const tag = params?.alertErrorCode;
      if (typeof tag === "string" && owns(CUSTOM_FIELDS, tag) &&
          CUSTOM_FIELDS[tag as keyof typeof CUSTOM_FIELDS] === field) {
        return tag as keyof typeof CUSTOM_FIELDS;
      }
      return "INPUT_INVALID";
    }
    if (data.code === "invalid_value" && owns(ENUM_FIELDS, field)) {
      return ENUM_FIELDS[field as keyof typeof ENUM_FIELDS];
    }
    if (data.origin !== "string" || data.inclusive !== true) return "INPUT_INVALID";
    if (data.code === "too_small" && field === "itemName" && data.minimum === 1) {
      return "ITEM_NAME_REQUIRED";
    }
    if (data.code === "too_big" && owns(MAXIMUM_FIELDS, field)) {
      const [maximum, code] = MAXIMUM_FIELDS[field as keyof typeof MAXIMUM_FIELDS];
      if (data.maximum === maximum) return code;
    }
    return "INPUT_INVALID";
  } catch {
    // Malformed/revoked proxies and reflection failures are not validation prose.
    return "INPUT_INVALID";
  }
}

export function alertFormErrorText(code: unknown, language: "en" | "es"): string {
  const safeCode = typeof code === "string" && owns(ERROR_TEXT, code)
    ? code as AlertFormErrorCode : "INPUT_INVALID";
  return ERROR_TEXT[safeCode][language === "es" ? 1 : 0];
}
