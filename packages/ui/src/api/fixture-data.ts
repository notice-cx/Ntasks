/**
 * Invented workspaces, projects and tasks for the fixture API: every kind of
 * task the pages draw, with times relative to `nowMs` so ages read the same
 * on any day. Nothing here describes a real project, person or task.
 */
import type {
  AreaId,
  Goal,
  HomeArea,
  HomeOutcome,
  HomeProject,
  ProjectId,
  Rule,
  TaskContinuation,
} from '@ntasks/domain';
import type {
  ConnectedAgent,
  ConnectedApp,
  DetectedDeploy,
  GitHubInstallation,
  LiveTask,
  ServiceCredential,
  TaskActor,
  TaskComment,
  TaskField,
  TaskProject,
  Workspace,
  WorkspaceInvitation,
  WorkspaceMember,
} from './types';

export interface FixtureTask extends LiveTask {
  /** The project's key. */
  project: string;
  continuation?: TaskContinuation;
}

export interface FixtureSeed {
  projects: TaskProject[];
  tasks: FixtureTask[];
  comments: Map<string, TaskComment[]>;
  /** Each project's custom fields, by the project's key, in the order they were defined. */
  fields: Map<string, TaskField[]>;
  /** Each former id of a task moved to another project, and the id it has now; none when left out. */
  aliases?: Map<string, string>;
  /** The repositories whose merges go live; none when left out. */
  mergesLive?: Set<string>;
  /** Shared rules supplied to the fixture app. */
  rules?: Rule[];
  /** Planning and recorded outcomes supplied for a workspace's Home fixture. */
  home?: {
    readonly planning?: Readonly<Record<string, Pick<HomeArea, 'goal' | 'project'>>>;
    readonly outcomes?: readonly HomeOutcome[];
  };
}

/** A workspace with what it holds: its projects and tasks, its members and its pending invitations. */
export interface FixtureWorkspace extends Workspace {
  seed: FixtureSeed;
  members: WorkspaceMember[];
  invitations: WorkspaceInvitation[];
  /** Its connected apps; none when left out. */
  apps?: ConnectedApp[];
  /** Its service credentials, revoked ones included; none when left out. */
  services?: ServiceCredential[];
  /** Its GitHub webhook, with the secret the Worker would keep encrypted; none when left out. */
  github?: { secret: string; deployChecks: string[]; updatedAt: string };
  /** Its GitHub App, where it is installed and the deploy checks deliveries showed; none when left out. */
  githubApp?: {
    slug: string;
    createdAt: string;
    installations: GitHubInstallation[];
    detected: DetectedDeploy[];
  };
}

/** A workspace with no projects. */
export function emptySeed(): FixtureSeed {
  return { projects: [], tasks: [], comments: new Map(), fields: new Map(), aliases: new Map() };
}

/** Who the fixture API records as the sender of every change. */
export const FIXTURE_ACTOR = 'Example Owner';

/** The two agents, as the API records them, and the names a read gives them. */
const CLAUDE = 'agent:claude';
const CODEX = 'agent:codex';
const MODELS: Readonly<Record<string, string>> = { [CLAUDE]: 'claude-example', [CODEX]: 'codex-example' };
export const FIXTURE_ACTORS: readonly TaskActor[] = [
  { principalId: CLAUDE, displayName: 'Claude' },
  { principalId: CODEX, displayName: 'Codex' },
];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** An open task, filed by Claude six days before `nowMs`, with `fields` set over it. */
function taskAt(nowMs: number) {
  const at = (ago: number) => new Date(nowMs - ago).toISOString();
  return (project: string, id: string, title: string, fields: Partial<LiveTask> = {}): FixtureTask => ({
    project,
    id,
    title,
    status: 'open',
    priority: 2,
    issueType: 'task',
    assignee: null,
    updatedAt: at(2 * DAY),
    closedAt: null,
    createdAt: at(6 * DAY),
    parent: null,
    deferUntil: null,
    choices: null,
    choice: null,
    resolution: null,
    duplicateOf: null,
    description: '',
    acceptance: '',
    labels: [],
    ready: false,
    dependencies: [],
    comments: 0,
    metadata: {},
    filedBy: CLAUDE,
    filedModel: MODELS[CLAUDE],
    startedAt: null,
    closeReason: null,
    awaitType: null,
    ...fields,
  });
}

/**
 * Earlier work for the burn-down: `count` tasks of `project`, each closed
 * between 8 and `oldest` days before `nowMs`, so no board, which shows the
 * last week's closes, lists them. Each lived up to a month, less for the
 * latest, so the open count falls toward today's open tasks. One in eight
 * closed without being done.
 */
