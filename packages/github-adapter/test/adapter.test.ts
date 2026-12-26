/**
 * The adapter against the Shared Work Protocol's conformance suite, over the
 * stand-in for GitHub: every check of the core level passes, and the broken
 * server's defects that reach the core level each fail exactly their
 * checks, so the passes are the adapter's own. What the suite cannot see,
 * the GitHub side of each write, is checked against the stand-in directly.
 */
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFECTS, startBrokenServer, type Defect } from '../../../spec/conformance/fixtures/broken.ts';
import { mcpApi } from '../../../spec/conformance/src/mcp.ts';
import { McpConnection } from '../../../spec/conformance/src/transport.ts';
import { runSuite } from '../../../spec/conformance/src/suite.ts';
import { KNOWN_GAPS, startLocalAdapter } from '../conformance/local.ts';
import { startFakeGitHub, type FakeGitHub } from '../conformance/fake-github.ts';
import { checkConfig, type AdapterConfig } from '../src/config.ts';
import { Engine, OWN_ACTOR, type Sender } from '../src/engine.ts';
import { GitHub } from '../src/github.ts';
import { Ledger } from '../src/ledger.ts';

/** The defects whose checks the core level holds, and those checks. */
const FAILS: Partial<Readonly<Record<Defect, readonly string[]>>> = {
  'two-claims-win': ['inv-1-one-claim-wins'],
  'retries-repeat': ['inv-3-retry-answers-once', 'inv-3-key-reuse-refused'],
  'proof-dropped': ['inv-7-done-carries-proof', 'inv-9-reopen-keeps-earlier-close'],
  'models-dropped': ['inv-12-history-names-actor-and-model'],
  'ended-assignments-accepted': ['state-26-ended-assignment-refused'],
};

const failedIn = (report: Awaited<ReturnType<typeof runSuite>>) =>
  report.results
    .filter((result) => !['passed', 'known-gap', 'not-applicable'].includes(result.status))
    .map((result) => result.id);

