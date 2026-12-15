// Non-private configuration presence only. Never calls Jibble or reads punches,
// personal IDs, PIN hashes, names, hours, payroll, or secret values into output.
type Query=(sql:string,args?:unknown[])=>Promise<{rows:Record<string,unknown>[]}>;
const TABLES=['ww_attendance_members','ww_attendance_sessions','ww_attendance_login_attempts','ww_attendance_corrections'] as const;
const present=(value:unknown)=>typeof value==='string'&&value.trim().length>0;
const count=(value:unknown)=>{
 if(!(typeof value==='string'&&/^\d+$/.test(value)||typeof value==='number')||!Number.isSafeInteger(Number(value))||Number(value)<0)throw Error('invalid_count');
 return Number(value);
};
export async function attendanceReadiness(query:Query,environment:Record<string,string|undefined>=process.env,now=new Date()){
 const credentials={clientIdPresent:present(environment.ATTENDANCE_JIBBLE_CLIENT_ID),clientSecretPresent:present(environment.ATTENDANCE_JIBBLE_CLIENT_SECRET)};
 let store:{state:'absent'|'partial'|'present'|'unavailable';tables:Record<string,boolean>|null;enabledMappings:number|null;activeMappedProfiles:number|null;pinHashPresentMappings:number|null}={
  state:'unavailable',tables:null,enabledMappings:null,activeMappedProfiles:null,pinHashPresentMappings:null};
 try{
  const row=(await query("SELECT to_regclass('public.ww_attendance_members') IS NOT NULL AS members, to_regclass('public.ww_attendance_sessions') IS NOT NULL AS sessions, to_regclass('public.ww_attendance_login_attempts') IS NOT NULL AS login_attempts, to_regclass('public.ww_attendance_corrections') IS NOT NULL AS corrections")).rows[0];
  const keys=['members','sessions','login_attempts','corrections'];
  if(!row||!keys.every(key=>typeof row[key]==='boolean'))throw Error('invalid_schema');
  const tables=Object.fromEntries(TABLES.map((name,index)=>[name,row[keys[index]] as boolean]));
  const size=Object.values(tables).filter(Boolean).length;
  store={...store,state:size===0?'absent':size===TABLES.length?'present':'partial',tables};
  if(tables.ww_attendance_members){
   const counts=(await query('SELECT count(*) FILTER(WHERE m.enabled)::text AS enabled, count(*) FILTER(WHERE m.enabled AND u.active)::text AS active, count(*) FILTER(WHERE m.enabled AND u.active AND NULLIF(btrim(u."pinHash"),\'\') IS NOT NULL)::text AS pin_present FROM ww_attendance_members m JOIN "User" u ON u.id=m.user_id')).rows[0];
   store.enabledMappings=count(counts?.enabled);store.activeMappedProfiles=count(counts?.active);store.pinHashPresentMappings=count(counts?.pin_present);
  }
 }catch{store={...store,state:'unavailable',enabledMappings:null,activeMappedProfiles:null,pinHashPresentMappings:null};}
 return {version:1 as const,checkedAt:now.toISOString(),credentials,privateStore:store,providerAccess:'not_checked' as const,calendarWeekSettings:'not_checked' as const,
  privateHoursEnabled:false as const,personalHoursExposed:false as const,providerWrites:false as const};
}
