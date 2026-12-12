-- Task lookup uses the prefix to select the Area, including after a restore.
CREATE TRIGGER tasks_area_prefix BEFORE INSERT ON tasks
WHEN NOT EXISTS (
  SELECT 1 FROM areas WHERE id = NEW.area_id AND NEW.id GLOB prefix || '-*'
)
BEGIN
  SELECT raise(ABORT, 'ntasks: a new task ID must start with its Area prefix and a hyphen');
END;