function history(nowMs: number, project: string, count: number, oldest: number): FixtureTask[] {
  const task = taskAt(nowMs);
  const at = (ago: number) => new Date(nowMs - ago).toISOString();
  const others = ['duplicate', 'wont-do', 'no-longer-needed'] as const;
  return Array.from({ length: count }, (_, k) => {
    // Spread over the days by multiplying with primes, so the history is the same on every run.
    const closedAgo = 8 * DAY + (((k * 7919 + 11) % 1000) / 1000) * (oldest - 8) * DAY + ((k * 37) % 24) * HOUR;
    const lived = Math.min(30 * (((k * 104729 + 11) % 997) / 997), 0.9 * (closedAgo / DAY - 8)) * DAY + 8 * HOUR;
    return task(project, `${project}-h${k + 1}`, `Earlier task ${k + 1}`, {
      status: 'closed',
      createdAt: at(closedAgo + lived),
      updatedAt: at(closedAgo),
      closedAt: at(closedAgo),
      closeReason: 'Finished.',
      resolution: k % 8 === 3 ? others[k % 3]! : 'done',
    });
  });
}

/**
 * Work logged as it starts, for the burn-down: `count` tasks of `project`
 * created and closed as done within one to four hours, each closed between 8
 * and `oldest` days before `nowMs`, as agents file the work they are about to
 * do. Like `history`, no board lists them.
 */
function loggedHistory(nowMs: number, project: string, count: number, oldest: number): FixtureTask[] {
  const task = taskAt(nowMs);
  const at = (ago: number) => new Date(nowMs - ago).toISOString();
  return Array.from({ length: count }, (_, k) => {
    const closedAgo = 8 * DAY + (((k * 6151 + 7) % 1000) / 1000) * (oldest - 8) * DAY;
    const lived = (1 + ((k * 13) % 4)) * HOUR;
    return task(project, `${project}-l${k + 1}`, `Logged task ${k + 1}`, {
      status: 'closed',
      createdAt: at(closedAgo + lived),
      updatedAt: at(closedAgo),
      closedAt: at(closedAgo),
      closeReason: 'Finished.',
      resolution: 'done',
    });
  });
}

