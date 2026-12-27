import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixtureTasksApi } from '@/api/fixture';
import type { LiveTask } from '@/api/types';
import { createAnswerQueue, HIDE_AFTER_SEND_MS, UNDO_WINDOW_MS, type AnswerQueue } from '@/lib/answer-queue';
import { keepAnswers, takeAnswers, type KeptAnswer } from '@/lib/kept-answers';
import {
  boardRows,
  claimedModel,
  closeAttribution,
  closeAsReason,
  closeNote,
  deliveryWait,
  inboxAsk,
  inboxOrder,
  waitsOnPerson,
} from '@/lib/task-model';
import { MarkdownText, taskListItems, toggleTaskListLine } from '@/routes/tasks/task-markdown';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

function task(fields: Partial<LiveTask>): LiveTask {
  return {
    id: 'web-a1',
    title: 'A task',
    status: 'open',
    priority: 2,
    issueType: 'task',
    assignee: null,
    updatedAt: '2026-11-01T00:00:00Z',
    closedAt: null,
    createdAt: '2026-11-01T00:00:00Z',
    parent: null,
    deferUntil: null,
    description: '',
    acceptance: '',
    labels: [],
    ready: true,
    dependencies: [],
    comments: 0,
    metadata: null,
    startedAt: null,
    closeReason: null,
    awaitType: null,
    ...fields,
  };
}

describe('what waits on a person', () => {
  it('is an open approval, or a ready task labelled human that nobody answered', () => {
    expect(inboxAsk(task({ issueType: 'gate', awaitType: 'human', ready: false }))).toBe('approve');
    expect(inboxAsk(task({ labels: ['human'] }))).toBe('done');
    expect(inboxAsk(task({ labels: ['human'], issueType: 'decision' }))).toBe('answer');
    expect(
      inboxAsk(
        task({
          labels: ['human'],
          choices: {
            question: 'Which?',
            options: [
              { key: 'a', label: 'A', recommended: true },
              { key: 'b', label: 'B' },
            ],
          },
        }),
      ),
    ).toBe('choose');
    expect(waitsOnPerson(task({ labels: ['human'], ready: false }))).toBe(false);
    expect(waitsOnPerson(task({ labels: ['human'], status: 'deferred' }))).toBe(false);
    expect(
      waitsOnPerson(
        task({ labels: ['human'], choice: { option: 'a', label: 'A', by: 'x', at: '2026-11-01T00:00:00Z' } }),
      ),
    ).toBe(false);
    expect(waitsOnPerson(task({ issueType: 'gate', awaitType: 'timer' }))).toBe(false);
  });

  it('orders an approval by the urgency of the work it holds back', () => {
    const rows = boardRows('web', [
      task({ id: 'web-g1', issueType: 'gate', awaitType: 'human', priority: 3 }),
      task({ id: 'web-q1', labels: ['human'], priority: 1 }),
      task({
        id: 'web-w1',
        priority: 0,
        ready: false,
        dependencies: [{ id: 'web-g1', type: 'blocks', title: null, status: 'open' }],
      }),
    ]);
    const asks = rows.filter((row) => inboxAsk(row) !== null).sort(inboxOrder);
    expect(asks.map((row) => row.id)).toEqual(['web-g1', 'web-q1']);
    expect(asks[0]?.proceeds?.map((row) => row.id)).toEqual(['web-w1']);
  });
});

describe('the fixture API', () => {
  it('answers the same write again from its retry key, and refuses the key for a different change', async () => {
    const api = createFixtureTasksApi();
    const first = await api.createTask({ project: 'web', title: 'Once' }, { idempotencyKey: 'key-1' });
    await expect(api.createTask({ project: 'web', title: 'Once' }, { idempotencyKey: 'key-1' })).resolves.toEqual(
      first,
    );
    expect(api.state.tasks.filter((task) => task.title === 'Once')).toHaveLength(1);
    await expect(
      api.createTask({ project: 'web', title: 'Changed' }, { idempotencyKey: 'key-1' }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'idempotency_conflict',
    });
    await expect(api.comment('web-b2r6', 'web', 'Once', { idempotencyKey: 'key-1' })).rejects.toMatchObject({
      code: 'idempotency_conflict',
    });
    await api.comment('web-b2r6', 'web', 'A note', { idempotencyKey: 'key-2' });
    await api.comment('web-b2r6', 'web', 'A note', { idempotencyKey: 'key-2' });
    expect(api.state.comments.get('web-b2r6')).toHaveLength(1);
  });
});

