-- Applies the new short default welcome message by removing any stored custom one.
-- Idempotent: deleting a missing row is a no-op.
DELETE FROM settings WHERE key = 'welcome_message';
