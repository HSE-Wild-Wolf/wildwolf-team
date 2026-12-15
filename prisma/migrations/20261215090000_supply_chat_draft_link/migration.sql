-- Link explicitly submitted supply reports to existing durable chat records.
ALTER TABLE "InventoryAlert" ADD COLUMN "aiChatRequestId" uuid;
CREATE UNIQUE INDEX "InventoryAlert_aiChatRequestId_key" ON "InventoryAlert"("aiChatRequestId");
ALTER TABLE "InventoryAlert" ADD CONSTRAINT "InventoryAlert_aiChatRequestId_fkey" FOREIGN KEY ("aiChatRequestId") REFERENCES ww_ai_chat_requests(id) ON DELETE RESTRICT;
