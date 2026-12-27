/**
 * Ntasks' own access records: the workspaces and their owners, the projects
 * each agent may reach in each workspace, and the named service credentials
 * of each workspace with their project grants. They are managed through the
 * routes in routes.ts.
 */
import { NTASKS_ACTOR, type AreaId } from '@ntasks/domain';
import type { AreaAccess } from '../auth.ts';
import { workspaceStore, type StoreBinding } from '../store/index.ts';
import type { Workspace } from '../workspaces.ts';
import { base64url, hex, randomSecret, sha256 } from './crypto.ts';
import { notAnApp } from './protocol.ts';
import { serviceToken } from './service-token.ts';

/** The bindings the grant records read projects through. */
export type ProjectSource = StoreBinding;

export interface ProjectGrant {
  readonly projectId: string;
  readonly access: AreaAccess;
}

/** A project grant of an agent, which names the workspace it is in. */
export interface AgentGrant extends ProjectGrant {
  readonly workspaceId: string;
}

export interface ProjectSummary {
  readonly id: AreaId;
  readonly key: string;
  readonly name: string;
}

interface AreaGrant {
  readonly areaId: AreaId;
  readonly access: AreaAccess;
}

export interface AgentAreaGrant {
  readonly workspaceId: string;
  /** Null grants every Area in this workspace, including future Areas. */
  readonly areaId: AreaId | null;
  readonly access: AreaAccess;
}

/** Why a change to access records was refused, and the body field at fault when one is. */
export class AccessRefused extends Error {
  override name = 'AccessRefused';
  constructor(
    readonly code: 'invalid_request' | 'unknown_project' | 'name_taken' | 'not_found',
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

/** A workspace's name: one line of 1 to 128 characters, without spaces at either end. */
export function workspaceNameOf(value: unknown): string | null {
  const name = typeof value === 'string' ? value.trim() : '';
  return name.length >= 1 && name.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(name) ? name : null;
}

/** A workspace id as a request may give one: a lowercase UUID. */
export const WORKSPACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/**
 * Creates a workspace with `userId` as its owner, in one batch. Its task store
 * is created by the first request that reaches it. False when a workspace
 * already has this id.
 */
export async function createWorkspace(db: D1Database, workspace: Workspace, userId: string): Promise<boolean> {
  const now = new Date().toISOString();
  try {
    await db.batch([
      db
        .prepare('INSERT INTO workspaces (id, name, created_by, created_at) VALUES (?, ?, ?, ?)')
        .bind(workspace.id, workspace.name, userId, now),
      db
        .prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)")
        .bind(workspace.id, userId, now),
    ]);
  } catch (error) {
    if (String(error).includes('UNIQUE constraint failed: workspaces.id')) return false;
    throw error;
  }
  return true;
}

/**
 * Renames a workspace. The name is only shown: its task store and every
 * request name the workspace by its id, and each request reads the name
 * from this row, so nothing else keeps a copy.
 */
export async function renameWorkspace(db: D1Database, workspace: Workspace): Promise<void> {
  await db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').bind(workspace.name, workspace.id).run();
}

const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u;

/** Reads each Area once, with read or write. The stored grant has the same ID under either input spelling. */
export function parseGrants(value: unknown): ProjectGrant[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 200) {
    throw new AccessRefused('invalid_request', 'grants must list 1 to 200 Areas', 'grants');
  }
  const seen = new Set<string>();
  return value.map((item: unknown) => {
    const grant = item as { areaId?: unknown; projectId?: unknown; access?: unknown } | null;
    const canonical = grant?.areaId;
    const legacy = grant?.projectId;
    if (canonical !== undefined && legacy !== undefined && canonical !== legacy)
      throw new AccessRefused('invalid_request', 'areaId and projectId must name the same Area', 'grants');
    const areaId = canonical === undefined ? legacy : canonical;
    const access = grant?.access;
    if (
      typeof areaId !== 'string' ||
      areaId.length === 0 ||
      areaId.length > 255 ||
      seen.has(areaId) ||
      (access !== 'read' && access !== 'write')
    ) {
      throw new AccessRefused('invalid_request', 'each grant names an Area once, with access read or write', 'grants');
    }
    seen.add(areaId);
    return { projectId: areaId, access };
  });
}

/**
 * Every project of a workspace, by key, read from its task store. The
 * approval page lists them all and checks the person's choices against them,
 * so it has no limit: a project left off would be one they could not grant.
 */
