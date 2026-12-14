-- Temporary, explicitly identified release-verification identity.
-- All evidence from this identity is forced into test mode by the server.
-- The subsequent cleanup migration disables the account and revokes sessions.
INSERT INTO "User" (id,name,"pinHash",role,"preferredLang",active,"createdAt")
VALUES ('ww-ai-verification-7201a8803e4ece411b8f','AI Verification 7773a5965370','$2b$12$oEuoabMXnwhDLnvgOWJxJu/tfvkU5xpuXnWfc6tiIu6g9vXalrpKS','MANAGER','EN',true,CURRENT_TIMESTAMP)
ON CONFLICT(id) DO NOTHING;