describe('the adapter', () => {
  it('passes every check of the core level', async () => {
    const local = await startLocalAdapter();
    try {
      const report = await runSuite(local.target, { knownGaps: KNOWN_GAPS });
      expect(failedIn(report)).toEqual([]);
      expect(report.levels.find((level) => level.level === 'core')?.status).toBe('passed');
    } finally {
      await local.close();
    }
  }, 60_000);

  it.each(
    Object.entries(FAILS).map(([defect, fails]) => ({
      defect: defect as Defect,
      fails: fails!,
      breaks: DEFECTS[defect as Defect],
    })),
  )(
    'fails exactly its checks behind a server that $breaks',
    async ({ defect, fails }) => {
      const local = await startLocalAdapter();
      try {
        const broken = await startBrokenServer(local.target, defect);
        try {
          expect(failedIn(await runSuite(broken.target, { knownGaps: KNOWN_GAPS })).sort()).toEqual([...fails].sort());
        } finally {
          await broken.close();
        }
      } finally {
        await local.close();
      }
    },
    60_000,
  );

  it('files no issue for a task it refuses, such as one that would close a waiting loop', async () => {
    const local = await startLocalAdapter();
    try {
      const agent = mcpApi(local.target, 'agent');
      const github = new GitHub(local.githubApi!, local.githubToken);
      const first = (await agent.create({ title: 'Ship the page' })).value!.id;
      const second = (await agent.create({ title: 'Write the copy', dependsOn: [first] })).value!.id;
      const issues = (await github.listIssues(local.repository)).length;
      const connection = await new McpConnection(
        new URL('/mcp', local.target.url),
        local.target.senders.agent.headers,
      ).initialize();
      const refused = await connection.callTool('create_task', {
        project: local.target.projects.main,
        title: 'Review it',
        depends_on: [second],
        blocks: [first],
      });
      expect([refused.isError, refused.text.split('\n')[0]?.startsWith('refused:')]).toEqual([true, true]);
      expect((await github.listIssues(local.repository)).length).toBe(issues);
    } finally {
      await local.close();
    }
  }, 60_000);

  it('links a task to one in a project the sender only reads, and leaves that task’s own link to it alone', async () => {
    const local = await startLocalAdapter();
    try {
      const agent = mcpApi(local.target, 'agent');
      const person = mcpApi(local.target, 'person');
      const readOnly = local.target.projects.readOnly;
      const theirs = (await person.create({ project: readOnly, title: 'Change the shared schema' })).value!.id;
      const mine = (await agent.create({ title: 'Read the new schema' })).value!.id;
      expect((await agent.link(mine, theirs, 'merges-after')).ok).toBe(true);
      const read = (await agent.read(theirs)).value!;
      expect(read.task.dependents).toEqual([expect.objectContaining({ id: mine, type: 'merges-after' })]);
      expect((await agent.link(mine, theirs, 'blocks')).refusal?.kind).toBe('refused');

      const other = (await person.create({ project: readOnly, title: 'Rename the schema' })).value!.id;
      expect((await person.link(other, mine, 'related')).ok).toBe(true);
      const refused = await agent.link(mine, other, 'merges-after');
      expect([refused.refusal?.kind, refused.refusal?.text.includes('reading only')]).toEqual(['refused', true]);
      expect((await agent.read(mine)).value!.task.dependents).toEqual([
        expect.objectContaining({ id: other, type: 'related' }),
      ]);
    } finally {
      await local.close();
    }
  }, 60_000);

  it('names a task by one spelling of its issue number, and refuses an argument name the tool does not own', async () => {
    const local = await startLocalAdapter();
    try {
      const agent = mcpApi(local.target, 'agent');
      const id = (await agent.create({ title: 'Count the visits' })).value!.id;
      const [prefix, number] = id.split('-') as [string, string];
      for (const alias of [`${prefix}-0${number}`, `${prefix}-${number}.0`, `${prefix}-${number}e0`]) {
        const claimed = await agent.claim(alias);
        expect([alias, claimed.ok, claimed.refusal?.kind]).toEqual([alias, false, 'refused']);
      }
      expect((await agent.claim(id)).ok).toBe(true);
      const connection = await new McpConnection(
        new URL('/mcp', local.target.url),
        local.target.senders.agent.headers,
      ).initialize();
      for (const args of [{ title: 'x', toString: 1 }, JSON.parse('{"title": "x", "__proto__": {}}') as object]) {
        const answer = await connection.callTool('create_task', { project: local.target.projects.main, ...args });
        expect([answer.isError, answer.text.split('\n')[0]?.startsWith('invalid arguments: unknown argument')]).toEqual(
          [true, true],
        );
      }
    } finally {
      await local.close();
    }
  }, 60_000);

  it('keeps each task an issue people can read in GitHub, and takes up an issue filed there', async () => {
    const local = await startLocalAdapter();
    try {
      const agent = mcpApi(local.target, 'agent');
      const github = new GitHub(local.githubApi!, local.githubToken);
      const repository = local.repository;
      const filed = await agent.create({
        title: 'Shrink the images',
        description: 'They load slowly.',
        labels: ['ui'],
      });
      expect(filed.ok).toBe(true);
      const id = filed.value!.id;
      const number = Number(id.slice(id.indexOf('-') + 1));
      await agent.comment(id, 'Measured: 2 MB each.');
      await agent.close(id, { reason: 'Shrunk to 200 KB', link: 'https://example.com/report' });
      const issue = (await github.getIssue(repository, number))!;
      expect([issue.title, issue.body, issue.state, issue.state_reason]).toEqual([
        'Shrink the images',
        expect.stringMatching(/^They load slowly\.\n\n<!-- ntasks-write:[\da-f-]+ -->$/u),
        'closed',
        'completed',
      ]);
      expect(issue.labels.map((label) => (typeof label === 'string' ? label : label.name))).toEqual([
        local.mainLabel,
        'ui',
      ]);
      const comments = (await github.listComments(repository, number)).map((comment) => comment.body);
      expect(comments).toEqual([
        expect.stringContaining('Measured: 2 MB each.\n\n— agent:Conformance agent A\n\n<!-- ntasks-write:'),
        expect.stringContaining(
          'Closed as done: Shrunk to 200 KB\nhttps://example.com/report\n\n— agent:Conformance agent A\n\n<!-- ntasks-write:',
        ),
      ]);

      const outside = await github.createIssue(repository, {
        title: 'Filed in GitHub',
        body: 'By a person.',
        labels: [local.mainLabel],
      });
      const taken = `${id.slice(0, id.indexOf('-'))}-${outside.number}`;
      const ready = await agent.ready();
      expect(ready.ok && ready.value.includes(taken)).toBe(true);
      expect((await agent.claim(taken)).ok).toBe(true);
      const history = await agent.history(taken);
      expect(history.ok && history.value.map((event) => [event.actions, event.actor]).reverse()).toEqual([
        [['created'], 'swp-adapter'],
        [['claimed'], 'agent:Conformance agent A'],
      ]);
    } finally {
      await local.close();
    }
  }, 60_000);
});

