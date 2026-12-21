-- A person's own time to look at a request again. Until then the request
-- waits in that person's Later list; nobody else's list changes, and neither
-- does the task. `proposal_version` and `priority` are the request as the
-- person set it aside: once its proposal changes or its priority rises, it
-- is back in their list. A row follows its task through a move. Nothing here
-- changes a row a store already holds.
CREATE TABLE review_times (
  -- The person's stable principal id, such as person:<user id>.
  person TEXT NOT NULL CHECK (length(person) BETWEEN 1 AND 255),
  task_id TEXT NOT NULL REFERENCES tasks (id) ON UPDATE CASCADE ON DELETE CASCADE,
  -- When the request comes back, as UTC ISO 8601 text.
  at TEXT NOT NULL CHECK (length(at) = 24),
  proposal_version TEXT NOT NULL CHECK (length(proposal_version) = 32),
  priority INTEGER NOT NULL CHECK (priority BETWEEN 0 AND 4),
  set_at TEXT NOT NULL CHECK (length(set_at) = 24),
  PRIMARY KEY (person, task_id)
) STRICT, WITHOUT ROWID;

CREATE INDEX review_times_by_task ON review_times (task_id);
