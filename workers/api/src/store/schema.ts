/**
 * The task store's schema: the files in ./migrations, applied in order when
 * the object starts, each once and each in one transaction. Like the task
 * history, they are append-only: a change to the schema is a new file.
 */
import taskStore from './migrations/0001_task_store.sql';
import tasksByDuplicateOf from './migrations/0002_tasks_by_duplicate_of.sql';
import gateSteps from './migrations/0003_gate_steps.sql';
import closeAcceptance from './migrations/0004_close_acceptance.sql';
import parentContext from './migrations/0005_parent_context.sql';
import mergeOrder from './migrations/0006_merge_order.sql';
import projectSettings from './migrations/0007_project_settings.sql';
import projectIconSvg from './migrations/0008_project_icon_svg.sql';
import changedThroughAndTests from './migrations/0009_changed_through_and_tests.sql';
import taskMoves from './migrations/0010_task_moves.sql';
import projectIconSchemes from './migrations/0011_project_icon_schemes.sql';
import deliveryRepository from './migrations/0012_delivery_repository.sql';
import pushedCommits from './migrations/0013_pushed_commits.sql';
import repositories from './migrations/0014_repositories.sql';
import areas from './migrations/0015_areas.sql';
import boundedProjects from './migrations/0016_bounded_projects.sql';
import goals from './migrations/0017_goals.sql';
import goalPlacements from './migrations/0018_goal_placements.sql';
import maintenanceReviews from './migrations/0019_maintenance_reviews.sql';
import pendingGates from './migrations/0020_pending_gates.sql';
import rules from './migrations/0022_rules.sql';
import taskAreaPrefix from './migrations/0023_task_area_prefix.sql';
import approvalConflicts from './migrations/0021_approval_conflicts.sql';
import reviewTimes from './migrations/0024_review_times.sql';
import unpushedCommits from './migrations/0025_unpushed_commits.sql';
import taskSearch from './migrations/0026_task_search.sql';

export const MIGRATIONS: readonly { readonly name: string; readonly sql: string }[] = Object.freeze([
  { name: '0001_task_store', sql: taskStore },
  { name: '0002_tasks_by_duplicate_of', sql: tasksByDuplicateOf },
  { name: '0003_gate_steps', sql: gateSteps },
  { name: '0004_close_acceptance', sql: closeAcceptance },
  { name: '0005_parent_context', sql: parentContext },
  { name: '0006_merge_order', sql: mergeOrder },
  { name: '0007_project_settings', sql: projectSettings },
  { name: '0008_project_icon_svg', sql: projectIconSvg },
  { name: '0009_changed_through_and_tests', sql: changedThroughAndTests },
  { name: '0010_task_moves', sql: taskMoves },
  { name: '0011_project_icon_schemes', sql: projectIconSchemes },
  { name: '0012_delivery_repository', sql: deliveryRepository },
  { name: '0013_pushed_commits', sql: pushedCommits },
  { name: '0014_repositories', sql: repositories },
  { name: '0015_areas', sql: areas },
  { name: '0016_bounded_projects', sql: boundedProjects },
  { name: '0017_goals', sql: goals },
  { name: '0018_goal_placements', sql: goalPlacements },
  { name: '0019_maintenance_reviews', sql: maintenanceReviews },
  { name: '0020_pending_gates', sql: pendingGates },
  { name: '0021_approval_conflicts', sql: approvalConflicts },
  { name: '0022_rules', sql: rules },
  { name: '0023_task_area_prefix', sql: taskAreaPrefix },
  { name: '0024_review_times', sql: reviewTimes },
  { name: '0025_unpushed_commits', sql: unpushedCommits },
  { name: '0026_task_search', sql: taskSearch },
]);

/** Applies every migration the storage lacks, oldest first. */
export function migrate(storage: DurableObjectStorage, now: () => string = () => new Date().toISOString()): void {
  const { sql } = storage;
  sql.exec('CREATE TABLE IF NOT EXISTS store_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT');
  const applied = new Set(
    sql
      .exec<{ name: string }>('SELECT name FROM store_migrations')
      .toArray()
      .map((row) => row.name),
  );
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.name)) continue;
    storage.transactionSync(() => {
      sql.exec(migration.sql);
      sql.exec('INSERT INTO store_migrations (name, applied_at) VALUES (?, ?)', migration.name, now());
    });
  }
}
