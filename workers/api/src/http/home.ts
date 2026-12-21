import type { HomePage } from '@ntasks/domain';
import { areaView } from '../area-view.ts';
import { mayReachArea, reachable, SCOPES } from '../auth.ts';
import { reviewLaterOfAsks } from '../review-later.ts';
import { json, queryOf } from './respond.ts';
import type { ReadContext } from './tasks.ts';

export async function homeRoute({ engine, principal, now }: ReadContext, url: URL): Promise<Response> {
  queryOf(url, []);
  const scopes = principal.scopes;
  const canAnswer = scopes.includes(SCOPES.write) && scopes.includes(SCOPES.decide);
  const areas = reachable(principal, await engine.listAreas()).filter((area) => area.disabledAt === null);
  const writable = new Set(
    canAnswer ? areas.filter((area) => mayReachArea(principal, area.id, 'write')).map((area) => area.key) : [],
  );
  const byId = new Map(areas.map((area) => [area.id, area]));
  const data = await engine.home(areas.map((area) => area.id));
  const later = await reviewLaterOfAsks(
    { engine, principal },
    data.asks,
    new Map(areas.map((area) => [area.key, area.id])),
    now(),
  );
  const page: HomePage = {
    ...data,
    asks: data.asks.map((ask) => ({
      ...ask,
      canDecide: writable.has(ask.areaKey),
      reviewLater: later[ask.taskId] ?? null,
    })),
    areas: data.areas.map((area) => {
      const full = byId.get(area.id);
      const links = full === undefined ? null : areaView(full);
      return { ...area, iconUrl: links?.iconUrl ?? null, darkIconUrl: links?.darkIconUrl ?? null };
    }),
    canDecide: writable.size > 0,
    canManageAreas: scopes.includes(SCOPES.manage),
  };
  return json(page);
}
