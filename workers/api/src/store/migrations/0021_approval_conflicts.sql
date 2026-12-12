-- Historical retirements can carry the resolution used for a refusal.
-- Keep the candidate set small even when the workspace has years of closed work.
CREATE INDEX tasks_approval_conflicts ON tasks (area_id, id)
WHERE type = 'gate' AND status = 'closed' AND resolution = 'wont-do'
  AND json_extract(metadata, '$.noticeos_maintenance.permission') = 'none'
  AND json_extract(metadata, '$.noticeos_maintenance.action') IN ('obsolete', 'superseded');
