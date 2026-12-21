-- A person's own time to look at a request again. Until then the request
-- waits in that person's Later list; nobody else's list changes, and neither
-- does the task. `proposal_version` and `priority` are the request as the
-- person set it aside: once its proposal changes or its priority rises, it
-- is back in their list. Nothing here changes a row a store already holds:
-- it adds a table, its indexes and triggers that only delete from that table.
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

-- The earliest time still ahead sets when the store's cached reads expire,
-- and each save clears the times already past.
CREATE INDEX review_times_by_at ON review_times (at);

-- A request that changes in a way that needs a fresh look comes back for
-- good: anything its proposal version is made of (its id, wording, options,
-- steps or type; an approval's pull request never changes), its status or
-- its due date changes, or it becomes more urgent than when it was set
-- aside. Deleting the row, rather than comparing at each read, keeps it back
-- when the change is later undone, such as a priority that falls again, and
-- lets the home page leave out the requests still set aside in the query
-- that picks its top ones.
CREATE TRIGGER review_times_return
AFTER UPDATE OF id, type, status, priority, title, description, acceptance, choices, steps, due_at ON tasks
BEGIN
  DELETE FROM review_times
  -- A move has already carried the row to the new id.
  WHERE review_times.task_id IN (OLD.id, NEW.id)
    AND (
      NEW.priority < review_times.priority
      OR NEW.id IS NOT OLD.id
      OR NEW.type IS NOT OLD.type
      OR NEW.status IS NOT OLD.status
      OR NEW.title IS NOT OLD.title
      OR NEW.description IS NOT OLD.description
      OR NEW.acceptance IS NOT OLD.acceptance
      OR NEW.choices IS NOT OLD.choices
      OR NEW.due_at IS NOT OLD.due_at
      -- A step's text or command, as the proposal reads them; a tick on one step leaves the request as asked.
      OR (
        SELECT json_group_array(json_array(json_extract(value, '$.text'), json_extract(value, '$.command')))
        FROM (SELECT value FROM json_each(coalesce(NEW.steps, '[]')) ORDER BY key)
      ) IS NOT (
        SELECT json_group_array(json_array(json_extract(value, '$.text'), json_extract(value, '$.command')))
        FROM (SELECT value FROM json_each(coalesce(OLD.steps, '[]')) ORDER BY key)
      )
    );
END;

-- A request handed back to its agent no longer waits on anyone, so a time
-- set for it would otherwise hold back a later request on the same task.
CREATE TRIGGER review_times_return_on_handback
AFTER DELETE ON task_labels
WHEN OLD.label = 'human'
BEGIN
  DELETE FROM review_times WHERE task_id = OLD.task_id;
END;
