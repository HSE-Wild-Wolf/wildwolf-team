import "server-only";
import {db} from "./db";
import {buildSupplyReview, type SupplyReview} from "./supply-review";
export async function loadSupplyReview(id:string,actorId:string,language:'en'|'es'):Promise<SupplyReview|null>{
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))return null;
  const rows=await db.$queryRaw<Array<Record<string,unknown>>>`SELECT id,actor_id,entity_type,entity_id,message,state,is_test FROM ww_ai_chat_requests WHERE id=${id}::uuid AND actor_id=${actorId} LIMIT 1`;
  if(!rows.length)return null;
  try{return buildSupplyReview(rows[0],actorId,language);}catch{return null;}
}
