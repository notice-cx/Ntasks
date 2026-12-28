import type { AreaId } from '@ntasks/domain';
import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  createHttpTasksApi,
  refusedField,
  retryRead,
  UnreadableAnswer,
  WORKSPACE_HEADER,
} from '@/api/client';

interface Sent {
  url: string;
  method: string;
  body: unknown;
  headers: Headers;
}

const PROJECTS = {
  projects: [{ projectId: 'p-web', logicalKey: 'web', displayName: 'Example web app', prefix: 'web' }],
};

/** A server that answers the project list and records every other request. */
function server(answer: (sent: Sent) => Response = () => Response.json({ id: 'web-n1' })) {
  const sent: Sent[] = [];
  const api = createHttpTasksApi(async (url, init) => {
    const request: Sent = {
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      headers: new Headers(init?.headers),
    };
    if (url === '/api/tasks/capabilities') return Response.json({ live: true, writable: true });
    if (url === '/api/tasks/projects') return Response.json(PROJECTS);
    sent.push(request);
    return answer(request);
  });
  return { api, sent };
}

describe('which failed reads are tried again', () => {
  it('retries a lost connection or a server error, never a refusal', () => {
    expect(retryRead(0, new TypeError('Failed to fetch'))).toBe(true);
    expect(retryRead(0, new ApiError('The task list: the server answered 503.', 503, null))).toBe(true);
    expect(retryRead(3, new ApiError('The task list: the server answered 503.', 503, null))).toBe(false);
    expect(retryRead(0, new ApiError('Sign in to see your tasks.', 401, 'sign_in_required'))).toBe(false);
    expect(retryRead(0, new ApiError('Task web-a1: not found.', 404, 'not_found'))).toBe(false);
  });

  it('does not retry an answer whose shape the app cannot read', async () => {
    const api = createHttpTasksApi(async () => Response.json({ projects: [{ projectId: 'p-web' }] }));
    const error: unknown = await api.projects().catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(UnreadableAnswer);
    expect(retryRead(0, error)).toBe(false);
  });

  it('does not retry a successful answer whose body is not JSON', async () => {
    const page = () => new Response('<html>Sign in</html>', { headers: { 'content-type': 'text/html' } });
    const { api } = server(page);
    for (const read of [
      () => api.board('web'),
      () => api.changes(0),
      () => createHttpTasksApi(async () => page()).projects(),
    ]) {
      const error: unknown = await read().catch((failure: unknown) => failure);
      expect(error).toBeInstanceOf(UnreadableAnswer);
      expect(retryRead(0, error)).toBe(false);
    }
  });
});

