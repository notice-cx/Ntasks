-- NULL grants every current and future Area in the row's workspace. Any
-- nonempty Area ID, including '*', still names one Area.
DROP VIEW access_agent_grants;

CREATE TABLE access_agent_area_grants_new (
  user_id TEXT NOT NULL REFERENCES auth_user (id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES auth_oauth_client (client_id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces (id),
  area_id TEXT CHECK (length(area_id) BETWEEN 1 AND 255),
  access TEXT NOT NULL CHECK (access IN ('read', 'write')),
  created_at TEXT NOT NULL,
  UNIQUE (user_id, client_id, workspace_id, area_id)
) STRICT;

INSERT INTO access_agent_area_grants_new (user_id, client_id, workspace_id, area_id, access, created_at)
  SELECT user_id, client_id, workspace_id, area_id, access, created_at FROM access_agent_area_grants;

DROP TABLE access_agent_area_grants;
ALTER TABLE access_agent_area_grants_new RENAME TO access_agent_area_grants;

-- SQLite applies the table's UNIQUE constraint only to non-NULL Area IDs.
CREATE UNIQUE INDEX access_agent_all_areas_unique ON access_agent_area_grants (user_id, client_id, workspace_id)
WHERE area_id IS NULL;

-- Older Workers can read and change grants for individual Areas through the
-- legacy view. That view cannot create a grant for every Area.
CREATE VIEW access_agent_grants AS
  SELECT user_id, client_id, workspace_id, area_id AS project_id, access, created_at
    FROM access_agent_area_grants WHERE area_id IS NOT NULL;

CREATE TRIGGER access_agent_grants_insert INSTEAD OF INSERT ON access_agent_grants
BEGIN
  SELECT RAISE(ABORT, 'project_id is required') WHERE NEW.project_id IS NULL;
  INSERT INTO access_agent_area_grants (user_id, client_id, workspace_id, area_id, access, created_at)
    VALUES (NEW.user_id, NEW.client_id, NEW.workspace_id, NEW.project_id, NEW.access, NEW.created_at);
END;

CREATE TRIGGER access_agent_grants_delete INSTEAD OF DELETE ON access_agent_grants
BEGIN
  DELETE FROM access_agent_area_grants
    WHERE user_id = OLD.user_id AND client_id = OLD.client_id
      AND workspace_id = OLD.workspace_id AND area_id = OLD.project_id;
END;
