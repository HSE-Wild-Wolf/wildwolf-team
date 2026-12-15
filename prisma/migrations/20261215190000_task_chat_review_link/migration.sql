-- Reserve one native Task association per existing durable chat source.
ALTER TABLE "Task" ADD COLUMN "aiChatRequestId" uuid;
CREATE UNIQUE INDEX "Task_aiChatRequestId_key" ON "Task"("aiChatRequestId");
ALTER TABLE "Task" ADD CONSTRAINT "Task_aiChatRequestId_fkey" FOREIGN KEY ("aiChatRequestId") REFERENCES ww_ai_chat_requests(id) ON DELETE RESTRICT;
