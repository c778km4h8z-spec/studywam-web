-- Apply after 0008 and 0010. A late room cast must not recreate a deleted
-- account's search rows; IGNORE preserves writes for its other human members.
CREATE TRIGGER IF NOT EXISTS conversation_text_index_fenced_insert
BEFORE INSERT ON conversation_text_index
WHEN EXISTS (SELECT 1 FROM study_domain_account_fences WHERE user_id = NEW.user_id)
BEGIN
  SELECT RAISE(IGNORE);
END;
CREATE TRIGGER IF NOT EXISTS conversation_text_index_fenced_update
BEFORE UPDATE ON conversation_text_index
WHEN EXISTS (SELECT 1 FROM study_domain_account_fences WHERE user_id = NEW.user_id)
BEGIN
  SELECT RAISE(IGNORE);
END;
