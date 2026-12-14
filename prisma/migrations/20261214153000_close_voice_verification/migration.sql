-- End temporary post-credit test access; preserve original evidence and audit history.
DELETE FROM ww_ai_sessions WHERE user_id='ww-ai-verification-7201a8803e4ece411b8f';
UPDATE "User" SET active=false WHERE id='ww-ai-verification-7201a8803e4ece411b8f';
