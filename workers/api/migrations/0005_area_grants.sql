-- The old Worker can still be running when this D1 migration applies.
-- Keep its grant statements on writable views of the renamed rows.
ALTER TABLE access_agent_grants RENAME TO access_agent_area_grants;
ALTER TABLE access_agent_area_grants RENAME COLUMN project_id TO area_id;
ALTER TABLE access_service_grants RENAME TO access_service_area_grants;
ALTER TABLE access_service_area_grants RENAME COLUMN project_id TO area_id;

CREATE VIEW access_agent_grants AS
  SELECT user_id, client_id, workspace_id, area_id AS project_id, access, created_at
    FROM access_agent_area_grants;

CREATE TRIGGER access_agent_grants_insert INSTEAD OF INSERT ON access_agent_grants
BEGIN
  INSERT INTO access_agent_area_grants (user_id, client_id, workspace_id, area_id, access, created_at)
    VALUES (NEW.user_id, NEW.client_id, NEW.workspace_id, NEW.project_id, NEW.access, NEW.created_at);
END;

CREATE TRIGGER access_agent_grants_delete INSTEAD OF DELETE ON access_agent_grants
BEGIN
  DELETE FROM access_agent_area_grants
    WHERE user_id = OLD.user_id AND client_id = OLD.client_id
      AND workspace_id = OLD.workspace_id AND area_id = OLD.project_id;
END;

CREATE VIEW access_service_grants AS
  SELECT credential_id, area_id AS project_id, access FROM access_service_area_grants;

CREATE TRIGGER access_service_grants_insert INSTEAD OF INSERT ON access_service_grants
BEGIN
  INSERT INTO access_service_area_grants (credential_id, area_id, access)
    VALUES (NEW.credential_id, NEW.project_id, NEW.access);
END;