describe('an epic the adapter closed', () => {
  it('reopens with its task, unless an older ledger records the close without marking it the adapter’s own', async () => {
    const fake = await startFakeGitHub('token');
    try {
      const projectId = 'p1';
      const config = checkConfig({
        githubApi: fake.url,
        ledger: null,
        projects: [{ projectId, key: 'web', name: 'Website', prefix: 'web', repository: 'example/site' }],
        senders: [],
      });
      const ledger = new Ledger(null);
      const engine = new Engine(config, new GitHub(fake.url, 'token'), ledger);
      const sender: Sender = {
        id: 'a',
        kind: 'agent',
        actor: 'agent:Builder',
        projects: new Map([[projectId, 'write']]),
      };
      const filed = async (args: Record<string, unknown>) => String((await engine.create(sender, args)).id);
      const epicsWith = async () => {
        const epic = await filed({ project: 'web', title: 'Launch', type: 'epic' });
        const child = await filed({ project: 'web', title: 'Page', parent: epic });
        await engine.close(sender, { task: child, reason: 'Shipped', link: 'https://example.com/page' });
        expect(ledger.data.tasks[epic]).toMatchObject({ status: 'closed', closedBy: OWN_ACTOR, closedOnItsOwn: true });
        return { epic, child };
      };

      const marked = await epicsWith();
      await engine.update(sender, { task: marked.child, status: 'open' });
      expect(ledger.data.tasks[marked.epic]!.status).toBe('open');

      // Before the adapter marked its own closes, a service of its name could have closed an epic.
      const older = await epicsWith();
      await ledger.transaction((draft) => {
        delete draft.tasks[older.epic]!.closedOnItsOwn;
      });
      await engine.update(sender, { task: older.child, status: 'open' });
      expect(ledger.data.tasks[older.epic]!.status).toBe('closed');
    } finally {
      await fake.close();
    }
  });
});

