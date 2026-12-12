import type { StoreStatement } from './store-rows.ts';

// Imported data carries no permission to act in a connected tool. Treat
// malformed or repeated effects as grants so SQLite and the engine agree.
const RESTORED_GRANTS = `status IN ('active', 'draft') AND NOT EXISTS (
  SELECT 1 FROM json_each(rules.definition) WHERE key = 'effect'
  GROUP BY key HAVING count(*) = 1 AND max(value IN ('ask', 'deny')) = 1
)`;

/** Records and pauses restored grants in the same transaction as the load. */
export function restoredRulePauseStatements(at: string): readonly [StoreStatement, StoreStatement] {
  return [
    {
      sql: `INSERT INTO rule_events (rule_id, version, kind, actor, at, detail, snapshot)
            SELECT id, version + 1, 'paused', 'Workspace restore', ?, 'A workspace owner must confirm this restored rule.',
              CASE WHEN status = 'draft' THEN json_object('restoreDraft', 1) END
            FROM rules WHERE ${RESTORED_GRANTS} ORDER BY id`,
      values: [at],
    },
    {
      sql: `UPDATE rules SET status = 'paused', version = version + 1,
              definition = json_set(definition, '$.updatedAt', ?)
            WHERE ${RESTORED_GRANTS}`,
      values: [at],
    },
  ];
}
