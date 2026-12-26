import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { NtasksApp } from '@notice-cx/ntasks-ui';
import { createFixtureTasksApi } from '@notice-cx/ntasks-ui/fixture';
import { sampleWorkspace } from '../../../packages/ui/src/api/fixture-data';
import '@notice-cx/ntasks-ui/styles.css';
import '../../web/src/home.css';
import '@fontsource-variable/stack-sans-notch/index.css';
import './tokens.css';
import './demo.css';

const seed = sampleWorkspace();
const api = {
  ...createFixtureTasksApi({ seed, rules: true }),
  rememberWorkspace: false,
  async connectGitHub(): Promise<never> {
    throw new Error('Connect GitHub in your own workspace. This demo uses sample data.');
  },
};

// Keep app navigation on the static demo page, including Back and reload.
if (!location.hash) {
  const view = new URLSearchParams(location.search).get('view');
  const goal = seed.home?.planning?.web?.goal;
  const pages = new Map([
    ['task', '/tasks/web-k3m9.2'],
    ['project', '/areas/web/projects/web-k3m9'],
    ['live', '/tasks/activity'],
    ['goal', goal && '/areas/web/goals/' + goal.id],
  ]);
  history.replaceState(null, '', '#' + (pages.get(view ?? '') ?? '/tasks/focus?task=web-d4x1'));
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
