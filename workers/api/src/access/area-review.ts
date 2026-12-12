import type { AreaAccess } from '../auth.ts';
import type { AgentAreaGrant, ProjectSummary } from './grants.ts';
import { areaChoice } from './pages.ts';
import { notAnApp } from './protocol.ts';

/** Both forms use the same allowlist. Only the separate workspace option can grant future Areas. */
export function selectedGrants(
  workspaces: readonly { id: string; areas: readonly ProjectSummary[] }[],
  chosen: readonly string[],
  chosenAll: readonly string[],
  access: AreaAccess,
): AgentAreaGrant[] | null {
  const selected = new Set(chosen);
  const all = new Set(chosenAll);
  const grants: AgentAreaGrant[] = [];
  for (const { id: workspaceId, areas } of workspaces) {
    const blanket = all.delete(workspaceId);
    if (blanket) grants.push({ workspaceId, areaId: null, access });
    for (const area of areas) {
      if (selected.delete(areaChoice(workspaceId, area.id)) && !blanket)
        grants.push({ workspaceId, areaId: area.id, access });
    }
  }
  return selected.size || all.size ? null : grants;
}

interface Review {
  readonly userId: string;
  readonly workspaceId: string;
  readonly consentId: string;
}

// Recheck the same authority at the write, including membership and revocation.
const CURRENT_GRANTS = `
  FROM auth_oauth_consent k
  JOIN auth_oauth_client c ON c.client_id = k.client_id
  JOIN access_agent_area_grants g ON g.user_id = k.user_id AND g.client_id = k.client_id
  JOIN workspace_members m ON m.user_id = g.user_id AND m.workspace_id = g.workspace_id
  WHERE k.id = ?1 AND k.user_id = ?2 AND g.workspace_id = ?3
    AND coalesce(c.disabled, 0) = 0 AND ${notAnApp('c.reference_id')}`;

/** Access is uniform within a workspace after OAuth consent. Refuse ambiguous or already blanket grants. */
export async function reviewAccess(db: D1Database, review: Review) {
  const { results } = await db
    .prepare(`SELECT k.client_id, c.name, c.uri, g.area_id, g.access ${CURRENT_GRANTS}`)
    .bind(review.consentId, review.userId, review.workspaceId)
    .all<{
      client_id: string;
      name: string | null;
      uri: string | null;
      area_id: string | null;
      access: AreaAccess;
    }>();
  const first = results[0];
  if (!first || results.some((row) => row.area_id === null || row.access !== first.access)) return null;
  return {
    client: { clientId: first.client_id, name: first.name ?? first.client_id, uri: first.uri },
    access: first.access,
    granted: new Set(results.map((row) => row.area_id)),
  };
}

/** Add only the approved choices, leaving other Areas, workspaces and concurrent additions alone. */
export async function addAreaAccess(
  db: D1Database,
  review: Review,
  grants: readonly AgentAreaGrant[],
): Promise<boolean> {
  const first = grants[0];
  if (!first) return false;
  const insert = db
    .prepare(
      `INSERT INTO access_agent_area_grants (user_id, client_id, workspace_id, area_id, access, created_at)
     SELECT ?2, current.client_id, ?3, choice.value, ?4, ?5
       FROM (SELECT k.client_id ${CURRENT_GRANTS}
             GROUP BY k.client_id HAVING count(g.area_id) = count(*) AND min(g.access) = ?4 AND max(g.access) = ?4) current,
            json_each(?6) choice
      WHERE true ON CONFLICT DO NOTHING`,
    )
    .bind(
      review.consentId,
      review.userId,
      review.workspaceId,
      first.access,
      new Date().toISOString(),
      JSON.stringify(grants.map((grant) => grant.areaId)),
    );
  if (first.areaId !== null) return (await insert.run()).meta.changes > 0;

  // The new workspace grant subsumes the individual rows only if the insert succeeded.
  const [added] = await db.batch([
    insert,
    db
      .prepare(
        `DELETE FROM access_agent_area_grants WHERE user_id = ?2 AND workspace_id = ?3 AND area_id IS NOT NULL
       AND client_id IN (SELECT k.client_id ${CURRENT_GRANTS} AND g.area_id IS NULL)`,
      )
      .bind(review.consentId, review.userId, review.workspaceId),
  ]);
  return added!.meta.changes > 0;
}
