-- The commit a task closed with while it was only on the machine that made
-- it: the change is at `committed` (docs/concepts.md#where-a-change-is). The
-- delivery columns describe a change that reached its repository, so they stay
-- empty until a signal says this one did. That signal fills them, with this
-- commit as delivery_commit, and clears this column in the same write, so a
-- task has one or the other. Only a task closed as done has one, and a reopen
-- clears it.
--
-- This adds an empty column and an index. SQLite can only add `committed` to
-- the CHECK of delivery_stage by rebuilding tasks, and dropping that table
-- would delete the rows that cascade from it: projects, goal_placements and
-- review_times.
ALTER TABLE tasks ADD COLUMN unpushed_commit TEXT
  CHECK (unpushed_commit IS NULL OR (status = 'closed' AND resolution = 'done'
    AND delivery_stage IS NULL AND close_acceptance IS NULL
    AND length(unpushed_commit) BETWEEN 7 AND 64 AND unpushed_commit NOT GLOB '*[^0-9a-f]*'));

-- A signal finds the task by its commit, and a list finds every task that has
-- one, from these entries alone.
CREATE INDEX tasks_by_unpushed_commit ON tasks (unpushed_commit) WHERE unpushed_commit IS NOT NULL;
