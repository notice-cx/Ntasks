import type { TasksApi, WriteOptions } from './client';
import type {
  AreaEdit,
  AreaServiceCredential,
  MadeAreaServiceCredential,
  NewArea,
  NewAreaServiceCredential,
  ProjectEdit,
  ServiceCredential,
  TaskArea,
  TaskProject,
} from './types';

/** The Area calls a current transport or embedded host may provide. */
export interface AreaCalls {
  areas(signal?: AbortSignal): Promise<readonly TaskArea[]>;
  createArea(area: NewArea, options?: WriteOptions): Promise<void>;
  updateArea(area: string, edit: AreaEdit): Promise<TaskArea>;
  areaIcon(icon: string, signal?: AbortSignal): Promise<Blob>;
  areaServiceCredentials(signal?: AbortSignal): Promise<AreaServiceCredential[]>;
  createAreaServiceCredential(
    input: NewAreaServiceCredential,
    options?: WriteOptions,
  ): Promise<MadeAreaServiceCredential>;
}

/** Translate an older catalog at the boundary, retaining its identity and icon addresses. */
export function areaFromProject({
  projectId,
  logicalKey,
  displayName,
  icon,
  darkIcon,
  ...settings
}: TaskProject): TaskArea {
  return {
    areaId: projectId,
    key: logicalKey,
    name: displayName,
    ...settings,
    ...(icon === undefined ? {} : { iconUrl: icon }),
    ...(darkIcon === undefined ? {} : { darkIconUrl: darkIcon }),
  };
}

export function projectFromArea({ areaId, key, name, iconUrl, darkIconUrl, ...settings }: TaskArea): TaskProject {
  return {
    projectId: areaId,
    logicalKey: key,
    displayName: name,
    ...settings,
    ...(iconUrl === undefined ? {} : { icon: iconUrl }),
    ...(darkIconUrl === undefined ? {} : { darkIcon: darkIconUrl }),
  };
}

export function projectEditOf({ name, ...settings }: AreaEdit): ProjectEdit {
  return { ...settings, ...(name === undefined ? {} : { displayName: name }) };
}

export function areaServiceFromLegacy<T extends ServiceCredential>(
  service: T,
): Omit<T, 'grants'> & Pick<AreaServiceCredential, 'grants'> {
  const { grants, ...rest } = service;
  return { ...rest, grants: grants.map(({ projectId, access }) => ({ areaId: projectId, access })) };
}

export function legacyGrantsOf(grants: NewAreaServiceCredential['grants']): ServiceCredential['grants'] {
  return grants.map(({ areaId, access }) => ({ projectId: areaId, access }));
}

/** Older host-supplied APIs still work through their published project methods. */
export function areaCalls(api: TasksApi): AreaCalls {
  return {
    areas: (signal) => api.areas?.(signal) ?? api.projects(signal).then((projects) => projects.map(areaFromProject)),
    createArea: ({ key, ...area }, options) =>
      api.createArea?.({ key, ...area }, options) ?? api.createProject(area, options),
    updateArea: (area, edit) =>
      api.updateArea?.(area, edit) ?? api.updateProject(area, projectEditOf(edit)).then(areaFromProject),
    areaIcon: (icon, signal) => api.areaIcon?.(icon, signal) ?? api.projectIcon(icon, signal),
    areaServiceCredentials: (signal) =>
      api.areaServiceCredentials?.(signal) ??
      api.serviceCredentials(signal).then((services) => services.map(areaServiceFromLegacy)),
    createAreaServiceCredential: (input, options) =>
      api.createAreaServiceCredential?.(input, options) ??
      api
        .createServiceCredential({ ...input, grants: legacyGrantsOf(input.grants) }, options)
        .then(areaServiceFromLegacy),
  };
}