export async function listProjects(env: ProjectSource, workspaceId: string): Promise<ProjectSummary[]> {
  const projects = await workspaceStore(env, workspaceId).areas();
  return projects
    .map(({ id, key, name }) => ({ id, key, name }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * Fails as unknown_project unless every grant names one of `projects`. The
 * grant tables cannot reference the task store's projects, so every grant is
 * checked here before it is recorded.
 */
export function assertProjectsExist(areas: readonly ProjectSummary[], grants: readonly ProjectGrant[]): AreaGrant[] {
  const known = new Map<string, AreaId>(areas.map(({ id }) => [id, id]));
  return grants.map(({ projectId, access }) => {
    const areaId = known.get(projectId);
    if (areaId === undefined)
      throw new AccessRefused('unknown_project', 'a grant names a project that does not exist', 'grants');
    return { areaId, access };
  });
}

/**
 * Replaces the Areas an agent may reach for a person, in every workspace,
 * in one batch. Called when the person approves the agent, before its consent
 * is recorded, with any individual Areas already checked for existence.
 */
export async function setAgentGrants(
  db: D1Database,
  userId: string,
  clientId: string,
  grants: readonly AgentAreaGrant[],
): Promise<void> {
  const now = new Date().toISOString();
  await db.batch([
    db.prepare('DELETE FROM access_agent_area_grants WHERE user_id = ? AND client_id = ?').bind(userId, clientId),
    ...grants.map((grant) =>
      db
        // Only while the person is still a member: a removal between reading
        // the approval page and writing here leaves no grant behind.
        .prepare(
          `INSERT INTO access_agent_area_grants (user_id, client_id, workspace_id, area_id, access, created_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6
           WHERE EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id = ?3 AND user_id = ?1)`,
        )
        .bind(userId, clientId, grant.workspaceId, grant.areaId, grant.access, now),
    ),
  ]);
}

export interface ConnectedAgent {
  readonly clientId: string;
  readonly name: string | null;
  readonly uri: string | null;
  readonly scopes: readonly string[];
  readonly approvedAt: string;
  readonly grants: readonly AgentGrant[];
  /** Grants for all current and future Areas of the named workspaces. */
  readonly allAreas?: readonly Omit<AgentAreaGrant, 'areaId'>[];
}

/** Agents per page, most recently allowed first. */
const AGENT_LIST_LIMIT = 200;

/**
 * The agents a person approved and has not revoked, and whether they approved
 * `more` than are listed. The connected apps they signed in to are listed with
 * their workspace's apps (apps.ts).
 */
export async function listAgents(
  db: D1Database,
  userId: string,
  before: string | null = null,
): Promise<{ readonly agents: ConnectedAgent[]; readonly more: boolean; readonly cursor?: string }> {
  // The client id breaks ties when two approvals share a timestamp.
  const cursor = before?.split('/');
  if (cursor && (cursor.length !== 2 || !cursor[0] || !cursor[1]))
    throw new AccessRefused('invalid_request', 'Use the cursor from the previous page', 'before');
  const { results } = await db
    .prepare(
      `SELECT k.client_id, c.name, c.uri, k.scopes, max(k.updated_at) AS approved_at,
         (SELECT json_group_array(json_object('workspaceId', g.workspace_id, 'areaId', g.area_id, 'access', g.access))
           FROM access_agent_area_grants g WHERE g.user_id = k.user_id AND g.client_id = k.client_id) AS grants
       FROM auth_oauth_consent k JOIN auth_oauth_client c ON c.client_id = k.client_id
       WHERE k.user_id = ? AND ${notAnApp('c.reference_id')}
       GROUP BY k.client_id
       HAVING ?2 IS NULL OR (max(k.updated_at), k.client_id) < (?2, ?3)
       ORDER BY approved_at DESC, k.client_id DESC LIMIT ${AGENT_LIST_LIMIT + 1}`,
    )
    .bind(userId, cursor?.[0] ?? null, cursor?.[1] ?? null)
    .all<{
      client_id: string;
      name: string | null;
      uri: string | null;
      scopes: string;
      approved_at: string;
      grants: string;
    }>();
  const agents = results.slice(0, AGENT_LIST_LIMIT).map((row) => {
    const grants: AgentGrant[] = [];
    const allAreas: Omit<AgentAreaGrant, 'areaId'>[] = [];
    for (const { areaId, ...grant } of JSON.parse(row.grants) as AgentAreaGrant[]) {
      if (areaId === null) allAreas.push(grant);
      else grants.push({ ...grant, projectId: areaId });
    }
    return {
      clientId: row.client_id,
      name: row.name,
      uri: row.uri,
      scopes: JSON.parse(row.scopes) as string[],
      approvedAt: row.approved_at,
      grants,
      ...(allAreas.length === 0 ? {} : { allAreas }),
    };
  });
  const last = agents.at(-1);
  return {
    agents,
    more: results.length > AGENT_LIST_LIMIT,
    ...(last ? { cursor: `${last.approvedAt}/${last.clientId}` } : {}),
  };
}

/**
 * Revokes an agent or a connected app for a person, in one batch: its
 * project grants and the person's consent go, and with them every token and
 * sign-in code it holds for the person (endUnapproved). Its next call is
 * refused, and its next refresh. False when the person had not allowed it.
 */
export async function revokeAgent(db: D1Database, userId: string, clientId: string): Promise<boolean> {
  const [, consents] = await db.batch([
    db.prepare('DELETE FROM access_agent_area_grants WHERE user_id = ? AND client_id = ?').bind(userId, clientId),
    db.prepare('DELETE FROM auth_oauth_consent WHERE user_id = ? AND client_id = ?').bind(userId, clientId),
    ...endUnapproved(db, userId, clientId),
  ]);
  return (consents?.meta.changes ?? 0) > 0;
}

/**
 * Ends what a consent that is gone leaves behind: the access and refresh
 * tokens the client holds for the person, and its sign-in codes not exchanged
 * yet. Without `clientId`, it does so for every client the person no longer
 * allows. Nothing ends while the person allows the client. The verifier
 * refuses such a token anyway; this keeps it from working again once the
 * person allows the client again.
 *
 * The hash of each refresh token goes too, of the used ones as well. Better
 * Auth takes a revoked refresh token that is sent again for a stolen one, and
 * ends every token the client holds for the person: an old device that renews
 * or signs out would end the sign-in allowed after it. A token it does not
 * know, it only refuses.
 */
export function endUnapproved(db: D1Database, userId: string, clientId?: string): D1PreparedStatement[] {
  const person = clientId === undefined ? [userId] : [userId, clientId];
  const now = new Date().toISOString();
  const revokedAt = `?${person.length + 1}`;
  /** Whether the person does not allow `client`, a column or an expression, which is `clientId` when one is given. */
  const notAllowed = (client: string) =>
    `${clientId === undefined ? '' : `${client} = ?2 AND `}NOT EXISTS (
       SELECT 1 FROM auth_oauth_consent k WHERE k.user_id = ?1 AND k.client_id = ${client})`;
  return [
    db
      .prepare(
        `UPDATE auth_oauth_access_token AS t SET revoked = ${revokedAt}
         WHERE t.user_id = ?1 AND t.revoked IS NULL AND ${notAllowed('t.client_id')}`,
      )
      .bind(...person, now),
    db
      .prepare(
        `UPDATE auth_oauth_refresh_token AS t SET revoked = coalesce(t.revoked, ${revokedAt}), token = 'ended ' || t.id
         WHERE t.user_id = ?1 AND t.token <> 'ended ' || t.id AND ${notAllowed('t.client_id')}`,
      )
      .bind(...person, now),
    // Better Auth keeps a code's person and client only in its JSON. CASE, since json_extract fails on a value that is not JSON.
    db
      .prepare(
        `DELETE FROM auth_verification WHERE CASE WHEN json_valid(value) THEN
           value ->> '$.type' = 'authorization_code' AND value ->> '$.userId' = ?1
           AND ${notAllowed("(value ->> '$.query.client_id')")}
         END`,
      )
      .bind(...person),
  ];
}

/**
 * Whether the person still allows the client that Better Auth has just issued
 * this access token to. It never reads the consent while it answers a token
 * request, and it ends a refresh token before it stores the next one, so
 * access that ends in between misses the new tokens. They end here.
 */
export async function stillApproved(db: D1Database, accessToken: string): Promise<boolean> {
  const issued = await db
    .prepare(
      `SELECT t.user_id, t.client_id, EXISTS (SELECT 1 FROM auth_oauth_consent k
         WHERE k.client_id = t.client_id AND k.user_id = t.user_id) AS approved
       FROM auth_oauth_access_token t WHERE t.token = ?`,
    )
    .bind(base64url(await sha256(accessToken)))
    .first<{ user_id: string; client_id: string; approved: number }>();
  if (issued?.approved === 1) return true;
  if (issued) await db.batch(endUnapproved(db, issued.user_id, issued.client_id));
  return false;
}

/** How long the row of a token stays after the token expired. */
const EXPIRED_TOKEN_DAYS = 1;

/** At most this many access tokens, and as many refresh tokens, are removed at a time. */
const EXPIRED_TOKENS_PER_RUN = 5;

/**
 * Removes the rows of access and refresh tokens that expired more than a day
 * ago, a few at a time. It runs each time tokens are issued, which adds one
 * row of each kind, so the tables shrink until only recent rows are left.
 *
 * Ended and used tokens keep their rows until they expire, too: until then
 * Better Auth takes a used refresh token that is sent again for a stolen one,
 * and ends the sign-in. A renewal with an expired token it refuses, with or
 * without its row; only its revocation endpoint still ends the sign-in for a
 * used one that expired, until the row goes. The day after the expiry leaves
 * the row to a renewal that began just before.
 *
 * It looks only at the rows issued first. Tokens of one kind all last equally
 * long, so those expire first, and no index holds expires_at: a search for
 * every expired row would read the whole table. A refresh token goes after
 * its access tokens, which the foreign key would otherwise remove beyond the
 * limit.
 */
export async function removeExpiredTokens(db: D1Database): Promise<void> {
  const before = new Date(Date.now() - EXPIRED_TOKEN_DAYS * 86_400_000).toISOString();
  const first = (table: string) =>
    `rowid IN (SELECT rowid FROM ${table} ORDER BY rowid LIMIT ${EXPIRED_TOKENS_PER_RUN})`;
  await db.batch([
    db
      .prepare(`DELETE FROM auth_oauth_access_token WHERE ${first('auth_oauth_access_token')} AND expires_at < ?`)
      .bind(before),
    db
      .prepare(
        `DELETE FROM auth_oauth_refresh_token WHERE ${first('auth_oauth_refresh_token')} AND expires_at < ?
           AND NOT EXISTS (SELECT 1 FROM auth_oauth_access_token t WHERE t.refresh_id = auth_oauth_refresh_token.id)`,
      )
      .bind(before),
  ]);
}

export interface ServiceCredential {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly revokedAt: string | null;
  readonly grants: readonly ProjectGrant[];
  /** Whether it may read its workspace's whole store for a backup (GET /api/backup). */
  readonly backup: boolean;
  /** Whether it may load rows into its workspace's store while it is empty (POST /api/restore). */
  readonly restore: boolean;
}

/**
 * Makes a credential in a workspace and returns it with its token, which is
 * never shown again. A backup or restore credential may have no project
 * grants: it reaches the workspace's store only through the backup and
 * restore routes.
 */
export async function createServiceCredential(
  db: D1Database,
  input: {
    readonly workspaceId: string;
    readonly name: unknown;
    readonly grants: unknown;
    readonly backup?: unknown;
    readonly restore?: unknown;
    readonly createdBy: string;
    /** The workspace's projects, which every grant must name. */
    readonly areas: readonly ProjectSummary[];
  },
): Promise<ServiceCredential & { readonly token: string }> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!NAME.test(name)) {
    throw new AccessRefused(
      'invalid_request',
      'name is 1 to 64 letters, digits, spaces, dots, dashes or underscores',
      'name',
    );
  }
  // A service's actor is service:<name>, and Ntasks records its own changes as service:Ntasks (NTASKS_ACTOR).
  if (`service:${name}`.toLowerCase() === NTASKS_ACTOR.toLowerCase()) {
    throw new AccessRefused('invalid_request', `name ${name} is the one Ntasks records its own changes under`, 'name');
  }
  for (const choice of ['backup', 'restore'] as const) {
    if (input[choice] !== undefined && typeof input[choice] !== 'boolean') {
      throw new AccessRefused('invalid_request', `${choice} is true or false`, choice);
    }
  }
  const backup = input.backup === true;
  const restore = input.restore === true;
  const noGrants = input.grants === undefined || (Array.isArray(input.grants) && input.grants.length === 0);
  const grants = (backup || restore) && noGrants ? [] : parseGrants(input.grants);
  const areaGrants = assertProjectsExist(input.areas, grants);
  const id = crypto.randomUUID();
  const secret = randomSecret(32);
  const createdAt = new Date().toISOString();
  try {
    await db.batch([
      db
        .prepare(
          'INSERT INTO access_service_credentials (id, workspace_id, name, secret_hash, created_by, created_at, backup, restore) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(
          id,
          input.workspaceId,
          name,
          hex(await sha256(secret)),
          input.createdBy,
          createdAt,
          backup ? 1 : 0,
          restore ? 1 : 0,
        ),
      ...areaGrants.map((grant) =>
        db
          .prepare('INSERT INTO access_service_area_grants (credential_id, area_id, access) VALUES (?, ?, ?)')
          .bind(id, grant.areaId, grant.access),
      ),
    ]);
  } catch (error) {
    // The unique key is the workspace and the name: another workspace may use the same name.
    if (String(error).includes('UNIQUE constraint failed: access_service_credentials.workspace_id')) {
      throw new AccessRefused('name_taken', 'a service credential in this workspace already has this name', 'name');
    }
    throw error;
  }
  return { id, name, createdAt, revokedAt: null, grants, backup, restore, token: serviceToken(id, secret) };
}

/** At most this many service credentials are listed; the limit falls on revoked ones before any live one. */
export const SERVICE_LIST_LIMIT = 200;

/** A workspace's service credentials: the live ones newest first, then the revoked ones newest first. */
export async function listServiceCredentials(db: D1Database, workspaceId: string): Promise<ServiceCredential[]> {
  const { results } = await db
    .prepare(
      `SELECT c.id, c.name, c.created_at, c.revoked_at, c.backup, c.restore,
         (SELECT json_group_array(json_object('projectId', g.area_id, 'access', g.access)) FROM access_service_area_grants g
           WHERE g.credential_id = c.id) AS grants
       FROM access_service_credentials c WHERE c.workspace_id = ?
       ORDER BY c.revoked_at IS NOT NULL, c.created_at DESC LIMIT ${SERVICE_LIST_LIMIT}`,
    )
    .bind(workspaceId)
    .all<{
      id: string;
      name: string;
      created_at: string;
      revoked_at: string | null;
      backup: number;
      restore: number;
      grants: string;
    }>();
  return results.map((row) => ({
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
    grants: JSON.parse(row.grants) as ProjectGrant[],
    backup: row.backup === 1,
    restore: row.restore === 1,
  }));
}

/** Revokes a workspace's credential: its next request is refused. False when
 * the workspace has no such unrevoked credential. */
export async function revokeServiceCredential(db: D1Database, workspaceId: string, id: string): Promise<boolean> {
  const result = await db
    .prepare(
      'UPDATE access_service_credentials SET revoked_at = ? WHERE id = ? AND workspace_id = ? AND revoked_at IS NULL',
    )
    .bind(new Date().toISOString(), id, workspaceId)
    .run();
  return result.meta.changes === 1;
}

/**
 * At most this many agents register in one UTC day, across every Cloudflare
 * location. Each registration writes a handful of rows, so the budget keeps
 * registrations far below the free plan's 100,000 rows written a day.
 */
export const REGISTRATIONS_PER_DAY = 100;

/** The UTC day of `now`, such as 2026-11-06, which registrations are counted under. */
export function registrationDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** How many agents registered on `day`. */
export async function registrationsOn(db: D1Database, day: string): Promise<number> {
  const row = await db
    .prepare('SELECT registrations FROM access_registration_days WHERE day = ?')
    .bind(day)
    .first<{ registrations: number }>();
  return row?.registrations ?? 0;
}

/**
 * Takes one registration from `day`'s budget before the library creates the
 * client, or returns false when the budget is spent. One statement checks
 * and counts, so registrations arriving at once cannot take more than the
 * budget, and a spent budget writes nothing. A taken registration is not
 * given back if the library then refuses it: failed attempts are bounded by
 * the same budget as successful ones.
 */
export async function takeRegistration(db: D1Database, day: string): Promise<boolean> {
  const taken = await db
    .prepare(
      `INSERT INTO access_registration_days (day, registrations) VALUES (?, 1)
       ON CONFLICT (day) DO UPDATE SET registrations = registrations + 1 WHERE registrations < ?
       RETURNING registrations`,
    )
    .bind(day, REGISTRATIONS_PER_DAY)
    .first<{ registrations: number }>();
  return taken !== null;
}