describe('a write that stops partway', () => {
  const REPOSITORY = 'example/site';
  const sender = (name: string): Sender => ({
    id: name,
    kind: 'agent',
    actor: `agent:${name}`,
    projects: new Map([['p1', 'write']]),
  });
  const builder = sender('Builder');
  let fake: FakeGitHub;
  let folder: string;
  let github: GitHub;

  beforeEach(async () => {
    fake = await startFakeGitHub('token');
    github = new GitHub(fake.url, 'token');
    folder = mkdtempSync(join(tmpdir(), 'swp-unfinished-'));
  });
  afterEach(async () => {
    chmodSync(folder, 0o700);
    rmSync(folder, { recursive: true, force: true });
    await fake.close();
  });

  /** The adapter over the ledger file, as a new process starts it. */
  function started() {
    const path = join(folder, 'ledger.json');
    const config = checkConfig({
      githubApi: fake.url,
      ledger: path,
      projects: [{ projectId: 'p1', key: 'web', name: 'Website', prefix: 'web', repository: REPOSITORY }],
      senders: [],
    });
    const ledger = new Ledger(path);
    return { ledger, engine: new Engine(config, new GitHub(fake.url, 'token'), ledger) };
  }
  const commentsOn = async (id: string) =>
    (await github.listComments(REPOSITORY, Number(id.slice('web-'.length)))).map((comment) => comment.body);

  /** An epic with one open task under it. */
  async function epicOf(engine: Engine) {
    const epic = String((await engine.create(builder, { title: 'Launch', type: 'epic' })).id);
    const child = String((await engine.create(builder, { title: 'Page', parent: epic })).id);
    return { epic, child, close: { task: child, reason: 'Shipped', link: 'https://example.com/page' } };
  }

  it.each(['sent again', 'sent again after a restart', 'finished by the restart'])(
    'is one issue with its claim, links and history when the ledger was not saved after GitHub filed it: %s',
    async (how) => {
      const first = started();
      const design = String((await first.engine.create(builder, { title: 'Draw the page' })).id);
      const call = { title: 'Build the page', claim: true, related: [design], idempotency_key: 'build-the-page' };
      fake.fault = (method, path) => {
        if (method === 'POST' && path.endsWith('/issues')) chmodSync(folder, 0o500);
        return undefined;
      };
      await expect(first.engine.create(builder, call)).rejects.toThrow(/could not be saved/u);
      chmodSync(folder, 0o700);
      fake.fault = null;

      const { engine, ledger } = how === 'sent again' ? first : started();
      if (how === 'finished by the restart') await engine.finish();
      const { id, replayed } = await engine.create(builder, call);

      expect(replayed).toBe(how === 'finished by the restart');
      expect((await github.listIssues(REPOSITORY)).map((issue) => issue.title)).toEqual([
        'Draw the page',
        'Build the page',
      ]);
      expect(ledger.data.tasks[String(id)]).toMatchObject({ status: 'in_progress', assignee: 'agent:Builder' });
      expect(ledger.data.links).toEqual([{ from: id, to: design, type: 'related' }]);
      expect(ledger.data.history.filter((event) => event.task === id).map((event) => event.actions)).toEqual([
        ['created', 'claimed'],
      ]);
      expect(ledger.data.unfinished).toEqual({});
      expect((await engine.create(builder, call)).replayed).toBe(true);
    },
  );

  it('leaves one close comment when GitHub refuses its last change and it is sent again', async () => {
    const { engine, ledger } = started();
    const { epic, child, close } = await epicOf(engine);
    fake.fault = (method, path) => (method === 'PATCH' && path.endsWith(`/${epic.slice(4)}`) ? 422 : undefined);
    await expect(engine.close(builder, close)).rejects.toThrow(/422/u);
    expect(ledger.data.tasks[child]!.status).toBe('open');

    // The refused write stops no later one, and none of them finishes it.
    await engine.create(builder, { title: 'Write the copy' });
    expect(ledger.data.tasks[child]!.status).toBe('open');
    fake.fault = null;
    await engine.close(builder, close);

    expect(await commentsOn(child)).toHaveLength(1);
    expect([child, epic].map((id) => ledger.data.tasks[id]!.status)).toEqual(['closed', 'closed']);
  });

  it('is refused to its sender once the sender may only read, and stays to be finished', async () => {
    const { engine, ledger } = started();
    const { epic, child, close } = await epicOf(engine);
    fake.fault = (method, path) => (method === 'PATCH' && path.endsWith(`/${epic.slice(4)}`) ? 422 : undefined);
    await expect(engine.close(builder, close)).rejects.toThrow(/422/u);
    fake.fault = null;

    const reader: Sender = { ...builder, projects: new Map([['p1', 'read']]) };
    await expect(engine.close(reader, close)).rejects.toThrow(/granted to you for reading only/u);
    expect((await github.getIssue(REPOSITORY, Number(epic.slice(4))))!.state).toBe('open');
    expect(ledger.data.tasks[child]!.status).toBe('open');

    await engine.close(builder, close);
    expect(await commentsOn(child)).toHaveLength(1);
    expect([child, epic].map((id) => ledger.data.tasks[id]!.status)).toEqual(['closed', 'closed']);
  });

  it('is finished before another write when GitHub did not answer its last change', async () => {
    const { engine, ledger } = started();
    const { epic, child, close } = await epicOf(engine);
    fake.fault = (method, path) => (method === 'PATCH' && path.endsWith(`/${epic.slice(4)}`) ? 'unheard' : undefined);
    await expect(engine.close(builder, close)).rejects.toMatchObject({ status: 0 });
    // No other write runs over the half-made one while GitHub still does not answer.
    // It is told that much; what GitHub said, which names the repository, goes to the log.
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(engine.claim(sender('Other'), { task: child })).rejects.toThrow(
      /^unavailable: GitHub made part of an earlier call, which must finish first\.$/u,
    );
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^An earlier close_task call is left to finish/u));
    log.mockRestore();
    fake.fault = null;

    await expect(engine.claim(sender('Other'), { task: child })).rejects.toThrow(/is closed/u);
    expect(ledger.data.tasks[child]).toMatchObject({ status: 'closed', closedBy: 'agent:Builder' });
    expect(ledger.data.tasks[epic]!.status).toBe('closed');
    expect(await commentsOn(child)).toHaveLength(1);
  });

  it('recovers the same issue after a label change and a restart', async () => {
    const { engine } = started();
    const call = { title: 'Build search', claim: true, idempotency_key: 'file-search' };
    fake.fault = (method, path) => (method === 'POST' && path.endsWith('/issues') ? 'unanswered' : undefined);
    await expect(engine.create(builder, call)).rejects.toMatchObject({ status: 0 });
    fake.fault = null;
    const [issue] = await github.listIssues(REPOSITORY);
    await github.updateIssue(REPOSITORY, issue!.number, { labels: ['triage'] });
    const restarted = started();
    const { id } = await restarted.engine.create(builder, call);
    expect(id).toBe(`web-${issue!.number}`);
    expect(restarted.ledger.data.tasks[String(id)]?.assignee).toBe(builder.actor);
    expect(await github.listIssues(REPOSITORY)).toHaveLength(1);
  });

  it('leaves a matching issue alone when GitHub never got the request', async () => {
    const existing = await github.createIssue(REPOSITORY, { title: 'Build search', body: '', labels: [] });
    fake.fault = (method) => (method === 'POST' ? 'unheard' : undefined);
    await expect(started().engine.create(builder, { title: 'Build search', claim: true })).rejects.toMatchObject({
      status: 0,
    });
    fake.fault = null;
    const { engine, ledger } = started();
    await engine.finish();
    expect(ledger.data.tasks[`web-${existing.number}`]).toBeUndefined();
    expect(await github.listIssues(REPOSITORY)).toHaveLength(1);
  });

  it('is forgotten when GitHub never got its first change', async () => {
    const { engine, ledger } = started();
    fake.fault = (method) => (method === 'POST' ? 'unheard' : undefined);
    await expect(engine.create(builder, { title: 'Build the page' })).rejects.toMatchObject({ status: 0 });
    fake.fault = null;

    await engine.create(builder, { title: 'Build the new page' });
    expect((await github.listIssues(REPOSITORY)).map((issue) => issue.title)).toEqual(['Build the new page']);
    expect(ledger.data.unfinished).toEqual({});
  });

  it('finds the comment GitHub posted without answering, and closes an issue filed in GitHub that it had already closed there', async () => {
    const { number } = await github.createIssue(REPOSITORY, { title: 'Filed in GitHub', body: '', labels: [] });
    const { engine, ledger } = started();
    const id = `web-${number}`;
    const close = { task: id, reason: 'Fixed', link: 'https://example.com/fix' };
    fake.fault = (method, path) => (method === 'POST' && path.endsWith('/comments') ? 'unanswered' : undefined);
    await expect(engine.close(builder, close)).rejects.toMatchObject({ status: 0 });
    fake.fault = null;

    await engine.close(builder, close);
    expect(ledger.data.tasks[id]).toMatchObject({ status: 'closed', closedBy: 'agent:Builder' });
    expect(await commentsOn(id)).toHaveLength(1);
  });
});