describe('the HTTP Tasks API client', () => {
  it('makes Rules writes in the selected workspace without the task retry header', async () => {
    const { api, sent } = server((request) =>
      request.headers.has('idempotency-key')
        ? new Response(null, { status: 400 })
        : Response.json({ rule: { id: 'rule-1', history: [] } }),
    );
    api.selectWorkspace('workspace-1');
    await api.createRule({
      instruction: 'Ask before changing the production database.',
      action: 'database_migration',
      effect: 'ask',
      areaIds: ['p-web' as AreaId],
    });
    await api.changeRule('rule-1', { operation: 'pause', version: 1 });
    expect(sent.map((request) => [request.method, request.url, request.headers.get(WORKSPACE_HEADER)])).toEqual([
      ['POST', '/api/rules', 'workspace-1'],
      ['PATCH', '/api/rules/rule-1', 'workspace-1'],
    ]);
    expect(sent[1]?.body).toEqual({ operation: 'pause', version: 1 });
  });

  it('keeps the names an answer gives beside a rule and its activity', async () => {
    const actors = [{ principalId: 'service:Example/tower:1', displayName: 'Sam Rivera' }];
    const rule = { id: 'rule-1', history: [] };
    const event = { version: 1, kind: 'activated' };
    const named = server(({ url }) =>
      Response.json(
        url === '/api/rules/activity' ? { events: [{ ruleId: 'rule-1', event }], actors } : { rule, actors },
      ),
    ).api;
    expect(await named.rule('rule-1')).toEqual({ ...rule, actors });
    expect(await named.ruleActivity()).toEqual([{ ruleId: 'rule-1', event, actors }]);
    const plain = server(() => Response.json({ rule })).api;
    expect(await plain.rule('rule-1')).toEqual(rule);
  });

  it('reads a board and a task by the project id the project list gives', async () => {
    const { api, sent } = server(() => Response.json({ project: 'web', tasks: [] }));
    await expect(api.areas()).resolves.toEqual([
      { areaId: 'p-web', key: 'web', name: 'Example web app', prefix: 'web' },
    ]);
    await api.board('web');
    await api.task('web-a1b2', 'web');
    expect(sent.map((request) => `${request.method} ${request.url}`)).toEqual([
      'GET /api/tasks?project=p-web&externalLinks=none',
      'GET /api/tasks/web-a1b2?project=p-web',
    ]);
  });

  it('uses the canonical Area catalog and sends Area IDs on scoped calls when advertised', async () => {
    const area = {
      areaId: 'a-web',
      key: 'web',
      name: 'Example web app',
      prefix: 'web',
      iconUrl: '/api/areas/a-web/icon?v=1',
      darkIconUrl: '/api/areas/a-web/icon?scheme=dark&v=1',
    };
    const sent: { path: string; method: string; body: unknown }[] = [];
    const service = {
      id: 'service-1',
      name: 'Example client',
      createdAt: '2026-12-10T12:00:00.000Z',
      revokedAt: null,
      grants: [{ projectId: area.areaId, access: 'read' }],
      backup: false,
      restore: false,
    };
    const api = createHttpTasksApi(async (path, init) => {
      const method = init?.method ?? 'GET';
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      sent.push({ path, method, body });
      if (path === '/api/tasks/capabilities') return Response.json({ live: true, writable: true, areas: true });
      if (path === '/api/areas' && method === 'GET') return Response.json({ areas: [area] });
      if (path === '/api/areas' && method === 'PATCH') return Response.json({ area: { ...area, name: 'Web' } });
      if (path === area.darkIconUrl) return new Response('icon', { headers: { 'content-type': 'image/png' } });
      if (path === '/api/access/services' && method === 'POST')
        return Response.json({ service: { ...service, token: 'fixture-token' } });
      return Response.json({ project: area.key, tasks: [] });
    });
    await expect(api.areas()).resolves.toEqual([area]);
    await api.board('web');
    await api.resolveGate('web-g1', 'web', 'Approved');
    await expect(api.updateArea('web', { name: 'Web' })).resolves.toEqual({ ...area, name: 'Web' });
    await api.createArea({ key: 'shop.example.com', name: 'Example shop', prefix: 'shop' });
    await expect(api.areaIcon(area.darkIconUrl)).resolves.toMatchObject({ type: 'image/png' });
    const grant = { areaId: area.areaId, access: 'read' as const };
    const credential = { name: service.name, grants: [grant], backup: false, restore: false };
    await expect(api.createAreaServiceCredential(credential)).resolves.toMatchObject({ grants: [grant] });
    expect(sent).toEqual([
      { path: '/api/tasks/capabilities', method: 'GET', body: null },
      { path: '/api/areas', method: 'GET', body: null },
      { path: '/api/tasks?area=a-web&externalLinks=none', method: 'GET', body: null },
      { path: '/api/gates/web-g1/resolve', method: 'POST', body: { areaId: 'a-web', reason: 'Approved' } },
      { path: '/api/areas', method: 'PATCH', body: { areaId: 'a-web', name: 'Web' } },
      { path: '/api/areas', method: 'POST', body: { key: 'shop.example.com', name: 'Example shop', prefix: 'shop' } },
      { path: area.darkIconUrl, method: 'GET', body: null },
      { path: '/api/access/services', method: 'POST', body: credential },
    ]);
  });

  it('refreshes capabilities on demand while scoped reads reuse the negotiated format', async () => {
    let upgraded = false;
    let capabilityRequests = 0;
    let taskPath: string | undefined;
    const api = createHttpTasksApi(async (path) => {
      if (path === '/api/tasks/capabilities') {
        capabilityRequests += 1;
        return Response.json({
          live: true,
          writable: upgraded,
          areas: upgraded,
          unpushedWork: upgraded,
          operations: upgraded ? ['create'] : [],
        });
      }
      if (path === '/api/tasks/projects') return Response.json(PROJECTS);
      if (path === '/api/areas')
        return Response.json({ areas: [{ areaId: 'a-web', key: 'web', name: 'Example web app', prefix: 'web' }] });
      taskPath = path;
      return Response.json({ project: 'web', tasks: [] });
    });
    api.selectWorkspace('ws-a');
    const stopped = new Error('The caller stopped waiting.');
    await expect(api.capabilities(AbortSignal.abort(stopped))).rejects.toBe(stopped);
    await expect(Promise.all([api.capabilities(), api.capabilities()])).resolves.toEqual([
      expect.objectContaining({ writable: false, operations: [] }),
      expect.objectContaining({ writable: false, operations: [] }),
    ]);
    await api.board('web');
    // An older server refuses a read that names a stage it does not know.
    await api.delivery('web');
    expect(taskPath).toContain('stage=built%2Cmerged');
    await api.task('web-a1b2', 'web');
    expect(capabilityRequests).toBe(1);

    upgraded = true;
    api.selectWorkspace('ws-b');
    api.selectWorkspace('ws-a');
    await expect(Promise.all([api.capabilities(), api.capabilities()])).resolves.toEqual([
      expect.objectContaining({ writable: true, operations: ['create'] }),
      expect.objectContaining({ writable: true, operations: ['create'] }),
    ]);
    await api.board('web');
    await api.delivery('web');
    expect(taskPath).toContain('stage=committed%2Cbuilt%2Cmerged');
    await api.task('web-a1b2', 'web');
    expect(capabilityRequests).toBe(2);
    expect(taskPath).toBe('/api/tasks/web-a1b2?area=a-web');
  });

  it('searches every project in one read, and refuses an answer without its tasks', async () => {
    const { api, sent } = server(() => Response.json({ readAt: '2026-11-06T12:00:00.000Z', total: 0, tasks: [] }));
    expect(await api.search('docs-a1b2 claim')).toEqual({ readAt: '2026-11-06T12:00:00.000Z', total: 0, tasks: [] });
    expect(sent.map((request) => `${request.method} ${request.url}`)).toEqual([
      'GET /api/tasks/search?q=docs-a1b2+claim',
    ]);
    const { api: broken } = server(() => Response.json({ total: 0 }));
    expect(await broken.search('claim').catch((failure: unknown) => failure)).toBeInstanceOf(UnreadableAnswer);
  });

  it('asks the change feed for the changes after a sequence number', async () => {
    const { api, sent } = server(() =>
      Response.json({ events: [{ seq: 8, projectId: 'p-web', taskId: 'web-a1' }], lastSeq: 8 }),
    );
    await expect(api.changes(7)).resolves.toEqual({
      events: [{ seq: 8, projectId: 'p-web', taskId: 'web-a1' }],
      lastSeq: 8,
    });
    expect(sent.map((request) => `${request.method} ${request.url}`)).toEqual(['GET /api/changes?after=7']);
  });

  it('refuses a project the list does not hold, without a request', async () => {
    const { api, sent } = server();
    await expect(api.board('other')).rejects.toBeInstanceOf(ApiError);
    await expect(api.closeTask('other-a1', 'other', 'done')).rejects.toThrow('No Area named other.');
    expect(sent).toEqual([]);
  });

  it('sends writes in the /api/tasks shapes, naming the project by id', async () => {
    const { api, sent } = server();
    const created = await api.createTask({ project: 'web', title: 'Write the guide', priority: 1, labels: ['docs'] });
    await api.updateTask('web-a1b2', 'web', { claim: true });
    await api.closeTask('web-a1b2', 'web', 'Landed in 1a2b3c4');
    await api.closeTask('web-a1b2', 'web', 'Same as web-c3', { resolution: 'duplicate', duplicateOf: 'web-c3' });
    await api.comment('web-a1b2', 'web', 'A note');
    await api.respond('web-a1b2', 'web', 'Use the support address');
    await api.choose('web-a1b2', 'web', 'b', 'Second is safer');
    await api.dismiss('web-a1b2', 'web');
    await api.dismiss('web-a1b2', 'web', 'Handled elsewhere', { resolution: 'already-handled' });
    await api.resolveGate('web-g1', 'web');
    await api.resolveGate('web-g1', 'web', 'Ship it');
    await api.dispute('web-g1', 'web');
    await api.choose('web-a1b2', 'web', 'a', undefined, { proposalVersion: '0123456789abcdef0123456789abcdef' });

    expect(created).toEqual({ id: 'web-n1', project: 'web' });
    expect(sent.map((request) => [request.method, request.url, request.body])).toEqual([
      ['POST', '/api/tasks', { title: 'Write the guide', priority: 1, labels: ['docs'], projectId: 'p-web' }],
      ['PATCH', '/api/tasks/web-a1b2', { claim: true, projectId: 'p-web' }],
      ['POST', '/api/tasks/web-a1b2/close', { reason: 'Landed in 1a2b3c4', projectId: 'p-web' }],
      [
        'POST',
        '/api/tasks/web-a1b2/close',
        { reason: 'Same as web-c3', resolution: 'duplicate', duplicateOf: 'web-c3', projectId: 'p-web' },
      ],
      ['POST', '/api/tasks/web-a1b2/comments', { text: 'A note', projectId: 'p-web' }],
      ['POST', '/api/tasks/web-a1b2/respond', { response: 'Use the support address', projectId: 'p-web' }],
      ['POST', '/api/tasks/web-a1b2/choose', { option: 'b', note: 'Second is safer', projectId: 'p-web' }],
      ['POST', '/api/tasks/web-a1b2/dismiss', { projectId: 'p-web' }],
      [
        'POST',
        '/api/tasks/web-a1b2/dismiss',
        { reason: 'Handled elsewhere', resolution: 'already-handled', projectId: 'p-web' },
      ],
      ['POST', '/api/gates/web-g1/resolve', { projectId: 'p-web' }],
      ['POST', '/api/gates/web-g1/resolve', { reason: 'Ship it', projectId: 'p-web' }],
      ['POST', '/api/tasks/web-g1/dispute', { projectId: 'p-web' }],
      [
        'POST',
        '/api/tasks/web-a1b2/choose',
        { option: 'a', proposalVersion: '0123456789abcdef0123456789abcdef', projectId: 'p-web' },
      ],
    ]);
  });

  it('moves tasks to a project by its id, sending no epic as an empty parent, and answers the ids that changed', async () => {
    const { api, sent } = server(() => Response.json({ tasks: [], moved: { 'web-a1b2': 'docs-c3d4' } }));
    await expect(
      api.moveTasks(
        { ids: ['web-a1b2'], project: 'web', parent: null, withChildren: true },
        { idempotencyKey: 'move-1' },
      ),
    ).resolves.toEqual({ moved: { 'web-a1b2': 'docs-c3d4' } });
    await api.moveTasks({ ids: ['web-a1b2', 'web-e5f6'], project: 'web', parent: 'web-k3m9' });
    await api.moveTasks({ ids: ['web-a1b2'], project: 'web' });
    expect(sent.map((request) => [request.method, request.url, request.body])).toEqual([
      ['POST', '/api/tasks/move', { tasks: ['web-a1b2'], projectId: 'p-web', parent: '', withChildren: true }],
      ['POST', '/api/tasks/move', { tasks: ['web-a1b2', 'web-e5f6'], projectId: 'p-web', parent: 'web-k3m9' }],
      ['POST', '/api/tasks/move', { tasks: ['web-a1b2'], projectId: 'p-web' }],
    ]);
    expect(sent[0]?.headers.get('idempotency-key')).toBe('move-1');
  });

  it('does not take a move answer whose changed ids it cannot read', async () => {
    for (const answer of [{ tasks: [] }, { moved: { 'web-a1b2': 7 } }, { moved: ['docs-c3d4'] }]) {
      const { api } = server(() => Response.json(answer));
      const error: unknown = await api.moveTasks({ ids: ['web-a1b2'], project: 'web' }).catch((failure) => failure);
      expect(error).toBeInstanceOf(UnreadableAnswer);
    }
  });

  it("reads a project's custom fields, and a board filtered by them, by the project's id", async () => {
    const fields = [
      {
        key: 'area',
        name: 'Product area',
        type: 'single-choice',
        options: ['Email', 'Sign-in'],
        createdAt: '2026-11-01T00:00:00.000Z',
        retiredAt: null,
      },
      {
        key: 'sprint',
        name: 'Sprint',
        type: 'text',
        options: null,
        createdAt: '2026-11-01T00:00:00.000Z',
        retiredAt: '2026-11-02T00:00:00.000Z',
      },
    ];
    const { api, sent } = server((request) =>
      Response.json(request.url.startsWith('/api/fields') ? { project: 'web', fields } : { project: 'web', tasks: [] }),
    );
    await expect(api.fields('web')).resolves.toEqual({ project: 'web', fields });
    await api.board('web', undefined, { area: 'Sign-in', customer_facing: 'true' });
    expect(sent.map((request) => `${request.method} ${request.url}`)).toEqual([
      'GET /api/fields?project=p-web',
      'GET /api/tasks?project=p-web&externalLinks=none&field.area=Sign-in&field.customer_facing=true',
    ]);
  });

  it('does not retry a field list whose shape it cannot read', async () => {
    const { api } = server(() => Response.json({ project: 'web', fields: [{ key: 'area' }] }));
    const error: unknown = await api.fields('web').catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(UnreadableAnswer);
    expect(retryRead(0, error)).toBe(false);
  });

  it("sends a change to notes, design, estimate, due date, links and custom fields in the route's shape, with a retry key", async () => {
    const { api, sent } = server(() => Response.json({ task: {} }));
    await api.updateTask('web-a1b2', 'web', {
      notes: 'Tab order fixed.',
      design: '',
      estimateMinutes: 90,
      dueAt: '2030-01-15',
      addExternalLinks: [{ url: 'https://example.com/spec', title: 'The spec', kind: 'document' }],
      removeExternalLinks: ['https://example.com/old'],
      fields: { area: 'Email', platforms: ['Web', 'iOS'], points: 3, customer_facing: false, team: null },
    });
    await api.updateTask('web-a1b2', 'web', { estimateMinutes: null, dueAt: null }, { idempotencyKey: 'retry-one' });
    await api.updateTask('web-a1b2', 'web', {
      addLinks: [{ taskId: 'web-c3d4', type: 'duplicates' }],
      removeLinks: ['web-e5f6'],
    });
    expect(sent.map((request) => [request.method, request.url, request.body])).toEqual([
      [
        'PATCH',
        '/api/tasks/web-a1b2',
        {
          notes: 'Tab order fixed.',
          design: '',
          estimateMinutes: 90,
          dueAt: '2030-01-15',
          addExternalLinks: [{ url: 'https://example.com/spec', title: 'The spec', kind: 'document' }],
          removeExternalLinks: ['https://example.com/old'],
          fields: { area: 'Email', platforms: ['Web', 'iOS'], points: 3, customer_facing: false, team: null },
          projectId: 'p-web',
        },
      ],
      ['PATCH', '/api/tasks/web-a1b2', { estimateMinutes: null, dueAt: null, projectId: 'p-web' }],
      [
        'PATCH',
        '/api/tasks/web-a1b2',
        { addLinks: [{ taskId: 'web-c3d4', type: 'duplicates' }], removeLinks: ['web-e5f6'], projectId: 'p-web' },
      ],
    ]);
    expect(sent[0]?.headers.get('idempotency-key')?.length).toBeGreaterThanOrEqual(8);
    expect(sent[1]?.headers.get('idempotency-key')).toBe('retry-one');
  });

  it.each([true, false])(
    'gives every write its own v4 retry key with randomUUID available: %s',
    async (hasRandomUuid) => {
      const { api, sent } = server();
      if (!hasRandomUuid) vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
      try {
        await api.comment('web-a1b2', 'web', 'one');
        await api.comment('web-a1b2', 'web', 'two');
        const keys = sent.map((request) => request.headers.get('idempotency-key'));
        for (const key of keys)
          expect(key).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
        expect(new Set(keys).size).toBe(2);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it('reads the project list again for a key the last list did not hold', async () => {
    let lists = 0;
    const api = createHttpTasksApi(async (url) => {
      if (url !== '/api/tasks/projects') return Response.json({ project: 'docs', tasks: [] });
      lists += 1;
      const docs = { projectId: 'p-docs', logicalKey: 'docs', displayName: 'Example docs', prefix: 'docs' };
      return Response.json({ projects: lists === 1 ? PROJECTS.projects : [...PROJECTS.projects, docs] });
    });
    await api.board('web');
    await expect(api.board('docs')).resolves.toMatchObject({ project: 'docs' });
    expect(lists).toBe(2);
  });

  it('uses the retry key a caller passes, so a second attempt is the same submission', async () => {
    const { api, sent } = server();
    await api.createTask({ project: 'web', title: 'Once' }, { idempotencyKey: 'submission-1' });
    await api.createTask({ project: 'web', title: 'Once' }, { idempotencyKey: 'submission-1' });
    await api.comment('web-a1b2', 'web', 'Note', { idempotencyKey: 'comment-1' });
    expect(sent.map((request) => request.headers.get('idempotency-key'))).toEqual([
      'submission-1',
      'submission-1',
      'comment-1',
    ]);
  });

  it('sends the retry key a caller passes on every kind of write', async () => {
    const { api, sent } = server();
    const idempotencyKey = 'one-submission';
    await api.updateTask('web-a1b2', 'web', { claim: true }, { idempotencyKey });
    await api.closeTask('web-a1b2', 'web', 'Done', { idempotencyKey });
    await api.respond('web-a1b2', 'web', 'Yes', { idempotencyKey });
    await api.choose('web-a1b2', 'web', 'a', undefined, { idempotencyKey });
    await api.dismiss('web-a1b2', 'web', undefined, { resolution: 'duplicate', duplicateOf: 'web-c3', idempotencyKey });
    await api.resolveGate('web-g1', 'web', undefined, { idempotencyKey, keepalive: true });
    expect(sent.map((request) => request.headers.get('idempotency-key'))).toEqual(Array(6).fill(idempotencyKey));
    expect(sent[4]?.body).toEqual({ resolution: 'duplicate', duplicateOf: 'web-c3', projectId: 'p-web' });
  });

  it("lets one caller stop waiting without failing another caller's read", async () => {
    let answerList: ((response: Response) => void) | undefined;
    const api = createHttpTasksApi(async (url, init) => {
      if (url === '/api/tasks/projects') {
        // The shared list is read without any caller's signal.
        expect(init?.signal).toBeUndefined();
        return new Promise<Response>((resolve) => {
          answerList = resolve;
        });
      }
      return Response.json({ project: 'web', tasks: [] });
    });
    const leaving = new AbortController();
    const first = api.board('web', leaving.signal);
    const second = api.board('web');
    await vi.waitFor(() => expect(answerList).toBeTypeOf('function'));
    leaving.abort();
    answerList?.(Response.json(PROJECTS));
    await expect(first).rejects.toBeDefined();
    await expect(second).resolves.toMatchObject({ project: 'web' });
  });

  it("shows a decision refused to a sign-in that is not a person in the server's own words", async () => {
    const detail = 'Only a person signed in to the web app can take this decision.';
    const { api } = server(() => Response.json({ error: 'insufficient_scope', detail }, { status: 403 }));
    for (const decide of [
      () => api.respond('web-a1b2', 'web', 'Yes'),
      () => api.choose('web-a1b2', 'web', 'a'),
      () => api.dismiss('web-a1b2', 'web'),
      () => api.dispute('web-a1b2', 'web'),
      () => api.resolveGate('web-g1', 'web'),
    ]) {
      await expect(decide()).rejects.toMatchObject({ status: 403, code: 'insufficient_scope', message: detail });
    }
  });

  it("shows a refusal in the server's own words", async () => {
    const { api } = server(() =>
      Response.json({ error: 'task_refused', detail: 'Task web-a1b2 is held by agent-one.' }, { status: 409 }),
    );
    await expect(api.updateTask('web-a1b2', 'web', { claim: true })).rejects.toMatchObject({
      status: 409,
      code: 'task_refused',
      message: 'Task web-a1b2 is held by agent-one.',
    });
  });
});

describe('the workspace a call is made in', () => {
  /** A server whose project list names the workspace it was asked in, recording each request and its workspace. */
  function workspaces(answer: (path: string) => Response = () => Response.json({})) {
    const sent: { method: string; url: string; workspace: string | null; body: unknown }[] = [];
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holding = false;
    const api = createHttpTasksApi(async (url, init) => {
      const workspace = new Headers(init?.headers).get(WORKSPACE_HEADER);
      sent.push({
        method: init?.method ?? 'GET',
        url,
        workspace,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      });
      if (url === '/api/tasks/projects') {
        if (holding) await held;
        return Response.json({
          projects: [{ projectId: `p-${workspace}`, logicalKey: 'web', displayName: 'Example web app', prefix: 'web' }],
        });
      }
      return answer(url);
    });
    return {
      api,
      sent,
      hold: () => {
        holding = true;
      },
      release,
    };
  }

  it('names the selected workspace on every call in it, and on none of the calls about the sign-in', async () => {
    const { api, sent } = workspaces((url) =>
      url === '/api/workspaces'
        ? Response.json({ workspaces: [{ workspaceId: 'ws-a', name: 'Example', role: 'owner' }] })
        : url === '/api/access/me'
          ? Response.json({ kind: 'person', name: 'Example Owner', deploymentAdmin: true })
          : url === '/api/access/members'
            ? Response.json({ members: [], invitations: [] })
            : Response.json({ project: 'web', tasks: [] }),
    );
    await api.workspaces();
    await api.account();
    api.selectWorkspace('ws-a');
    await api.board('web');
    await api.createProject({ name: 'Example shop', prefix: 'shop' });
    await api.members();
    await api.invite({ githubLogin: 'example-new', role: 'member' });
    await api.revokeInvitation('i-1');
    await api.removeMember('u-2');
    expect(sent.map((request) => [request.method, request.url, request.workspace, request.body])).toEqual([
      ['GET', '/api/workspaces', null, null],
      ['GET', '/api/access/me', null, null],
      ['GET', '/api/tasks/capabilities', 'ws-a', null],
      ['GET', '/api/tasks/projects', 'ws-a', null],
      ['GET', '/api/tasks?project=p-ws-a&externalLinks=none', 'ws-a', null],
      ['POST', '/api/tasks/projects', 'ws-a', { name: 'Example shop', prefix: 'shop' }],
      ['GET', '/api/access/members', 'ws-a', null],
      ['POST', '/api/access/invitations', 'ws-a', { githubLogin: 'example-new', role: 'member' }],
      ['POST', '/api/access/invitations/i-1/revoke', 'ws-a', {}],
      ['POST', '/api/access/members/u-2/remove', 'ws-a', {}],
    ]);
  });

  it('reads what each agent may do in each workspace, and ends the one named', async () => {
    const approvedAt = '2026-11-20T15:00:00.000Z';
    const agent = { clientId: 'c-1', name: 'Example Agent', uri: null, scopes: ['tasks:write'], approvedAt };
    const area = (workspaceId: string, projectId: string) => ({ workspaceId, projectId, access: 'write' });
    let grants: unknown[] = [area('ws-a', 'p-web'), area('ws-a', 'p-docs')];
    const { api, sent } = server(({ method }) =>
      method === 'GET'
        ? Response.json({ agents: [{ ...agent, grants, allAreas: [{ workspaceId: 'ws-b', access: 'read' }] }] })
        : Response.json({ revoked: true }),
    );
    await expect(api.agents()).resolves.toEqual({
      agents: [
        {
          clientId: 'c-1',
          name: 'Example Agent',
          approvedAt,
          reach: [
            { workspaceId: 'ws-b', access: 'read', areaIds: null },
            { workspaceId: 'ws-a', access: 'write', areaIds: ['p-web', 'p-docs'] },
          ],
        },
      ],
      more: false,
    });
    await api.revokeAgent('c-1');
    expect(sent.map(({ method, url }) => [method, url])).toEqual([
      ['GET', '/api/access/agents'],
      ['POST', '/api/access/agents/c-1/revoke'],
    ]);
    // Any other 200 is no proof that the access ended.
    for (const answer of [() => Response.json({}), () => new Response('<html>Sign in</html>')])
      await expect(server(answer).api.revokeAgent('c-1')).rejects.toBeInstanceOf(UnreadableAnswer);
    // An access the page has no word for is never shown as less than it is.
    grants = [{ ...area('ws-a', 'p-web'), access: 'admin' }];
    await expect(api.agents()).rejects.toBeInstanceOf(UnreadableAnswer);
  });

  it('makes, lists and revokes service credentials in the selected workspace, reading the token only when made', async () => {
    const credential = {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'noticeos',
      createdAt: '2026-11-01T00:00:00.000Z',
      revokedAt: null,
      grants: [{ projectId: 'p-web', access: 'write' as const }],
      backup: true,
      restore: false,
    };
    const sent: unknown[][] = [];
    const api = createHttpTasksApi(async (url, init) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      sent.push([method, url, new Headers(init?.headers).get(WORKSPACE_HEADER), body]);
      if (method === 'GET') return Response.json({ services: [credential] });
      if (url.endsWith('/revoke')) return Response.json({ revoked: true });
      return Response.json({ service: { ...credential, token: 'ntasks_service.example' } }, { status: 201 });
    });
    api.selectWorkspace('ws-a');
    const input = { name: 'noticeos', grants: credential.grants, backup: true, restore: false };
    await expect(api.createServiceCredential(input)).resolves.toEqual({
      ...credential,
      token: 'ntasks_service.example',
    });
    await expect(api.serviceCredentials()).resolves.toEqual([credential]);
    await api.revokeServiceCredential(credential.id);
    expect(sent).toEqual([
      ['POST', '/api/access/services', 'ws-a', input],
      ['GET', '/api/access/services', 'ws-a', null],
      ['POST', `/api/access/services/${credential.id}/revoke`, 'ws-a', {}],
    ]);
  });

  it("finishes a call in the workspace it started in, and reads each workspace's own projects", async () => {
    const { api, sent, hold, release } = workspaces(() => Response.json({ project: 'web', tasks: [] }));
    api.selectWorkspace('ws-a');
    hold();
    const started = api.board('web');
    api.selectWorkspace('ws-b');
    release();
    await started;
    await api.board('web');
    expect(sent.map((request) => [request.url, request.workspace])).toEqual([
      ['/api/tasks/capabilities', 'ws-a'],
      ['/api/tasks/projects', 'ws-a'],
      ['/api/tasks?project=p-ws-a&externalLinks=none', 'ws-a'],
      ['/api/tasks/capabilities', 'ws-b'],
      ['/api/tasks/projects', 'ws-b'],
      ['/api/tasks?project=p-ws-b&externalLinks=none', 'ws-b'],
    ]);
  });

  it('reads a new workspace, the members, and a role this build does not know as a member', async () => {
    const { api } = workspaces((url) =>
      url === '/api/workspaces'
        ? Response.json({ workspace: { workspaceId: 'ws-new', name: 'Example Co', role: 'owner' } }, { status: 201 })
        : Response.json({
            members: [{ userId: 'u-1', name: 'Example Owner', githubLogin: 'example-owner', role: 'admin' }],
            invitations: [{ invitationId: 'i-1', githubLogin: 'example-new', role: 'owner' }],
          }),
    );
    await expect(api.createWorkspace('Example Co')).resolves.toEqual({
      workspaceId: 'ws-new',
      name: 'Example Co',
      role: 'owner',
    });
    await expect(api.members()).resolves.toEqual({
      members: [{ userId: 'u-1', name: 'Example Owner', githubLogin: 'example-owner', role: 'member' }],
      invitations: [{ invitationId: 'i-1', githubLogin: 'example-new', role: 'owner', createdAt: null }],
    });
  });
});

describe('the field a refusal is about', () => {
  it("is the field the server names, else the one its sentence starts with, and none for a server's failure", () => {
    const fields = ['name', 'prefix'] as const;
    expect(refusedField(new ApiError('That is taken.', 409, 'project_exists', 'prefix'), fields)).toBe('prefix');
    expect(refusedField(new ApiError('Prefix web is taken.', 409, 'project_exists'), fields)).toBe('prefix');
    expect(refusedField(new ApiError('name must be 1 to 80 characters.', 400, 'invalid_request'), fields)).toBe('name');
    expect(refusedField(new ApiError('Only an owner may do that.', 403, 'forbidden'), fields)).toBeNull();
    expect(refusedField(new ApiError('prefix: the server answered 503.', 503, null), fields)).toBeNull();
    expect(refusedField(new Error('prefix'), fields)).toBeNull();
  });

  it("reads the field from the server's refusal", async () => {
    const api = createHttpTasksApi(async () =>
      Response.json({ error: 'invalid_request', detail: 'That prefix is taken.', field: 'prefix' }, { status: 409 }),
    );
    api.selectWorkspace('ws-a');
    const error: unknown = await api.createProject({ name: 'Example', prefix: 'web' }).catch((failure) => failure);
    expect(refusedField(error, ['name', 'prefix'])).toBe('prefix');
  });
});
