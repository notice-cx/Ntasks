/**
 * The HTTP routes of delivery and of a project's settings: a repository's
 * signal that pull requests or commits merged or went live, an owner's
 * settings of a project (its name, whether its changes go live by a deploy,
 * whether it takes new tasks, and its website), the icons read from that
 * website, and whether a repository's merges go live. docs/api.md describes
 * them.
 */
import {
  ICON_SCHEMES,
  REPOSITORY_NAME,
  TaskRefused,
  type IconScheme,
  type AreaChange,
  type Repository,
} from '@ntasks/domain';
import { AREAS_PATH, areaView, iconVersion, legacyProjectView } from '../area-view.ts';
import { only, projectArg, refuse } from '../args.ts';
import { movedView, reportDelivery, signalArgs } from '../delivery.ts';
import { areaOf, namedAreaOf } from '../lookup.ts';
import { readAreaIcons, websiteAddress } from '../area-icons.ts';
import { ICON_SECURITY_POLICY } from '../svg-icon.ts';
import { actorOf } from '../task-writes.ts';
import type { ReadContext } from './tasks.ts';
import type { WriteContext } from '../task-writes.ts';
import { HttpRefused, json, queryOf } from './respond.ts';
import { writeOf } from './writes.ts';

/**
 * POST /api/delivery: `{ repository?, stage, pullRequests?, commits?, tasks? }`.
 * Moves the closed tasks it names, in the projects the sender may change,
 * and answers `{ moved: [{ id, stage }] }`. A repeated signal moves nothing.
 * The repository may be left out only when the signal names tasks alone.
 */
export async function deliveryRoute(context: WriteContext, url: URL, request: Request): Promise<Response> {
  const { body } = await writeOf(request, url, 'report_delivery', {});
  only(body, ['repository', 'stage', 'pullRequests', 'commits', 'tasks']);
  const signal = signalArgs(body, { pullRequests: 'pullRequests', commits: 'commits', tasks: 'tasks' });
  return json({ moved: movedView(await reportDelivery(context, signal)) });
}

/**
 * PATCH /api/tasks/projects: `{ projectId, displayName?, deploys?, disabled?,
 * websiteUrl? }`, an owner's settings of a project; it names at least one.
 * A website is read for its icon before anything is written, and `""` or
 * null clears it. Answers the project.
 */
export async function areaSettingsRoute(context: WriteContext, url: URL, request: Request): Promise<Response> {
  const { body } = await writeOf(request, url, 'update_project', {});
  const canonical = url.pathname === AREAS_PATH;
  const nameField = canonical ? 'name' : 'displayName';
  only(body, ['projectId', nameField, 'deploys', 'disabled', 'websiteUrl']);
  const project = await namedAreaOf(context, projectArg(body, 'projectId', 'http'));
  const change: { -readonly [K in keyof AreaChange]: AreaChange[K] } = {};
  const proposedName = body[nameField];
  if (proposedName !== undefined) {
    const name = typeof proposedName === 'string' ? proposedName.trim() : '';
    if (name.length < 1 || name.length > 128 || /[\u0000-\u001f\u007f]/u.test(name))
      throw new HttpRefused(400, 'invalid_request', 'the name is one line of 1 to 128 characters', nameField);
    change.name = name;
  }
  for (const key of ['deploys', 'disabled'] as const) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== 'boolean') refuse(`invalid arguments: ${key} (true or false)`);
    change[key] = body[key];
  }
  if (body.websiteUrl !== undefined) {
    if (body.websiteUrl === null || body.websiteUrl === '') change.website = null;
    else {
      const website = typeof body.websiteUrl === 'string' ? websiteAddress(body.websiteUrl) : null;
      if (website === null)
        throw new HttpRefused(
          400,
          'invalid_request',
          'the website is an http or https address, such as https://example.com',
          'websiteUrl',
        );
      change.website = { url: website, icons: await readAreaIcons(website) };
    }
  }
  if (Object.keys(change).length === 0)
    refuse(`invalid arguments: name at least one of ${nameField}, deploys, disabled and websiteUrl`);
  const area = await context.engine.updateArea(project.id, change);
  return json(canonical ? { area: areaView(area) } : { project: legacyProjectView(area) });
}

