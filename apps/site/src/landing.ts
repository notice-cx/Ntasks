import './appearance.ts';
import './climb.css';
import './copy.ts';
import { handoffDemo } from './handoff.ts';

if (new Date().getMonth() === 11) document.querySelector('.sky')?.classList.add('december');

// The other theme's mountain loads when someone reaches for the switch, so it is there when the theme changes.
const themeSwitch = document.querySelector('[data-theme-switch]');
for (const reach of ['pointerenter', 'focus']) {
  themeSwitch?.addEventListener(
    reach,
    () => {
      for (const image of document.querySelectorAll<HTMLImageElement>('.climb img')) image.loading = 'eager';
    },
    { once: true },
  );
}

const watch = document.querySelector<HTMLAnchorElement>('[data-watch]');
const dialog = document.querySelector('dialog');
const video = dialog?.querySelector('video');
if (watch && dialog && video) {
  watch.addEventListener('click', (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    dialog.showModal();
    video.src = watch.href;
    video.play().catch(() => {
      // Playback may need a second gesture. The native controls remain available.
    });
  });
  dialog.addEventListener('close', () => video.pause());
}

const handoff = document.querySelector<HTMLElement>('#see-it-work');
if (handoff) handoffDemo(handoff);

// An answer releases work without completing it.
const demo = document.querySelector('#decision-example');
const decision = demo?.querySelector<HTMLFormElement>('#decision');
const result = demo?.querySelector<HTMLElement>('.result');
const progressState = demo?.querySelector('[data-progress-state]');
if (demo && decision && result && progressState) {
  const statusLabels = demo.querySelectorAll('[data-state]');
  const statusMarks = demo.querySelectorAll('[data-status-mark]');
  const showAnswer = (answer: string | null) => {
    const answered = answer !== null;
    decision.hidden = answered;
    result.hidden = !answered;
    demo.toggleAttribute('data-answered', answered);
    progressState.textContent = answered ? '2 ready' : '2 blocked';
    for (const label of statusLabels) label.textContent = answered ? 'Ready' : 'Blocked';
    for (const mark of statusMarks) mark.setAttribute('href', answered ? '#i-open' : '#i-blocked');
    if (answered) {
      result.querySelector('[data-choice]')!.textContent = answer;
      result.querySelector('h3')?.focus({ preventScroll: true });
    } else {
      decision.querySelector<HTMLInputElement>('input:checked')?.focus({ preventScroll: true });
    }
  };
  decision.addEventListener('submit', (event) => {
    event.preventDefault();
    const method = new FormData(decision).get('method');
    showAnswer(method === 'links' ? 'email links only' : 'email links and codes');
  });
  result.querySelector('[data-reset]')?.addEventListener('click', () => showAnswer(null));
}

// The product tour tabs, as the ARIA tabs pattern describes: arrow keys,
// Home and End move between tabs, and the chosen tab's panel shows.
for (const list of document.querySelectorAll<HTMLElement>('[data-tabs]')) {
  const tabs = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const select = (chosen: HTMLButtonElement, focus: boolean) => {
    for (const tab of tabs) {
      const selected = tab === chosen;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      const panel = document.getElementById(tab.getAttribute('aria-controls') ?? '');
      if (panel) panel.hidden = !selected;
    }
    if (focus) chosen.focus();
  };
  for (const tab of tabs) {
    tab.addEventListener('click', () => select(tab, false));
    tab.addEventListener('keydown', (event) => {
      const at = tabs.indexOf(tab);
      const to =
        event.key === 'ArrowRight'
          ? tabs[(at + 1) % tabs.length]
          : event.key === 'ArrowLeft'
            ? tabs[(at - 1 + tabs.length) % tabs.length]
            : event.key === 'Home'
              ? tabs[0]
              : event.key === 'End'
                ? tabs.at(-1)
                : undefined;
      if (to) {
        event.preventDefault();
        select(to, true);
      }
    });
  }
}