describe('an assignment', () => {
  it('that has ended changes nothing in GitHub, and a hold an older ledger recorded has none until it is claimed again', async () => {
    const fake = await startFakeGitHub('token');
    try {
      const projectId = 'p1';
      const repository = 'example/site';
      const config = checkConfig({
        githubApi: fake.url,
        ledger: null,
        projects: [{ projectId, key: 'web', name: 'Website', prefix: 'web', repository }],
        senders: [],
      });
      const ledger = new Ledger(null);
      const github = new GitHub(fake.url, 'token');
      const engine = new Engine(config, github, ledger);
      const sender: Sender = {
        id: 'a',
        kind: 'agent',
        actor: 'agent:Builder',
        projects: new Map([[projectId, 'write']]),
      };
      const id = String((await engine.create(sender, { project: 'web', title: 'Resize the logo', claim: true })).id);
      const record = () => ledger.data.tasks[id]!;
      const ended = record().assignment!;
      await engine.update(sender, { task: id, assignee: '' });
      await engine.claim(sender, { task: id });
      const current = record().assignment!;
      expect(current).toBeGreaterThan(ended);
      for (const write of [
        () => engine.comment(sender, { task: id, text: 'Logo resized.', assignment: ended }),
        () =>
          engine.close(sender, { task: id, reason: 'Resized', link: 'https://example.com/logo', assignment: ended }),
      ])
        await expect(write()).rejects.toThrow(/is not the claim in effect/u);
      const issue = (await github.getIssue(repository, record().number))!;
      expect([issue.state, (await github.listComments(repository, record().number)).length]).toEqual(['open', 0]);

      await ledger.transaction((draft) => {
        delete draft.tasks[id]!.assignment;
      });
      expect((await engine.read(sender, id)).task.assignment).toBeNull();
      await expect(engine.update(sender, { task: id, title: 'Resize it', assignment: current })).rejects.toThrow(
        /made before assignments were kept/u,
      );
      await engine.update(sender, { task: id, assignee: '' });
      await engine.claim(sender, { task: id });
      expect(record().assignment).toBe(record().version);
    } finally {
      await fake.close();
    }
  });
});

