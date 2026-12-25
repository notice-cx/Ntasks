import { goalIdOf, isProjectId, type AreaId } from '@ntasks/domain';
import { fixtureSeed } from '@/api/fixture-data';

/** An Area with a missed goal, its Project, a decision that holds one of its tasks, and two recorded results. */
export function planningSeed({ parkedInOpenPhase = false } = {}) {
  const now = Date.now();
  const seed = fixtureSeed(now);
  const root = seed.tasks.find((task) => task.id === 'web-k3m9')!;
  const decision = seed.tasks.find((task) => task.id === 'web-d4x1')!;
  const phase = {
    ...root,
    id: 'web-k3m9.9',
    title: 'Build sign-in',
    parent: root.id,
    status: parkedInOpenPhase ? 'open' : 'closed',
  };
  const independent = {
    ...root,
    id: 'web-timing',
    title: 'Check the timing setup',
    issueType: 'task',
    parent: root.id,
    dependencies: [],
  };
  const waiting = {
    ...independent,
    id: 'web-schedule',
    title: 'Schedule the pilot sessions',
    dependencies: [{ id: decision.id, type: 'blocks' as const, title: null, status: null }],
  };
  decision.parent = root.id;
  const built = { ...seed.tasks.find((task) => task.id === 'web-k3m9.1')!, parent: phase.id };
  const parked = {
    ...independent,
    id: 'web-translate',
    title: 'Translate sign-in',
    parent: phase.id,
    status: 'deferred',
  };
  seed.tasks = [root, decision, phase, built, independent, waiting, ...(parkedInOpenPhase ? [parked] : [])];
  const areaId = seed.projects[0]!.projectId as AreaId;
  if (!isProjectId(root.id)) throw new Error('Expected a Project fixture ID');
  const goalId = goalIdOf('c3333333-0000-4000-8000-000000000001')!;
  const at = new Date(now).toISOString();
  const progress = { done: 1, total: 3, retired: 0 };
  seed.home = {
    planning: {
      web: {
        goal: {
          id: goalId,
          areaId,
          title: 'Make sign-in faster',
          attainment: 'missed',
          createdAt: at,
          updatedAt: at,
          version: 2,
          criterionVersion: 1,
          criterion: {
            comparison: 'lt',
            target: 30,
            unit: 'seconds',
            measure: 'Sign-in time',
            population: 'Pilot testers',
          },
          latestObservation: {
            value: 34,
            unit: 'seconds',
            population: 'Pilot testers',
            actor: 'agent:example',
            source: 'https://example.test/evidence',
            recordedAt: at,
            observedAt: at,
            version: 2,
            criterionVersion: 1,
          },
        },
        project: {
          id: root.id,
          title: root.title,
          status: 'open',
          progress,
          phases: [{ id: phase.id, title: phase.title, status: 'closed', progress: { ...progress, total: 1 } }],
        },
      },
    },
    outcomes: [
      {
        seq: 1,
        taskId: phase.id,
        areaKey: 'web',
        areaName: seed.projects[0]!.displayName,
        title: phase.title,
        actor: 'agent:example',
        model: null,
        at,
        kind: 'closed',
        summary: 'Recorded the results of the build checks.',
        proof: { url: 'https://example.test/build-checks', label: 'Build report' },
      },
      {
        seq: 2,
        taskId: root.id,
        areaKey: 'web',
        areaName: seed.projects[0]!.displayName,
        title: root.title,
        actor: 'agent:example',
        model: null,
        at,
        kind: 'closed',
        deliveryStage: 'live',
        summary: '**Published** the new sign-in page.',
        proof: null,
      },
    ],
  };
  return { seed, goalId, projectId: root.id, decision, independent, waiting, phase };
}
