import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { NtasksApp } from '@notice-cx/ntasks-ui';
import { createFixtureTasksApi } from '@notice-cx/ntasks-ui/fixture';
import {
  FIXTURE_USER,
  fixtureWorkspaces,
  HANDOFF_TASK,
  sampleWorkspace,
} from '../../../packages/ui/src/api/fixture-data';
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
const api = { ...createFixtureTasksApi({ workspaces, rules: true }), rememberWorkspace: false };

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
  history.replaceState(null, '', '#' + (pages.get(view ?? '') ?? '/tasks/' + HANDOFF_TASK));
}
document.getElementById('reset')!.addEventListener('click', () => {
  history.replaceState(null, '', location.pathname + location.search);
  location.reload();
});

createRoot(document.getElementById('root')!).render(
  <HashRouter>
    <NtasksApp
      api={api}
      areaBasePath="/areas"
      homeAtRoot
      theme={document.documentElement.classList.contains('dark') ? 'dark' : 'light'}
    />
  </HashRouter>,
);