describe('the fixture API retry keys on answers', () => {
  it('applies an answer, a pick and an approval once when they are sent again with their key', async () => {
    const api = createFixtureTasksApi();
    const comments = () => api.state.comments.get('web-q8n5')?.length ?? 0;
    await api.respond('web-q8n5', 'web', 'support@example.com', { idempotencyKey: 'answer-1' });
    await api.respond('web-q8n5', 'web', 'support@example.com', { idempotencyKey: 'answer-1' });
    expect(comments()).toBe(1);
    await api.choose('web-d4x1', 'web', 'a', undefined, { idempotencyKey: 'pick-1' });
    await expect(api.choose('web-d4x1', 'web', 'a', undefined, { idempotencyKey: 'pick-1' })).resolves.toBeUndefined();
    await api.resolveGate('web-g7p2', 'web', undefined, { idempotencyKey: 'approve-1' });
    await expect(
      api.resolveGate('web-g7p2', 'web', undefined, { idempotencyKey: 'approve-1' }),
    ).resolves.toBeUndefined();
    await expect(
      api.respond('web-q8n5', 'web', 'Another answer', { idempotencyKey: 'answer-1' }),
    ).rejects.toMatchObject({
      code: 'idempotency_conflict',
    });
  });

  it('applies an update, a close and a decline once per key, and a refused write leaves its key unused', async () => {
    const api = createFixtureTasksApi();
    const task = (id: string) => api.state.tasks.find((entry) => entry.id === id);
    await api.updateTask('web-t5w3', 'web', { claim: true }, { idempotencyKey: 'claim-1' });
    await api.updateTask('web-t5w3', 'web', { claim: true }, { idempotencyKey: 'claim-1' });
    await expect(
      api.updateTask('web-t5w3', 'web', { priority: 0 }, { idempotencyKey: 'claim-1' }),
    ).rejects.toMatchObject({
      code: 'idempotency_conflict',
    });
    expect(task('web-t5w3')?.priority).toBe(3);

    // Refused for a missing reason, so the key is still free for the corrected close.
    await expect(api.closeTask('web-t5w3', 'web', ' ', { idempotencyKey: 'close-1' })).rejects.toMatchObject({
      code: 'task_refused',
    });
    await api.closeTask('web-t5w3', 'web', 'Renamed in 1a2b3c4', { idempotencyKey: 'close-1' });
    await expect(
      api.closeTask('web-t5w3', 'web', 'Renamed in 1a2b3c4', { idempotencyKey: 'close-1' }),
    ).resolves.toBeUndefined();
    expect(task('web-t5w3')?.closeReason).toBe('Renamed in 1a2b3c4');

    await api.dismiss('docs-r4s9', 'docs', 'Not needed', { idempotencyKey: 'decline-1' });
    await expect(
      api.dismiss('docs-r4s9', 'docs', 'Not needed', { idempotencyKey: 'decline-1' }),
    ).resolves.toBeUndefined();
    await expect(
      api.dismiss('docs-r4s9', 'docs', 'Other reason', { idempotencyKey: 'decline-1' }),
    ).rejects.toMatchObject({
      code: 'idempotency_conflict',
    });
  });
});