/** A repository as GET /api/tasks/repositories lists it. */
function repositoryView(repository: Repository) {
  return { repository: repository.name, mergesLive: repository.mergesLive };
}

/** GET /api/tasks/repositories: `{ repositories: [{ repository, mergesLive }] }`, every repository whose changes moved a task, by name. */
export async function repositoriesRoute(context: ReadContext, url: URL): Promise<Response> {
  queryOf(url, []);
  return json({ repositories: (await context.engine.listRepositories()).map(repositoryView) });
}

/**
 * GET /api/areas/:areaId/repositories: `{ repositories: [{ repository }] }`,
 * the repositories the Area's changes merged or went live in, by name. It
 * needs only read access to the Area, so an app can match the Area to its
 * code, and leaves out `mergesLive`, an owner's setting.
 */
export async function areaRepositoriesRoute(context: ReadContext, url: URL, areaId: string): Promise<Response> {
  queryOf(url, []);
  const area = await areaOf(context, areaId, 'id');
  const repositories = await context.engine.listRepositories(area.id);
  return json({ repositories: repositories.map(({ name }) => ({ repository: name })) });
}

/**
 * PATCH /api/tasks/repositories: `{ repository, mergesLive }`, an owner's
 * setting of whether a merge there is the change going live. Turned on, it
 * moves that repository's tasks at merged to live as well. Answers
 * `{ repository: { repository, mergesLive }, moved: [{ id, stage }] }`.
 */
export async function repositorySettingsRoute(context: WriteContext, url: URL, request: Request): Promise<Response> {
  const { body } = await writeOf(request, url, 'update_repository', {});
  only(body, ['repository', 'mergesLive']);
  if (typeof body.repository !== 'string' || !REPOSITORY_NAME.test(body.repository))
    refuse('invalid arguments: repository (owner/name, such as example/app)');
  if (typeof body.mergesLive !== 'boolean') refuse('invalid arguments: mergesLive (true or false)');
  try {
    const result = await context.engine.setRepository(
      body.repository,
      body.mergesLive,
      actorOf(context.principal, undefined),
    );
    return json({ repository: repositoryView(result.repository), moved: movedView(result.moved) });
  } catch (error) {
    if (!(error instanceof TaskRefused)) throw error;
    if (error.refusal === 'not_found') throw new HttpRefused(404, 'not_found', error.message, 'repository');
    if (error.refusal === 'version_conflict') throw new HttpRefused(503, 'unavailable', error.message);
    throw new HttpRefused(400, 'invalid_request', error.message);
  }
}

/**
 * GET /api/tasks/projects/:projectId/icon: the icon read from the project's
 * website, the light one or with `scheme=dark` the dark one, with the image
 * type its bytes show. An address with the icon's current `v`, as the
 * project list gives it, may be kept as long as a browser likes: a new icon
 * has a new address.
 */
export async function areaIconRoute(context: ReadContext, url: URL, projectId: string): Promise<Response> {
  const { v, scheme = 'light' } = queryOf(url, ['v', 'scheme']);
  if (!(ICON_SCHEMES as readonly string[]).includes(scheme))
    throw new HttpRefused(400, 'invalid_request', `scheme is ${ICON_SCHEMES.join(' or ')}`, 'scheme');
  const project = await namedAreaOf(context, projectId);
  const icon = await context.engine.areaIcon(project.id, scheme as IconScheme);
  if (icon === null) return json({ error: 'not_found', detail: `${project.name} has no icon` }, 404);
  const current = v === iconVersion(icon.readAt);
  return new Response(icon.bytes, {
    headers: {
      'content-type': icon.contentType,
      'cache-control': current ? 'private, max-age=31536000, immutable' : 'private, no-cache',
      'x-content-type-options': 'nosniff',
      'content-security-policy': ICON_SECURITY_POLICY,
    },
  });
}
