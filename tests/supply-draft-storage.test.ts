import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
test('chat-source migration preserves manual reports, prevents duplicate reviewed submissions and retains originals',async()=>{
 const db=new PGlite();
 try{
 await db.exec('CREATE TABLE ww_ai_chat_requests(id uuid PRIMARY KEY); CREATE TABLE "InventoryAlert"(id text PRIMARY KEY); INSERT INTO "InventoryAlert" VALUES (\'old-report\');');
 await db.exec(await readFile(new URL('../prisma/migrations/20261215090000_supply_chat_draft_link/migration.sql',import.meta.url),'utf8'));
 const id='8a1db44f-9cce-4702-9381-ff6f848a1135';
 await db.query('INSERT INTO ww_ai_chat_requests VALUES ($1)',[id]);
 const results=await Promise.allSettled(['first','retry'].map(key=>db.query('INSERT INTO "InventoryAlert"(id,"aiChatRequestId") VALUES ($1,$2)',[key,id])));
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(results.filter(r=>r.status==='rejected').length,1);
 await db.query('INSERT INTO "InventoryAlert"(id) VALUES ($1)',['manual-new']);
 const count=await db.query<{n:number}>('SELECT count(*)::int n FROM "InventoryAlert"');
 assert.equal(count.rows[0].n,3);
 await assert.rejects(db.query('DELETE FROM ww_ai_chat_requests WHERE id=$1',[id]));
 await assert.rejects(db.query('INSERT INTO "InventoryAlert"(id,"aiChatRequestId") VALUES ($1,$2)',['missing','38e87fd1-e59c-400f-8f72-97c546949d54']));
 }finally{await db.close();}
});
