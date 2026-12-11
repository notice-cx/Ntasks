CREATE TABLE goals (
  id TEXT PRIMARY KEY NOT NULL,
  area_id TEXT NOT NULL REFERENCES areas (id),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 128),
  version INTEGER NOT NULL CHECK (version >= 1),
  criterion_version INTEGER NOT NULL CHECK (criterion_version BETWEEN 1 AND version),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (id, criterion_version) REFERENCES goal_criteria (goal_id, criterion_version) DEFERRABLE INITIALLY DEFERRED
) STRICT, WITHOUT ROWID;

CREATE INDEX goals_by_area ON goals (area_id, id);

CREATE TABLE goal_criteria (
  goal_id TEXT NOT NULL REFERENCES goals (id),
  criterion_version INTEGER NOT NULL CHECK (criterion_version >= 1),
  version INTEGER NOT NULL CHECK (version >= criterion_version),
  measure TEXT NOT NULL CHECK (length(measure) BETWEEN 1 AND 128),
  population TEXT NOT NULL CHECK (length(population) BETWEEN 1 AND 512),
  unit TEXT NOT NULL CHECK (length(unit) BETWEEN 1 AND 64),
  comparison TEXT NOT NULL CHECK (comparison IN ('lt', 'lte', 'gt', 'gte')),
  target REAL NOT NULL CHECK (abs(target) <= 1.7976931348623157e308),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 128),
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (goal_id, criterion_version),
  UNIQUE (goal_id, version)
) STRICT, WITHOUT ROWID;

CREATE TABLE goal_observations (
  goal_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 1),
  criterion_version INTEGER NOT NULL CHECK (criterion_version BETWEEN 1 AND version),
  value REAL NOT NULL CHECK (abs(value) <= 1.7976931348623157e308),
  source TEXT NOT NULL CHECK (length(source) BETWEEN 1 AND 2048),
  observed_at TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 128),
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (goal_id, version),
  FOREIGN KEY (goal_id, criterion_version) REFERENCES goal_criteria (goal_id, criterion_version)
) STRICT, WITHOUT ROWID;

CREATE INDEX goal_observations_latest ON goal_observations (goal_id, criterion_version, observed_at DESC, version DESC);

CREATE TRIGGER goals_fixed BEFORE UPDATE ON goals
WHEN NEW.id IS NOT OLD.id OR NEW.area_id IS NOT OLD.area_id OR NEW.created_at IS NOT OLD.created_at
  OR NEW.version <> OLD.version + 1 OR NEW.criterion_version NOT BETWEEN OLD.criterion_version AND OLD.criterion_version + 1
BEGIN
  SELECT raise(ABORT, 'ntasks: a Goal keeps its identity and advances one version at a time');
END;

CREATE TRIGGER goal_criteria_recorded BEFORE INSERT ON goal_criteria
WHEN NOT EXISTS (
  SELECT 1 FROM goals g WHERE g.id = NEW.goal_id
    AND g.version >= NEW.version AND g.criterion_version >= NEW.criterion_version
)
BEGIN
  SELECT raise(ABORT, 'ntasks: a criterion must belong to a recorded Goal revision');
END;

CREATE TRIGGER goal_observations_recorded BEFORE INSERT ON goal_observations
WHEN NOT EXISTS (
  SELECT 1 FROM goals g JOIN goal_criteria c ON c.goal_id = g.id
  WHERE g.id = NEW.goal_id AND g.version >= NEW.version
    AND c.criterion_version = NEW.criterion_version AND c.version < NEW.version
    AND NOT EXISTS (
      SELECT 1 FROM goal_criteria newer WHERE newer.goal_id = g.id
        AND newer.criterion_version > c.criterion_version AND newer.version <= NEW.version
    )
)
BEGIN
  SELECT raise(ABORT, 'ntasks: an observation must use the criterion for its recorded Goal revision');
END;

CREATE TRIGGER goal_criteria_fixed BEFORE UPDATE ON goal_criteria
BEGIN
  SELECT raise(ABORT, 'ntasks: Goal criteria are never edited');
END;

CREATE TRIGGER goal_criteria_kept BEFORE DELETE ON goal_criteria
BEGIN
  SELECT raise(ABORT, 'ntasks: Goal criteria are never deleted');
END;

CREATE TRIGGER goal_observations_fixed BEFORE UPDATE ON goal_observations
BEGIN
  SELECT raise(ABORT, 'ntasks: Goal observations are never edited');
END;

CREATE TRIGGER goal_observations_kept BEFORE DELETE ON goal_observations
BEGIN
  SELECT raise(ABORT, 'ntasks: Goal observations are never deleted');
END;
