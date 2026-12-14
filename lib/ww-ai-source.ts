import { ApiError } from './ww-ai-rules';

// The existing Ops project. This adapter deliberately exposes GET only.
const base = 'https://plapngxupmczstrqlhmg.supabase.co/rest/v1/';
export async function opsRead(table: 'work_orders'|'skus'|'production_ledger'|'raw_materials', query: string) {
  const key = process.env.WW_AI_OPS_READ_KEY;
  if (!key) throw new ApiError(503,'source_not_configured','Ops connection unavailable / Conexión con Producción no disponible.');
  const response = await fetch(base + table + '?' + query, {
    method:'GET', headers:{ apikey:key, Authorization:'Bearer '+key }, cache:'no-store', signal:AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new ApiError(502,'source_unavailable','Cannot verify the work order right now / No se puede verificar la orden ahora.');
  return response.json();
}
export async function workOrder(id: string) {
  const rows = await opsRead('work_orders','select=*&id=eq.'+encodeURIComponent(id)+'&limit=1');
  if (!rows.length) throw new ApiError(404,'work_order_missing','Work order not found / Orden no encontrada.');
  const wo = rows[0];
  const skus = await opsRead('skus','select=*&id=eq.'+encodeURIComponent(wo.sku_id)+'&limit=1');
  const sku = skus[0] || {};
  let material = null;
  if (sku.raw_material_id) {
    const rm = await opsRead('raw_materials','select=*&id=eq.'+encodeURIComponent(sku.raw_material_id)+'&limit=1');
    material = rm[0] || null;
  }
  return { id:wo.id, workOrderId:wo.wo_id, product:sku.name || wo.sku_id, sku:sku.code || wo.sku_id,
    target:wo.qty, completed:wo.qty_done, operationType:wo.type || 'unknown', status:wo.status, assignedTo:wo.assign || null,
    channel:wo.channel, needBy:wo.needby, notes:wo.notes || '', packaging:sku.container || null,
    material:material ? { id:material.id, name:material.name, supplier:material.supplier || null,
      lot:material.supplier_lot || material.lot || null } : null,
    supplierLot:wo.supplier_lot || wo.material_lot || null, retrievedAt:new Date().toISOString() };
}
