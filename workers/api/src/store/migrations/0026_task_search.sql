-- Word search over tasks: one full-text entry for each task, holding every
-- text a person or an agent may look for. Nothing here changes a row a store
-- already holds: it adds an index, fills it, and keeps it current.

-- What a search of a task looks in, one row per task. `doc` is the task's
-- rowid, which names its entry in the index: a migration that rebuilds
-- `tasks` gives tasks new rowids, so it must empty and fill the index again.
-- `scope` is not the task's words. It says which searches an entry may answer,
-- so a search reads no entry of another Area or of the closed history it
-- leaves out: the Area as `area` and its prefix, then `open` for a task that
-- is not closed, or `closed` and the day it closed, as in `closed20261106`.
--
-- The index takes a limited part of a task, because every write to the task
-- builds the entry, and one text past Cloudflare's limit would fail that
-- write: the first 20,000 characters of a text, 100 labels, and the first
-- 4,096 characters of each of the newest 200 comments. A write accepts no
-- longer text or comment, but an import may hold one.
CREATE VIEW task_search_text (doc, scope, id, title, labels, description, acceptance, notes, design, comments) AS
SELECT t.rowid,
  'area' || (SELECT a.prefix FROM areas a WHERE a.id = t.area_id) ||
    CASE WHEN t.closed_at IS NULL THEN ' open' ELSE ' closed closed' || replace(substr(t.closed_at, 1, 10), '-', '') END,
  t.id, t.title,
  (SELECT group_concat(label, char(10)) FROM (
    SELECT l.label FROM task_labels l WHERE l.task_id = t.id ORDER BY l.label LIMIT 100)),
  substr(t.description, 1, 20000), substr(t.acceptance, 1, 20000),
  substr(t.notes, 1, 20000), substr(t.design, 1, 20000),
  (SELECT group_concat(text, char(10)) FROM (
    SELECT substr(c.text, 1, 4096) AS text FROM task_comments c
    WHERE c.task_id = t.id ORDER BY c.created_at DESC, c.rowid DESC LIMIT 200))
FROM tasks t;

-- The index keeps the words and not a second copy of the text (content=''),
-- so an entry is replaced whole. Cloudflare counts each entry written as one
-- row, whatever the length of its text. A search finds longer words by how
-- they start; the index keeps the starts of one and two characters ready
-- (prefix), because gathering every word that starts with a letter takes long
-- enough that a search of many single letters would hold up the whole store.
CREATE VIRTUAL TABLE task_search USING fts5(
  scope, id, title, labels, description, acceptance, notes, design, comments,
  content='', contentless_delete=1, prefix='1 2', tokenize='unicode61 remove_diacritics 2'
);

INSERT INTO task_search (rowid, scope, id, title, labels, description, acceptance, notes, design, comments)
SELECT * FROM task_search_text;

-- Every change to a task adds its history event after the change, in the same
-- batch, so the event is where the index follows the task. Most changes touch
-- no searched text, such as a claim, and write no entry.
CREATE TRIGGER task_search_follows AFTER INSERT ON task_events
WHEN NEW.kind <> 'updated'
  OR json_type(NEW.changes, '$.id') IS NOT NULL
  OR json_type(NEW.changes, '$.title') IS NOT NULL
  OR json_type(NEW.changes, '$.labels') IS NOT NULL
  OR json_type(NEW.changes, '$.description') IS NOT NULL
  OR json_type(NEW.changes, '$.acceptance') IS NOT NULL
  OR json_type(NEW.changes, '$.notes') IS NOT NULL
  OR json_type(NEW.changes, '$.design') IS NOT NULL
BEGIN
  INSERT OR REPLACE INTO task_search (rowid, scope, id, title, labels, description, acceptance, notes, design, comments)
  SELECT * FROM task_search_text WHERE id = NEW.task_id;
END;