describe('the GitHub client', () => {
  it('sends a read again after a server error, never a create, and answers a GitHub that does not answer, or answers what it cannot read, as unavailable', async () => {
    const seen: string[] = [];
    const flaky = createServer((request, response) => {
      seen.push(request.method ?? '');
      const failing = seen.filter((method) => method === request.method).length === 1;
      response.writeHead(failing ? 502 : 200, { 'content-type': 'application/json' });
      response.end(failing ? '{}' : JSON.stringify({ number: 1, title: 'x', state: 'open', labels: [], user: null }));
    });
    await new Promise<void>((resolve) => flaky.listen(0, '127.0.0.1', resolve));
    try {
      const github = new GitHub(`http://127.0.0.1:${(flaky.address() as AddressInfo).port}`, 'token');
      await expect(github.createIssue('example/site', { title: 'x', body: '', labels: [] })).rejects.toMatchObject({
        status: 502,
      });
      expect((await github.getIssue('example/site', 1))?.number).toBe(1);
      expect(seen).toEqual(['POST', 'GET', 'GET']);
    } finally {
      await new Promise((resolve) => flaky.close(resolve));
    }
    await expect(new GitHub('http://127.0.0.1:1', 'token').getIssue('example/site', 1)).rejects.toMatchObject({
      status: 0,
    });
    const stalling = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      if (request.url?.endsWith('/1')) response.write('{"number": 1');
      else response.end('{"number":');
    });
    await new Promise<void>((resolve) => stalling.listen(0, '127.0.0.1', resolve));
    try {
      const github = new GitHub(`http://127.0.0.1:${(stalling.address() as AddressInfo).port}`, 'token', {
        timeout: 300,
      });
      for (const number of [1, 2])
        await expect(github.getIssue('example/site', number), `issue ${number}`).rejects.toMatchObject({ status: 0 });
    } finally {
      stalling.closeAllConnections();
      await new Promise((resolve) => stalling.close(resolve));
    }
  }, 20_000);
});

describe('the configuration', () => {
  const token = 'a'.repeat(64);
  const project = { projectId: 'p1', key: 'web', name: 'Website', prefix: 'web', repository: 'example/site' };
  const sender = { kind: 'agent', name: 'Claude', tokenSha256: token, projects: { p1: 'write' } } as const;
  const config = (change: Partial<AdapterConfig>): AdapterConfig => ({
    githubApi: 'https://api.github.com',
    ledger: null,
    projects: [project],
    senders: [sender],
    ...change,
  });

  it('refuses two projects with one id, two senders with one token, and a kind it does not know', () => {
    expect(() => checkConfig(config({}))).not.toThrow();
    expect(() => checkConfig(config({ projects: [project, { ...project, prefix: 'web2', key: 'web2' }] }))).toThrow(
      /projectId p1/u,
    );
    expect(() => checkConfig(config({ senders: [sender, { ...sender, name: 'Other' }] }))).toThrow(/tokenSha256/u);
    expect(() => checkConfig(config({ senders: [{ ...sender, kind: 'Agent' as never }] }))).toThrow(/kind/u);
  });

  it('refuses a service under the name the adapter records its own changes under', () => {
    const service = { ...sender, kind: 'service', name: 'github-adapter' } as const;
    expect(() => checkConfig(config({ senders: [service] }))).toThrow(/its own changes/u);
    expect(() => checkConfig(config({ senders: [{ ...sender, name: 'github-adapter' }] }))).not.toThrow();
  });
});