export function fixtureSeed(nowMs: number, planning = false): FixtureSeed {
  const at = (ago: number) => new Date(nowMs - ago).toISOString();
  const day = (ahead: number) => new Date(nowMs + ahead * DAY).toISOString().slice(0, 10);
  const base = taskAt(nowMs);

  const closed = (ago: number, by: string, reason: string, fields: Partial<LiveTask> = {}): Partial<LiveTask> => ({
    status: 'closed',
    closedAt: at(ago),
    updatedAt: at(ago),
    closeReason: reason,
    resolution: 'done',
    metadata: {
      noticeos_closed_by: by,
      ...(MODELS[by] === undefined ? {} : { noticeos_closed_model: MODELS[by] }),
      noticeos_closed_at: at(ago),
    },
    ...fields,
  });

  const tasks: FixtureTask[] = [
    base('web', 'web-k3m9', 'Ship the new sign-in page', {
      issueType: 'epic',
      priority: 1,
      description:
        'One in five visitors leaves the sign-in form before reaching their account. Returning visitors should be able to get back to their dashboard with the email address they already use, including when they use a keyboard or screen reader.\n\nThe rollout covers web sign-in on phones and desktops. New accounts and password recovery keep their existing flows.',
      design: 'One form, two steps: the email address first, then the way to sign in.',
      createdAt: at(12 * DAY),
    }),
    base('web', 'web-k3m9.1', 'Draw the sign-in form', {
      parent: 'web-k3m9',
      ...closed(2 * DAY, CLAUDE, 'Landed in 1a2b3c4: the form renders its fields and errors.', {
        delivery: {
          stage: 'built',
          commit: '1a2b3c4',
          pullRequest: 'https://github.com/example/web/pull/42',
          mergeCommit: null,
          builtAt: at(2 * DAY),
          mergedAt: null,
          liveAt: null,
        },
      }),
      acceptance:
        '- [x] The form shows email and password fields\n- [x] A wrong password shows its error under the field',
    }),
    base('web', 'web-k3m9.2', 'Check the sign-in form with a screen reader', {
      parent: 'web-k3m9',
      status: 'in_progress',
      priority: 1,
      assignee: CODEX,
      for: 'a11y-check-1',
      work: {
        branch: 'codex/sign-in-a11y',
        pr: 'https://github.example.com/example/web/pull/42',
        next: 'Announce the password error to screen readers',
        touches: ['src/pages/sign-in/fields.ts'],
      },
      lastActivityAt: at(12 * 60_000),
      startedAt: at(3 * HOUR),
      updatedAt: at(40 * 60_000),
      metadata: { noticeos_claimed_model: MODELS[CODEX] },
      description: 'Walk the form with the keyboard and a screen reader, and fix what they cannot reach.',
      acceptance:
        '- [x] Every field is reachable with Tab\n- [ ] Every error is announced\n- [ ] The submit button names what it does',
      notes: 'Tab order fixed. The error under the password field is not announced yet.',
      estimateMinutes: 90,
      dueAt: at(-2 * DAY),
      externalLinks: [
        {
          url: 'https://github.example.com/example/web/pull/42',
          title: 'Fix the tab order on the sign-in form',
          kind: 'pull-request',
        },
      ],
      fields: {
        area: 'Accessibility',
        story_points: 3,
        platforms: ['Web', 'iOS'],
        customer_facing: true,
        sprint: 'Sprint 14',
      },
      comments: 1,
    }),
    base('web', 'web-k3m9.3', 'Send the new sign-in page to every visitor', {
      parent: 'web-k3m9',
      priority: 1,
      dependencies: [
        { id: 'web-k3m9.2', type: 'blocks', title: null, status: null },
        { id: 'web-g7p2', type: 'blocks', title: null, status: null },
      ],
      description: 'Switch the route to the new page once the checks pass and the release is approved.',
      acceptance: '- [ ] /sign-in serves the new page\n- [ ] The old page redirects to it',
    }),
    base('web', 'web-k3m9.4', 'Remove the old sign-in page', {
      parent: 'web-k3m9',
      priority: 3,
      dependencies: [
        { id: 'web-k3m9.3', type: 'blocks', title: null, status: null },
        { id: 'web-h1z8', type: 'related', title: null, status: null },
      ],
      // The landing page it was to go with was dropped after this task last changed.
      reliesOnDropped: [{ id: 'web-h1z8', title: 'Remove the old landing page', resolution: 'no-longer-needed' }],
    }),
    base('web', 'web-g7p2', 'Approve sending the new sign-in page to every visitor', {
      issueType: 'gate',
      awaitType: 'human',
      priority: 1,
      ready: true,
      createdAt: at(26 * HOUR),
      updatedAt: at(26 * HOUR),
      description: [
        'Action: Switch /sign-in to the new page for every visitor.',
        'Environment: Production, app.example.com.',
        'Scope: The /sign-in route only. The old page stays in the code, so rolling back is one revert.',
        'Verification: Sign in with a test account, then check that a wrong password shows its error.',
      ].join('\n'),
      // The pull request this approval gates: approving it turns on the pull request's auto-merge.
      externalLinks: [
        {
          url: 'https://github.com/example/web/pull/57',
          title: 'Send every visitor to the new sign-in page',
          kind: 'pull-request',
        },
      ],
    }),
    // An approval an agent recorded for a person, which the person can still dispute.
    base('web', 'web-r2v9', 'Approve turning on the new sign-in page for staff', {
      issueType: 'gate',
      awaitType: 'human',
      priority: 1,
      createdAt: at(2 * DAY),
      description: [
        'Action: Turn on the new sign-in page for staff accounts.',
        'Environment: Production, app.example.com.',
        'Scope: Accounts on example.com only.',
        'Verification: A staff member signs in with an email link.',
      ].join('\n'),
      ...closed(3 * HOUR, CLAUDE, 'Approved', {
        answer: {
          option: 'approve',
          quote: 'Yes, turn it on for staff today.',
          source: 'a Claude Code session',
          recordedBy: CLAUDE,
          relayed: true,
          proposalVersion: 'a1b2c3d4',
          at: at(3 * HOUR),
          disputedBy: null,
        },
      }),
    }),
    base('web', 'web-d4x1', 'Choose the sign-in methods the page offers', {
      issueType: 'decision',
      priority: 1,
      labels: ['human'],
      ready: true,
      createdAt: at(3 * DAY),
      updatedAt: at(3 * DAY),
      description:
        'The new form can offer an email link, a password, or both. Each method we keep is one more path to test and support.',
      choices: {
        question: 'Which sign-in methods should the page offer?',
        options: [
          {
            key: 'a',
            label: 'Email link only',
            detail: 'One path to test. People without email access on this device wait for the link.',
            recommended: true,
          },
          { key: 'b', label: 'Email link and password', detail: 'Two paths to test and support.' },
          { key: 'c', label: 'Password only', detail: 'The current behaviour.' },
        ],
      },
      comments: 1,
    }),
    base('web', 'web-q8n5', 'Confirm the support address on the error page', {
      issueType: 'decision',
      priority: 2,
      labels: ['human', 'copy'],
      ready: true,
      createdAt: at(5 * DAY),
      updatedAt: at(5 * DAY),
      description: 'The error page tells people to write to support. Which address should it name?',
    }),
    base('web', 'web-b2r6', 'Fix the broken reset link in the welcome email', {
      issueType: 'bug',
      priority: 0,
      ready: true,
      updatedAt: at(9 * HOUR),
      description: [
        'The reset link in the welcome email opens a page that says the link expired, even when it is new. It started after web-k3m9.1 moved the sign-in routes.',
        '',
        '## Steps to Reproduce',
        '1. Sign up with a new address.',
        '2. Open the welcome email and press **Reset password**.',
        '',
        '## Cause',
        'The email still builds the link from the old host:',
        '',
        '```ts',
        "const resetUrl = new URL('/reset', 'https://old.example.com');",
        "resetUrl.searchParams.set('token', token);",
        '```',
        '',
        '- The token is valid; only the host is wrong.',
        '- Links sent before the move still expire after an hour.',
      ].join('\n'),
      acceptance: '- [ ] A new reset link opens the reset form\n- [ ] A test covers a link younger than an hour',
      estimateMinutes: 45,
      fields: { area: 'Email', story_points: 2, customer_facing: true },
    }),
    base('web', 'web-t5w3', 'Rename the Settings tab to Account', {
      priority: 3,
      labels: ['copy'],
      ready: true,
    }),
    base('web', 'web-w6n2', 'Measure how long the sign-in page takes to load', {
      status: 'in_progress',
      assignee: CLAUDE,
      work: { branch: 'claude/sign-in-timing', next: 'Compare the load on a slow phone' },
      lastActivityAt: at(3 * DAY),
      startedAt: at(4 * DAY),
      updatedAt: at(3 * DAY),
      metadata: { noticeos_claimed_model: MODELS[CLAUDE] },
    }),
    base('web', 'web-p9c4', 'Review how the fonts load', {
      priority: 3,
      status: 'deferred',
      deferUntil: day(5),
    }),
    base('web', 'web-j6y4', 'Show the password rules under the field', {
      ...closed(28 * HOUR, CODEX, 'Live with 7a8b9c0: the rules show under the password field.', {
        delivery: {
          stage: 'live',
          commit: '7a8b9c0',
          pullRequest: 'https://github.com/example/web/pull/39',
          mergeCommit: '7a8b9c0',
          builtAt: at(3 * DAY),
          mergedAt: at(2 * DAY),
          liveAt: at(28 * HOUR),
        },
      }),
    }),
    base('web', 'web-h1z8', 'Remove the old landing page', {
      priority: 3,
      ...closed(1 * DAY, FIXTURE_ACTOR, 'The new home page replaced it.', { resolution: 'no-longer-needed' }),
    }),

    base('docs', 'docs-m2v7', 'Write the guide to claiming a task', {
      ready: true,
      description: 'A short guide: what a claim is, how to take one, and how to hand one back.',
      acceptance: '- [ ] The guide shows one claim from start to close',
    }),
    base('docs', 'docs-n6j1', 'Explain approvals on the concepts page', {
      status: 'in_progress',
      assignee: FIXTURE_ACTOR,
      lastActivityAt: at(5 * HOUR),
      startedAt: at(1 * DAY),
      updatedAt: at(5 * HOUR),
    }),
    base('docs', 'docs-r4s9', 'Choose where the API reference lives', {
      issueType: 'decision',
      priority: 2,
      labels: ['human'],
      ready: true,
      createdAt: at(9 * DAY),
      updatedAt: at(9 * DAY),
      choices: {
        question: 'Where should the API reference live?',
        options: [
          {
            key: 'a',
            label: "In the repository's docs folder",
            detail: 'Reviewed with the code that changes it.',
            recommended: true,
          },
          { key: 'b', label: 'In a separate docs project', detail: 'Easier to search; needs its own deploy.' },
        ],
      },
    }),
    // The work docs-r4s9's answer releases.
    base('docs', 'docs-k8f2', 'Write the API reference', {
      dependencies: [{ id: 'docs-r4s9', type: 'blocks', title: null, status: null }],
      description: 'Write the reference for every endpoint, in the place docs-r4s9 chooses.',
      acceptance: '- [ ] Every endpoint has its page\n- [ ] Each page shows one request and its answer',
      estimateMinutes: 180,
    }),
    base('docs', 'docs-w8e3', 'Publish the guide on docs.example.com', {
      status: 'blocked',
      priority: 2,
      description: 'Waiting on the credentials for the documentation host.',
    }),
    base('docs', 'docs-y5u2', 'Fix the broken links in the README', {
      ...closed(3 * DAY, CLAUDE, 'Fixed in 9f8e7d6: every link now opens its page.', {
        delivery: {
          stage: 'merged',
          commit: '9f8e7d6',
          pullRequest: null,
          mergeCommit: '9f8e7d6',
          repository: 'example/docs',
          builtAt: at(3 * DAY),
          mergedAt: at(3 * DAY - HOUR),
          liveAt: null,
        },
      }),
    }),
    // Closed as done with nothing that shows the work.
    base('docs', 'docs-p3t6', 'Update the screenshots in the setup guide', {
      ...closed(6 * HOUR, CODEX, 'Updated the screenshots.', { proof: 'none' }),
    }),
  ];

  tasks.push(
    ...history(nowMs, 'web', 170, 54),
    ...history(nowMs, 'docs', 40, 21),
    ...loggedHistory(nowMs, 'web', 140, 54),
    ...loggedHistory(nowMs, 'docs', 20, 21),
  );

  const comments = new Map<string, TaskComment[]>([
    [
      'web-k3m9',
      [
        {
          id: 'c3',
          author: CLAUDE,
          text: 'Both steps of the form import their fields from `src/pages/sign-in/fields.ts`; change them there.',
          createdAt: at(2 * DAY),
          pinned: true,
        },
      ],
    ],
    [
      'web-k3m9.2',
      [
        {
          id: 'c1',
          author: CODEX,
          text: 'Started with the keyboard order. Tab skips the **submit** button; fixing that first.',
          createdAt: at(2 * HOUR),
        },
      ],
    ],
    [
      'web-d4x1',
      [
        {
          id: 'c2',
          author: CLAUDE,
          text: 'Support answered 31 password questions last month and 2 about email links.',
          createdAt: at(2 * DAY),
        },
      ],
    ],
  ]);

  const projects: TaskProject[] = [
    {
      projectId: 'p-web',
      logicalKey: 'web',
      displayName: 'Example web app',
      prefix: 'web',
      deploys: true,
      disabled: false,
      websiteUrl: 'https://web.example.com/',
      icon: fixtureIconPath('p-web'),
      darkIcon: fixtureIconPath('p-web', 1, 'dark'),
    },
    {
      projectId: 'p-docs',
      logicalKey: 'docs',
      displayName: 'Example docs',
      prefix: 'docs',
      deploys: false,
      disabled: false,
      websiteUrl: null,
      icon: null,
      darkIcon: null,
    },
  ];

  // One field of every type, and one retired, whose values tasks keep.
  const field = (key: string, name: string, type: string, options: string[] | null = null): TaskField => ({
    key,
    name,
    type,
    options,
    createdAt: at(30 * DAY),
    retiredAt: null,
  });
  const fields = new Map<string, TaskField[]>([
    [
      'web',
      [
        { ...field('sprint', 'Sprint', 'text'), retiredAt: at(10 * DAY) },
        field('area', 'Product area', 'single-choice', ['Accessibility', 'Email', 'Sign-in', 'Performance']),
        field('story_points', 'Points', 'number'),
        field('platforms', 'Platforms', 'multiple-choice', ['Web', 'iOS', 'Android']),
        field('release_date', 'Release date', 'date'),
        field('spec', 'Spec', 'url'),
        field('customer_facing', 'Customer facing', 'yes-no'),
        field('team', 'Team', 'text'),
      ],
    ],
    ['docs', []],
  ]);

  if (planning) {
    // Keep the guide's completed phase on the Project without adding old work to the board.
    const phase = base('web', 'web-k3m9.5', 'Prepare pilot accounts', {
      issueType: 'epic',
      parent: 'web-k3m9',
      createdAt: at(11 * DAY),
      ...closed(9 * DAY, CLAUDE, 'The pilot accounts are ready.'),
    });
    tasks.push(
      phase,
      base('web', 'web-k3m9.5.1', 'Verify the pilot accounts can sign in', {
        parent: phase.id,
        createdAt: at(11 * DAY),
        ...closed(9 * DAY, CLAUDE, 'Signed in with both pilot accounts.', {
          closeLink: 'https://example.com/sign-in/pilot-accounts',
        }),
      }),
    );
    const root = tasks.find(({ id }) => id === 'web-k3m9')!;
    const criterion = {
      measure: 'Median sign-in time',
      population: 'Returning testers',
      unit: 'seconds',
      comparison: 'lt',
      target: 30,
    } as const;
    const goal: Goal = {
      id: 'f6b3dddd-adfb-4279-bf26-dd001a493c23' as Goal['id'],
      areaId: projects[0]!.projectId as Goal['areaId'],
      title: 'Help returning testers sign in faster',
      criterion,
      criterionVersion: 1,
      version: 2,
      attainment: 'missed',
      createdAt: at(12 * DAY),
      updatedAt: at(DAY),
      latestObservation: {
        version: 2,
        criterionVersion: 1,
        value: 34,
        population: criterion.population,
        unit: criterion.unit,
        source: 'https://example.com/sign-in/pilot-baseline',
        actor: CLAUDE,
        observedAt: at(DAY),
        recordedAt: at(DAY),
      },
    };
    const project: HomeProject = {
      id: root.id as ProjectId,
      title: root.title,
      status: 'open',
      progress: { done: 2, total: 5, retired: 0, inProgress: 1, blocked: 2 },
      phases: [{ id: phase.id, title: phase.title, status: 'closed', progress: { done: 1, total: 1, retired: 0 } }],
    };
    const outcomes = tasks.flatMap((task, seq): HomeOutcome[] => {
      const delivery = task.delivery;
      const actor = task.metadata?.noticeos_closed_by;
      if (!task.closedAt || (delivery?.stage !== 'merged' && delivery?.stage !== 'live') || typeof actor !== 'string')
        return [];
      const area = projects.find((area) => area.logicalKey === task.project)!;
      return [
        {
          seq,
          taskId: task.id,
          title: task.title,
          areaKey: task.project,
          areaName: area.displayName,
          actor,
          model: null,
          at: task.closedAt,
          kind: 'closed',
          deliveryStage: delivery.stage,
          summary: null,
          proof: delivery.pullRequest ? { url: delivery.pullRequest, label: 'Pull request' } : null,
        },
      ];
    });
    return {
      projects,
      tasks,
      comments,
      fields,
      aliases: new Map(),
      home: { planning: { web: { goal, project } }, outcomes },
    };
  }
  return { projects, tasks, comments, fields, aliases: new Map() };
}

