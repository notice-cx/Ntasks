import { nextCheck, type Verification } from '../../../packages/domain/src/verification.ts';

/** The example uses the same decision as an agent close. Its results stay in this page. */
export function handoffDemo(root: HTMLElement) {
  const rows = Array.from(root.querySelectorAll<HTMLElement>('[data-check]'));
  const criteria = rows.map((row) => ({ text: row.querySelector('span')!.textContent! }));
  const advance = root.querySelector<HTMLButtonElement>('[data-advance]')!;
  const change = root.querySelector<HTMLButtonElement>('[data-change]')!;
  const restart = root.querySelector<HTMLButtonElement>('[data-restart]')!;
  const revision = root.querySelector('[data-commit]')!;
  const first = 'a745b98a213b2377e8cd9531d6c2fcbb1191c342';
  const second = '5eb6da921f7c8624ab61995389b331c04e066858';
  const speaker = root.querySelector('.speaker')!;
  const title = root.querySelector('[data-report]')!;
  const message = root.querySelector('[data-explanation]')!;
  const initial = { title: title.textContent!, message: message.textContent! };
  const plan: Verification = {
    id: 'example',
    definition: 'footer',
    serviceId: 'link-checker',
    required: criteria.map((_, i) => i + 1),
    commit: first,
    pr: null,
    results: [],
  };
  function passed(number: number) {
    return {
      number,
      commit: plan.commit!,
      by: 'Link checker',
      at: new Date().toISOString(),
      result: 'passed' as const,
      evidence: criteria[number - 1]!.text,
    };
  }
  function showChecks() {
    let passedCount = 0;
    rows.forEach((row, i) => {
      const result = plan.results.find((r) => r.number === i + 1);
      const status = !result ? 'Missing' : result.commit !== plan.commit ? 'Outdated' : 'Passed';
      if (status === 'Passed') passedCount++;
      row.dataset.check = status.toLowerCase();
      row.querySelector('strong')!.textContent = status;
      row
        .querySelector('use')!
        .setAttribute('href', status === 'Passed' ? '#i-closed' : status === 'Missing' ? '#i-open' : '#i-clock');
    });
    root.querySelector('[data-count]')!.textContent = passedCount + ' of ' + rows.length + ' passed';
    revision.textContent = plan.commit!.slice(0, 10);
  }
  type Step = 'claim' | 'blocked' | 'handoff' | 'verified' | 'done' | 'changed' | 'outdated';
  let step: Step;
  function show(next: Step, actor: string, icon: string, report: string, explanation: string, action: string) {
    step = next;
    root.dataset.step = step;
    speaker.querySelector('span')!.textContent = actor;
    speaker.querySelector('use')!.setAttribute('href', '#i-' + icon);
    title.textContent = report;
    message.textContent = explanation;
    advance.textContent = action;
    change.hidden = plan.commit !== first || (step !== 'verified' && step !== 'done');
    change.textContent = step === 'done' ? 'Try a different commit' : 'Change commit';
    restart.hidden = step === 'claim' || step === 'done';
    showChecks();
  }
  function reset() {
    plan.commit = first;
    plan.results = [passed(1), passed(2)];
    show('claim', 'Claude Code', 'claude', initial.title, initial.message, 'Mark done');
  }
  function close() {
    const missing = nextCheck(plan, criteria);
    if (!missing) {
      show(
        'done',
        'Ntasks',
        'closed',
        'Task closed.',
        plan.commit === first
          ? 'All three links passed on this commit. What if the code had changed before closing?'
          : 'The link checker confirmed all three destinations again on the new commit.',
        'Start over',
      );
    } else if (plan.commit === second) {
      show(
        'outdated',
        'Ntasks',
        'blocked',
        'Task stays open.',
        'All three results belong to the earlier commit. Run the link checker on the new one.',
        'Run all three checks',
      );
    } else {
      show(
        'blocked',
        'Ntasks',
        'blocked',
        'Task stays open.',
        'Account has no result. Pass the task to another agent with both checks intact.',
        'Hand off to Codex',
      );
    }
  }
  advance.addEventListener('click', () => {
    switch (step) {
      case 'claim':
      case 'changed':
      case 'verified':
        close();
        break;
      case 'blocked':
        show(
          'handoff',
          'Codex',
          'codex',
          '“I’ll check Account next.”',
          'Help and Pricing passed. The latest rule says to check Account as a signed-in visitor.',
          'Run Account check',
        );
        break;
      case 'outdated':
      case 'handoff':
        plan.results = step === 'handoff' ? [...plan.results, passed(3)] : plan.required.map(passed);
        show(
          'verified',
          'Link checker',
          'closed',
          '3 of 3 passed.',
          'Account opened the signed-in visitor’s profile. Codex can now close the task on this commit.',
          'Mark done',
        );
        break;
      case 'done':
        reset();
        break;
    }
  });
  change.addEventListener('click', () => {
    // Replay the alternative before close. Reopening a closed task clears results.
    plan.commit = second;
    show(
      'changed',
      'Ntasks',
      'clock',
      'The code changed.',
      'Before Codex closes the task, you record a new commit. Can the earlier checks still count?',
      'Mark done',
    );
    advance.focus({ preventScroll: true });
  });
  restart.addEventListener('click', () => {
    reset();
    advance.focus({ preventScroll: true });
  });
  reset();
}
