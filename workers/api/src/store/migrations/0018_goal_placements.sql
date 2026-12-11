-- Only roots store placement. A nested group's work belongs to its new root.
CREATE TABLE goal_placements (
  root_task_id TEXT PRIMARY KEY REFERENCES tasks (id) ON UPDATE CASCADE ON DELETE CASCADE,
  goal_id TEXT NOT NULL REFERENCES goals (id)
) STRICT, WITHOUT ROWID;

CREATE INDEX goal_placements_by_goal ON goal_placements (goal_id, root_task_id);
CREATE INDEX tasks_roots_by_area ON tasks (area_id, id) WHERE parent_id IS NULL;

CREATE TRIGGER goal_placements_insert_root
BEFORE INSERT ON goal_placements
WHEN NOT EXISTS (
  SELECT 1 FROM tasks t JOIN goals g ON g.area_id = t.area_id
  WHERE t.id = NEW.root_task_id AND t.parent_id IS NULL AND g.id = NEW.goal_id
)
BEGIN
  SELECT RAISE(ABORT, 'ntasks: a Goal placement needs a root in the same Area');
END;

-- The task's update verifies a cascading rename after it settles.
CREATE TRIGGER goal_placements_update_root
BEFORE UPDATE ON goal_placements
WHEN (NEW.goal_id IS NOT OLD.goal_id OR EXISTS (SELECT 1 FROM tasks WHERE id = OLD.root_task_id))
  AND NOT EXISTS (
    SELECT 1 FROM tasks t JOIN goals g ON g.area_id = t.area_id
    WHERE t.id = NEW.root_task_id AND t.parent_id IS NULL AND g.id = NEW.goal_id
  )
BEGIN
  SELECT RAISE(ABORT, 'ntasks: a Goal placement needs a root in the same Area');
END;

CREATE TRIGGER goal_placements_remove_incompatible
AFTER UPDATE OF parent_id, area_id ON tasks
BEGIN
  DELETE FROM goal_placements WHERE root_task_id = NEW.id
    AND (NEW.parent_id IS NOT NULL OR EXISTS (
      SELECT 1 FROM goals WHERE id = goal_placements.goal_id AND area_id <> NEW.area_id
    ));
END;
