import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { alertFormErrorText, classifyAlertIssue, type AlertFormErrorCode } from "../lib/inventory-alert-errors";

const copy = {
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
} satisfies Record<AlertFormErrorCode, readonly [string, string]>;

const custom = [
  ["stockLevel", "STOCK_LEVEL_REQUIRED"],
  ["rawMaterialStatus", "RAW_STATUS_REQUIRED"],
  ["quantity", "RAW_QUANTITY_REQUIRED"],
  ["urgency", "URGENCY_REQUIRED"],
  ["boxSize", "BOX_SIZE_REQUIRED"],
  ["supplySize", "SUPPLY_SIZE_REQUIRED"],
] as const;

test("all 20 closed codes have exact fixed English and Spanish guidance", () => {
  assert.equal(Object.keys(copy).length, 20);
  for (const [code, [en, es]] of Object.entries(copy)) {
    assert.equal(alertFormErrorText(code, "en"), en);
    assert.equal(alertFormErrorText(code, "es"), es);
  }
});

test("installed Zod string issues classify only known exact bounds after trimming", () => {
  const fields = [
    ["itemName", 200, "ITEM_NAME_TOO_LONG"],
    ["notes", 2000, "NOTES_TOO_LONG"],
    ["quantity", 200, "QUANTITY_TOO_LONG"],
    ["supplySize", 100, "SUPPLY_SIZE_TOO_LONG"],
  ] as const;
  for (const [field, maximum, code] of fields) {
    const schema = z.object({ [field]: z.string().trim().max(maximum) });
    assert.equal(schema.safeParse({ [field]: " " + "x".repeat(maximum) + " " }).success, true);
    const result = schema.safeParse({ [field]: "x".repeat(maximum + 1) });
    assert.equal(result.success, false);
    if (!result.success) assert.equal(classifyAlertIssue(result.error.issues[0]), code);
  }
  const empty = z.object({ itemName: z.string().trim().min(1) }).safeParse({ itemName: "  " });
  assert.equal(empty.success, false);
  if (!empty.success) assert.equal(classifyAlertIssue(empty.error.issues[0]), "ITEM_NAME_REQUIRED");
});

test("known enum paths classify invalid choices without reading message prose", () => {
  const fields = [
    ["category", "CATEGORY_INVALID"], ["urgency", "URGENCY_INVALID"],
    ["stockLevel", "STOCK_LEVEL_INVALID"], ["rawMaterialStatus", "RAW_STATUS_INVALID"],
    ["boxSize", "BOX_SIZE_INVALID"],
  ] as const;
  for (const [field, code] of fields) {
    const result = z.object({ [field]: z.enum(["canonical-value"]) }).safeParse({ [field]: "invalid" });
    assert.equal(result.success, false);
    if (!result.success) assert.equal(classifyAlertIssue(result.error.issues[0]), code);
  }
  for (const path of [["itemName"], ["unknown"], ["__proto__"], ["category", "nested"], [], [0]]) {
    assert.equal(classifyAlertIssue({ code: "invalid_value", path }), "INPUT_INVALID");
  }
});

test("each custom tag requires its exact singleton path and cannot mint policy errors", () => {
  for (const [field, tag] of custom) {
    const issue = { code: "custom", path: [field], params: { alertErrorCode: tag } };
    assert.equal(classifyAlertIssue(issue), tag);
    assert.equal(classifyAlertIssue({ ...issue, path: ["other"] }), "INPUT_INVALID");
    assert.equal(classifyAlertIssue({ ...issue, path: [field, "nested"] }), "INPUT_INVALID");
    assert.equal(classifyAlertIssue({ ...issue, code: "invalid_type" }), "INPUT_INVALID");
    assert.equal(classifyAlertIssue({ ...issue, params: {} }), "INPUT_INVALID");
  }
  for (const alertErrorCode of ["DRAFT_UNAVAILABLE", "INPUT_INVALID", "constructor", "__proto__"]) {
    assert.equal(classifyAlertIssue({ code: "custom", path: ["urgency"], params: { alertErrorCode } }), "INPUT_INVALID");
  }
});

test("different bounds, exclusive limits, wrong origins and coercible metadata stay generic", () => {
  const issue = { code: "too_big", path: ["itemName"], origin: "string", maximum: 200, inclusive: true };
  assert.equal(classifyAlertIssue(issue), "ITEM_NAME_TOO_LONG");
  for (const change of [
    { maximum: 199 }, { maximum: "200" }, { origin: "array" }, { inclusive: false },
    { inclusive: undefined }, { path: ["notes"] }, { code: "too_small" },
  ]) assert.equal(classifyAlertIssue({ ...issue, ...change }), "INPUT_INVALID");
  for (const minimum of [0, 2, "1"]) {
    assert.equal(classifyAlertIssue({ code: "too_small", path: ["itemName"], origin: "string", inclusive: true, minimum }), "INPUT_INVALID");
  }
});

