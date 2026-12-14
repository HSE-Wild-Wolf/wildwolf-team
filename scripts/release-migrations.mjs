import {Client} from 'pg';
import {spawnSync} from 'node:child_process';
// A previous migration through the transaction pooler can leave this Prisma
// session advisory lock behind. Never terminate an active query or transaction.
const connectionString=process.env.DATABASE_URL_UNPOOLED || process.env.DIRECT_URL;
if(connectionString){
 const client=new Client({connectionString,connectionTimeoutMillis:10000,statement_timeout:10000});
 await client.connect();
 try{
  const locks=await client.query(`SELECT a.pid,a.state,a.xact_start IS NOT NULL AS in_transaction,
    extract(epoch from now()-a.state_change)::int AS idle_seconds,a.usename=current_user AS same_owner
    FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
    WHERE l.locktype='advisory' AND l.classid=0 AND l.objid=72707369 AND l.objsubid=1 AND l.granted AND a.pid<>pg_backend_pid()`);
  for(const holder of locks.rows){
   console.log('Prisma migration lock holder',holder);
   if(holder.state==='idle' && !holder.in_transaction && holder.same_owner && holder.idle_seconds>120){
    const cleared=await client.query(`SELECT pg_terminate_backend(a.pid) AS cleared FROM pg_stat_activity a
      JOIN pg_locks l ON l.pid=a.pid WHERE a.pid=$1 AND a.state='idle' AND a.xact_start IS NULL
      AND a.usename=current_user AND a.state_change<now()-interval '120 seconds'
      AND l.locktype='advisory' AND l.classid=0 AND l.objid=72707369 AND l.objsubid=1 AND l.granted`,[holder.pid]);
    console.log('Stale idle migration session cleared',cleared.rows[0]?.cleared===true);
   }
  }
 }finally{await client.end();}
}
const result=spawnSync(process.execPath,['node_modules/prisma/build/index.js','migrate','deploy'],{stdio:'inherit',env:process.env});
if(result.error)throw result.error;
process.exit(result.status ?? 1);
