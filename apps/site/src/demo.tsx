import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { HashRouter, useLocation } from 'react-router-dom';
import { NtasksApp } from '@notice-cx/ntasks-ui';
import { createFixtureTasksApi } from '@notice-cx/ntasks-ui/fixture';
import {
  FIXTURE_USER,
  fixtureWorkspaces,
  HANDOFF_TASK,
  sampleWorkspace,
} from '../../../packages/ui/src/api/fixture-data';
import { startHandoff } from './handoff';
import '@notice-cx/ntasks-ui/styles.css';
import '../../web/src/home.css';
import '@fontsource-variable/stack-sans-notch/index.css';
import './tokens.css';
import './demo.css';

const seed = sampleWorkspace();
// A member can answer requests and edit tasks but can't configure real-world integrations.
const workspaces = fixtureWorkspaces(Date.now(), seed);
for (const workspace of workspaces) {
  workspace.role = 'member';
  workspace.members = workspace.members.map((member) =>
    member.userId === FIXTURE_USER.userId ? { ...member, role: 'member' } : member,
  );
}
const changes = new EventTarget();
const api = {
  ...createFixtureTasksApi({
    workspaces,
    rules: true,
    onTaskChange: () => changes.dispatchEvent(new Event('edit')),
  }),
  rememberWorkspace: false,
  subscribeToTasks(refresh: () => void) {
    changes.addEventListener('change', refresh);
    return () => changes.removeEventListener('change', refresh);
  },
};

const handoffPath = '/tasks/' + HANDOFF_TASK;

// Keep app navigation on the static demo page, including Back and reload.
if (!location.hash) {
  const view = new URLSearchParams(location.search).get('view');
  const goal = seed.home?.planning?.web?.goal;
  const pages = new Map([
    ['decision', '/tasks/focus?task=web-d4x1'],
    ['task', '/tasks/web-k3m9.2'],
    ['project', '/areas/web/projects/web-k3m9'],
    ['live', '/tasks/activity'],
    ['goal', goal && '/areas/web/goals/' + goal.id],
  ]);
  history.replaceState(null, '', '#' + (pages.get(view ?? '') ?? handoffPath));
}
const steps = location.hash === '#' + handoffPath ? startHandoff(seed) : [];

function reset() {
  history.replaceState(null, '', location.pathname + location.search);
  location.reload();
}

function DemoControls() {
  const { pathname } = useLocation();
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = step < steps.length;
  const current = steps[step];
  const next = steps[step + 1];
  const pause = () => setPlaying(false);

  useEffect(() => {
    if (!active) return;
    if (pathname !== handoffPath) {
      setStep(steps.length);
      return;
    }
    const root = document.getElementById('root')!;
    const stop = () => setStep(steps.length);
    const events = new AbortController();
    const { signal } = events;
    // Wait for the lazy task page, then leave the disclosure under the visitor's control.
    const reveal = () => {
      const checks = root.querySelector<HTMLDetailsElement>('[aria-label="Work summary"] details');
      if (checks) {
        observer.disconnect();
        checks.open = true;
        setReady(true);
      }
    };
    const observer = new MutationObserver(reveal);
    observer.observe(root, { childList: true, subtree: true });
    reveal();
    root.addEventListener('pointerdown', pause, { signal });
    root.addEventListener('focusin', pause, { signal });
    document.addEventListener('visibilitychange', pause, { signal });
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.target === document.body) pause();
      },
      { signal },
    );
    // Once the visitor writes or leaves this task, the workspace is theirs.
    changes.addEventListener('edit', stop, { signal });
    return () => {
      events.abort();
      observer.disconnect();
    };
  }, [active, pathname]);

  async function advance() {
    if (!next?.run || location.hash !== '#' + handoffPath) return;
    try {
      await next.run();
      changes.dispatchEvent(new Event('change'));
      setStep(step + 1);
    } catch {
      setFailed(true);
      setStep(steps.length);
    }
  }

  useEffect(() => {
    if (!playing || !next || !ready || document.hidden) return;
    const timer = window.setTimeout(() => void advance(), 4200);
    return () => window.clearTimeout(timer);
  }, [playing, ready, step]);

  if (!current)
    return (
      <>
        <span>
          {failed ? 'Handoff stopped' : 'Sample workspace'}
          <span className="hint"> · Changes reset on reload</span>
        </span>
        <button type="button" id="reset" onClick={reset}>
          Reset demo
        </button>
      </>
    );
  return (
    <div className="handoff">
      <span className="demo-label">
        Sample handoff{' '}
        <span>
          {step + 1} of {steps.length}
        </span>
      </span>
      <strong role="status">
        <svg aria-hidden="true">
          <use href={'#i-' + current.actor} />
        </svg>
        {current.caption}
      </strong>
      <div className="playback">
        {next ? (
          <>
            <button type="button" disabled={!ready} onClick={() => setPlaying(!playing)}>
              {playing ? 'Pause' : 'Play'}
            </button>
            <button
              type="button"
              disabled={!ready}
              onClick={() => {
                pause();
                void advance();
              }}
            >
              Next
            </button>
          </>
        ) : (
          <button type="button" onClick={reset}>
            Replay
          </button>
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <HashRouter>
    {createPortal(<DemoControls />, document.getElementById('demo-controls')!)}
    <NtasksApp
      api={api}
      areaBasePath="/areas"
      homeAtRoot
      theme={document.documentElement.classList.contains('dark') ? 'dark' : 'light'}
    />
  </HashRouter>,
);