export const HANDOFF_TASK = 'web-f8k2';

/** The workspace shared by the development app, screenshots and public demo. */
export function sampleWorkspace() {
  const now = Date.now();
  const seed = fixtureSeed(now, true);
  const reviewed = fixtureRule(now);
  seed.rules = [reviewed.rule];
  const task = taskAt(now);
  const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const commit = 'a745b98a2176b29a04e53b67b50f4c8be6a052bf';
  const checker = { by: 'service:Link checker', result: 'passed', commit, at: minutesAgo(32) } as const;
  const decision = { id: 'web-d4x1', type: 'blocks', title: null, status: null } as const;
  seed.tasks.push(
    reviewed.task,
    task('web', 'web-p3s8', 'Update the sign-in form', { dependencies: [decision] }),
    task('web', 'web-y7m4', 'Write the sign-in guide', { dependencies: [decision] }),
    {
      ...task('web', HANDOFF_TASK, 'Check the three footer links', {
        status: 'in_progress',
        assignee: CODEX,
        createdAt: minutesAgo(45),
        startedAt: minutesAgo(8),
        lastActivityAt: minutesAgo(2),
        updatedAt: minutesAgo(2),
        metadata: { noticeos_claimed_model: MODELS[CODEX] },
        acceptance:
          '- [ ] Help opens the guide\n- [ ] Pricing opens the plans\n- [ ] Account opens the signed-in visitor’s profile',
      }),
      continuation: {
        previous: {
          holder: CLAUDE,
          at: minutesAgo(30),
          work: { commit, next: 'Check that Account opens your profile when signed in. Help and Pricing passed.' },
        },
        verification: {
          id: 'footer-links',
          serviceId: 'link-checker',
          definition: 'Footer link destinations',
          required: [1, 2, 3],
          commit,
          pr: null,
          results: [
            { ...checker, number: 1, evidence: 'Help opened /guide.' },
            { ...checker, number: 2, evidence: 'Pricing opened /plans.' },
          ],
        },
      },
    },
  );
  seed.comments.set(HANDOFF_TASK, [
    {
      id: 'footer-fix',
      author: CLAUDE,
      createdAt: minutesAgo(30),
      text: `I fixed all three links in \`${commit.slice(0, 10)}\`. The checker needs a signed-in session for **Account**.`,
    },
    {
      id: 'footer-resume',
      author: CODEX,
      createdAt: minutesAgo(2),
      text: 'I picked up Claude’s commit and signed in. I started the check for **Account** only.',
    },
  ]);
  return seed;
}

