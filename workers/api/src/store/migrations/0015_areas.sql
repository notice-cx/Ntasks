-- Rename the long-lived containers in place so identities and history stay intact.
ALTER TABLE projects RENAME TO areas;
ALTER TABLE project_icons RENAME TO area_icons;
ALTER TABLE tasks RENAME COLUMN project_id TO area_id;
ALTER TABLE custom_fields RENAME COLUMN project_id TO area_id;
ALTER TABLE task_events RENAME COLUMN project_id TO area_id;
ALTER TABLE write_receipts RENAME COLUMN project_id TO area_id;
ALTER TABLE area_icons RENAME COLUMN project_id TO area_id;

DROP INDEX tasks_by_project_status;
CREATE INDEX tasks_by_area_status ON tasks (area_id, status, priority, created_at);
DROP INDEX tasks_by_project_closed;
CREATE INDEX tasks_by_area_closed ON tasks (area_id, closed_at) WHERE closed_at IS NOT NULL;
DROP INDEX tasks_by_project_stage;
CREATE INDEX tasks_by_area_stage ON tasks (area_id, delivery_stage) WHERE delivery_stage IS NOT NULL;
DROP INDEX task_events_by_project;
CREATE INDEX task_events_by_area ON task_events (area_id, seq);

-- Pages staged with the previous table and column names cannot be committed here.
-- The caller can start a new restore from their original backup file.
DELETE FROM store_load_pages;
DELETE FROM store_loads;

ALTER TABLE store_loads ADD COLUMN format TEXT NOT NULL DEFAULT 'ntasks-backup-v1'
  CHECK (format IN ('ntasks-backup-v1', 'ntasks-backup-v2'));
