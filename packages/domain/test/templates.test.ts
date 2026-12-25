import { expect, it } from 'vitest';
import { readTemplate } from '../src/index.ts';

const LAUNCH = `---
type: chore
labels: [launch, "needs copy"]
areas: [web, docs]
fields:
  browser: Chrome
  story_points: 2
  customer_facing: true
  platforms: [iOS, Web]
  release: "7"
---

<!-- For whoever fills this in. -->

# Launch [the feature]

[What people can do now.]

## Why

[The evidence.]

## Acceptance

- [ ] [People can use it.]
- [ ] The changelog names it.

## Where

[Links.]
`;

it('reads a new task’s type, labels, fields, title, description and acceptance from a template’s Markdown', () => {
  expect(readTemplate('launch_step', LAUNCH)).toEqual({
    name: 'launch_step',
    areas: ['web', 'docs'],
    task: {
      type: 'chore',
      title: 'Launch [the feature]',
      labels: ['launch', 'needs copy'],
      description: '[What people can do now.]\n\n## Why\n\n[The evidence.]\n\n## Where\n\n[Links.]',
      acceptance: '- [ ] [People can use it.]\n- [ ] The changelog names it.',
      fields: { browser: 'Chrome', story_points: 2, customer_facing: true, platforms: ['iOS', 'Web'], release: '7' },
    },
  });
  expect(readTemplate('goal', '# [The outcome]\n')).toBeNull();
});

it.each([
  ['a key it does not know', LAUNCH.replace('type: chore', 'type: chore\nowner: someone')],
  ['a type no new task takes', LAUNCH.replace('type: chore', 'type: gate')],
  ['a line that is not key: value', LAUNCH.replace('type: chore', 'type: chore\nlaunch')],
  ['fields and no areas', LAUNCH.replace('areas: [web, docs]\n', '')],
  ['labels that are not a list', LAUNCH.replace('labels: [launch, "needs copy"]', 'labels: launch')],
  ['no title', LAUNCH.replace('# Launch', 'Launch')],
])('refuses a template with %s', (_, markdown) => {
  expect(() => readTemplate('launch_step', markdown)).toThrow('The template launch_step');
});
