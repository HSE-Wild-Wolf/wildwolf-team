import {ApiError,CHUNK_BYTES,MAX_BYTES} from './ww-ai-rules';

export const DEFAULT_MEDIA_BUDGET_BYTES=250*1024*1024;
export interface CapacityDatabase {
 query(sql:string):Promise<{rows:Record<string,unknown>[]}>;
}
export function mediaStorageBudget(value?:unknown):{source:'default'|'configured';bytes:string} {
 if(value===undefined||value===null||value==='')return {source:'default',bytes:String(DEFAULT_MEDIA_BUDGET_BYTES)};
 // Admissions currently use Number: reject values whose integer precision could disagree.
 if(typeof value!=='string'||!/^[1-9]\d{0,15}$/.test(value)||!Number.isSafeInteger(Number(value)))
  throw new ApiError(503,'media_capacity_config','Media storage allowance configuration is invalid.');
 return {source:'configured',bytes:value};
}
const unavailable=()=>new ApiError(503,'media_capacity_unavailable','Media storage usage is temporarily unavailable.');
function unsigned(value:unknown):bigint {
 if(typeof value!=='string'||! /^(0|[1-9]\d{0,39})$/.test(value))throw unavailable();
 return BigInt(value);
}
const SQL=`
WITH buckets AS (
 SELECT upload_status,processing_status,is_test,count(*)::text AS count,
        coalesce(sum(byte_length),0)::text AS bytes
 FROM ww_ai_evidence GROUP BY upload_status,processing_status,is_test
)
SELECT CURRENT_TIMESTAMP::text AS checked_at,
 coalesce((SELECT jsonb_agg(jsonb_build_object(
  'uploadStatus',upload_status,'processingStatus',processing_status,
  'isTest',is_test,'count',count,'bytes',bytes)
  ORDER BY upload_status,processing_status,is_test) FROM buckets),'[]'::jsonb) AS buckets,
 (SELECT count(*)::text FROM ww_ai_chunks) AS chunk_count,
 (SELECT coalesce(sum(octet_length(data)),0)::text FROM ww_ai_chunks) AS chunk_bytes,
 (SELECT count(*)::text FROM ww_ai_frames) AS frame_count,
 (SELECT coalesce(sum(octet_length(data)),0)::text FROM ww_ai_frames) AS frame_bytes
`;
/** Counts payload/reservations only, never provider disk, TOAST/index/WAL/backups or other tables.
 * Single SELECT uses one database statement snapshot. No content, record identifiers or writes.
 * The caller owns role/session checks and must send a private no-store response.
 */
export async function readMediaCapacity(database:CapacityDatabase,budgetValue?:unknown) {
 const budget=mediaStorageBudget(budgetValue);
 try {
  const result=await database.query(SQL);
  if(result.rows.length!==1)throw unavailable();
  const row=result.rows[0];
  if(typeof row.checked_at!=='string'||!Number.isFinite(Date.parse(row.checked_at))||!Array.isArray(row.buckets))throw unavailable();
  let reserved=BigInt(0),evidenceCount=BigInt(0);
  const totals={test:{count:BigInt(0),bytes:BigInt(0)},nonTest:{count:BigInt(0),bytes:BigInt(0)}};
  const seen=new Set<string>();
  const buckets=row.buckets.map((item:unknown)=>{
   if(!item||typeof item!=='object'||Array.isArray(item))throw unavailable();
   const b=item as Record<string,unknown>;
   if(!['pending','uploaded'].includes(String(b.uploadStatus))||
      !['pending','processing','complete','failed'].includes(String(b.processingStatus))||
      typeof b.isTest!=='boolean')throw unavailable();
   const key=[b.uploadStatus,b.processingStatus,b.isTest].join('/');
   if(seen.has(key))throw unavailable();seen.add(key);
   const count=unsigned(b.count),bytes=unsigned(b.bytes);
   if(count===BigInt(0)||bytes>count*BigInt(MAX_BYTES))throw unavailable();
   reserved+=bytes;evidenceCount+=count;
   const group=b.isTest?totals.test:totals.nonTest;group.count+=count;group.bytes+=bytes;
   return {uploadStatus:b.uploadStatus as string,processingStatus:b.processingStatus as string,isTest:b.isTest,count:count.toString(),bytes:bytes.toString()};
  });
  const chunkCount=unsigned(row.chunk_count),chunkBytes=unsigned(row.chunk_bytes);
  const frameCount=unsigned(row.frame_count),frameBytes=unsigned(row.frame_bytes);
  if(chunkBytes>chunkCount*BigInt(CHUNK_BYTES)||chunkBytes<chunkCount||
     frameBytes>frameCount*BigInt(460800)||frameBytes<frameCount||
     chunkCount>evidenceCount*BigInt(24)||frameCount>evidenceCount*BigInt(3)||chunkBytes>reserved)throw unavailable();
  const used=reserved+frameBytes,limit=BigInt(budget.bytes);
  return {
   version:1 as const,checkedAt:new Date(row.checked_at).toISOString(),budget,
   logical:{reservedOriginalBytes:reserved.toString(),derivedFrameBytes:frameBytes.toString(),
    usedBytes:used.toString(),remainingBytes:(used<limit?limit-used:BigInt(0)).toString(),overBudget:used>limit},
   evidence:{count:evidenceCount.toString(),buckets,
    test:{count:totals.test.count.toString(),bytes:totals.test.bytes.toString()},
    nonTest:{count:totals.nonTest.count.toString(),bytes:totals.nonTest.bytes.toString()}},
   payload:{chunkCount:chunkCount.toString(),chunkBytes:chunkBytes.toString(),
    frameCount:frameCount.toString(),frameBytes:frameBytes.toString(),
    totalBytes:(chunkBytes+frameBytes).toString()},
   limits:{originalBytes:MAX_BYTES,chunkBytes:CHUNK_BYTES,chunksPerOriginal:24,framesPerOriginal:3,frameBytes:460800},
   providerDiskCapacity:'unverified' as const,
   accounting:'original_reservations_plus_saved_frames' as const,
   excludes:['database_overhead','other_tables','provider_quota','browser_local_storage'] as const
  };
 }catch {throw unavailable();}
}
