-- A review points to the immutable answer or criterion. Its receipt is
-- shared in the workspace even when the agent who first saw it disappears.
CREATE TABLE maintenance_reviews (
  seq INTEGER PRIMARY KEY,
  area_id TEXT NOT NULL REFERENCES areas (id),
  decision_event_seq INTEGER UNIQUE REFERENCES task_events (seq),
  goal_id TEXT,
  criterion_version INTEGER,
  outcome TEXT CHECK (outcome IN ('routine', 'reviewed', 'follow_up')),
  handled_by TEXT,
  handled_at TEXT,
  reason TEXT,
  follow_up TEXT REFERENCES tasks (id) ON UPDATE CASCADE,
  UNIQUE (goal_id, criterion_version),
  FOREIGN KEY (goal_id, criterion_version) REFERENCES goal_criteria (goal_id, criterion_version),
  CHECK (
    (decision_event_seq IS NOT NULL AND goal_id IS NULL AND criterion_version IS NULL)
    OR (decision_event_seq IS NULL AND goal_id IS NOT NULL AND criterion_version IS NOT NULL AND criterion_version > 1)
  ),
  CHECK (
    (outcome IS NULL AND handled_by IS NULL AND handled_at IS NULL AND reason IS NULL AND follow_up IS NULL)
    OR (outcome IS NOT NULL AND handled_by IS NOT NULL AND handled_at IS NOT NULL AND reason IS NOT NULL
      AND ((outcome = 'follow_up') = (follow_up IS NOT NULL)))
  )
) STRICT;

CREATE INDEX maintenance_reviews_pending ON maintenance_reviews (area_id, seq) WHERE outcome IS NULL;

-- The event retains its original Area. An unread review follows its current
-- task and is then available only to someone who can read the destination.
CREATE TRIGGER maintenance_reviews_move AFTER UPDATE OF area_id ON tasks
WHEN NEW.area_id <> OLD.area_id
BEGIN
  UPDATE maintenance_reviews SET area_id = NEW.area_id
  WHERE outcome IS NULL
    AND decision_event_seq IN (SELECT seq FROM task_events WHERE task_id IN (OLD.id, NEW.id));
END;