/** Who signs in to the fixture API, as a member of a workspace. */
export const FIXTURE_USER: WorkspaceMember = {
  userId: 'u-example-owner',
  name: FIXTURE_ACTOR,
  githubLogin: 'example-owner',
  role: 'owner',
};

/** One reviewed rule and its ordinary task, for viewing the Rules page in the fixture app. */
export function fixtureRule(nowMs: number): { rule: Rule; task: FixtureTask } {
  const instruction =
    'Ask me before running a migration on the live subscriptions database, including migrations that run on merge.';
  const summary = [
    '## Why\nThe renewals job reads D1 when it schedules annual subscription charges. A migration can skip a renewal or schedule it twice.',
    '## Purpose\nGive the owner the migration plan and proof that renewal dates survive before any live database change.',
    '## Scope\nThe live `subscriptions` D1 database and merges that apply its migrations. Local databases and generated migration files can be tested without approval.',
    '## Execution\n1. Apply the migration to the local D1 fixture.\n2. Check that annual renewal dates and the renewal queue match before and after.\n3. Request approval with the migration, test results, expected impact and recovery plan.',
  ].join('\n\n');
  const evidence = 'Checked the deploy workflow and the D1 binding for the renewals job.';
  const at = new Date(nowMs - DAY).toISOString();
  const draftedAt = new Date(nowMs - 2 * DAY).toISOString();
  const taskId = 'web-r6n2';
  const areaId = 'p-web' as AreaId;
  const rule: Rule = {
    id: 'rule-1',
    version: 2,
    status: 'active',
    instruction,
    taskId,
    action: 'database_migration',
    effect: 'ask',
    areaIds: [areaId],
    updatedAt: at,
    author: FIXTURE_ACTOR,
    reviewer: CODEX,
    summary,
    evidence,
    adaptations: [
      {
        areaId,
        details:
          'Run `pnpm exec wrangler d1 migrations apply subscriptions --local` on the fixture. Compare the renewal queue and due dates before and after, including February 29.',
      },
    ],
    history: [
      {
        version: 2,
        kind: 'blocked',
        areaId,
        actor: 'service:Release checks',
        at: new Date(nowMs - 60 * 60 * 1000).toISOString(),
        detail: 'Held the subscriptions migration on pull request 42 until the owner approves it.',
      },
      { version: 2, kind: 'activated', at, actor: CODEX, detail: 'Reviewed 1 Area.' },
      {
        version: 2,
        kind: 'draft',
        at: draftedAt,
        actor: FIXTURE_ACTOR,
        detail: 'Extended the rule to cover migrations that run on merge.',
      },
      {
        version: 1,
        kind: 'activated',
        at: new Date(nowMs - 8 * DAY).toISOString(),
        actor: CODEX,
        detail: 'Reviewed 1 Area.',
        definition: {
          instruction: 'Ask before changing the live subscriptions database manually.',
          areaIds: [areaId],
          action: 'database_migration',
          effect: 'ask',
          summary: [
            '## Why\nA missed renewal interrupts a subscription.',
            '## Purpose\nKeep renewal dates intact.',
            '## Scope\nManual changes to the live subscriptions database.',
            '## Execution\nCompare renewal dates locally and request approval on web-r6n2 before applying the change.',
          ].join('\n\n'),
        },
      },
    ],
  };
  const task = taskAt(nowMs)('web', taskId, 'Review rule: Database migrations', {
    status: 'closed',
    description: summary,
    closeReason: evidence,
    closedAt: at,
    updatedAt: at,
    resolution: 'done',
    ready: false,
    createdAt: draftedAt,
    filedBy: FIXTURE_ACTOR,
    metadata: { ruleId: rule.id },
  });
  return { rule, task };
}