test("caller supplies the first issue; arrays and complete Zod errors are not searched", () => {
  const result = z.object({ itemName: z.string().min(1), notes: z.string().max(2) }).safeParse({ itemName: "", notes: "long" });
  assert.equal(result.success, false);
  if (!result.success) {
    assert.equal(classifyAlertIssue(result.error.issues[0]), "ITEM_NAME_REQUIRED");
    assert.equal(classifyAlertIssue(result.error.issues), "INPUT_INVALID");
    assert.equal(classifyAlertIssue(result.error), "INPUT_INVALID");
  }
});

test("matching English prose, arbitrary errors and untagged custom issues never classify", () => {
  for (const message of ["Item name is required", "Select urgency.", "<img src=x onerror=alert(1)>"]) {
    assert.equal(classifyAlertIssue({ message }), "INPUT_INVALID");
    assert.equal(classifyAlertIssue({ code: "custom", path: ["urgency"], message }), "INPUT_INVALID");
  }
  assert.equal(classifyAlertIssue(new Error("Select urgency.")), "INPUT_INVALID");
});

test("issue, path, params and message accessors are never invoked", () => {
  let reads = 0;
  const getter = { get() { reads++; throw new Error("must not run"); }, enumerable: true };
  for (const key of ["code", "path", "message", "origin", "maximum", "inclusive"]) {
    const issue = { code: "too_big", path: ["itemName"], origin: "string", maximum: 200, inclusive: true };
    Object.defineProperty(issue, key, getter);
    assert.equal(classifyAlertIssue(issue), "INPUT_INVALID");
  }
  const path: unknown[] = ["urgency"];
  Object.defineProperty(path, "0", getter);
  assert.equal(classifyAlertIssue({ code: "custom", path, params: { alertErrorCode: "URGENCY_REQUIRED" } }), "INPUT_INVALID");
  const params = Object.defineProperty({}, "alertErrorCode", getter);
  assert.equal(classifyAlertIssue({ code: "custom", path: ["urgency"], params }), "INPUT_INVALID");
  assert.equal(reads, 0);
});

test("inherited properties, malformed paths and throwing reflection safely become generic", () => {
  const valid = { code: "custom", path: ["urgency"], params: { alertErrorCode: "URGENCY_REQUIRED" } };
  assert.equal(classifyAlertIssue(Object.create(valid)), "INPUT_INVALID");
  assert.equal(classifyAlertIssue({ ...valid, params: Object.create(valid.params) }), "INPUT_INVALID");
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  const throwing = new Proxy({}, { getPrototypeOf() { throw new Error("reflection"); } });
  for (const value of [null, undefined, 7, "Select urgency.", Symbol("issue"), [], {}, revoked.proxy, throwing]) {
    assert.equal(classifyAlertIssue(value), "INPUT_INVALID");
  }
  for (const path of ["urgency", { 0: "urgency", length: 1 }, ["urgency", "extra"], new Array(1)]) {
    assert.equal(classifyAlertIssue({ ...valid, path }), "INPUT_INVALID");
  }
});

test("catalog unknown and hostile codes use fixed generic copy without coercion", () => {
  let coercions = 0;
  const hostile = { toString() { coercions++; throw new Error("must not stringify"); } };
  for (const code of [undefined, null, 1, hostile, "constructor", "__proto__", "<script>alert(1)</script>", "URGENCY_REQUIRED "]) {
    assert.equal(alertFormErrorText(code, "en"), copy.INPUT_INVALID[0]);
    assert.equal(alertFormErrorText(code, "es"), copy.INPUT_INVALID[1]);
  }
  assert.equal(coercions, 0);
});

test("classification leaves frozen source issue and original content unchanged", () => {
  const params = Object.freeze({ alertErrorCode: "SUPPLY_SIZE_REQUIRED" });
  const path = Object.freeze(["supplySize"]);
  const issue = Object.freeze({ code: "custom", path, params, message: "Original español <b>size</b>" });
  assert.equal(classifyAlertIssue(issue), "SUPPLY_SIZE_REQUIRED");
  assert.equal(issue.message, "Original español <b>size</b>");
  assert.equal(issue.path, path);
  assert.equal(issue.params, params);
  const nullPrototype = Object.assign(Object.create(null), issue);
  assert.equal(classifyAlertIssue(nullPrototype), "SUPPLY_SIZE_REQUIRED");
});