describe('who closed and claimed a task', () => {
  it("reads the server's own fields first, and NoticeOS's metadata keys otherwise", () => {
    const at = '2026-11-01T00:00:00.000Z';
    const closed = task({
      status: 'closed',
      closedAt: at,
      metadata: { noticeos_closed_by: 'older', noticeos_closed_at: at },
    });
    expect(closeAttribution({ ...closed, closedBy: 'Example Owner', closedModel: 'example-model' })).toEqual({
      by: 'Example Owner',
      model: 'example-model',
    });
    expect(closeAttribution(closed)).toEqual({ by: 'older', model: null });
    expect(claimedModel(task({ assigneeModel: 'example-model', metadata: { noticeos_claimed_model: 'older' } }))).toBe(
      'example-model',
    );
    expect(claimedModel(task({ metadata: { noticeos_claimed_model: 'older' } }))).toBe('older');
  });
});

describe('a close where nothing shipped', () => {
  it("records the person's note, else the resolution's words, and shows only a note", () => {
    expect(closeAsReason({ resolution: 'duplicate', duplicateOf: 'web-b2' })).toBe('Duplicate of web-b2');
    expect(closeAsReason({ resolution: 'wont-do', note: ' Out of scope ' })).toBe('Out of scope');
    expect(closeNote('Duplicate of web-b2', 'duplicate', 'web-b2')).toBeNull();
    expect(closeNote('Dismissed: not needed', 'wont-do', null)).toBe('not needed');
    expect(closeNote('Landed in 1a2b3c4', 'done', null)).toBe('Landed in 1a2b3c4');
  });
});

