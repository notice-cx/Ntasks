/** An open discovery still needs a scope decision until it has a parent or an independent label. */
export function unclassifiedDiscovery(finding: string, edge: string): string {
  return `${edge}.type = 'discovered-from'
    AND ${finding}.status IN ('open', 'in_progress', 'blocked', 'deferred')
    AND ${finding}.parent_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM task_labels label WHERE label.task_id = ${finding}.id AND label.label = 'independent'
    )`;
}

/** Bounded examples of unclassified discoveries that still belong to the source's Area. */
export const UNCLASSIFIED_DISCOVERY_IDS = `SELECT finding.id
  FROM task_edges edge INDEXED BY task_edges_by_dependency
  CROSS JOIN tasks finding ON finding.id = edge.task_id
  WHERE edge.depends_on_id = ?2 AND finding.area_id = ?1 AND ${unclassifiedDiscovery('finding', 'edge')}
    AND EXISTS (SELECT 1 FROM tasks source WHERE source.id = ?2 AND source.area_id = ?1)
  ORDER BY edge.task_id LIMIT ?3`;
