-- The task is ordinary Area work. Its closure and the rule's review commit together.
CREATE TABLE rules (
  id INTEGER PRIMARY KEY,
  version INTEGER NOT NULL CHECK (version > 0),
  status TEXT NOT NULL CHECK (status IN ('draft','active','paused','removed')),
  action TEXT NOT NULL CHECK (action IN ('dismiss_stale_review','retire_duplicate','database_migration','production_access','release','guidance')),
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON UPDATE CASCADE,
  area_ids TEXT NOT NULL CHECK (json_type(area_ids) = 'array' AND json_array_length(area_ids) > 0),
  definition TEXT NOT NULL CHECK (
    json_type(definition) = 'object'
    AND json_type(definition, '$.effect') IS 'text'
    AND json_extract(definition, '$.effect') IN ('ask','deny','allow')
    AND (action = 'dismiss_stale_review' OR json_extract(definition, '$.effect') <> 'allow')
    AND (action <> 'release' OR json_extract(definition, '$.effect') = 'deny')
  )
) STRICT;
CREATE INDEX rules_for_action ON rules(action) WHERE status = 'active';

CREATE TABLE rule_events (
  seq INTEGER PRIMARY KEY,
  rule_id INTEGER NOT NULL REFERENCES rules(id),
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL,
  at TEXT NOT NULL,
  detail TEXT NOT NULL,
  snapshot TEXT CHECK (snapshot IS NULL OR json_valid(snapshot))
) STRICT;
CREATE INDEX rule_events_by_rule ON rule_events(rule_id, seq DESC);

-- Keep an approved restriction on its original targets during review.
-- A restore pause suspends a draft grant. An owner pause ends the restriction.
CREATE VIEW effective_rules AS
SELECT id, version, status, action, task_id, area_ids, definition FROM rules WHERE status = 'active'
UNION ALL
SELECT r.id, e.version, r.status, json_extract(e.snapshot,'$.action'),
       json_extract(e.snapshot,'$.taskId'), json_extract(e.snapshot,'$.areaIds'), e.snapshot
FROM rules r JOIN rule_events e ON e.seq = (
  SELECT seq FROM rule_events WHERE rule_id = r.id AND kind IN ('activated','paused','removed')
    AND (kind <> 'paused' OR json_extract(snapshot,'$.restoreDraft') IS NOT 1)
  ORDER BY seq DESC LIMIT 1
)
WHERE r.status IN ('draft', 'paused') AND e.kind = 'activated'
  AND json_extract(e.snapshot,'$.effect') IN ('ask','deny')
  AND json_type(e.snapshot,'$.areaIds') = 'array'
  AND (r.status = 'draft' OR EXISTS (
    SELECT 1 FROM rule_events p WHERE p.rule_id = r.id AND p.version = r.version
      AND p.kind = 'paused' AND json_extract(p.snapshot,'$.restoreDraft') IS 1
  ));