describe('the Undo window', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends after the window, and Undo cancels an answer not yet sent', async () => {
    const queue = createAnswerQueue();
    const sent: string[] = [];
    queue.schedule({
      workspace: 'one',
      id: 'web-a1',
      group: 'one',
      send: async () => {
        sent.push('web-a1');
      },
    });
    queue.schedule({
      workspace: 'one',
      id: 'web-a2',
      group: 'two',
      send: async () => {
        sent.push('web-a2');
      },
    });
    expect(queue.hides('one', 'web-a1', null)).toBe(true);
    expect(queue.undoGroup('two')).toBe(1);
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    expect(sent).toEqual(['web-a1']);
    expect(queue.hides('one', 'web-a2', Date.now())).toBe(false);
    // Hidden while the read on screen was received before the answer went, by this browser's clock.
    const before = Date.now() - 1;
    expect(queue.hides('one', 'web-a1', before)).toBe(true);
    expect(queue.hides('one', 'web-a1', Date.now() + 1)).toBe(false);
    // Once a later read has shown it, it stays shown.
    expect(queue.hides('one', 'web-a1', before)).toBe(false);
  });

  it('stops hiding a sent answer that no later read follows', async () => {
    const queue = createAnswerQueue();
    queue.schedule({ workspace: 'one', id: 'web-a1', send: async () => {} });
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    const read = Date.now() - 1;
    expect(queue.hides('one', 'web-a1', read)).toBe(true);
    await vi.advanceTimersByTimeAsync(HIDE_AFTER_SEND_MS + 1);
    expect(queue.hides('one', 'web-a1', read)).toBe(false);
  });

  it('hides a sent answer until a later read for a page that keeps its last one', async () => {
    const queue = createAnswerQueue();
    queue.schedule({ workspace: 'one', id: 'web-a1', send: async () => {} });
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    const read = Date.now() - 1;
    await vi.advanceTimersByTimeAsync(HIDE_AFTER_SEND_MS + 1);
    // Another page asking first changes nothing.
    expect(queue.hides('one', 'web-a1', read)).toBe(false);
    expect(queue.hides('one', 'web-a1', read, true)).toBe(true);
    expect(queue.hides('one', 'web-a1', Date.now(), true)).toBe(false);
  });

  it('tells its readers when the hiding of a sent answer ends', async () => {
    const queue = createAnswerQueue();
    queue.schedule({ workspace: 'one', id: 'web-a1', send: async () => {} });
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    const read = Date.now() - 1;
    const before = queue.version();
    await vi.advanceTimersByTimeAsync(HIDE_AFTER_SEND_MS + 1);
    // The queue told its readers on its own, with no call for this task in between.
    expect(queue.version()).toBeGreaterThan(before);
    expect(queue.hides('one', 'web-a1', read)).toBe(false);
  });

  it('sends what is waiting when the page it is attached to is left, and only while attached', () => {
    const queue = createAnswerQueue();
    const sent: boolean[] = [];
    const detach = queue.attach(window);
    queue.schedule({
      workspace: 'one',
      id: 'web-a1',
      send: async ({ keepalive }) => {
        sent.push(keepalive);
      },
    });
    window.dispatchEvent(new Event('pagehide'));
    expect(sent).toEqual([true]);
    detach();
    queue.schedule({
      workspace: 'one',
      id: 'web-a2',
      send: async ({ keepalive }) => {
        sent.push(keepalive);
      },
    });
    window.dispatchEvent(new Event('pagehide'));
    expect(sent).toEqual([true]);
  });

  it("sends an answer in its workspace, and hides no other workspace's task with the same id", async () => {
    const queue = createAnswerQueue();
    const sent: string[] = [];
    let finish = () => {};
    queue.schedule({
      workspace: 'one',
      id: 'web-a1',
      send: ({ workspace }) => {
        sent.push(workspace);
        return new Promise((resolve) => (finish = resolve));
      },
    });
    const hidden = () => ['one', 'two'].map((workspace) => queue.hides(workspace, 'web-a1', Date.now() - 1));
    expect(hidden()).toEqual([true, false]);
    // The other workspace's answer leaves this one waiting, and each goes to its own.
    queue.schedule({
      workspace: 'two',
      id: 'web-a1',
      group: 'two',
      send: async ({ workspace }) => {
        sent.push(workspace);
      },
    });
    expect(queue.undoGroup('two')).toBe(1);
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    expect(sent).toEqual(['one']);
    expect(hidden()).toEqual([true, false]);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(hidden()).toEqual([true, false]);
  });

  describe('when the page is left', () => {
    const leave = () => window.dispatchEvent(new Event('pagehide'));

    const answered = (id: string, words: string, givenAt: number): KeptAnswer => ({
      origin: 'https://tasks.test',
      userId: 'jordan',
      workspace: { workspaceId: 'one', name: 'Example' },
      answer: { id, title: id, project: 'web', kind: 'answer', text: words },
      retryKey: `key-${words}`,
      givenAt,
    });

    /** Gives answers to one queue; each send is held until the test lets it finish. */
    function visit() {
      const queue: AnswerQueue = createAnswerQueue();
      const sent: string[] = [];
      const finish = new Map<string, () => void>();
      const give = (id: string, words: string, { givenAt = Date.now(), delayMs = UNDO_WINDOW_MS } = {}) =>
        queue.schedule({
          workspace: 'one',
          id,
          send: () => {
            sent.push(words);
            return new Promise((resolve) => finish.set(words, resolve));
          },
          givenAt,
          delayMs,
          keep: () => answered(id, words, givenAt),
        });
      return { give, sent, finish, detach: queue.attach(window) };
    }
    const keptWords = () =>
      takeAnswers('https://tasks.test', 'jordan').map(({ answer }) =>
        answer.kind === 'answer' ? answer.text : answer.kind,
      );

    it('sends an answer an earlier page kept before a newer one to its task, and drops neither', async () => {
      const { give, sent, finish, detach } = visit();
      const earlier = Date.now() - 60_000;
      give('web-a1', 'newer');
      give('web-a1', 'older', { givenAt: earlier, delayMs: 0 });
      expect(sent).toEqual(['older']);
      await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS + 10);
      expect(sent).toEqual(['older']);
      finish.get('older')!();
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual(['older', 'newer']);
      finish.get('newer')!();
      await vi.advanceTimersByTimeAsync(0);
      detach();
    });

    it('keeps the answers of two pages that close at once, in the order they were given', () => {
      const setItem = Storage.prototype.setItem;
      // The other page keeps its answer after this one has begun, and before this one's first is stored.
      const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(function (this: Storage, key, value) {
        keepAnswers([answered('web-a2', 'second', 2)]);
        setItem.call(this, key, value);
      });
      keepAnswers([answered('web-a1', 'first', 1), answered('web-a3', 'third', 3)]);
      spy.mockRestore();
      expect(keptWords()).toEqual(['first', 'second', 'third']);
      expect(keptWords()).toEqual([]);
    });

    it('sends the second of two answers while the first is still on its way, and keeps both', async () => {
      const { give, sent, detach } = visit();
      give('web-a1', 'first');
      give('web-a2', 'second');
      await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS + 10);
      expect(sent).toEqual(['first']);
      leave();
      expect(sent).toEqual(['first', 'second']);
      expect(keptWords()).toEqual(['first', 'second']);
      detach();
    });

    it('never sends an answer before an earlier one to the same task, and keeps both in order', async () => {
      const { give, sent, finish, detach } = visit();
      give('web-a1', 'first');
      await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS + 10);
      give('web-a1', 'changed my mind');
      leave();
      expect(sent).toEqual(['first']);
      finish.get('first')!();
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual(['first', 'changed my mind']);
      expect(keptWords()).toEqual(['first', 'changed my mind']);
      detach();
    });

    it('keeps nothing the server confirmed, and nothing once the same page is shown again', async () => {
      const { give, finish, detach } = visit();
      give('web-a1', 'first');
      await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS + 10);
      finish.get('first')!();
      await vi.advanceTimersByTimeAsync(0);
      give('web-a2', 'second');
      leave();
      window.dispatchEvent(new Event('pageshow'));
      expect(keptWords()).toEqual([]);
      leave();
      expect(keptWords()).toEqual(['second']);
      detach();
    });
  });
});

