-- Data migration: fix button menuType from 0 to 2
-- Buttons are identified by: path is empty AND permission is not empty
UPDATE sys_menu SET menu_type = 2 WHERE menu_type = 0 AND (path IS NULL OR path = '') AND permission IS NOT NULL AND permission != '';
