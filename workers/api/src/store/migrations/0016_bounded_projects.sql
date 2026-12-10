-- The backing epic keeps the Project's identity through a move.
CREATE TABLE projects (
  root_task_id TEXT PRIMARY KEY REFERENCES tasks (id) ON UPDATE CASCADE ON DELETE CASCADE
) STRICT;

-- Project pages keyset-page through one area's roots and a parent's direct children.
CREATE INDEX tasks_root_epics_by_area ON tasks (area_id, id) WHERE parent_id IS NULL AND type = 'epic';
DROP INDEX tasks_by_parent;
CREATE INDEX tasks_by_parent ON tasks (parent_id, id) WHERE parent_id IS NOT NULL;

CREATE TRIGGER projects_insert_root_epic
BEFORE INSERT ON projects
WHEN NOT EXISTS (
  SELECT 1 FROM tasks WHERE id = NEW.root_task_id AND parent_id IS NULL AND type = 'epic'
)
BEGIN
  SELECT RAISE(ABORT, 'ntasks: a Project needs a root epic');
END;

-- A cascade follows a renamed task; a direct row edit still requires an eligible epic.
CREATE TRIGGER projects_update_root_epic
BEFORE UPDATE OF root_task_id ON projects
WHEN EXISTS (SELECT 1 FROM tasks WHERE id = OLD.root_task_id)
  AND NOT EXISTS (
    SELECT 1 FROM tasks WHERE id = NEW.root_task_id AND parent_id IS NULL AND type = 'epic'
  )
BEGIN
  SELECT RAISE(ABORT, 'ntasks: a Project needs a root epic');
END;

CREATE TRIGGER projects_remove_ineligible_epic
AFTER UPDATE OF parent_id, type ON tasks
WHEN NEW.parent_id IS NOT NULL OR NEW.type <> 'epic'
BEGIN
  DELETE FROM projects WHERE root_task_id = NEW.id;
END;