describe('task Markdown', () => {
  it('counts and flips a checklist line', () => {
    const text = 'Intro\n- [ ] One\n- [x] Two';
    expect(taskListItems(text)).toEqual({ done: 1, total: 2 });
    expect(toggleTaskListLine(text, 1)).toBe('Intro\n- [x] One\n- [x] Two');
    expect(toggleTaskListLine(text, 0)).toBe(text);
  });

  it('skips a checkbox inside a code block and keeps the line endings it was given', () => {
    const text = '- [ ] One\r\n```\r\n- [ ] Example\r\n```\r\n- [ ] Two';
    expect(taskListItems(text)).toEqual({ done: 0, total: 2 });
    expect(toggleTaskListLine(text, 2)).toBe(text);
    expect(toggleTaskListLine(text, 4)).toBe('- [ ] One\r\n```\r\n- [ ] Example\r\n```\r\n- [x] Two');
    expect(toggleTaskListLine('- [ ] A\r- [ ] B', 1)).toBe('- [ ] A\r- [x] B');
  });

  it('links only safe addresses and draws no raw HTML', () => {
    render(
      <MemoryRouter>
        <MarkdownText source={'[ok](https://example.com) [bad](javascript:alert(1)) <b>raw</b>'} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'ok' }).getAttribute('href')).toBe('https://example.com');
    expect(screen.queryByRole('link', { name: 'bad' })).toBeNull();
    expect(document.querySelector('[data-markdown] b')).toBeNull();
    expect(screen.queryByText(/<b>/)).toBeNull();
  });
});

describe('what a closed task’s change waits for', () => {
  const built = { status: 'closed' as const, delivery: { stage: 'built' as const } } as Pick<
    LiveTask,
    'status' | 'delivery'
  >;

  it('waits for a push while committed and a merge while built, but never for a decision or an approval', () => {
    expect(deliveryWait({ ...built, issueType: 'task' }, true)).toBe('merge');
    const committed = { ...built, delivery: { ...built.delivery!, stage: 'committed' } };
    expect(deliveryWait({ ...committed, issueType: 'task' }, false)).toBe('push');
    expect(deliveryWait({ ...built, issueType: 'decision' }, true)).toBeNull();
    expect(deliveryWait({ ...built, issueType: 'gate' }, true)).toBeNull();
  });
});
