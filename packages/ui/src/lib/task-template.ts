/**
 * A task template in the New task form (docs/web-app.md): the words it puts in
 * a field, and which of them are still prompts when the task is filed.
 */
import type { TemplateTask } from '@ntasks/domain';

/** What the form starts with when no template is chosen. */
export const NO_TEMPLATE: TemplateTask = Object.freeze({
  type: 'task',
  title: '',
  labels: [],
  description: '',
  acceptance: '',
  fields: {},
});

/** A template's name in words: `launch_step` is "Launch step". */
export function templateLabel(name: string): string {
  const words = name.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A line's prompt to replace, such as `[What fails.]`, which is neither a checkbox nor a link. */
const PROMPT = /\[[^\][]{2,}\](?!\()/u;
const HEADING = /^(#+) /u;

/**
 * `text` without the lines of `template` that still hold only its prompts, and
 * without the headings of the template left with nothing under them. Every
 * other line stays as it was typed.
 */
export function withoutPrompts(text: string, template: string): string {
  const given = new Set(template.split('\n').filter((line) => line.trim() !== ''));
  const lines = text.split('\n');
  const kept: string[] = [];
  // From the last line up, so what a heading has left under it is known when it is reached.
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    const line = lines[at]!;
    const heading = HEADING.exec(line);
    const under = kept.find((each) => each.trim() !== '');
    const empty =
      heading !== null && (under === undefined || (HEADING.exec(under)?.[1]!.length ?? Infinity) <= heading[1]!.length);
    if (!given.has(line) || !(PROMPT.test(line) || empty)) {
      kept.unshift(line);
      continue;
    }
    // One blank line, not two, stands where the line was.
    if (kept[0]?.trim() === '' && (at === 0 || lines[at - 1]!.trim() === '')) kept.shift();
  }
  return kept.join('\n').trim();
}
