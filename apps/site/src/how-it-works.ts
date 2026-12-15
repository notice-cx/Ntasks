import './appearance.ts';
import './how-it-works.css';

const choices = document.querySelector<HTMLElement>('.map-choices')!;
const question = document.querySelector<HTMLElement>('[data-question]')!;
const context = document.querySelector<HTMLElement>('[data-context]')!;
const advance = document.querySelector<HTMLButtonElement>('[data-advance]')!;
const nodes = document.querySelectorAll<HTMLElement>('.map-node');

const labels = {
  waiting: 'Waiting for you',
  ready: 'Ready',
  working: 'Codex · In progress',
  blocked: 'Blocked',
  done: 'Done',
};
type State = keyof typeof labels;
interface Step {
  title: string;
  context: string;
  action: string;
  states: [State, State, State, State];
}

const start: Step = {
  title: question.innerText,
  context: context.innerText,
  action: '',
  states: ['waiting', 'blocked', 'working', 'blocked'],
};

function show(step: Step): void {
  question.textContent = step.title;
  context.textContent = step.context;
  choices.hidden = step !== start;
  advance.hidden = step === start;
  advance.textContent = step.action;
  nodes.forEach((node, index) => {
    const state = step.states[index]!;
    node.dataset.state = state;
    node.querySelector('span')!.textContent = labels[state];
  });
  const next = step === start ? choices.querySelector('button')! : advance;
  next.focus({ preventScroll: true });
  question.parentElement?.scrollIntoView({ block: 'nearest' });
}

choices.hidden = false;
for (const button of choices.querySelectorAll('button')) {
  button.addEventListener('click', () => {
    const size = button.querySelector('span')!.textContent;
    const steps: Step[] = [
      {
        title: 'Map downloads are ready to build.',
        context: `You chose the ${size} map. Claude Code can now claim downloads while Codex finishes directions. Testing needs both.`,
        action: 'See the next session',
        states: ['done', 'ready', 'working', 'blocked'],
      },
      {
        title: 'One check is left.',
        context: `Both agents finished their tasks. A new session finds your ${size} choice and the remaining task. Will the map and directions open offline?`,
        action: 'Show the test result',
        states: ['done', 'done', 'done', 'ready'],
      },
      {
        title: 'The offline test passed.',
        context: `The tester opened the ${size} map and directions in airplane mode. The agent recorded the result and closed the last task.`,
        action: 'Start over',
        states: ['done', 'done', 'done', 'done'],
      },
    ];
    const next = () => show(steps.shift() ?? start);
    advance.onclick = next;
    next();
  });
}
