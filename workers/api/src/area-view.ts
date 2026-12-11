import type { IconScheme, Project as Area } from '@ntasks/domain';

export const AREAS_PATH = '/api/areas';

export const iconVersion = (readAt: string) => readAt.replace(/\D/gu, '');

function iconPath(area: Area, scheme: IconScheme, base: string): string | null {
  const at = scheme === 'dark' ? area.darkIconAt : area.iconAt;
  if (at === null) return null;
  const dark = scheme === 'dark' ? 'scheme=dark&' : '';
  return `${base}/${encodeURIComponent(area.id)}/icon?${dark}v=${iconVersion(at)}`;
}

/** The Area fields HTTP and MCP clients both read. */
export function areaSummary(area: Area) {
  return {
    areaId: area.id,
    key: area.key,
    name: area.name,
    prefix: area.prefix,
    deploys: area.deploys,
    disabled: area.disabledAt !== null,
    websiteUrl: area.websiteUrl,
  };
}

export function areaView(area: Area) {
  return {
    ...areaSummary(area),
    iconUrl: iconPath(area, 'light', AREAS_PATH),
    darkIconUrl: iconPath(area, 'dark', AREAS_PATH),
  };
}

/** The published web contract for long-lived containers, including its original icon URLs. */
export function legacyProjectView(area: Area) {
  const { areaId: projectId, key: logicalKey, name: displayName, ...fields } = areaSummary(area);
  return {
    projectId,
    logicalKey,
    displayName,
    ...fields,
    icon: iconPath(area, 'light', '/api/tasks/projects'),
    darkIcon: iconPath(area, 'dark', '/api/tasks/projects'),
  };
}