/**
 * The workspaces the fixture API's sign-in reaches: Example, which it owns,
 * with `seed`'s projects (by default `fixtureSeed`'s), two other members and
 * an invitation; and Example Labs, where it is a member, with one project.
 */
export function fixtureWorkspaces(nowMs: number, seed: FixtureSeed = fixtureSeed(nowMs)): FixtureWorkspace[] {
  const at = (ago: number) => new Date(nowMs - ago).toISOString();
  const task = taskAt(nowMs);
  const labs: FixtureSeed = {
    projects: [{ projectId: 'p-lab', logicalKey: 'lab', displayName: 'Example research', prefix: 'lab' }],
    tasks: [
      task('lab', 'lab-r2k8', 'Compare search ranking on the sample queries', { ready: true, priority: 1 }),
      task('lab', 'lab-t5w1', 'Write up the indexing benchmark', {
        status: 'in_progress',
        assignee: CLAUDE,
        startedAt: at(3 * HOUR),
        updatedAt: at(HOUR),
      }),
    ],
    comments: new Map(),
    fields: new Map([['lab', []]]),
  };
  return [
    {
      workspaceId: '0f6c2a52-6d1e-4c39-9a57-2f1b8e4d7a10',
      name: 'Example',
      role: 'owner',
      seed,
      members: [
        FIXTURE_USER,
        { userId: 'u-example-member', name: 'Example Member', githubLogin: 'example-member', role: 'member' },
        { userId: 'u-example-lead', name: 'Example Lead', githubLogin: 'example-lead', role: 'owner' },
      ],
      invitations: [
        { invitationId: 'i-example-invitee', githubLogin: 'example-invitee', role: 'member', createdAt: at(2 * DAY) },
      ],
      apps: [
        {
          clientId: 'c-example-tower',
          name: 'Example Tower',
          redirectUris: ['https://tower.example.com/tasks/signed-in'],
          createdAt: at(5 * DAY),
          connectedAt: at(DAY),
        },
      ],
    },
    {
      workspaceId: '5b3e9d84-1c27-4f60-8e2a-7c4d1a9b6e35',
      name: 'Example Labs',
      role: 'member',
      seed: labs,
      members: [
        { userId: 'u-example-lead', name: 'Example Lead', githubLogin: 'example-lead', role: 'owner' },
        { ...FIXTURE_USER, role: 'member' },
      ],
      invitations: [],
    },
  ];
}

