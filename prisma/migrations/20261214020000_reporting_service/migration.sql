-- A disabled, PIN-less service principal can never sign into the employee UI.
INSERT INTO "User"(id,name,role,"preferredLang",active,"createdAt")
VALUES('ww-ai-report-service','Wild Wolf AI report service','MANAGER','EN',false,now())
ON CONFLICT(id) DO NOTHING;
