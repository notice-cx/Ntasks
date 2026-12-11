-- Home ranks actual pending approvals without walking ordinary open work.
CREATE INDEX tasks_pending_gates_by_area ON tasks (area_id, priority, created_at, id)
WHERE type = 'gate' AND status IN ('open', 'in_progress', 'blocked');