/**
 * The agents the fixture API's sign-in allowed: one that changes every Area
 * of Example, one that changes a single Area there and reads all of Example
 * Labs, and one that only reads.
 */
export function fixtureAgents(nowMs: number): ConnectedAgent[] {
  const at = (ago: number) => new Date(nowMs - ago).toISOString();
  const example = '0f6c2a52-6d1e-4c39-9a57-2f1b8e4d7a10';
  const labs = '5b3e9d84-1c27-4f60-8e2a-7c4d1a9b6e35';
  return [
    {
      clientId: 'c-example-claude',
      name: 'Claude Code',
      approvedAt: at(3 * HOUR),
      reach: [{ workspaceId: example, access: 'write', areaIds: null }],
    },
    {
      clientId: 'c-example-codex',
      name: 'Codex',
      approvedAt: at(6 * DAY),
      reach: [
        { workspaceId: example, access: 'write', areaIds: ['p-web'] },
        { workspaceId: labs, access: 'read', areaIds: null },
      ],
    },
    {
      clientId: 'c-example-reporter',
      name: 'Example Reporter',
      approvedAt: at(40 * DAY),
      reach: [{ workspaceId: example, access: 'read', areaIds: ['p-web', 'p-docs'] }],
    },
  ];
}

/** The icon every invented website under example.com serves: an invented mark, 64 px square. */
export const FIXTURE_ICON_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAADCklEQVR42uWbiVLbMBCG/XTNQUJCIJBwn+ldetGXTpzDgbbQZlSvLFsQHMtaSW7M7sz/AN83QbteCc/LWYubClvcVNnie5X9hXyryXyF1NmfLyKfN6JcR3m4brCHTyIfm1E+NNk9zya7fy/yrsXz+63Im7bM6y32CzIQueok+Xm5HeVC5HyHebZq8QPAywUPuTuDdJkZeMnheU6jkIa/O9llt2FIw98eQ/YYaXieoxUSqMBD5oc99uJOex34ZwKowc8PIH1W2iHHBnwigCr8fL/PgjAeZfigvx8KIAzPBVCGD3ogoGB4VRUJH/QOHglwCI8t1/DBXizAEbytcgU/4wIcwLsq2/BCQDng47IJP9s9ZF6Z4KUEO/BSQIngEwkW4GddEPAf4Fe1Ot0yhZ91j4SAAk573SEnlwBD+OkOCFhD+Pi0zycBD58IcDnkmI63SgEG8FzAOsPHp72qsPDT7eNQgMFsbwKvO+QoBSDgpQAHHzar4HP1+JQ+nykACT/tgIACv+p0evxyn1f+GSDgJ50TIQDxPe+yz68acrIKAz/ZAgHIZUamAEdDjlKAJjwXgN3kKAUsnfbaAlKGnEwBCPhJmwvArbFUi4zlVqcv4PmEpxSgCT9pn4YCkDs83U0OSsDSkJMpAAEvBSAWmNkbnPQhxwQeWl22AH34cQsEILe3mDVWbgGa8FAY+HHrLBKAXV1nCrA827uAH2+GAkz29koBGeOt7lddLgGa8FIA8tJCOdBYWmDm+vkj4MdNEGB4Y4Od7dcBftw8fyQAeV2Fne1twHMBBvB+IsDwri73aLtm8H4DBFi4qLQx5ORpdakCDOD9xgXzbN3SFl024P0NEGDxirps8FKAxfv5MsH7dRDg4HFCWeBH9UspwMXLDKvgDuBHNSHA9bMUNLjhkKOC5wKKfpPj6qsOAz+qXQkBBb7JwW5vXcCPqiCAMLwUQBR+WAEBhOGHlUH0Xpg0fCSAHvzw1eDp/wyQhk8EEIFPFQBFGj6RQBk+kUAZPi7S8E9EvLTTHlulHXIU9Q8vcqF3RvcWWwAAAABJRU5ErkJggg==';

/** The icon the invented websites declare for a dark colour scheme: the same mark, light on a dark page. */
export const FIXTURE_DARK_ICON_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAACv0lEQVR42uWb21LbMBCG8248TZ+x0FJaSnM+AG3pgXLNS/wNlmxLNo60q5XHYj3z34Vkvm+CtNpVZrPIB/9u4ecAPHazB/662Zn8cbM1+V1nY/LLzdrkoc6qzc86yzY/XrLwMpN68HSH0uDx/SXzKmnghcM3uf8G1fB1VMNHSXjr8Li7qaIaflCCJnjcfoVq+DrFFjkS8I0ArfBVDteYaYbvCNAH7wjQCW8FjAv/fPbuZMaEx+HLUcAI8CHoQRmZ4bHvCZCF54L3ReSB7wiQg5cC74kQhncETB++J0EA3gooB76RIASP/eejgMLgexIS4LHzBIwHP7TVkd8nEd4RkH+1pxY5LAFEeCtgevB1SBIY8NhdWQEZi5zU8jZKABPeCJgwfL3QBT+HCY+tJ4Be26fAU4ucOAE0eEeA/MFmCD6q0Hllnw8LoMNbAeOd6liFjl3kgn/DgMf2kxXAOM/n3OeHipx4AXHwRgCzmREtQLDIiRMQD49NI4DeyYkS4Kz2yQKO/+dhATR4K4DXxgoK6Gx1SQLsKn9aAB0em0srgNHDo3Zy2AKcPf7k6xnwRgCzgRnVwekUOSnw8QLi4bH2BNC6t5w2FkkAAb4VQIN3BPBa10EBgrV9DngrgN+3J/XvOhUe9VR3WgAPHuuPVgBzaEFqYia0scJffx68EZA4seHW9lOAx6oRwB9XcWt7CfjqvRPgrYD0WV20hInBY/XBEZAwqJQocmK2umEBPPhWgMCUdvS2uAC8ESA4oi4NHstGgNx8viR4K0D+ckIp8FheOAIy3MyQB5eFbwVkvpbCBk8sckLwRsDId3Jyneo48FhUAsa9k8Pt3uaAx+K8I0AZvC9AIXwrQCl8JaC6L6wZvidACTzm553fDGiGrwQogsf8/cDvhjTDexK0wjcSNMN7ErTCeyLe2mrPFlFqkRN4/gN+Hkwqe4wZtwAAAABJRU5ErkJggg==';

/** The address of a fixture project's icon for `scheme`, as the server's project list gives one. */
export function fixtureIconPath(projectId: string, version = 1, scheme: 'light' | 'dark' = 'light'): string {
  return `/api/tasks/projects/${projectId}/icon?${scheme === 'dark' ? 'scheme=dark&' : ''}v=${version}`;
}
